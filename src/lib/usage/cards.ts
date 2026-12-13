import type { UsageWindowListRow } from '@/src/lib/supabase/queries/usage-windows'

/**
 * 利用枠モーダルに出すカードの組み立てと、表示用の整形(どちらも副作用なし)。
 * 取り方と値の意味は docs/usage-monitor-research.md、テーブルは supabase/migrations/20261210120000_add_usage_windows.sql。
 */

export type UsageWindowView = {
    key: string
    label: string
    /** 使った割合(サービス側の定義次第で 0〜100 に収まらないことがある)。 */
    percent: number
    resetsAt: string | null
    /** 直前の窓の内訳(claude の Fable は 7d の一部)。画面は名前を弱く出す。 */
    breakdown?: boolean
    /** 枠の中の2列のどちらに置くか。定義に無い窓は持たない(空いた所に順に置く)。 */
    column?: Column
}

export type UsageSectionView = { heading: string | null; windows: UsageWindowView[] }

export type UsageCardView = {
    service: string
    title: string
    plan: string | null
    /** そのサービスの最後に成功した収集の時刻。一度も成功していなければ null(窓は空)。 */
    observedAt: string | null
    sections: UsageSectionView[]
}

/** 1 は左の列(5h と auto)、2 は右の列(週と API)。前の窓が欠けても列がずれないよう、並び順に頼らない。 */
type Column = 1 | 2

type SectionDefinition = { heading: string | null; windows: readonly (readonly [key: string, label: string, column: Column])[] }

type ServiceDefinition = {
    service: string
    title: string
    sections: readonly SectionDefinition[]
    /** 集めてはいるが画面に出さない窓。定義に無い窓とは違い、末尾にも足さない。 */
    hidden?: readonly string[]
}

const BREAKDOWN_KEYS: ReadonlySet<string> = new Set(['week_fable'])

// 窓の並びと名前の定義。window_key の語彙は migration のコメントが正。
const SERVICES: readonly ServiceDefinition[] = [
    {
        service: 'claude',
        title: 'claude',
        sections: [
            {
                heading: null,
                windows: [
                    ['session_5h', '5h', 1],
                    ['week_all', '7d', 2],
                    ['week_fable', 'Fable', 2],
                ],
            },
        ],
    },
    {
        service: 'agy',
        title: 'agy',
        sections: [
            {
                heading: 'Gemini',
                windows: [
                    ['gemini_5h', '5h', 1],
                    ['gemini_week', '7d', 2],
                ],
            },
            {
                heading: 'Claude / GPT',
                windows: [
                    ['3p_5h', '5h', 1],
                    ['3p_week', '7d', 2],
                ],
            },
        ],
    },
    {
        service: 'cursor',
        title: 'cursor',
        sections: [
            {
                heading: null,
                windows: [
                    ['month_auto', 'auto', 1],
                    ['month_api', 'API', 2],
                ],
            },
        ],
        // 全体は出さず auto と API だけ(本人の決定 2026-12-13)。プラン名はこの行の detail にある。
        hidden: ['month_total'],
    },
]

function planNameOf(detail: UsageWindowListRow['detail']): string | null {
    if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) return null
    const name = detail.planName
    return typeof name === 'string' && name.trim() !== '' ? name : null
}

/**
 * 行からカードを組む。サービスは固定の順(claude・agy・cursor)で、行が無くても必ずカードを出す。
 *
 * 出すのは「そのサービスの最後に成功した収集」の行だけ。1回の収集は全窓を同じ observed_at で書くので、
 * それより古い observed_at の行は、サービスが今は報告しなくなった窓の残りで、今の値ではない(しきい値は要らない)。
 * 値が無い行(used_percent が NULL。一度も成功していないサービスの印の行)は出さない。
 * 定義に無い window_key は、値を黙って捨てないよう、最後の区画に key そのままの名前で足す。
 */
export function buildUsageCards(rows: readonly UsageWindowListRow[]): UsageCardView[] {
    return SERVICES.map(({ service, title, sections, hidden = [] }) => {
        const own = rows.flatMap((row) =>
            row.service === service && row.used_percent !== null && row.observed_at !== null
                ? [{ ...row, used_percent: row.used_percent, observed_at: row.observed_at }]
                : []
        )
        if (own.length === 0) return { service, title, plan: null, observedAt: null, sections: [] }

        const latest = Math.max(...own.map((row) => Date.parse(row.observed_at)))
        const current = own.filter((row) => Date.parse(row.observed_at) === latest)
        const byKey = new Map(current.map((row) => [row.window_key, row]))
        const known = new Set([...hidden, ...sections.flatMap((section) => section.windows.map(([key]) => key))])

        const built: UsageSectionView[] = sections
            .map((section) => ({
                heading: section.heading,
                windows: section.windows.flatMap(([key, label, column]) => {
                    const row = byKey.get(key)
                    const breakdown = BREAKDOWN_KEYS.has(key)
                    return row ? [{ key, label, percent: row.used_percent, resetsAt: row.resets_at, breakdown, column }] : []
                }),
            }))
            .filter((section) => section.windows.length > 0)

        const unknown = current
            .filter((row) => !known.has(row.window_key))
            .sort((a, b) => a.window_key.localeCompare(b.window_key))
            .map((row) => ({ key: row.window_key, label: row.window_key, percent: row.used_percent, resetsAt: row.resets_at }))
        if (unknown.length > 0) {
            const last = built[built.length - 1]
            if (last) last.windows.push(...unknown)
            else built.push({ heading: null, windows: unknown })
        }

        const plan = current.map((row) => planNameOf(row.detail)).find((name) => name !== null) ?? null
        return { service, title, plan, observedAt: new Date(latest).toISOString(), sections: built }
    })
}

const MINUTE_MS = 60_000

/** 「何分前のデータか」。古さの判定はせず、経過を書くだけ(本人の決定 2026-12-10。何時間も前なら本人が失敗と読む)。 */
export function formatAgo(observedAt: string, nowMs: number): string {
    const minutes = Math.floor((nowMs - Date.parse(observedAt)) / MINUTE_MS)
    // 手元の時計が少し遅れていて未来になる場合も「今」に寄せる。
    if (minutes < 1) return '今'
    if (minutes < 60) return `${minutes}m前`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h前`
    return `${Math.floor(hours / 24)}d前`
}

/**
 * リセットまでの残り(分は切り捨て)。`39m`・`2h39m`・`4d15h` の形で、文は足さない(本人の決定 2026-12-13)。
 * リセット時刻を過ぎていたら `reset`: 表示中の値はリセット前のもので、次の収集(30分以内)で入れ替わる。値は消さない。
 */
export function formatResetsIn(resetsAt: string, nowMs: number): string {
    const remaining = Date.parse(resetsAt) - nowMs
    if (remaining <= 0) return 'reset'
    const minutes = Math.max(1, Math.floor(remaining / MINUTE_MS))
    if (minutes < 60) return `${minutes}m`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h${minutes % 60}m`
    return `${Math.floor(hours / 24)}d${hours % 24}h`
}

/**
 * 数字と棒の両方に出す整数の使用率。小数は切り捨てる(本人の指示 2026-12-13。四捨五入では 99.51 が 100% と出て、
 * 棒に残りが見えていた)。1e-9 は浮動小数の誤差の分((1 - 0.93) * 100 は 7 にわずかに届かない)。
 */
export function shownPercent(percent: number): number {
    return Math.floor(percent + 1e-9)
}

/** 棒の幅(%)。100 を超える値や負の値は棒の端に収める(数字の方は収めない)。 */
export function barPercent(percent: number): number {
    return Math.min(100, Math.max(0, percent))
}

const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * 窓の長さ(ms)。窓の経過を縦線の位置で出すのに使う(分からなければ null で、線を出さない)。
 * - `*_5h` は5時間。
 * - 週の枠(`week_*`・`*_week`)は7日。週=7日は未確認の仮定(docs/usage-monitor-research.md)。
 * - cursor の月の枠(`month_*`)は、リセット時刻(請求サイクルの終わり)の1暦月前から。サイクルの開始は DB に持っていないので代用で、
 *   実測のサイクル(11/19 22:14 → 12/19 22:14 の30日)と一致する。前の月に同じ日が無ければ(3/31 の1か月前)その月の末日に寄せる。
 */
export function windowLengthMs(windowKey: string, resetsAtMs: number): number | null {
    if (windowKey.endsWith('_5h')) return 5 * HOUR_MS
    if (windowKey.endsWith('_week') || windowKey.startsWith('week_')) return 7 * DAY_MS
    if (windowKey.startsWith('month_')) {
        const end = new Date(resetsAtMs)
        const year = end.getUTCFullYear()
        const month = end.getUTCMonth()
        const daysInPreviousMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
        const start = Date.UTC(
            year,
            month - 1,
            Math.min(end.getUTCDate(), daysInPreviousMonth),
            end.getUTCHours(),
            end.getUTCMinutes(),
            end.getUTCSeconds(),
            end.getUTCMilliseconds()
        )
        return resetsAtMs - start
    }
    return null
}

/**
 * 窓が始まってから今までの割合(0〜100)。棒の上の縦線の位置で、使用率の塗りがこれを超えていれば、リセットまで持たないペース。
 * リセット時刻が無い窓(使っていない5時間枠など)や、長さの分からない窓は null(嘘の経過を出さない)。
 */
export function elapsedPercent(windowKey: string, resetsAt: string | null, nowMs: number): number | null {
    if (resetsAt === null) return null
    const end = Date.parse(resetsAt)
    if (!Number.isFinite(end)) return null
    const length = windowLengthMs(windowKey, end)
    if (length === null || length <= 0) return null
    return Math.min(100, Math.max(0, (1 - (end - nowMs) / length) * 100))
}

/** 同じリセット時刻が続く窓を1ブロックにまとめる(claude の週2つ、cursor の月2つ)。残り時間を先頭の窓にだけ出すため。 */
export function splitByReset(windows: readonly UsageWindowView[]): UsageWindowView[][] {
    const blocks: UsageWindowView[][] = []
    for (const window of windows) {
        const last = blocks[blocks.length - 1]
        if (last && last[0].resetsAt === window.resetsAt) last.push(window)
        else blocks.push([window])
    }
    return blocks
}
