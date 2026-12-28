import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isUnread, readSeenAt, subscribeSeen } from '@/src/lib/chat/unread'
import { createClient } from '@/src/lib/supabase/client'
import { getLatestUnpromptedAt } from '@/src/lib/supabase/queries/chatMessages'

/** 開いたままの画面で問い合わせる間隔。1通が来るのは1日1回なので、数分遅れてよい。 */
const CHECK_INTERVAL_MS = 5 * 60 * 1000

/**
 * 家の PC の側から始めた1通を、この端末でまだ開いていないか(src/lib/chat/unread.ts)。
 * 画面が見えている間だけ、開いたとき・戻ったとき・その後は5分おきに確かめる。読めなかったら前の答えのまま。
 */
export function useUnreadChat(): boolean {
    const supabase = useMemo(() => createClient(), [])
    const [latestAt, setLatestAt] = useState<string | null>(null)
    const seenAt = useSyncExternalStore(subscribeSeen, readSeenAt)

    useEffect(() => {
        let cancelled = false
        const check = async () => {
            if (document.visibilityState !== 'visible') return
            // 未ログインの画面(/login)では問い合わせない(権限エラーになるだけ)。
            const { data: auth } = await supabase.auth.getSession()
            if (cancelled || !auth.session) return
            const { data, error } = await getLatestUnpromptedAt(supabase)
            if (!cancelled && !error) setLatestAt(data)
        }
        const handleVisibilityChange = () => void check()
        void check()
        const timer = window.setInterval(() => void check(), CHECK_INTERVAL_MS)
        document.addEventListener('visibilitychange', handleVisibilityChange)
        return () => {
            cancelled = true
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', handleVisibilityChange)
        }
    }, [supabase])

    return isUnread(latestAt, seenAt)
}
