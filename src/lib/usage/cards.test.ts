import { describe, expect, it } from 'vitest'
import type { UsageWindowListRow } from '@/src/lib/supabase/queries/usage-windows'
import { barPercent, buildUsageCards, formatAgo, formatResetsAt, formatResetsIn } from './cards'

const NOW = Date.parse('2026-12-10T09:00:00Z')
const min = (n: number) => n * 60_000

function row(service: string, window_key: string, overrides: Partial<UsageWindowListRow> = {}): UsageWindowListRow {
    return { service, window_key, used_percent: 10, resets_at: null, observed_at: '2026-12-10T08:50:00Z', detail: {}, ...overrides }
}

describe('formatAgo', () => {
    it('分・時間・日の境目で切り替わる', () => {
        const ago = (ms: number) => formatAgo(new Date(NOW - ms).toISOString(), NOW)
        expect(ago(59_000)).toBe('たった今')
        expect(ago(min(1))).toBe('1分前')
        expect(ago(min(59) + 59_000)).toBe('59分前')
        expect(ago(min(60))).toBe('1時間前')
        expect(ago(min(23 * 60 + 59))).toBe('23時間前')
        expect(ago(min(24 * 60))).toBe('1日前')
    })

    it('手元の時計が遅れて観測時刻が未来になっても、負の分数にならない', () => {
        expect(formatAgo(new Date(NOW + min(5)).toISOString(), NOW)).toBe('たった今')
    })
})

describe('formatResetsIn', () => {
    it('切り捨てで分・時間・日を出し、過ぎていたら「リセット済み」', () => {
        const inMs = (ms: number) => formatResetsIn(new Date(NOW + ms).toISOString(), NOW)
        expect(inMs(-1)).toBe('リセット済み')
        expect(inMs(0)).toBe('リセット済み')
        expect(inMs(30_000)).toBe('あと1分')
        expect(inMs(min(59) + 59_000)).toBe('あと59分')
        expect(inMs(min(138))).toBe('あと2時間') // 2時間18分
        expect(inMs(min(24 * 60 - 1))).toBe('あと23時間')
        expect(inMs(min(24 * 60 * 4 + 17 * 60))).toBe('あと4日') // 4日17時間
    })
})

describe('formatResetsAt', () => {
    it('指定のタイムゾーンで「月/日 時:分」(ゼロ詰めは時分だけ)', () => {
        expect(formatResetsAt('2026-12-10T09:00:00Z', 'Asia/Tokyo')).toBe('12/10 18:00')
        expect(formatResetsAt('2026-03-04T23:05:00Z', 'Asia/Tokyo')).toBe('3/5 08:05')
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
        const cards = buildUsageCards([row('claude', 'session_5h', { used_percent: 0 }), row('cursor', 'month_total', { used_percent: 130 })])
        expect(cards[0].sections[0].windows[0].percent).toBe(0)
        expect(cards[2].sections[0].windows[0].percent).toBe(130)
    })

    it('定義に無い window_key は捨てずに最後の区画へ足す。プラン名は detail から取る', () => {
        const cards = buildUsageCards([
            row('cursor', 'month_total', { detail: { planName: 'Pro', limit: 2000 } }),
            row('cursor', 'month_new', { used_percent: 7 }),
        ])
        expect(cards[2].plan).toBe('Pro')
        expect(cards[2].sections[0].windows.map((w) => [w.key, w.label])).toEqual([
            ['month_total', '月(総合)'],
            ['month_new', 'month_new'],
        ])
    })
})
