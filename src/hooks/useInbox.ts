import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/src/types/database.types';
import { getInbox, getInboxUpdatedAt, inboxTextStore } from '@/src/lib/supabase/queries/inboxes';
import { TextDraft } from '@/src/lib/text-draft';

type UseInboxReturn = {
    inboxOpen: boolean;
    setInboxOpen: Dispatch<SetStateAction<boolean>>;
    inboxContent: string;
    updateInboxContent: (value: string) => void;
    /** 未保存の編集をすぐ保存する。編集していなければ何も書かない(パネルを閉じるだけで古い画面が上書きしないように)。 */
    saveInboxNow: () => void;
    hasPendingChanges: boolean;
    /** 別の場所で更新されていて保存を止めている。overwriteInbox か loadLatestInbox で解消する。 */
    hasInboxConflict: boolean;
    overwriteInbox: () => void;
    loadLatestInbox: () => Promise<boolean>;
};

export function useInbox(supabase: SupabaseClient<Database>): UseInboxReturn {
    // UI上の開閉状態（DBとは無関係）。
    const [inboxOpen, setInboxOpen] = useState(false);
    // 画面に出す本文と、保存の状態(draft の写し)。
    const [view, setView] = useState({ content: '', hasPendingChanges: false, hasConflict: false });
    // 本文と版の正。非同期処理の中でも最新を読める。保存の規則は src/lib/text-draft.ts。
    const [draft] = useState(() => {
        const created: TextDraft = new TextDraft(inboxTextStore(supabase), () =>
            setView({
                content: created.text,
                hasPendingChanges: created.hasUnsaved,
                hasConflict: created.hasConflict,
            })
        );
        return created;
    });
    // 入力のたびに保存しすぎないためのタイマーID。
    const inboxDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearInboxDebounce = useCallback(() => {
        if (!inboxDebounceRef.current) return;
        clearTimeout(inboxDebounceRef.current);
        inboxDebounceRef.current = null;
    }, []);

    useEffect(() => {
        // 初回表示時に既存のInboxを読み込む。
        const savedCount = draft.savedCount;
        getInbox(supabase).then(({ data }) => {
            if (data) draft.receive({ text: data.content, version: data.updated_at }, savedCount);
        });
    }, [supabase, draft]);

    useEffect(() => {
        // コンポーネント破棄時に未実行タイマーを掃除する。
        return () => {
            clearInboxDebounce();
        };
    }, [clearInboxDebounce]);

    const saveInboxNow = useCallback(() => {
        // 即時保存では予約保存を取り消して二重保存を避ける。
        clearInboxDebounce();
        void draft.save();
    }, [clearInboxDebounce, draft]);

    const updateInboxContent = useCallback(
        (value: string) => {
            draft.edit(value);

            // 連続入力では最後の入力から500ms後だけ保存する。
            clearInboxDebounce();
            inboxDebounceRef.current = setTimeout(() => {
                inboxDebounceRef.current = null;
                void draft.save();
            }, 500);
        },
        [clearInboxDebounce, draft]
    );

    const overwriteInbox = useCallback(() => void draft.overwrite(), [draft]);
    const loadLatestInbox = useCallback(() => draft.loadLatest(), [draft]);

    const resumeFetchSeqRef = useRef(0);

    useEffect(() => {
        // タブが隠れる/閉じる/フリーズする瞬間に保留中の保存を問答無用で流す。
        // 「全選択して消す → 貼り直す前にアプリがバックグラウンドへ回る」と空の content が
        // そのまま確定する経路がここにある(2026-08-29 に inboxes.content が空で上書きされた
        // 件の最有力原因。未修正)。content_revisions が直前の値を残すので「1つ戻す」で戻れるが、
        // 空保存自体は防いでいない。直す場合の候補は「保存直前に内容が大きく縮むなら確認を挟む」。
        const flushPendingInboxSave = () => {
            if (inboxDebounceRef.current == null) return;
            saveInboxNow();
        };

        const handleVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                flushPendingInboxSave();
            } else if (document.visibilityState === 'visible') {
                if (draft.hasUnsaved) return;
                const fetchSeq = ++resumeFetchSeqRef.current;
                const savedCount = draft.savedCount;
                // フォーカス復帰時に未保存のものがなければ、DB の版が変わっていたときだけ本文を読み直す
                // (本文は約 10KB あり、戻るたびに読むと通信がかさむ。2026-10-23)。
                void (async () => {
                    const stamp = await getInboxUpdatedAt(supabase);
                    if (resumeFetchSeqRef.current !== fetchSeq) return;
                    if (stamp.error || !stamp.data || stamp.data === draft.loadedVersion) return;
                    const { data } = await getInbox(supabase);
                    if (resumeFetchSeqRef.current !== fetchSeq) return;
                    if (data) draft.receive({ text: data.content, version: data.updated_at }, savedCount);
                })();
            }
        };
        const handlePageHide = () => {
            flushPendingInboxSave();
        };
        const handleFreeze = () => {
            flushPendingInboxSave();
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('freeze', handleFreeze);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('pagehide', handlePageHide);
            window.removeEventListener('freeze', handleFreeze);
        };
    }, [saveInboxNow, supabase, draft]);

    return {
        inboxOpen,
        setInboxOpen,
        inboxContent: view.content,
        updateInboxContent,
        saveInboxNow,
        hasPendingChanges: view.hasPendingChanges,
        hasInboxConflict: view.hasConflict,
        overwriteInbox,
        loadLatestInbox,
    };
}
