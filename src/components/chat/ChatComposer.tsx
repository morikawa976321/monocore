import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUp } from 'lucide-react'
import { Button } from '@/src/components/ui/Button'
import { Textarea } from '@/src/components/ui/Textarea'

type ChatComposerProps = {
    /** 送る。成功したら true(入力欄を空にする)。失敗したら文字を残す。 */
    onSend: (body: string) => Promise<boolean>
}

/** 指で操作する端末か。Enter を改行にするか送信にするかを分ける(スマホの Enter は改行)。 */
function isTouchDevice(): boolean {
    return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches
}

/**
 * チャットの入力欄。1行から始まり、書いた分だけ伸びる。
 * PC は Enter で送信・Shift+Enter で改行。スマホは Enter が改行で、送信はボタン。
 * 日本語の変換を確定する Enter では送らない。
 * 入力欄と送信ボタンは、1行のとき同じ高さ(48px。スマホの左下のメニューボタンと同じ)にそろえる。
 */
export function ChatComposer({ onSend }: ChatComposerProps) {
    const [text, setText] = useState('')
    const [isSending, setIsSending] = useState(false)
    const textareaRef = useRef<HTMLTextAreaElement>(null)

    useLayoutEffect(() => {
        const el = textareaRef.current
        if (!el) return
        el.style.height = 'auto'
        // scrollHeight は枠線を含まない。その分を足さないと、1行でもスクロールバーが出る。
        el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
    }, [text])

    async function submit() {
        if (isSending || !text.trim()) return
        setIsSending(true)
        const ok = await onSend(text)
        setIsSending(false)
        if (ok) setText('')
        textareaRef.current?.focus()
    }

    function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
        if (isTouchDevice()) return
        event.preventDefault()
        void submit()
    }

    const isEmpty = text.trim() === ''

    return (
        <div className="flex min-w-0 flex-1 items-end gap-2">
            <Textarea
                ref={textareaRef}
                rows={1}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="聞く・伝える"
                aria-label="メッセージ"
                className="max-h-40 min-h-12 min-w-0 flex-1 resize-none leading-7 sm:text-base"
            />
            <Button
                color={isEmpty ? 'secondary' : 'primary'}
                size="fab"
                onClick={() => void submit()}
                disabled={isEmpty || isSending}
                aria-label="送る"
                className="shrink-0"
            >
                <ArrowUp className="w-6 h-6" />
            </Button>
        </div>
    )
}
