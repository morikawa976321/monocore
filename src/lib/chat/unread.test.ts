import { describe, expect, it } from 'vitest'
import type { ChatMessageRow } from '../supabase/queries/chatMessages'
import { isUnread, latestUnpromptedAt } from './unread'

function row(overrides: Partial<ChatMessageRow>): ChatMessageRow {
    return {
        id: 'a',
        user_id: 'u',
        role: 'assistant',
        body: 'x',
        status: 'done',
        reply_to: null,
        created_at: '2026-12-28T12:02:30.000000+00:00',
        updated_at: '2026-12-28T12:02:30.000000+00:00',
        ...overrides,
    }
}

describe('未読の印', () => {
    it('PC の側から始めた1通だけを数え、自分の発言とその返事は数えない', () => {
        const nudge = row({ id: 'n' })
        const ask = row({ id: 'q', role: 'user', created_at: '2026-12-28T13:00:00.000000+00:00' })
        const reply = row({ id: 'r', reply_to: 'q', created_at: '2026-12-28T13:00:05.000000+00:00' })
        expect(latestUnpromptedAt([nudge, ask, reply])).toBe(nudge.created_at)
        expect(latestUnpromptedAt([ask, reply])).toBeNull()
    })

    it('まだ1度も見ていないか、見た1通より新しいときだけ出す', () => {
        const at = '2026-12-28T12:02:30.000000+00:00'
        expect(isUnread(null, null)).toBe(false)
        expect(isUnread(at, null)).toBe(true)
        expect(isUnread(at, at)).toBe(false)
        expect(isUnread(at, '2026-12-27T12:02:30.000000+00:00')).toBe(true)
    })
})
