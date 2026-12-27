/**
 * inbox と日次メモの「読み込んだ版と DB の版が同じときだけ書く」(inboxTextStore / scheduleDayNoteTextStore)の
 * テスト。ローカル Supabase に対して走る(npm run test:db)。
 *
 * 守るもの(壊れると、開いたままの古い画面が、ほかの端末や AI の書いた内容を黙って消す):
 * - 本文の変わる書き込みのたびに updated_at が変わり、古い版での書き込みは 0 行になって DB の内容が残る。
 * - 行が無いときだけ作り、既にある行は作り直さない。
 *
 * テスト用のユーザーを作り、終わったら消す。
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inboxTextStore } from '@/src/lib/supabase/queries/inboxes'
import { scheduleDayNoteTextStore } from '@/src/lib/supabase/queries/schedule-day-notes'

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

describe.skipIf(!status)('版を条件にした保存', () => {
    let admin: SupabaseClient
    let member: SupabaseClient
    let memberId = ''

    beforeAll(async () => {
        const options = { auth: { persistSession: false } }
        admin = createClient(String(status?.API_URL), String(status?.SECRET_KEY), options)
        member = createClient(String(status?.API_URL), String(status?.PUBLISHABLE_KEY), options)
        const email = `text-store-${randomUUID()}@example.test`
        const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })
        if (error) throw error
        memberId = data.user.id
        const signedIn = await member.auth.signInWithPassword({ email, password: PASSWORD })
        if (signedIn.error) throw signedIn.error
    })

    afterAll(async () => {
        if (!memberId) return
        await admin.from('inboxes').delete().eq('user_id', memberId)
        await admin.auth.admin.deleteUser(memberId)
    })

    const cases = [
        {
            name: 'inbox',
            store: () => inboxTextStore(member),
            writeFromElsewhere: (text: string) => admin.from('inboxes').update({ content: text }).eq('user_id', memberId),
        },
        {
            name: '日次メモ',
            store: () => scheduleDayNoteTextStore(member, '2026-12-28'),
            writeFromElsewhere: (text: string) =>
                admin.from('schedule_day_notes').update({ body: text }).eq('user_id', memberId).eq('day_key', '2026-12-28'),
        },
    ]

    it.each(cases)('$name: 版が同じ間だけ書け、ほかから変わった後の書き込みは何も変えない', async ({ store: open, writeFromElsewhere }) => {
        const store = open()
        expect(await store.read()).toEqual({ text: '', version: null })

        const first = await store.write('1', null)
        expect(first).not.toBeNull()
        expect(await store.write('作り直し', null)).toBeNull()

        const second = await store.write('2', first)
        expect(second).not.toBeNull()
        expect(second).not.toBe(first)
        expect(await store.read()).toEqual({ text: '2', version: second })

        expect((await writeFromElsewhere('AI が書いた')).error).toBeNull()
        expect(await store.write('古い画面', second)).toBeNull()
        const latest = await store.read()
        expect(latest.text).toBe('AI が書いた')
        expect(await store.write('選んで上書き', latest.version)).not.toBeNull()
    })

    it('日次メモは、ほかの日の行に触らない', async () => {
        const day1 = scheduleDayNoteTextStore(member, '2027-01-01')
        const day2 = scheduleDayNoteTextStore(member, '2027-01-02')
        const version = await day1.write('元日', null)
        await day2.write('2日', null)
        await day1.write('元日2', version)
        expect((await day2.read()).text).toBe('2日')
    })
})
