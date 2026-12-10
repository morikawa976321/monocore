import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/src/types/database.types';
import { getUsageWindows, type UsageWindowListRow } from '@/src/lib/supabase/queries/usage-windows';

type UseUsageWindowsReturn = {
    /** 読み込み中は null。 */
    rows: UsageWindowListRow[] | null;
    loadFailed: boolean;
    /** 「N分前」「あと N 時間」の基準(ms)。開いている間は1分ごとに進める。 */
    nowMs: number;
};

/**
 * 利用枠(usage_windows)を読む。モーダルを開くたびに1回取り(マウントで取る)、開いている間は読み直さない
 * (収集は30分ごとで、開いている間に値は変わらないため)。「N分前」の表示だけ、時計に合わせて進める。
 */
export function useUsageWindows(supabase: SupabaseClient<Database>): UseUsageWindowsReturn {
    const [rows, setRows] = useState<UsageWindowListRow[] | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    useEffect(() => {
        let cancelled = false;
        void getUsageWindows(supabase).then(({ data, error }) => {
            if (cancelled) return;
            if (error || !data) {
                setLoadFailed(true);
                return;
            }
            setRows(data);
            setNowMs(Date.now());
        });
        return () => {
            cancelled = true;
        };
    }, [supabase]);

    useEffect(() => {
        const id = setInterval(() => setNowMs(Date.now()), 60 * 1000);
        return () => clearInterval(id);
    }, []);

    return { rows, loadFailed, nowMs };
}
