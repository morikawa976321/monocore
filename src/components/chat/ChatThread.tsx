import { useEffect, useLayoutEffect, useRef } from 'react'
import { Button } from '@/src/components/ui/Button'
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator'
import type { useChat } from '@/src/hooks/useChat'
import { clockLabel, dayLabel, groupTurns, messageState, type ChatTurn } from '@/src/lib/chat/thread'
import { latestUnpromptedAt, markSeen } from '@/src/lib/chat/unread'
import type { ChatMessageRow } from '@/src/lib/supabase/queries/chatMessages'

type Chat = ReturnType<typeof useChat>

// だれの言葉かは、囲みの線の色と、寄せる側・左に空ける余白で示す。どこまでがひとまとまりかは「間隔の差」で示す:
// 発言とその状態は 4px、発言と返事は 16px、やりとりどうしは 48px。
// PC では、1行が長くなりすぎないところで文を折り返す。長い URL は途中で折り返す(break-words だと、囲みごと列からはみ出す)。
const BODY = 'whitespace-pre-wrap wrap-anywhere leading-6 sm:max-w-4xl sm:leading-7'
// 囲みは線だけで、面は塗らない(本人 2026-12-27: 「わたしの発現をアンバーで、AIの発言を白っぽいグレーで囲っておいて。線だけ」)。
const ASK_FRAME = 'rounded border border-amber-500 px-4 py-2 dark:border-amber-400'
const ANSWER_FRAME = 'rounded border border-neutral-400 px-4 py-2 dark:border-neutral-300'
// 時刻・状態などの補足(ほかの面のメタ情報と同じ色)。
const META = 'text-sm text-neutral-700 dark:text-neutral-300'
// 気づいてほしい状態(ほかの面の読み込み失敗と同じ色)。
const NOTICE = 'text-sm text-amber-600 dark:text-amber-400'

/**
 * 自分の発言。右に寄せ、左に時刻を置く(1行目の文字と高さをそろえる。長い発言では、時刻の幅が左の余白になる)。
 * 状態は、答えられないときだけ下に言う(docs/design.md §1-7)。
 */
function Ask({ message, nowMs }: { message: ChatMessageRow; nowMs: number }) {
    const state = messageState(message, nowMs)
    return (
        <div className="flex flex-col items-end gap-1">
            <div className="flex max-w-full items-baseline gap-2">
                <time className={`shrink-0 tabular-nums ${META}`} dateTime={message.created_at}>
                    {clockLabel(message.created_at)}
                </time>
                <p className={`min-w-0 ${BODY} ${ASK_FRAME}`}>{message.body}</p>
            </div>
            {state === 'unreached' && <p className={`text-right ${NOTICE}`}>家の PC がまだ受け取っていない。起きたら答える</p>}
            {state === 'sent' && <p className={META}>送った</p>}
        </div>
    )
}

/** 返事。左端から書く。書き終わるまで、読み込み中の印を付ける(途中までの本文が出ていても、まだ続くことがわかる)。 */
function Answer({ message, nowMs }: { message: ChatMessageRow; nowMs: number }) {
    const state = messageState(message, nowMs)
    const isWorking = state === 'thinking' || state === 'writing'
    const text = message.body
    return (
        <div className="flex flex-col items-start gap-2">
            {text !== '' && (
                <p className={`${BODY} ${ANSWER_FRAME} ${state === 'error' ? 'text-amber-600 dark:text-amber-400' : ''}`}>{text}</p>
            )}
            {isWorking && (
                <p className={`flex items-center gap-2 ${META}`}>
                    <LoadingIndicator label="返事を書いている" />
                    {text === '' ? '考え中…' : '書いている…'}
                </p>
            )}
        </div>
    )
}

/** ひとまとまりのやりとり(発言とその返事)。まとまりの中は詰め、まとまりどうしは離す(離す側は ChatThread)。 */
function Turn({ turn, nowMs }: { turn: ChatTurn; nowMs: number }) {
    return (
        <section className="flex flex-col gap-4">
            {turn.asks.map((ask) => (
                <Ask key={ask.id} message={ask} nowMs={nowMs} />
            ))}
            {turn.answer && <Answer message={turn.answer} nowMs={nowMs} />}
        </section>
    )
}

function turnDay(turn: ChatTurn): string {
    const first = turn.asks[0] ?? turn.answer
    return first ? dayLabel(first.created_at) : ''
}

/**
 * いちばん下まで読んでいる間だけ、新しい発言・返事に合わせて下端へ送る。
 * 前のやりとりを読み返している間は動かさない。
 */
function useStickToBottom(messages: ChatMessageRow[]) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const stickRef = useRef(true)

    useLayoutEffect(() => {
        const el = scrollRef.current
        if (!el) return
        let knownScrollHeight = el.scrollHeight
        let knownClientHeight = el.clientHeight
        const handleScroll = () => {
            // 中身や枠の大きさが変わった直後のスクロールは、本人の操作ではない(ブラウザが位置を合わせ直しただけ)。
            // それで「読み返している」と見なすと、下端へ戻らなくなる。大きさの変化は下の observer が受ける。
            if (el.scrollHeight !== knownScrollHeight || el.clientHeight !== knownClientHeight) return
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }
        // 列の幅や高さが変わると(キーボードが出る、窓の大きさを変える)、文が折り返し直されて
        // 下端がずれる。下端を読んでいたなら、下端へ送り直す。
        const observer = new ResizeObserver(() => {
            if (stickRef.current) el.scrollTop = el.scrollHeight
            knownScrollHeight = el.scrollHeight
            knownClientHeight = el.clientHeight
        })
        observer.observe(el)
        if (el.firstElementChild) observer.observe(el.firstElementChild)
        el.addEventListener('scroll', handleScroll, { passive: true })
        return () => {
            observer.disconnect()
            el.removeEventListener('scroll', handleScroll)
        }
    }, [])

    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && stickRef.current) el.scrollTop = el.scrollHeight
    }, [messages])

    return scrollRef
}

/**
 * 会話の本体。列の幅は、ほかの面(Schedules・News)と下の入力欄と同じ。返事の囲みの左端は入力欄の左端に、
 * 発言の囲みの右端は送るボタンの右端にそろう。
 * 日が変わったところに、Schedules と同じ書式の日付を置く。日付は、あとに続くやりとりの側に寄せる。
 */
export function ChatThread({ chat }: { chat: Chat }) {
    const scrollRef = useStickToBottom(chat.messages)
    const turns = groupTurns(chat.messages)
    // 会話を出している画面が「見た」を記す(メニューの未読の印が消える)。置き場所を変えても、会話と一緒に動く。
    useEffect(() => markSeen(latestUnpromptedAt(chat.messages)), [chat.messages])
    return (
        <div ref={scrollRef} className="h-full overflow-y-auto p-4 sm:px-6">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-12">
                {chat.hasOlder && (
                    <div className="flex justify-center">
                        <Button color="link" size="link" onClick={() => void chat.loadOlder()}>
                            前を読む
                        </Button>
                    </div>
                )}
                {!chat.isLoading && chat.messages.length === 0 && (
                    <p className={BODY}>ここに書くと、家の PC の Claude が答える。</p>
                )}
                {turns.map((turn, index) => {
                    const day = turnDay(turn)
                    const previous = turns[index - 1]
                    return (
                        <div key={turn.key} className="flex flex-col gap-4">
                            {(!previous || turnDay(previous) !== day) && <p className={`text-center ${META}`}>{day}</p>}
                            <Turn turn={turn} nowMs={chat.nowMs} />
                        </div>
                    )
                })}
            </div>
        </div>
    )
}
