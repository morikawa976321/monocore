import type { ChatMessageRow } from '../supabase/queries/chatMessages'

/** 返事を待っている間の問い合わせ間隔。 */
const POLL_WAITING_MS = 2000
/** 何も待っていない間の問い合わせ間隔(別の端末から送った発言と、その返事を拾うため)。 */
const POLL_IDLE_MS = 20000
/** 送ってからこの時間たっても PC が取らなければ、短い間隔で待つのをやめる(PC が寝ている間、開いたままの画面が問い合わせ続けない)。 */
const FAST_WAIT_LIMIT_MS = 120000
/** 送ってからこの時間たっても PC が取っていなければ、「PC が応答していない」と表示する。 */
const UNREACHED_AFTER_MS = 20000

/**
 * 画面が持っている一覧に、DB から読んだ行を重ねる。同じ id は updated_at の新しい方を残し、
 * created_at の古い順に並べる。時刻は同じ DB が返す同じ書式の文字列なので、文字列のまま比べる。
 */
export function mergeMessages(current: ChatMessageRow[], incoming: ChatMessageRow[]): ChatMessageRow[] {
    if (incoming.length === 0) return current
    const byId = new Map(current.map((m) => [m.id, m]))
    for (const row of incoming) {
        const existing = byId.get(row.id)
        if (!existing || existing.updated_at <= row.updated_at) byId.set(row.id, row)
    }
    return [...byId.values()].sort(
        (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    )
}

/** 一覧の中でいちばん新しい updated_at(次の問い合わせの起点)。空なら null。 */
export function latestUpdatedAt(messages: ChatMessageRow[]): string | null {
    let latest: string | null = null
    for (const m of messages) {
        if (latest === null || m.updated_at > latest) latest = m.updated_at
    }
    return latest
}

/**
 * 次に問い合わせるまでの時間。返事を書いている途中か、送ったばかりの発言があれば短く、それ以外は長く。
 * PC が長く取らない発言は「待ち」のままだが、短い間隔では待たない。
 */
export function pollDelayMs(messages: ChatMessageRow[], nowMs: number): number {
    const fast = messages.some(
        (m) =>
            (m.role === 'assistant' && m.status === 'working') ||
            (m.role === 'user' && m.status === 'queued' && nowMs - Date.parse(m.created_at) < FAST_WAIT_LIMIT_MS),
    )
    return fast ? POLL_WAITING_MS : POLL_IDLE_MS
}

/**
 * 1通の、画面に出す状態。
 * - sent: 送った直後(PC がまだ取っていない)
 * - unreached: しばらくたっても PC が取っていない(PC が寝ているか、ブリッジが止まっている)
 * - thinking: 返事を書き始める前 / writing: 返事を書いている途中
 */
export type MessageState = 'sent' | 'unreached' | 'thinking' | 'writing' | 'done' | 'error'

export function messageState(message: ChatMessageRow, nowMs: number): MessageState {
    if (message.role === 'user') {
        if (message.status !== 'queued') return 'done'
        return nowMs - Date.parse(message.created_at) >= UNREACHED_AFTER_MS ? 'unreached' : 'sent'
    }
    if (message.status === 'working') return message.body === '' ? 'thinking' : 'writing'
    return message.status === 'error' ? 'error' : 'done'
}

/** ひとまとまりのやりとり: 続けて送った発言と、それへの返事(まだ無ければ null)。PC の側から始めた1通は、返事だけのやりとり。 */
export type ChatTurn = { key: string; asks: ChatMessageRow[]; answer: ChatMessageRow | null }

/** 古い順の一覧を、やりとりの単位に分ける。返事が来たところで区切る。 */
export function groupTurns(messages: ChatMessageRow[]): ChatTurn[] {
    const turns: ChatTurn[] = []
    let open: ChatTurn | null = null
    for (const m of messages) {
        if (m.role === 'user') {
            if (!open) {
                open = { key: m.id, asks: [], answer: null }
                turns.push(open)
            }
            open.asks.push(m)
        } else {
            // PC の側から始めた1通(reply_to が無い)は、返事を待っている発言の答えではない。発言は開いたままにする。
            if (open && m.reply_to !== null) {
                open.answer = m
                open = null
            } else {
                // PC の側から始めた1通か、発言の行が読み込み範囲の外にある返事(「前を読む」の境目)。返事だけのやりとりとして出す。
                turns.push({ key: m.id, asks: [], answer: m })
            }
        }
    }
    return turns
}

/** 時刻の表示(その端末の時計で HH:MM)。 */
export function clockLabel(iso: string): string {
    const d = new Date(iso)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'] as const

/** 日付の表示("2026/12/24 (木)"。Schedules の日付と同じ書式)。日が変わったところの区切りに使う。 */
export function dayLabel(iso: string): string {
    const d = new Date(iso)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    return `${d.getFullYear()}/${mm}/${dd} (${DAY_NAMES[d.getDay()]})`
}
