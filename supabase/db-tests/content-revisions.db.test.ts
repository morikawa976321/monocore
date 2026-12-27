/**
 * content_revisions(予定・日次メモ・inbox の過去の内容。画面の「1つ戻す」が読む)のテスト。
 * ローカル Supabase に対して走る(npm run test:db)。
 *
 * 守るもの(壊れると、消えた内容を取り戻せない・他人の内容が見える):
 * - ひと続きに打った分は1件にまとめ、手を止めた後・10文字以上が消える保存・画面以外の書き込み・削除の直前は必ず残す。
 * - 件数の上限を超えたら古いものから消す。他の対象は消さない。
 * - 予定は、画面が同じ行から組み立てる文字列(scheduleRowsToDayContent)と同じものを残す。違うと、戻したときに
 *   別の内容になる。
 * - 本人だけが読め、誰も直接は書けない。認証を確かめない内部の関数は API から呼べない。
 * - ユーザーを消せる(消すときの連鎖削除で、居ないユーザーの履歴を書こうとして失敗しない)。
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { dayContentToScheduleItems, scheduleRowsToDayContent } from '@/src/lib/schedules/text-format'
import { getSchedules } from '@/src/lib/supabase/queries/schedules'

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
const DAY = '2026-12-28'
const DAY_START = '2026-12-27T15:00:00Z'
const DAY_END = '2026-12-28T15:00:00Z'
const TZ = 'Asia/Tokyo'

describe.skipIf(!status)('content_revisions', () => {
    const apiUrl = String(status?.API_URL)
    const connect = (key: unknown) => createClient(apiUrl, String(key), { auth: { persistSession: false } })
    let admin: SupabaseClient
    let member: SupabaseClient
    let userId = ''

    async function createMember(): Promise<{ client: SupabaseClient; id: string }> {
        const email = `content-revisions-${randomUUID()}@example.test`
        const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })
        if (error) throw error
        const client = connect(status?.PUBLISHABLE_KEY)
        const signedIn = await client.auth.signInWithPassword({ email, password: PASSWORD })
        if (signedIn.error) throw signedIn.error
        return { client, id: data.user.id }
    }

    /** schedules と inboxes は auth.users を消しても連鎖して消えない(外部キーで止まる)ので、先に消す。 */
    async function removeMember(id: string) {
        await admin.from('schedules').delete().eq('user_id', id)
        await admin.from('inboxes').delete().eq('user_id', id)
        const { error } = await admin.auth.admin.deleteUser(id)
        expect(error).toBeNull()
    }

    const minuteAgo = () => new Date(Date.now() - 60_000).toISOString()

    /** 残っている内容。古い順。 */
    async function revisions(target: string): Promise<string[]> {
        const { data, error } = await member.from('content_revisions').select('content').eq('target', target).order('id')
        expect(error).toBeNull()
        return (data ?? []).map((row) => row.content as string)
    }

    async function setNote(client: SupabaseClient, body: string) {
        const { error } = await client.from('schedule_day_notes').update({ body }).eq('user_id', userId).eq('day_key', DAY)
        expect(error).toBeNull()
    }

    beforeAll(async () => {
        expect(['127.0.0.1', 'localhost']).toContain(new URL(apiUrl).hostname)
        admin = connect(status?.SECRET_KEY)
    })

    // 履歴は API から消せないので、テストごとにユーザーを作り直す。
    beforeEach(async () => {
        if (userId) await removeMember(userId)
        const created = await createMember()
        member = created.client
        userId = created.id
    })

    afterAll(async () => {
        if (userId) await removeMember(userId)
    })

    it('日次メモ: ひと続きの入力は1件にまとめ、手を止めた後と大きく消える直前を残す', async () => {
        const { error } = await admin
            .from('schedule_day_notes')
            .insert({ user_id: userId, day_key: DAY, body: '牛乳を買う', updated_at: minuteAgo() })
        expect(error).toBeNull()

        await setNote(member, '牛乳を買う') // 変わらない保存(開いて閉じただけ)は、時刻を進めない
        await setNote(member, '牛乳を買う。') // 1分ぶりの編集 → 直前を残す
        await setNote(member, '牛乳を買う。切符を受け取る') // 続けて打っている → 残さない
        await setNote(member, '牛乳を買う。切符を受け取る') // 変わっていない → 残さない
        expect(await revisions(`note:${DAY}`)).toEqual(['牛乳を買う'])

        await setNote(member, '') // 全部消した → 直前を残す
        await setNote(member, '別') // 空は残さない
        expect(await revisions(`note:${DAY}`)).toEqual(['牛乳を買う', '牛乳を買う。切符を受け取る'])
    })

    it('inbox: 画面以外(service_role)の書き込みと削除は、続けてでも直前を必ず残す', async () => {
        await member.from('inboxes').upsert({ content: 'a' }, { onConflict: 'user_id' })
        await member.from('inboxes').upsert({ content: 'ab' }, { onConflict: 'user_id' })
        expect(await revisions('inbox')).toEqual([])

        await admin.from('inboxes').update({ content: 'abc' }).eq('user_id', userId)
        const { error } = await admin.from('inboxes').delete().eq('user_id', userId)
        expect(error).toBeNull()
        expect(await revisions('inbox')).toEqual(['ab', 'abc'])
    })

    it('1日につき新しい50件だけ残し、他の対象は消さない', async () => {
        await member.from('inboxes').upsert({ content: '前' }, { onConflict: 'user_id' })
        await admin.from('inboxes').update({ content: '後' }).eq('user_id', userId)
        await admin.from('schedule_day_notes').insert({ user_id: userId, day_key: DAY, body: 'v0' })
        for (let i = 1; i <= 53; i += 1) await setNote(admin, `v${i}`)

        const kept = await revisions(`note:${DAY}`)
        expect(kept).toHaveLength(50)
        expect([kept[0], kept[49]]).toEqual(['v3', 'v52'])
        expect(await revisions('inbox')).toEqual(['前'])
    })

    it('予定: 画面と同じ文字列を残し、競合して書かなかったときは残さない', async () => {
        // 開始が同じ2行の順も、保存のたびに入れ替わらない。
        const content = '0700 起床\n0700-0730 朝食\n1000-1130 打ち合わせ\n資料を持つ\n2300-2359 消灯'
        const save = (revision: number, text: string) =>
            member.rpc('replace_schedules_for_day', {
                p_day_key: DAY,
                p_day_start_utc: DAY_START,
                p_day_end_utc: DAY_END,
                p_expected_revision: revision,
                p_items: dayContentToScheduleItems(DAY, text, TZ),
            })
        expect((await save(0, content)).data).toBe(1)

        const { data: rows } = await getSchedules(member, DAY_START, DAY_END)
        expect(scheduleRowsToDayContent(rows ?? [], DAY, TZ)).toBe(content)

        expect((await save(0, '')).data).toBe(-2) // 競合
        expect(await revisions(`schedule:${DAY}`)).toEqual([])

        expect((await save(1, `${content}灯`)).data).toBe(2) // 続けて打っている
        expect(await revisions(`schedule:${DAY}`)).toEqual([])

        expect((await save(2, '0700 起床')).data).toBe(3) // 大きく消える
        expect(await revisions(`schedule:${DAY}`)).toEqual([`${content}灯`])

        const { data, error } = await admin.rpc('replace_schedules_for_day_as', {
            p_user_id: userId,
            p_day_key: DAY,
            p_items: dayContentToScheduleItems(DAY, '0700 起床\n0700-0730 朝食', TZ),
            p_expected_revision: 3,
        })
        expect(error).toBeNull()
        expect(data).toBe(4)
        expect(await revisions(`schedule:${DAY}`)).toEqual([`${content}灯`, '0700 起床'])

        // 空行を足しただけの保存は変わった時刻を進めないので、続く編集で前からあった予定が残る。
        const aged = await admin
            .from('schedule_day_revisions')
            .update({ content_changed_at: minuteAgo() })
            .eq('user_id', userId)
            .eq('day_key', DAY)
        expect(aged.error).toBeNull()
        const breakfast = '0700 起床\n0700-0730 朝食'
        for (let revision = 4; revision < 10; revision += 1) {
            expect((await save(revision, `${breakfast}\n`)).data).toBe(revision + 1)
        }
        expect((await save(10, `${breakfast}と`)).data).toBe(11)
        expect((await save(11, `${breakfast}と薬`)).data).toBe(12) // 続けて打っている
        expect(await revisions(`schedule:${DAY}`)).toEqual([`${content}灯`, '0700 起床', breakfast])
    })

    it('他人の履歴は見えず、直接は書けず、内部の関数は呼べない', async () => {
        await member.from('inboxes').upsert({ content: '秘密' }, { onConflict: 'user_id' })
        await admin.from('inboxes').update({ content: '' }).eq('user_id', userId)
        expect(await revisions('inbox')).toEqual(['秘密'])

        const other = await createMember()
        try {
            const seen = await other.client.from('content_revisions').select('id')
            expect(seen.error).toBeNull()
            expect(seen.data).toEqual([])
        } finally {
            await removeMember(other.id)
        }

        const row = { user_id: userId, target: 'inbox', content: 'x', saved_at: minuteAgo() }
        expect((await member.from('content_revisions').insert(row)).error?.code).toBe('42501')
        expect((await member.from('content_revisions').delete().eq('user_id', userId)).error?.code).toBe('42501')

        const record = { p_user_id: userId, p_target: 'inbox', p_old: 'x', p_new: null, p_old_saved_at: minuteAgo() }
        const read = { p_user_id: userId, p_start: DAY_START, p_end: DAY_END }
        for (const client of [member, connect(status?.PUBLISHABLE_KEY)]) {
            expect((await client.rpc('record_content_revision', record)).error?.code).toBe('42501')
            expect((await client.rpc('schedule_day_text', read)).error?.code).toBe('42501')
        }
    })

    it('メモと履歴のあるユーザーを消せる', async () => {
        await admin.from('schedule_day_notes').insert({ user_id: userId, day_key: DAY, body: '残す' })
        await setNote(admin, '残した')
        const { error } = await admin.auth.admin.deleteUser(userId)
        expect(error).toBeNull()
        userId = ''
        const left = await admin.from('content_revisions').select('id').eq('content', '残す')
        expect(left.data).toEqual([])
    })
})
