import type { ChatMessageRow } from '../supabase/queries/chatMessages'

/**
 * 家の PC の側から始めた1通(毎晩の「夜の1通」。発言への返事ではない行)を、この端末でまだ開いていないかの印。
 * 自分が送った発言への返事は数えない(待っていて、そのまま読むものなので)。
 *
 * どこまで見たかは端末ごと(localStorage)に持つ。PC で読んでも、スマホの印はスマホでチャットを開くまで残る。
 * 端末をまたいで消すには、画面から書ける場所が DB に要る。まずこの形で使ってみる(本人 2026-12-28 に同意した案)。
 */

const KEY = 'monocore:chat-seen-at'
const SEEN_EVENT = 'monocore:chat-seen'

/** 一覧の中でいちばん新しい、PC の側から始めた1通の created_at。無ければ null。一覧は古い順。 */
export function latestUnpromptedAt(messages: ChatMessageRow[]): string | null {
    return messages.findLast((m) => m.role === 'assistant' && m.reply_to === null)?.created_at ?? null
}

/** 印を出すか。時刻は同じ DB が返す同じ書式の文字列なので、文字列のまま比べる(thread.ts と同じ)。 */
export function isUnread(latestAt: string | null, seenAt: string | null): boolean {
    return latestAt !== null && (seenAt === null || latestAt > seenAt)
}

/** この端末で最後に見た1通の時刻。無い・読めないときは null。 */
export function readSeenAt(): string | null {
    try {
        return window.localStorage.getItem(KEY)
    } catch {
        return null
    }
}

/** ここまで見た、と記す。前より古い時刻では戻さない(「前を読む」で古い分だけを持つ画面が、新しい印を消さないように)。 */
export function markSeen(latestAt: string | null): void {
    if (!isUnread(latestAt, readSeenAt())) return
    try {
        window.localStorage.setItem(KEY, latestAt as string)
        window.dispatchEvent(new Event(SEEN_EVENT))
    } catch {
        // 置けなければ、印が残るだけ。
    }
}

/** 「見た」が変わったら知らせる(このタブは SEEN_EVENT、ほかのタブは storage)。 */
export function subscribeSeen(onChange: () => void): () => void {
    window.addEventListener(SEEN_EVENT, onChange)
    window.addEventListener('storage', onChange)
    return () => {
        window.removeEventListener(SEEN_EVENT, onChange)
        window.removeEventListener('storage', onChange)
    }
}
