import { describe, expect, it } from 'vitest'
import type { ChatMessageRow } from '../supabase/queries/chatMessages'
import { groupTurns, latestUpdatedAt, mergeMessages, messageState, pollDelayMs } from './thread'

function row(overrides: Partial<ChatMessageRow>): ChatMessageRow {
    return {
        id: 'a',
        user_id: 'u',
        role: 'user',
        body: 'x',
        status: 'queued',
        reply_to: null,
        created_at: '2026-12-24T09:00:00.000000+00:00',
        updated_at: '2026-12-24T09:00:00.000000+00:00',
        ...overrides,
    }
}

describe('mergeMessages', () => {
    it('書いている途中の返事は、同じ行の新しい版で置き換わる(行が増えない)', () => {
        const partial = row({ id: 'r', role: 'assistant', status: 'working', body: '今や', reply_to: 'a' })
        const done = { ...partial, status: 'done', body: '今やること: ES', updated_at: '2026-12-24T09:00:05.000000+00:00' }
        const merged = mergeMessages([row({}), partial], [done])
        expect(merged.map((m) => m.body)).toEqual(['x', '今やること: ES'])
    })

    it('遅れて届いた古い版で、新しい版を戻さない', () => {
        const done = row({ id: 'r', role: 'assistant', status: 'done', body: '全文', updated_at: '2026-12-24T09:00:05.000000+00:00' })
        const stale = { ...done, status: 'working', body: '途中', updated_at: '2026-12-24T09:00:02.000000+00:00' }
        expect(mergeMessages([done], [stale])[0].body).toBe('全文')
    })

    it('読んだ順に関係なく、作った順に並ぶ', () => {
        const older = row({ id: 'o', created_at: '2026-12-24T08:00:00.000000+00:00' })
        expect(mergeMessages([row({})], [older]).map((m) => m.id)).toEqual(['o', 'a'])
    })
})

describe('待ちの判定', () => {
    it('送って 20 秒たっても PC が取っていなければ「届いていない」にする', () => {
        const sentAt = Date.parse('2026-12-24T09:00:00Z')
        expect(messageState(row({}), sentAt + 5_000)).toBe('sent')
        expect(messageState(row({}), sentAt + 20_000)).toBe('unreached')
        expect(messageState(row({ status: 'done' }), sentAt + 60_000)).toBe('done')
    })

    it('PC が長く取らない発言を、短い間隔で待ち続けない(書いている途中の返事は短い間隔で追う)', () => {
        const sentAt = Date.parse('2026-12-24T09:00:00Z')
        expect(pollDelayMs([row({})], sentAt + 10_000)).toBe(2000)
        expect(pollDelayMs([row({})], sentAt + 120_000)).toBe(20000)
        expect(pollDelayMs([row({ status: 'done' })], sentAt + 10_000)).toBe(20000)
        const writing = row({ id: 'r', role: 'assistant', status: 'working', reply_to: 'a' })
        expect(pollDelayMs([row({ status: 'done' }), writing], sentAt + 600_000)).toBe(2000)
    })

    it('次の問い合わせの起点は、いちばん新しい updated_at', () => {
        expect(latestUpdatedAt([])).toBeNull()
        expect(
            latestUpdatedAt([row({}), row({ id: 'b', updated_at: '2026-12-24T09:00:09.000000+00:00' })]),
        ).toBe('2026-12-24T09:00:09.000000+00:00')
    })
})

describe('groupTurns', () => {
    it('続けて送った発言は、次の返事までを1つのやりとりにする', () => {
        const turns = groupTurns([
            row({ id: 'a1' }),
            row({ id: 'a2' }),
            row({ id: 'r1', role: 'assistant', status: 'done', reply_to: 'a2' }),
            row({ id: 'a3' }),
        ])
        expect(turns.map((t) => [t.asks.map((m) => m.id), t.answer?.id ?? null])).toEqual([
            [['a1', 'a2'], 'r1'],
            [['a3'], null],
        ])
    })

    it('PC の側から始めた1通を、返事を待っている発言の答えにしない', () => {
        const turns = groupTurns([
            row({ id: 'a1' }),
            row({ id: 'n1', role: 'assistant', status: 'done', reply_to: null }),
            row({ id: 'r1', role: 'assistant', status: 'done', reply_to: 'a1' }),
        ])
        expect(turns.map((t) => [t.asks.map((m) => m.id), t.answer?.id ?? null])).toEqual([
            [['a1'], 'r1'],
            [[], 'n1'],
        ])
    })

    it('発言が読み込み範囲の外にある返事も落とさない', () => {
        const turns = groupTurns([row({ id: 'r0', role: 'assistant', status: 'done', reply_to: 'zz' }), row({ id: 'a1' })])
        expect(turns.map((t) => t.answer?.id ?? null)).toEqual(['r0', null])
    })
})
