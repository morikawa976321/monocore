import { useMemo } from 'react'
import { ChatComposer } from '@/src/components/chat/ChatComposer'
import { ChatThread } from '@/src/components/chat/ChatThread'
import { PageHeader } from '@/src/components/layout/PageHeader'
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator'
import { useChat } from '@/src/hooks/useChat'
import { useVisibleViewport } from '@/src/hooks/useVisibleViewport'
import { createClient } from '@/src/lib/supabase/client'

/**
 * チャット欄(2026-12-24)。家の PC で動く Claude と、どの端末からでも1本の続いた会話をする(docs/chat.md)。
 * 枠組みはほかの面と同じ(見出しの帯 → スクロールするカード)。違いは、下端に入力の帯があること。
 */
export default function ChatPage() {
    const supabase = useMemo(() => createClient(), [])
    const chat = useChat(supabase)
    const viewport = useVisibleViewport()
    const keyboardOpen = viewport?.keyboardOpen ?? false
    // スマホでソフトキーボードが出たら、見えている範囲に合わせて枠を縮める(下端の入力欄を隠さない)。
    const style = viewport ? { height: viewport.height, top: viewport.offsetTop } : undefined

    // 枠は画面に固定する。body は 100vh(スマホではアドレスバー等が隠れたときの高さ)なので、バーが出ている間は
    // ページ全体がその分だけスクロールできる。流れの中に置くと、見出しが上へ消えて入力欄の下に余白ができる。
    return (
        <div className="fixed inset-x-0 top-0 z-0 flex h-dvh flex-col bg-neutral-250 sm:left-12 dark:bg-neutral-900" style={style}>
            <PageHeader title="Chat">
                {chat.error && <span className="text-sm text-amber-600 dark:text-amber-400">{chat.error}</span>}
            </PageHeader>

            <div className="relative flex-1 overflow-hidden">
                <ChatThread chat={chat} />
                {chat.isLoading && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-neutral-250/80 dark:bg-neutral-900/80">
                        <div className="flex items-center gap-2 rounded border border-neutral-300 bg-neutral-200 p-4 dark:border-neutral-700 dark:bg-neutral-800">
                            <LoadingIndicator />
                            <span className="text-sm text-neutral-700 dark:text-neutral-300">同期中…</span>
                        </div>
                    </div>
                )}
            </div>

            {/*
              入力の帯。見出しの帯と対になる面と区切り線。スマホでは左下にメニューボタン(Sidebar の FAB。
              画面の左と下から 16px に固定)があるので、同じ 16px の余白を取って、その分を空ける。
              ソフトキーボードが出ている間は FAB がキーボードの裏に隠れるので、空けずに詰める。
            */}
            <footer
                className={`shrink-0 border-t border-neutral-300 bg-neutral-200 sm:px-6 sm:py-2 dark:border-neutral-700 dark:bg-neutral-800 ${keyboardOpen ? 'p-2' : 'p-4'}`}
            >
                <div className="mx-auto flex w-full max-w-6xl items-end gap-2">
                    {!keyboardOpen && <div className="h-12 w-12 shrink-0 sm:hidden" aria-hidden />}
                    <ChatComposer onSend={chat.send} />
                </div>
            </footer>
        </div>
    )
}
