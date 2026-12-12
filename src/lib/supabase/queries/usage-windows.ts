import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../../../types/database.types'

type UsageWindowRow = Database['public']['Tables']['usage_windows']['Row']

// 画面に出す列だけを選ぶ。失敗の理由(last_error)と試行の時刻(attempted_at)は、画面では読まない
// (最後に成功した値と「Nm前」だけを出す。本人の決定 2026-12-10)。DB には調査用に残っている。
export type UsageWindowListRow = Pick<
    UsageWindowRow,
    'service' | 'window_key' | 'used_percent' | 'resets_at' | 'observed_at' | 'detail'
>

// (サービス, 窓)につき1行で、3サービス合わせて10行ほど。上限は PostgREST の max_rows に合わせた安全弁。
const LIST_LIMIT = 1000

export async function getUsageWindows(
    supabase: SupabaseClient<Database>
): Promise<{ data: UsageWindowListRow[] | null; error: PostgrestError | null }> {
    const { data, error } = await supabase
        .from('usage_windows')
        .select('service,window_key,used_percent,resets_at,observed_at,detail')
        .limit(LIST_LIMIT)
    return { data, error }
}
