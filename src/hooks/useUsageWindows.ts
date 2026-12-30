import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/src/types/database.types';
import { getUsageWindows, type UsageWindowListRow } from '@/src/lib/supabase/queries/usage-windows';

/** 開いたままの画面で読み直す間隔。収集は30分ごとなので、数分遅れてよい。 */
const RELOAD_INTERVAL_MS = 5 * 60 * 1000;

type UseUsageWindowsReturn = {
    /** 読み込み中は null。 */
    rows: UsageWindowListRow[] | null;
    /** 一度も読めていない。読めたあとの失敗では立てず、前の値のまま「Nm前」を進める。 */
    loadFailed: boolean;
    /** 「Nm前」と残り時間の基準(ms)。開いている間は1分ごとに進める。 */
    nowMs: number;
};

/**
 * 利用枠(usage_windows)を読む。モーダルを開いたとき(マウント)・画面に戻ったとき・見えている間は5分おきに読む。
 * 以前は開いたときの1回だけで、開いたままにすると19時間前の使用率が、残り時間だけ今に合って見えた(2026-12-30)。
 * 「Nm前」と残り時間は、読み直しとは別に時計に合わせて1分ごとに進める。
 */
export function useUsageWindows(supabase: SupabaseClient<Database>): UseUsageWindowsReturn {
    const [rows, setRows] = useState<UsageWindowListRow[] | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        let cancelled = false;
        let requestSeq = 0;
        let shownSeq = 0;
        const load = async () => {
            const seq = ++requestSeq;
            const { data, error } = await getUsageWindows(supabase);
            // 遅れて届いた古い応答で、新しい値を戻さない。
            if (cancelled || seq < shownSeq) return;
            if (error || !data) {
                setLoadFailed(true);
                return;
            }
            shownSeq = seq;
            setRows(data);
            setNowMs(Date.now());
        };
        const reloadIfVisible = () => {
            if (document.visibilityState === 'visible') void load();
        };
        void load();
        const timer = window.setInterval(reloadIfVisible, RELOAD_INTERVAL_MS);
        document.addEventListener('visibilitychange', reloadIfVisible);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', reloadIfVisible);
        };
    }, [supabase]);

    useEffect(() => {
        const id = setInterval(() => setNowMs(Date.now()), 60 * 1000);
        return () => clearInterval(id);
    }, []);

    return { rows, loadFailed: loadFailed && rows === null, nowMs };
}
