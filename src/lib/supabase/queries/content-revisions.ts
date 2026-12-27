import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../../../types/database.types'

type ContentRevisionRow = Pick<Database['public']['Tables']['content_revisions']['Row'], 'id' | 'content'>

/** content_revisions の target。日ごとの欄は YYYY-MM-DD を付ける。 */
export type RevisionTarget = 'inbox' | `note:${string}` | `schedule:${string}`

/**
 * target の過去の内容を1つだけ読む。beforeId より古いもののうちいちばん新しい版(null なら最新の版)。無ければ null。
 * inbox は1件が約 13KB あるので、まとめて読まずに「戻す」を押す分だけ読む。
 */
export async function getPreviousContentRevision(
    supabase: SupabaseClient<Database>,
    target: RevisionTarget,
    beforeId: number | null,
): Promise<{ data: ContentRevisionRow | null; error: PostgrestError | null }> {
    let query = supabase.from('content_revisions').select('id,content').eq('target', target)
    if (beforeId !== null) query = query.lt('id', beforeId)
    const { data, error } = await query.order('id', { ascending: false }).limit(1).maybeSingle()
    return { data, error }
}
