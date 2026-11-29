/**
 * AI 用の予定の書き込み RPC(replace_schedules_for_day_as)の性質テスト。ローカル Supabase に対して走る(npm run test:db)。
 *
 * 2026-10-23 にこの RPC は sol のレビューで4回続けて直した(日の範囲を日付から導く → タイムゾーンを固定 → 夏時間で
 * 24時間でない日 → 境目の0時が無い・2回ある日)。どれも「RPC が消す範囲が、日本時間の日の区切りと一致するか」の
 * 境界の誤りで、例を1つずつ足すテストでは次の境界を見落とす。ここでは日付と予定の時刻を振り、どの日でも次が成り立つ
 * ことを確かめる:
 *
 * - 日本時間で、その日の始まりと終わりの0時がちょうど1回ずつある日: 書き込みは成功し、その日(日本時間)に始まる
 *   予定だけが渡したもの(活動が空でないもの)に入れ替わる。前後の日の予定は残る。日の外の時刻を渡したら失敗し、
 *   何も変わらない。
 * - そうでない日(1948〜1951 年の夏時間の切り替わり): 失敗し、何も変わらない。
 *
 * 「日本時間の0時」の正解は、RPC とは別の実装(Node の Intl。タイムゾーンのデータは ICU)で求める。
 */

import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

// ---------------------------------------------------------------------------
// ローカル Supabase(鍵は実行時に supabase status から読む。リポジトリには書かない)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 日本時間の日の区切りの正解(RPC と独立した実装)
// ---------------------------------------------------------------------------

const dayKey = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

const tokyo = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
function tokyoWallClock(ms: number) {
    const p = Object.fromEntries(tokyo.formatToParts(new Date(ms)).map((part) => [part.type, part.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`
}

/** 日本時間でその日が 00:00:00 になる瞬間(UTC の ms)。0個なら夏時間で飛ばされ、2個なら繰り返された。 */
function tokyoMidnights(day: number) {
    // 日本時間のずれは +9 時間、夏時間のあいだは +10 時間。
    return [9, 10].map((hours) => day * DAY_MS - hours * HOUR_MS).filter((ms) => tokyoWallClock(ms) === `${dayKey(day)} 00:00:00`)
}

/** その日の [始まり, 終わり)。境目の0時がちょうど1回ずつでなければ null。 */
function tokyoDayRange(day: number) {
    const start = tokyoMidnights(day)
    const end = tokyoMidnights(day + 1)
    return start.length === 1 && end.length === 1 ? { start: start[0], end: end[0] } : null
}

const FIRST_DAY = Date.UTC(1940, 0, 1) / DAY_MS
const LAST_DAY = Date.UTC(2100, 11, 31) / DAY_MS
// 境目があいまいな日(とその前後)。ランダムな日だけではめったに当たらないので、別に混ぜる。
const ambiguousDays: number[] = []
for (let day = FIRST_DAY; day <= Date.UTC(1960, 0, 1) / DAY_MS; day += 1) {
    if (!tokyoDayRange(day)) ambiguousDays.push(day)
}
const nearAmbiguousDays = [...new Set(ambiguousDays.flatMap((day) => [day - 1, day, day + 1]))]

// ---------------------------------------------------------------------------
// テスト
// ---------------------------------------------------------------------------

type Row = { activity: string; start: number }
const byStart = (a: Row, b: Row) => a.start - b.start || a.activity.localeCompare(b.activity)

describe.skipIf(!status)('replace_schedules_for_day_as', () => {
    let db: SupabaseClient
    let userId: string

    beforeAll(async () => {
        const apiUrl = String(status?.API_URL)
        // 本番に向けて書かないための止め。status はローカルのスタックしか返さないが、念のため。
        expect(['127.0.0.1', 'localhost']).toContain(new URL(apiUrl).hostname)
        const pending = (supabaseJson('migration list')?.migrations as { local: string; remote: string }[] | undefined)
            ?.filter((m) => m.local && !m.remote)
            .map((m) => m.local)
        expect(pending, 'ローカル DB に未適用の migration がある(npx supabase migration up)').toEqual([])

        db = createClient(apiUrl, String(status?.SECRET_KEY), { auth: { persistSession: false } })
        const { data, error } = await db.auth.admin.createUser({ email: `rpc-property-${randomUUID()}@example.test`, email_confirm: true })
        if (error) throw error
        userId = data.user.id
    })

    afterAll(async () => {
        if (!userId) return
        await db.from('schedules').delete().eq('user_id', userId)
        await db.auth.admin.deleteUser(userId)
    })

    async function readRows(): Promise<Row[]> {
        const { data, error } = await db.from('schedules').select('activity, start_at').eq('user_id', userId)
        if (error) throw error
        return data.map((row) => ({ activity: row.activity, start: Date.parse(row.start_at) })).sort(byStart)
    }

    async function writeExisting(rows: Row[]) {
        const { error: deleteError } = await db.from('schedules').delete().eq('user_id', userId)
        if (deleteError) throw deleteError
        if (rows.length === 0) return
        const { error } = await db.from('schedules').insert(
            rows.map((row) => ({ user_id: userId, activity: row.activity, start_at: new Date(row.start).toISOString() }))
        )
        if (error) throw error
    }

    it('正解の日の区切りを求める実装が、1948〜1951 年の夏時間の切り替わりを見つける', () => {
        // 0件だと、あいまいな日を混ぜる仕組みが黙って働かなくなる(4年 × 春秋 × 前後の日 = 16日)。
        expect(ambiguousDays.length).toBeGreaterThanOrEqual(16)
    })

    it('どの日でも、日本時間のその日に始まる予定だけを入れ替える', async () => {
        const nearBoundary = fc.record({
            anchor: fc.constantFrom('start', 'end', 'free'),
            nudge: fc.constantFrom(-1000, -1, 0, 1, 1000),
            free: fc.integer({ min: -6 * HOUR_MS, max: 30 * HOUR_MS }),
        })
        const day = fc.oneof(
            { weight: 3, arbitrary: fc.integer({ min: FIRST_DAY, max: LAST_DAY }) },
            { weight: 1, arbitrary: fc.constantFrom(...nearAmbiguousDays) }
        )
        const item = fc.record({ at: nearBoundary, activity: fc.constantFrom('a', 'b', ' c', '') })

        await fc.assert(
            fc.asyncProperty(day, fc.array(nearBoundary, { maxLength: 6 }), fc.array(item, { maxLength: 4 }), async (d, existingSpecs, itemSpecs) => {
                const range = tokyoDayRange(d)
                // あいまいな日でも時刻を作れるよう、正解が無いときは +9 時間で近い位置に置く。
                const start = range?.start ?? d * DAY_MS - 9 * HOUR_MS
                const end = range?.end ?? start + DAY_MS
                const at = (spec: { anchor: string; nudge: number; free: number }) =>
                    spec.anchor === 'start' ? start + spec.nudge : spec.anchor === 'end' ? end + spec.nudge : start + spec.free

                const existing = existingSpecs.map((spec, i) => ({ activity: `old-${i}`, start: at(spec) }))
                const items = itemSpecs.map((spec) => ({ activity: spec.activity, start: at(spec.at) }))
                await writeExisting(existing)
                const before = await readRows()

                const { error } = await db.rpc('replace_schedules_for_day_as', {
                    p_user_id: userId,
                    p_day_key: dayKey(d),
                    p_items: items.map((row) => ({ activity: row.activity, start_at: new Date(row.start).toISOString(), end_at: null })),
                })
                const after = await readRows()

                const written = items.filter((row) => row.activity !== '')
                if (!range) {
                    expect(error?.message).toMatch(/ambiguous/)
                    expect(after).toEqual(before)
                } else if (written.some((row) => row.start < range.start || row.start >= range.end)) {
                    expect(error?.message).toMatch(/outside the requested day/)
                    expect(after).toEqual(before)
                } else {
                    expect(error).toBeNull()
                    const kept = before.filter((row) => row.start < range.start || row.start >= range.end)
                    expect(after).toEqual([...kept, ...written].sort(byStart))
                }
            }),
            { numRuns: 150 }
        )
    })

    it('期待する版が古ければ書かず、-1 - 今の版を返す', async () => {
        const d = Date.UTC(2026, 10, 30) / DAY_MS
        const range = tokyoDayRange(d)!
        await writeExisting([{ activity: 'old', start: range.start + HOUR_MS }])
        const write = (expected: number | null) =>
            db.rpc('replace_schedules_for_day_as', {
                p_user_id: userId, p_day_key: dayKey(d), p_expected_revision: expected,
                p_items: [{ activity: 'new', start_at: new Date(range.start + 2 * HOUR_MS).toISOString(), end_at: null }],
            })

        const first = await write(null)
        expect(first.error).toBeNull()
        const current = first.data as number

        await writeExisting([{ activity: 'other', start: range.start + HOUR_MS }])
        const stale = await write(current - 1)
        expect(stale.data).toBe(-1 - current)
        expect((await readRows()).map((row) => row.activity)).toEqual(['other'])
        const fresh = await write(current)
        expect(fresh.data).toBe(current + 1)
    })
})
