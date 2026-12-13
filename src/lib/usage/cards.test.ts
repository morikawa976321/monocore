import { describe, expect, it } from 'vitest'
import type { UsageWindowListRow } from '@/src/lib/supabase/queries/usage-windows'
import { barPercent, buildUsageCards, elapsedPercent, formatAgo, formatResetsIn, shownPercent, splitByReset, windowLengthMs } from './cards'

const NOW = Date.parse('2026-12-10T09:00:00Z')
const min = (n: number) => n * 60_000

function row(service: string, window_key: string, overrides: Partial<UsageWindowListRow> = {}): UsageWindowListRow {
    return { service, window_key, used_percent: 10, resets_at: null, observed_at: '2026-12-10T08:50:00Z', detail: {}, ...overrides }
}

describe('formatAgo', () => {
    it('分・時間・日の境目で切り替わる', () => {
        const ago = (ms: number) => formatAgo(new Date(NOW - ms).toISOString(), NOW)
        expect(ago(59_000)).toBe('今')
        expect(ago(min(1))).toBe('1m前')
        expect(ago(min(59) + 59_000)).toBe('59m前')
        expect(ago(min(60))).toBe('1h前')
        expect(ago(min(23 * 60 + 59))).toBe('23h前')
        expect(ago(min(24 * 60))).toBe('1d前')
    })

    it('手元の時計が遅れて観測時刻が未来になっても、負の分数にならない', () => {
        expect(formatAgo(new Date(NOW + min(5)).toISOString(), NOW)).toBe('今')
    })
})

describe('formatResetsIn', () => {
    it('m・h+m・d+h の形で切り捨て、過ぎていたら reset', () => {
        const inMs = (ms: number) => formatResetsIn(new Date(NOW + ms).toISOString(), NOW)
        expect(inMs(-1)).toBe('reset')
        expect(inMs(0)).toBe('reset')
        expect(inMs(30_000)).toBe('1m')
        expect(inMs(min(59) + 59_000)).toBe('59m')
        expect(inMs(min(60))).toBe('1h0m')
        expect(inMs(min(138))).toBe('2h18m')
        expect(inMs(min(24 * 60 - 1))).toBe('23h59m')
        expect(inMs(min(24 * 60))).toBe('1d0h')
        expect(inMs(min(24 * 60 * 4 + 17 * 60 + 59))).toBe('4d17h')
    })
})

describe('shownPercent', () => {
    it('切り捨て。100 は使い切ったときだけ', () => {
        expect([0, 0.9, 42.5, 99.51, 99.999, 100, 130.4].map(shownPercent)).toEqual([0, 0, 42, 99, 99, 100, 130])
    })

    it('浮動小数の誤差で1少なくならない', () => {
        expect(shownPercent((1 - 0.93) * 100)).toBe(7)
    })
})

describe('barPercent', () => {
    it('範囲外は端に収める', () => {
        expect([barPercent(-1), barPercent(0), barPercent(42.5), barPercent(130)]).toEqual([0, 0, 42.5, 100])
    })
})

describe('buildUsageCards', () => {
    it('サービスは固定の順で、行が無くても3枚出る。窓は定義の順', () => {
        const cards = buildUsageCards([row('claude', 'week_fable'), row('claude', 'session_5h')])
        expect(cards.map((c) => c.service)).toEqual(['claude', 'agy', 'cursor'])
        expect(cards[0].sections[0].windows.map((w) => w.key)).toEqual(['session_5h', 'week_fable'])
        expect(cards[1]).toMatchObject({ observedAt: null, sections: [] })
    })

    it('一度も成功していないサービスの印の行(値が NULL)は窓として出さない', () => {
        const marker = row('cursor', 'no_data', { used_percent: null, observed_at: null })
        expect(buildUsageCards([marker])[2]).toMatchObject({ observedAt: null, sections: [] })
    })

    it('最後に成功した収集より古い行(今は報告されない窓の残り)は出さず、時刻は最後の収集のもの', () => {
        const cards = buildUsageCards([
            row('agy', 'gemini_5h', { observed_at: '2026-12-10T08:50:00Z' }),
            row('agy', '3p_week', { observed_at: '2026-12-07T08:50:00Z', used_percent: 99 }),
        ])
        const agy = cards[1]
        expect(agy.observedAt).toBe('2026-12-10T08:50:00.000Z')
        expect(agy.sections.map((s) => s.windows.map((w) => w.key))).toEqual([['gemini_5h']])
    })

    it('0% は値として出る(不明と区別される)。100 を超える値はそのまま持つ', () => {
        const cards = buildUsageCards([row('claude', 'session_5h', { used_percent: 0 }), row('cursor', 'month_auto', { used_percent: 130 })])
        expect(cards[0].sections[0].windows[0].percent).toBe(0)
        expect(cards[2].sections[0].windows[0].percent).toBe(130)
    })

    it('定義に無い window_key は捨てずに最後の区画へ足す。出さない窓(cursor の全体)は足さず、プラン名はその detail から取る', () => {
        const cards = buildUsageCards([
            row('cursor', 'month_total', { detail: { planName: 'Pro', limit: 2000 } }),
            row('cursor', 'month_auto'),
            row('cursor', 'month_new', { used_percent: 7 }),
        ])
        expect(cards[2].plan).toBe('Pro')
        expect(cards[2].sections[0].windows.map((w) => [w.key, w.label])).toEqual([
            ['month_auto', 'auto'],
            ['month_new', 'month_new'],
        ])
    })
})

describe('buildUsageCards の列', () => {
    it('2列のどちらに置くかは窓ごとに決まり、前の窓が欠けてもずれない', () => {
        const [claude] = buildUsageCards([row('claude', 'week_all'), row('claude', 'week_fable')])
        expect(claude.sections[0].windows.map((w) => w.column)).toEqual([2, 2])
    })
})

describe('windowLengthMs', () => {
    const HOUR = 3_600_000
    const DAY = 24 * HOUR
    const end = Date.parse('2026-12-19T13:14:55Z')

    it('5時間枠は5時間、週の枠は7日(claude・agy どちらの名前も)', () => {
        expect(windowLengthMs('session_5h', end)).toBe(5 * HOUR)
        expect(windowLengthMs('gemini_5h', end)).toBe(5 * HOUR)
        expect(windowLengthMs('3p_5h', end)).toBe(5 * HOUR)
        expect(windowLengthMs('week_all', end)).toBe(7 * DAY)
        expect(windowLengthMs('week_fable', end)).toBe(7 * DAY)
        expect(windowLengthMs('gemini_week', end)).toBe(7 * DAY)
        expect(windowLengthMs('3p_week', end)).toBe(7 * DAY)
    })

    it('cursor の月は、リセット時刻の1暦月前から(実測のサイクル 11/19 → 12/19 は30日)', () => {
        expect(windowLengthMs('month_total', end)).toBe(30 * DAY)
        // 1/15 の1か月前は前年の 12/15(31日)。
        expect(windowLengthMs('month_auto', Date.parse('2027-01-15T00:00:00Z'))).toBe(31 * DAY)
    })

    it('前の月に同じ日が無ければ、その月の末日に寄せる(3/31 → 2/28)', () => {
        expect(windowLengthMs('month_total', Date.parse('2026-03-31T00:00:00Z'))).toBe(31 * DAY)
    })

    it('定義に無い名前は null', () => {
        expect(windowLengthMs('mystery', end)).toBeNull()
    })
})

describe('elapsedPercent', () => {
    it('窓の長さに対する経過の割合(claude の週で、あと2時間18分なら約98.6%)', () => {
        const resetsAt = new Date(NOW + min(138)).toISOString()
        expect(elapsedPercent('week_all', resetsAt, NOW)).toBeCloseTo((1 - 138 / (7 * 24 * 60)) * 100, 6)
    })

    it('リセット時刻が無い窓・長さの分からない窓・読めない時刻は null(嘘の経過を出さない)', () => {
        const resetsAt = new Date(NOW + min(60)).toISOString()
        expect(elapsedPercent('session_5h', null, NOW)).toBeNull()
        expect(elapsedPercent('mystery', resetsAt, NOW)).toBeNull()
        expect(elapsedPercent('week_all', 'not-a-date', NOW)).toBeNull()
    })

    it('範囲外は端に収める(リセットを過ぎたら100、窓より先のリセットなら0)', () => {
        expect(elapsedPercent('week_all', new Date(NOW - min(1)).toISOString(), NOW)).toBe(100)
        expect(elapsedPercent('session_5h', new Date(NOW + min(6 * 60)).toISOString(), NOW)).toBe(0)
    })
})

describe('splitByReset', () => {
    const w = (key: string, resetsAt: string | null) => ({ key, label: key, percent: 1, resetsAt })

    it('同じリセット時刻が続く窓を1ブロックにし、違う時刻や null で切る', () => {
        const blocks = splitByReset([
            w('session_5h', null),
            w('week_all', '2026-12-10T09:00:00Z'),
            w('week_fable', '2026-12-10T09:00:00Z'),
        ])
        expect(blocks.map((b) => b.map((x) => x.key))).toEqual([['session_5h'], ['week_all', 'week_fable']])
    })

    it('時刻が同じでも離れていれば別ブロック。空なら空', () => {
        const blocks = splitByReset([w('a', 'T1'), w('b', 'T2'), w('c', 'T1')])
        expect(blocks).toHaveLength(3)
        expect(splitByReset([])).toEqual([])
    })
})
