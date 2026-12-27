import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPreviousContentRevision, type RevisionTarget } from '@/src/lib/supabase/queries/content-revisions';
import {
    canStepBack,
    receiveOlder,
    recordEdit,
    startHistory,
    stepBack,
    stepForward,
    syncText,
    type UndoHistory,
} from '@/src/lib/undo/history';
import type { Database } from '@/src/types/database.types';

type UseUndoHistoryReturn = {
    /** 欄を触ったとき。DB の1つ前の版を先に読んでおく(押したときに待たせず、戻り先の有無もボタンに出せる)。 */
    touch: (target: RevisionTarget, text: string) => void;
    /** 人が編集したとき。本文を書き換える側とは別に呼ぶ。 */
    recordEdit: (target: RevisionTarget, before: string, after: string) => void;
    /** 1つ戻した本文。戻り先が無い・読めない・待つ間に本文が変わったら null。画面への反映と保存は呼び出し側が行う。 */
    undo: (target: RevisionTarget, text: string) => Promise<string | null>;
    redo: (target: RevisionTarget, text: string) => string | null;
    available: (target: RevisionTarget, text: string) => { canUndo: boolean; canRedo: boolean };
    undoError: string | null;
};

/**
 * 予定・日次メモ・inbox の「1つ戻す・進む」。規則は src/lib/undo/history.ts。
 * readText は今の画面の本文を返す(その欄を編集できない間は null)。DB から読むのを待った後に、本文が変わっていないかを見る。
 */
export function useUndoHistory(
    supabase: SupabaseClient<Database>,
    readText: (target: RevisionTarget) => string | null
): UseUndoHistoryReturn {
    const [histories, setHistories] = useState<ReadonlyMap<RevisionTarget, UndoHistory>>(() => new Map());
    // 通信を待った後も最新の履歴を読むためのバッファ。
    const historiesRef = useRef(histories);
    // 読み込み中の約束。続けて押されたときは、二重に読まずにこれを待つ。
    const loadsRef = useRef(new Map<RevisionTarget, Promise<boolean>>());
    const [undoError, setUndoError] = useState<string | null>(null);
    const readTextRef = useRef(readText);
    // useEffect だと画面が変わった後に遅れて走り、その間に通信が終わると古い本文で比べてしまう。
    useLayoutEffect(() => {
        readTextRef.current = readText;
    });

    // 日本語入力の変換1つごとの番号。確定(Enter)では本文が変わらず編集として届かないので、文書のイベントで数える。
    const compositionRef = useRef({ id: 0, isActive: false });
    useEffect(() => {
        const handleStart = () => {
            compositionRef.current = { id: compositionRef.current.id + 1, isActive: true };
        };
        const handleEnd = () => {
            compositionRef.current = { ...compositionRef.current, isActive: false };
        };
        document.addEventListener('compositionstart', handleStart, true);
        document.addEventListener('compositionend', handleEnd, true);
        return () => {
            document.removeEventListener('compositionstart', handleStart, true);
            document.removeEventListener('compositionend', handleEnd, true);
        };
    }, []);

    const put = useCallback((target: RevisionTarget, history: UndoHistory) => {
        const next = new Map(historiesRef.current).set(target, history);
        historiesRef.current = next;
        setHistories(next);
        return history;
    }, []);

    const current = useCallback((target: RevisionTarget, text: string): UndoHistory => {
        const history = historiesRef.current.get(target);
        return history ? syncText(history, text) : startHistory(text);
    }, []);

    /** older が unread なら DB から読む。読めなかったら false(unread に戻るので、次に押したときに読み直す)。 */
    const loadOlder = useCallback(
        (target: RevisionTarget): Promise<boolean> => {
            const load = async () => {
                for (;;) {
                    const history = historiesRef.current.get(target);
                    if (!history || history.older !== 'unread') return true;
                    put(target, { ...history, older: 'loading' });
                    const { data, error } = await getPreviousContentRevision(supabase, target, history.olderBefore);
                    const latest = historiesRef.current.get(target);
                    // 待つ間に履歴が最初からになっていたら、この応答は使わずに読み直す。
                    if (latest?.older !== 'loading') continue;
                    if (error) {
                        console.error('前の内容の読み込みに失敗しました', error);
                        put(target, { ...latest, older: 'unread' });
                        return false;
                    }
                    put(target, receiveOlder(latest, data));
                }
            };
            const inFlight = loadsRef.current.get(target);
            if (inFlight) return inFlight;
            const started = load().finally(() => loadsRef.current.delete(target));
            loadsRef.current.set(target, started);
            return started;
        },
        [put, supabase]
    );

    const touch = useCallback(
        (target: RevisionTarget, text: string) => {
            setUndoError(null);
            put(target, current(target, text));
            void loadOlder(target);
        },
        [current, loadOlder, put]
    );

    const record = useCallback(
        (target: RevisionTarget, before: string, after: string) => {
            const history = current(target, before);
            const isRestarted = history !== historiesRef.current.get(target);
            const { id, isActive } = compositionRef.current;
            put(target, recordEdit(history, { before, after, now: Date.now(), compositionId: isActive ? id : null }));
            // 読み直しで履歴が最初からになった後の編集。この編集が保存されて版になる前に、その前の版を読んでおく。
            if (isRestarted) void loadOlder(target);
        },
        [current, loadOlder, put]
    );

    const undo = useCallback(
        async (target: RevisionTarget, text: string): Promise<string | null> => {
            setUndoError(null);
            const pressed = put(target, current(target, text));
            let stepped = stepBack(pressed);
            if (!stepped) {
                if (!(await loadOlder(target))) {
                    setUndoError('前の内容を読み込めませんでした。');
                    return null;
                }
                // 待つ間に編集・読み直し・別の「戻す」で本文が変わっていたら、新しい方を古い版で上書きしない。
                const latest = historiesRef.current.get(target);
                if (latest?.text !== text || latest.past !== pressed.past || readTextRef.current(target) !== text) {
                    return null;
                }
                stepped = stepBack(latest);
            }
            if (!stepped) return null;
            put(target, stepped);
            void loadOlder(target);
            return stepped.text;
        },
        [current, loadOlder, put]
    );

    const redo = useCallback(
        (target: RevisionTarget, text: string): string | null => {
            const stepped = stepForward(current(target, text));
            if (!stepped) return null;
            put(target, stepped);
            return stepped.text;
        },
        [current, put]
    );

    const available = useCallback(
        (target: RevisionTarget, text: string) => {
            const history = histories.get(target);
            const synced = history ? syncText(history, text) : startHistory(text);
            return { canUndo: canStepBack(synced), canRedo: synced.future.length > 0 };
        },
        [histories]
    );

    return { touch, recordEdit: record, undo, redo, available, undoError };
}
