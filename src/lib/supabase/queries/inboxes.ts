import type { SupabaseClient } from '@supabase/supabase-js'
import type { TextStore } from '../../text-draft'
import type { Database } from '../../../types/database.types'

type InboxRow = Database['public']['Tables']['inboxes']['Row']

export async function getInbox(
    supabase: SupabaseClient<Database>,
): Promise<{ data: InboxRow | null; error: Error | null }> {
    const { data, error } = await supabase
        .from('inboxes')
        .select('*')
        .maybeSingle()

    return { data, error }
}

/** Inbox の updated_at だけを読む(タブに戻ったときの変更の問い合わせ。本文は変わっていたときだけ読む)。 */
export async function getInboxUpdatedAt(
    supabase: SupabaseClient<Database>,
): Promise<{ data: string | null; error: Error | null }> {
    const { data, error } = await supabase.from('inboxes').select('updated_at').maybeSingle()
    return { data: data?.updated_at ?? null, error }
}

/**
 * Inbox の本文の読み書き。版は updated_at(BEFORE UPDATE のトリガーが、本文の変わる書き込みのたびに変える)。行は1ユーザー1行で、
 * user_id は RLS と DEFAULT auth.uid() が決める。
 */
export function inboxTextStore(supabase: SupabaseClient<Database>): TextStore {
    return {
        async write(content, version) {
            const table = supabase.from('inboxes')
            // 行がある場合の ignoreDuplicates は、書かずに 0 行を返す(重複のエラーをサーバのログに残さない)。
            const query = version === null
                ? table.upsert({ content }, { onConflict: 'user_id', ignoreDuplicates: true })
                : table.update({ content }).eq('updated_at', version)
            const { data, error } = await query.select('updated_at').maybeSingle()
            if (error) throw error
            return data?.updated_at ?? null
        },
        async read() {
            const { data, error } = await getInbox(supabase)
            if (error) throw error
            return { text: data?.content ?? '', version: data?.updated_at ?? null }
        },
    }
}
