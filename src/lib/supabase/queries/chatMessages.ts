import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../../../types/database.types'

export type ChatMessageRow = Database['public']['Tables']['chat_messages']['Row']

/** 開いたときに読む直近の件数。これより前は「前を読む」で足す。 */
export const CHAT_PAGE_SIZE = 40

/** 直近のメッセージを、古い順で返す。`before` を渡すと、それより前の分を返す(「前を読む」)。 */
export async function listRecentChatMessages(
    supabase: SupabaseClient<Database>,
    before?: string,
): Promise<{ data: ChatMessageRow[]; error: Error | null }> {
    let query = supabase.from('chat_messages').select('*').order('created_at', { ascending: false }).limit(CHAT_PAGE_SIZE)
    if (before) query = query.lt('created_at', before)
    const { data, error } = await query
    return { data: (data ?? []).reverse(), error }
}

/**
 * `since` 以降に変わった行だけを返す(ポーリング用。返事は書いている途中も同じ行が更新される)。
 * 同じ時刻の行を取りこぼさないよう gte で取る。呼ぶ側が id で重ねるので、重複して返っても害は無い。
 */
export async function listChatMessagesChangedSince(
    supabase: SupabaseClient<Database>,
    since: string,
): Promise<{ data: ChatMessageRow[]; error: Error | null }> {
    const { data, error } = await supabase
        .from('chat_messages')
        .select('*')
        .gte('updated_at', since)
        .order('updated_at', { ascending: true })
    return { data: data ?? [], error }
}

/** 家の PC の側から始めた、いちばん新しい1通(発言への返事ではない行)の時刻。無ければ null。未読の印に使う。 */
export async function getLatestUnpromptedAt(
    supabase: SupabaseClient<Database>,
): Promise<{ data: string | null; error: Error | null }> {
    const { data, error } = await supabase
        .from('chat_messages')
        .select('created_at')
        .eq('role', 'assistant')
        .is('reply_to', null)
        .order('created_at', { ascending: false })
        .limit(1)
    return { data: data?.[0]?.created_at ?? null, error }
}

/**
 * 本人の発言を1通足す。指定できるのは本文だけ(role・status・user_id は DB の既定値で決まる。
 * supabase/migrations/20261224150000_add_chat_messages.sql)。
 */
export async function insertChatMessage(
    supabase: SupabaseClient<Database>,
    body: string,
): Promise<{ data: ChatMessageRow | null; error: Error | null }> {
    const { data, error } = await supabase.from('chat_messages').insert({ body }).select('*').single()
    return { data, error }
}
