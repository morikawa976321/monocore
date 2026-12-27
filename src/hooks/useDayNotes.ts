import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/src/types/database.types';
import {
    getScheduleDayNotes,
    scheduleDayNoteTextStore,
} from '@/src/lib/supabase/queries/schedule-day-notes';
import { TextDraft } from '@/src/lib/text-draft';

export type NotesLoadResult = { count: number; applied: boolean };

type UseDayNotesReturn = {
    notes: Map<string, string>;
    /**
     * 取得した行数（呼び出し側が「その範囲に何もない」ことを判定できるようにする）と、画面に反映したか（より新しい
     * 取得に追い越されたら反映しない）を返す。読み込みに失敗したら null。
     */
    /** isCurrent が false を返したら(呼び出し側がその読み込みを見限ったら)、結果を反映しない。 */
    loadNotes: (startDay: string, endDay: string, isCurrent?: () => boolean) => Promise<NotesLoadResult | null>;
    updateNote: (dayKey: string, value: string) => void;
    flushPendingNoteSaves: () => void;
    /** 保存待ちの編集があるか。競合で保存を止めた日は含めない(人が選ぶまで残るので、含めると予定の復帰同期が止まる)。 */
    hasPendingNoteChanges: boolean;
    noteError: string | null;
    /** 別の場所で更新されていて保存を止めている日。overwriteNote か loadLatestNote で解消する。 */
    noteConflictDays: ReadonlySet<string>;
    overwriteNote: (dayKey: string) => void;
    loadLatestNote: (dayKey: string) => Promise<boolean>;
};

/** 画面に出す、全部の日のメモの写し。正は日ごとの TextDraft。 */
type NotesView = {
    notes: Map<string, string>;
    conflictDays: ReadonlySet<string>;
    hasPending: boolean;
    hasFailed: boolean;
};

function viewOf(drafts: ReadonlyMap<string, TextDraft>): NotesView {
    const all = [...drafts];
    return {
        notes: new Map(all.map(([dayKey, draft]) => [dayKey, draft.text])),
        conflictDays: new Set(all.filter(([, draft]) => draft.hasConflict).map(([dayKey]) => dayKey)),
        hasPending: all.some(([, draft]) => draft.hasUnsaved && !draft.hasConflict),
        hasFailed: all.some(([, draft]) => draft.hasFailed),
    };
}

/** 日付ごとの自由記述メモを保持し、デバウンス保存と範囲取得を行う。保存の規則は src/lib/text-draft.ts。 */
export function useDayNotes(supabase: SupabaseClient<Database>): UseDayNotesReturn {
    const draftsRef = useRef<Map<string, TextDraft>>(new Map());
    const [view, setView] = useState<NotesView>(() => viewOf(new Map()));
    const [loadFailed, setLoadFailed] = useState(false);
    // 日付ごとのデバウンスタイマー。
    const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
    // 取得の世代。遅れて返ってきた古い取得結果を捨てる。
    const loadSeqRef = useRef(0);

    const draftOf = useCallback(
        (dayKey: string): TextDraft => {
            const existing = draftsRef.current.get(dayKey);
            if (existing) return existing;
            const created = new TextDraft(scheduleDayNoteTextStore(supabase, dayKey), () =>
                setView(viewOf(draftsRef.current))
            );
            draftsRef.current.set(dayKey, created);
            return created;
        },
        [supabase]
    );

    const loadNotes = useCallback(
        async (startDay: string, endDay: string, isCurrent?: () => boolean): Promise<NotesLoadResult | null> => {
            const seq = ++loadSeqRef.current;
            const savedCounts = new Map([...draftsRef.current].map(([dayKey, draft]) => [dayKey, draft.savedCount]));
            const { data, error } = await getScheduleDayNotes(supabase, startDay, endDay);
            if (error) {
                setLoadFailed(true);
                return null;
            }
            const rows = data ?? [];
            // より新しい取得が既に反映されているなら、この結果は捨てる。
            if (seq !== loadSeqRef.current || isCurrent?.() === false) return { count: rows.length, applied: false };

            for (const row of rows) {
                draftOf(row.day_key).receive({ text: row.body, version: row.updated_at }, savedCounts.get(row.day_key) ?? 0);
            }
            setLoadFailed(false);
            return { count: rows.length, applied: true };
        },
        [supabase, draftOf]
    );

    const updateNote = useCallback(
        (dayKey: string, value: string) => {
            const draft = draftOf(dayKey);
            draft.edit(value);

            const currentTimer = debounceTimersRef.current.get(dayKey);
            if (currentTimer) clearTimeout(currentTimer);

            const timer = setTimeout(() => {
                debounceTimersRef.current.delete(dayKey);
                void draft.save();
            }, 500);
            debounceTimersRef.current.set(dayKey, timer);
        },
        [draftOf]
    );

    const flushPendingNoteSaves = useCallback(() => {
        for (const timer of debounceTimersRef.current.values()) {
            clearTimeout(timer);
        }
        debounceTimersRef.current.clear();
        // デバウンス待ちの日に加え、保存に失敗して未保存のまま残っている日も保存する(編集の無い日は何も書かない)。
        for (const draft of draftsRef.current.values()) {
            void draft.save();
        }
    }, []);

    const overwriteNote = useCallback((dayKey: string) => void draftOf(dayKey).overwrite(), [draftOf]);
    const loadLatestNote = useCallback((dayKey: string) => draftOf(dayKey).loadLatest(), [draftOf]);

    // アンマウント時の掃除で最新の flush を呼べるようにする。
    const flushRef = useRef(flushPendingNoteSaves);
    useEffect(() => {
        flushRef.current = flushPendingNoteSaves;
    }, [flushPendingNoteSaves]);

    useEffect(() => {
        // アンマウント（SPA遷移）ではデバウンス待ちを捨てずに保存する。
        // タイマーを消すだけにすると、入力から500ms以内の遷移で内容が失われる。
        // 保存を呼び出し側コンポーネントの cleanup に任せてもだめで、React はアンマウント時の
        // cleanup をフック定義順（このフック → 呼び出し側）に走らせるため、先にここでタイマーが
        // 消え、後から走る呼び出し側は「保留中のタイマーが無い」と判断して何も保存しない。
        // ライフサイクル保存の責務はこのフックに集約し、useSchedules 側では flush しない。
        return () => {
            flushRef.current();
        };
    }, []);

    const hasConflict = view.conflictDays.size > 0;
    useEffect(() => {
        // 競合で止めた編集は hasPendingNoteChanges に入らないので、閉じて失わないようにここで引き止める。
        if (!hasConflict) return;
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [hasConflict]);

    let noteError: string | null = null;
    if (hasConflict) {
        // スマホの見出しに収まる長さにする(選ぶボタンと詳しい説明は、その日のメモの下に出る)。
        const days = [...view.conflictDays].sort().map((dayKey) => dayKey.slice(5).replace('-', '/'));
        noteError = `${days.join('・')} のメモの保存を止めています(別の場所で更新)`;
    } else if (view.hasFailed) {
        noteError = 'メモの保存に失敗しました。';
    } else if (loadFailed) {
        noteError = 'メモの読み込みに失敗しました。';
    }

    return {
        notes: view.notes,
        loadNotes,
        updateNote,
        flushPendingNoteSaves,
        hasPendingNoteChanges: view.hasPending,
        noteError,
        noteConflictDays: view.conflictDays,
        overwriteNote,
        loadLatestNote,
    };
}
