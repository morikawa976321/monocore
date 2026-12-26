import { useCallback, useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { latestUpdatedAt, mergeMessages, pollDelayMs } from '@/src/lib/chat/thread'
import {
    CHAT_PAGE_SIZE,
    insertChatMessage,
    listChatMessagesChangedSince,
    listRecentChatMessages,
    type ChatMessageRow,
} from '@/src/lib/supabase/queries/chatMessages'
import type { Database } from '@/src/types/database.types'

/**
 * チャット欄の状態。DB の chat_messages を読み、発言を足す。返事はこの PC のブリッジが同じ表に書く
 * (docs/chat.md)。結線はポーリング(docs/design.md §1-6): 画面が見えている間だけ、返事を待っている
 * 間は短い間隔で、そうでなければ長い間隔で「変わった行だけ」を問い合わせる。
 */
export function useChat(supabase: SupabaseClient<Database>) {
    const [messages, setMessages] = useState<ChatMessageRow[]>([])
    const [isLoading, setIsLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [hasOlder, setHasOlder] = useState(false)
    // 「届いていない」の判定に使う時計。問い合わせのたびに進める(待っている間は 2 秒おき)。
    const [nowMs, setNowMs] = useState(() => Date.now())

    const messagesRef = useRef<ChatMessageRow[]>([])
    const kickRef = useRef<() => void>(() => {})

    const apply = useCallback((incoming: ChatMessageRow[]) => {
        const next = mergeMessages(messagesRef.current, incoming)
        messagesRef.current = next
        setMessages(next)
    }, [])

    useEffect(() => {
        let cancelled = false
        let timer: number | undefined
        let running = false

        const schedule = () => {
            window.clearTimeout(timer)
            if (cancelled || document.visibilityState !== 'visible') return
            timer = window.setTimeout(() => void tick(), pollDelayMs(messagesRef.current, Date.now()))
        }

        const tick = async () => {
            if (running) return
            running = true
            const since = latestUpdatedAt(messagesRef.current)
            const result = since
                ? await listChatMessagesChangedSince(supabase, since)
                : await listRecentChatMessages(supabase)
            running = false
            if (cancelled) return
            if (result.error) {
                setError('読み込めなかった。通信を確かめる')
            } else {
                setError(null)
                if (!since) setHasOlder(result.data.length === CHAT_PAGE_SIZE)
                apply(result.data)
            }
            setIsLoading(false)
            setNowMs(Date.now())
            schedule()
        }

        // 見えなくなったら止め、戻ったらすぐ問い合わせる(スマホで別のアプリから戻ったとき)。
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') void tick()
            else window.clearTimeout(timer)
        }

        kickRef.current = schedule
        void tick()
        document.addEventListener('visibilitychange', handleVisibilityChange)
        return () => {
            cancelled = true
            window.clearTimeout(timer)
            document.removeEventListener('visibilitychange', handleVisibilityChange)
        }
    }, [supabase, apply])

    /** 発言を送る。成功したら true。失敗したら入力欄の文字を消さないよう false を返す。 */
    const send = useCallback(
        async (body: string): Promise<boolean> => {
            const text = body.trim()
            if (!text) return false
            const { data, error: insertError } = await insertChatMessage(supabase, text)
            if (insertError || !data) {
                setError('送れなかった。通信を確かめる')
                return false
            }
            setError(null)
            apply([data])
            setNowMs(Date.now())
            // 待ちができたので、短い間隔の問い合わせに切り替える。
            kickRef.current()
            return true
        },
        [supabase, apply],
    )

    /** いま出している分より前のやりとりを足す。 */
    const loadOlder = useCallback(async () => {
        const oldest = messagesRef.current[0]
        if (!oldest) return
        const { data, error: loadError } = await listRecentChatMessages(supabase, oldest.created_at)
        if (loadError) {
            setError('読み込めなかった。通信を確かめる')
            return
        }
        setHasOlder(data.length === CHAT_PAGE_SIZE)
        apply(data)
    }, [supabase, apply])

    return { messages, isLoading, error, hasOlder, nowMs, send, loadOlder }
}
