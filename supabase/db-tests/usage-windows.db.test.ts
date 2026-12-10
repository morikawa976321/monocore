/**
 * usage_windows(AI の利用枠の最新値)の権限と書き方のテスト。ローカル Supabase に対して走る(npm run test:db)。
 *
 * 守るもの(どれも壊れると、画面に出る値かキーの安全が変わる):
 * - 未ログイン(anon)は読めない。ログインした本人は読めるが書けない。書けるのは service_role だけ(収集スクリプト)。
 * - 収集スクリプトの upsert(on_conflict=service,window_key)は、同じ窓を1行に畳んで値を更新する。
 * - 取れなかった回の記録(attempted_at と last_error だけの更新)は、値と observed_at を動かさない。
 * - 一度も成功していないサービスの「値が無い」印の行(window_key=no_data)は、理由を持つときだけ置け、
 *   値と観測時刻は一組(片方だけ NULL は置けない)。
 * - 未知のサービス・負の使用率は CHECK で弾く。
 *
 * 既存の行と衝突しないよう、窓の名前は test_ で始め、終わったらそれだけ消す。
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

describe.skipIf(!status)('usage_windows', () => {
    const apiUrl = String(status?.API_URL)
    let admin: SupabaseClient
    let anon: SupabaseClient
    let member: SupabaseClient
    let userId = ''

    const row = (overrides: Record<string, unknown> = {}) => ({
        service: 'claude',
        window_key: 'test_week',
        used_percent: 40,
        resets_at: '2026-12-10T09:00:00Z',
        observed_at: '2026-12-10T07:00:00Z',
        attempted_at: '2026-12-10T07:00:00Z',
        last_error: null,
        detail: {},
        ...overrides,
    })

    async function cleanup() {
        await admin.from('usage_windows').delete().like('window_key', 'test_%')
    }

    beforeAll(async () => {
        admin = createClient(apiUrl, String(status?.SECRET_KEY), { auth: { persistSession: false } })
        anon = createClient(apiUrl, String(status?.PUBLISHABLE_KEY), { auth: { persistSession: false } })
        member = createClient(apiUrl, String(status?.PUBLISHABLE_KEY), { auth: { persistSession: false } })
        const email = `usage-windows-${randomUUID()}@example.test`
        const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })
        if (error) throw error
        userId = data.user.id
        const signedIn = await member.auth.signInWithPassword({ email, password: PASSWORD })
        if (signedIn.error) throw signedIn.error
        await cleanup()
    })

    afterAll(async () => {
        await cleanup()
        if (userId) await admin.auth.admin.deleteUser(userId)
    })

    it('service_role は書け、ログインした本人は読めるが書けない', async () => {
        const { error: insertError } = await admin.from('usage_windows').insert(row())
        expect(insertError).toBeNull()

        const read = await member.from('usage_windows').select('used_percent').eq('window_key', 'test_week')
        expect(read.error).toBeNull()
        expect(read.data).toEqual([{ used_percent: 40 }])

        // 書けない: 権限エラー(RLS で 0 行になるのではなく、GRANT が無いので 42501)。
        expect((await member.from('usage_windows').insert(row({ window_key: 'test_member' }))).error?.code).toBe('42501')
        expect((await member.from('usage_windows').update({ used_percent: 1 }).eq('window_key', 'test_week')).error?.code).toBe('42501')
        expect((await member.from('usage_windows').delete().eq('window_key', 'test_week')).error?.code).toBe('42501')

        const after = await admin.from('usage_windows').select('used_percent').eq('window_key', 'test_week')
        expect(after.data).toEqual([{ used_percent: 40 }])
    })

    it('未ログイン(anon)は読めない', async () => {
        const { error } = await anon.from('usage_windows').select('used_percent')
        expect(error?.code).toBe('42501')
    })

    it('収集スクリプトの upsert は同じ窓を1行に畳んで値を更新する', async () => {
        await cleanup()
        const options = { onConflict: 'service,window_key' }
        expect((await admin.from('usage_windows').upsert([row(), row({ window_key: 'test_other', used_percent: 5 })], options)).error).toBeNull()
        expect((await admin.from('usage_windows').upsert([row({ used_percent: 55, observed_at: '2026-12-10T08:00:00Z' })], options)).error).toBeNull()

        const { data } = await admin.from('usage_windows').select('window_key, used_percent, observed_at').like('window_key', 'test_%').order('window_key')
        expect(data).toEqual([
            { window_key: 'test_other', used_percent: 5, observed_at: '2026-12-10T07:00:00+00:00' },
            { window_key: 'test_week', used_percent: 55, observed_at: '2026-12-10T08:00:00+00:00' },
        ])
    })

    it('取れなかった回の記録は、値と observed_at を動かさない', async () => {
        await cleanup()
        await admin.from('usage_windows').insert(row())
        const { error } = await admin
            .from('usage_windows')
            .update({ attempted_at: '2026-12-10T09:00:00Z', last_error: 'auth_expired' })
            .eq('window_key', 'test_week')
        expect(error).toBeNull()
        const { data } = await admin.from('usage_windows').select('used_percent, observed_at, attempted_at, last_error').eq('window_key', 'test_week')
        expect(data).toEqual([
            { used_percent: 40, observed_at: '2026-12-10T07:00:00+00:00', attempted_at: '2026-12-10T09:00:00+00:00', last_error: 'auth_expired' },
        ])
    })

    it('値の無い印の行は理由があるときだけ置け、値と観測時刻は一組でなければ置けない', async () => {
        await cleanup()
        const marker = (overrides: Record<string, unknown>) =>
            row({ window_key: 'test_no_data', used_percent: null, observed_at: null, last_error: 'auth_missing', ...overrides })
        const code = async (overrides: Record<string, unknown>) => (await admin.from('usage_windows').insert(marker(overrides))).error?.code

        expect(await code({ last_error: null })).toBe('23514') // 理由の無い「不明」
        expect(await code({ observed_at: '2026-12-10T07:00:00Z' })).toBe('23514') // 値が無いのに観測時刻がある
        expect(await code({ used_percent: 10 })).toBe('23514') // 値があるのに観測時刻が無い
        expect(await code({})).toBeUndefined()

        // 初めて成功したら、収集スクリプトが印の行だけを消す(値のある行は残る)。
        await admin.from('usage_windows').insert(row({ window_key: 'test_real' }))
        const removed = await admin.from('usage_windows').delete().eq('service', 'claude').is('used_percent', null).like('window_key', 'test_%')
        expect(removed.error).toBeNull()
        const { data } = await admin.from('usage_windows').select('window_key').like('window_key', 'test_%')
        expect(data).toEqual([{ window_key: 'test_real' }])
    })

    it('未知のサービス・負の使用率・空の窓名・空のエラーコードは CHECK で弾く', async () => {
        const rejected = async (overrides: Record<string, unknown>) =>
            (await admin.from('usage_windows').insert(row({ window_key: 'test_bad', ...overrides }))).error?.code
        expect(await rejected({ service: 'gemini' })).toBe('23514')
        expect(await rejected({ used_percent: -0.1 })).toBe('23514')
        expect(await rejected({ window_key: '  ' })).toBe('23514')
        expect(await rejected({ last_error: ' ' })).toBe('23514')
        // 100 を超える値は通す(cursor の総合は、サービス側の定義次第で超えうる)。
        expect(await rejected({ used_percent: 130 })).toBeUndefined()
    })
})
