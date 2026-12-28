/**
 * chat_messages(チャット欄のメッセージ)の権限のテスト。ローカル Supabase に対して走る(npm run test:db)。
 *
 * 守るもの(壊れると「返事は家の PC の Claude が書いた」という前提と、家の PC への入口の広さが変わる):
 * - 未ログイン(anon)は読めも書けもしない。ほかの人の行は見えない。
 * - ログインした本人が足せるのは「本文だけ」。役割(返事の行)・状態(取り済み)・相手(user_id)は指定できない。
 * - 本人は、足した行を書き換えられず、消せない(書き換えられると、PC が取る前後で発言が変わる)。
 * - 返事の行を作り、書き進め、発言を「取った」にできるのは service_role(ブリッジ)だけ。
 * - 行の形(本人の発言は空にできない・状態は役割ごとに決まっている・本人の発言は相手を指さない)は CHECK が弾く。
 *
 * テスト用のユーザーを作り、終わったら消す(行は ON DELETE CASCADE で一緒に消える)。
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

function supabaseJson(args: string): Record<string, unknown> | null {
    const result = spawnSync(`npx supabase ${args}`, { shell: true, encoding: 'utf8' })
    if (result.status !== 0) return null
    const out = result.stdout
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))
}

const status = supabaseJson('status -o json')
if (!status && process.env.MONOCORE_REQUIRE_DB === '1') {
    throw new Error('migration を含む push では DB のテストが必須。ローカル Supabase を起動する(npx supabase start)')
}
if (!status) console.warn('[test:db] ローカル Supabase が動いていないので飛ばす(npx supabase start で起動する)')

const PASSWORD = `pw-${randomUUID()}`

describe.skipIf(!status)('chat_messages', () => {
    const apiUrl = String(status?.API_URL)
    let admin: SupabaseClient
    let anon: SupabaseClient
    let member: SupabaseClient
    let other: SupabaseClient
    let memberId = ''
    let otherId = ''

    async function signedInClient(label: string): Promise<{ client: SupabaseClient; id: string }> {
        const client = createClient(apiUrl, String(status?.PUBLISHABLE_KEY), { auth: { persistSession: false } })
        const email = `chat-${label}-${randomUUID()}@example.test`
        const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })
        if (error) throw error
        const signedIn = await client.auth.signInWithPassword({ email, password: PASSWORD })
        if (signedIn.error) throw signedIn.error
        return { client, id: data.user.id }
    }

    beforeAll(async () => {
        admin = createClient(apiUrl, String(status?.SECRET_KEY), { auth: { persistSession: false } })
        anon = createClient(apiUrl, String(status?.PUBLISHABLE_KEY), { auth: { persistSession: false } })
        const a = await signedInClient('member')
        const b = await signedInClient('other')
        member = a.client
        memberId = a.id
        other = b.client
        otherId = b.id
    })

    afterAll(async () => {
        if (memberId) await admin.auth.admin.deleteUser(memberId)
        if (otherId) await admin.auth.admin.deleteUser(otherId)
    })

    it('本人は本文だけで発言を足せ、役割・状態・相手は既定値で決まる', async () => {
        const { data, error } = await member.from('chat_messages').insert({ body: '今なにやる?' }).select('*').single()
        expect(error).toBeNull()
        expect(data).toMatchObject({ user_id: memberId, role: 'user', status: 'queued', reply_to: null, body: '今なにやる?' })
    })

    it('本人は、返事の行・取り済みの発言・他人あての行を作れない', async () => {
        const asAssistant = await member.from('chat_messages').insert({ body: '偽の返事', role: 'assistant' })
        const asDone = await member.from('chat_messages').insert({ body: 'x', status: 'done' })
        const asOther = await member.from('chat_messages').insert({ body: 'x', user_id: otherId })
        for (const result of [asAssistant, asDone, asOther]) {
            expect(result.error?.code).toBe('42501') // permission denied(列ごとの権限)
        }
        const { data } = await admin.from('chat_messages').select('id').eq('user_id', otherId)
        expect(data).toEqual([])
    })

    it('本人は、足した行を書き換えられず、消せない', async () => {
        const { data: row } = await member.from('chat_messages').insert({ body: '書き換えの的' }).select('id').single()
        const update = await member.from('chat_messages').update({ body: '変えた' }).eq('id', row!.id)
        const remove = await member.from('chat_messages').delete().eq('id', row!.id)
        expect(update.error?.code).toBe('42501')
        expect(remove.error?.code).toBe('42501')
        const { data: after } = await admin.from('chat_messages').select('body').eq('id', row!.id).single()
        expect(after?.body).toBe('書き換えの的')
    })

    it('未ログインは読めも書けもせず、ほかの人の行は見えない', async () => {
        await member.from('chat_messages').insert({ body: '見えてはいけない' })
        const anonRead = await anon.from('chat_messages').select('id')
        const anonWrite = await anon.from('chat_messages').insert({ body: 'x' })
        expect(anonRead.error?.code).toBe('42501')
        expect(anonWrite.error?.code).toBe('42501')
        const otherRead = await other.from('chat_messages').select('id')
        expect(otherRead.error).toBeNull()
        expect(otherRead.data).toEqual([])
    })

    it('service_role(ブリッジ)は返事の行を作って書き進め、発言を「取った」にできる', async () => {
        const { data: ask } = await member.from('chat_messages').insert({ body: '次は?' }).select('*').single()
        const reply = await admin
            .from('chat_messages')
            .insert({ user_id: memberId, role: 'assistant', status: 'working', body: '', reply_to: ask!.id })
            .select('*')
            .single()
        expect(reply.error).toBeNull()

        // 待ちのままの行だけを取る(同じ行を2度取らない)。
        const claim = () => admin.from('chat_messages').update({ status: 'done' }).eq('id', ask!.id).eq('status', 'queued').select('id')
        expect((await claim()).data).toHaveLength(1)
        expect((await claim()).data).toHaveLength(0)

        const finish = await admin.from('chat_messages').update({ body: '今やること: ES', status: 'done' }).eq('id', reply.data!.id).select('updated_at').single()
        expect(finish.error).toBeNull()
        // 書き進めると updated_at が進む(画面は「変わった行だけ」を updated_at で問い合わせる)。
        expect(Date.parse(finish.data!.updated_at)).toBeGreaterThanOrEqual(Date.parse(reply.data!.updated_at))

        const seen = await member.from('chat_messages').select('role, body, status').eq('id', reply.data!.id).single()
        expect(seen.data).toEqual({ role: 'assistant', body: '今やること: ES', status: 'done' })
    })

    it('service_role(ブリッジ)は、発言への返事ではない1通を始められる(夜の1通)', async () => {
        const nudge = await admin
            .from('chat_messages')
            .insert({ user_id: memberId, role: 'assistant', status: 'done', body: '明日の最初: ES' })
            .select('id, reply_to')
            .single()
        expect(nudge.error).toBeNull()
        expect(nudge.data!.reply_to).toBeNull()
        const seen = await member.from('chat_messages').select('body').eq('role', 'assistant').is('reply_to', null)
        expect(seen.data).toEqual([{ body: '明日の最初: ES' }])
    })

    it('行の形の崩れは、service_role からでも CHECK が弾く', async () => {
        const base = { user_id: memberId }
        const { data: ask } = await member.from('chat_messages').insert({ body: '的' }).select('id').single()
        const cases = [
            { ...base, role: 'user', body: '   ' }, // 空の発言
            { ...base, role: 'user', body: 'x', status: 'working' }, // 発言に、返事の状態
            { ...base, role: 'assistant', body: 'x', status: 'queued', reply_to: ask!.id }, // 返事に、発言の状態
            { ...base, role: 'user', body: 'x', reply_to: ask!.id }, // 発言が、ほかの発言を指す
            { ...base, role: 'system', body: 'x' }, // 知らない役割
        ]
        for (const row of cases) {
            const { error } = await admin.from('chat_messages').insert(row)
            expect(error?.code).toBe('23514') // check_violation
        }
    })
})
