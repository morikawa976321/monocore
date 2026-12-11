import { useEffect, useState } from 'react'
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js'
import { Button } from '@/src/components/ui/Button'
import { LoadingIndicator } from '@/src/components/ui/LoadingIndicator'
import { createClient } from '@/src/lib/supabase/client'

type ConsentState =
    | { kind: 'loading' }
    | { kind: 'ready'; details: OAuthAuthorizationDetails }
    | { kind: 'sending' }
    | { kind: 'error'; message: string }

type OAuthConsentClientProps = {
    authorizationId: string | null
}

/**
 * MCP コネクタ(claude.ai のカスタムコネクタ)が monocore に接続してよいかを、本人に確かめる同意画面。
 * Supabase Auth を OAuth 2.1 の認可サーバーにしており(supabase/config.toml の [auth.oauth_server])、
 * 認可サーバーが ?authorization_id=… 付きでここへ送ってくる。許可・拒否のあと、返ってきた redirect_url へ
 * 移るとクライアントへ戻る(許可なら認可コード付き、拒否なら access_denied 付き)。設計は docs/mcp.md。
 *
 * - 未ログインのときは AuthGate が /login へ送る。authorization_id は失われるので、ログインしたあとで
 *   コネクタの追加をやり直す(個人用で、ほぼ常にログイン済みのため、持ち越しの仕組みは作らない)。
 *   開発サーバーでは AuthGate が自動ログインして同じ URL を開き直す。
 * - 同意済みのクライアントには、認可サーバーが画面を出さずに redirect_url を返す。その場合はそのまま移る。
 * - 渡したトークンはユーザー本人のトークンで、スコープでは絞れない(Supabase は openid・email・profile・phone
 *   のみ)。画面の文言もそのとおり、本人としてアクセスできる、と書く。
 */
export function OAuthConsentClient({ authorizationId }: OAuthConsentClientProps) {
    const [state, setState] = useState<ConsentState>(
        authorizationId
            ? { kind: 'loading' }
            : { kind: 'error', message: '認可の要求が見つかりません(authorization_id がありません)。' },
    )

    useEffect(() => {
        if (!authorizationId) return
        let cancelled = false
        const supabase = createClient()

        void (async () => {
            // セッションが無いときは AuthGate が /login へ送る。ここでエラーを出さず待つ。
            const { data: sessionData } = await supabase.auth.getSession()
            if (cancelled || !sessionData.session) return

            const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)
            if (cancelled) return
            if (error || !data) {
                setState({ kind: 'error', message: error?.message ?? '認可の要求を読めませんでした。' })
                return
            }
            if (!('authorization_id' in data)) {
                window.location.replace(data.redirect_url)
                return
            }
            setState({ kind: 'ready', details: data })
        })()

        return () => {
            cancelled = true
        }
    }, [authorizationId])

    async function decide(approve: boolean) {
        if (!authorizationId) return
        setState({ kind: 'sending' })
        const { oauth } = createClient().auth
        const { data, error } = approve
            ? await oauth.approveAuthorization(authorizationId)
            : await oauth.denyAuthorization(authorizationId)
        if (error || !data) {
            setState({ kind: 'error', message: error?.message ?? '送信に失敗しました。' })
            return
        }
        window.location.assign(data.redirect_url)
    }

    return (
        <div className="flex items-center justify-center min-h-screen -ml-12 bg-neutral-250 dark:bg-neutral-900">
            <div className="w-full max-w-sm px-2 sm:px-6">
                <h1 className="text-base sm:text-lg font-medium leading-6 sm:leading-7 tracking-widest uppercase text-neutral-900 dark:text-neutral-100 mb-4 sm:mb-12 text-center">
                    Connect
                </h1>

                {state.kind === 'loading' || state.kind === 'sending' ? (
                    <div className="flex justify-center">
                        <LoadingIndicator label={state.kind === 'loading' ? '読み込み中' : '送信中'} />
                    </div>
                ) : state.kind === 'error' ? (
                    <p className="text-sm leading-6 text-red-600 dark:text-red-400 text-center">
                        {state.message}
                    </p>
                ) : (
                    <div className="space-y-2 sm:space-y-4">
                        <p className="text-sm leading-6 text-neutral-700 dark:text-neutral-300">
                            <span className="font-medium text-neutral-900 dark:text-neutral-50">
                                {/* 名前の無いクライアント(管理 API の直叩きで client_name を省いた場合)は、型は string でも実際は空。 */}
                                {state.details.client.name || state.details.client.id}
                            </span>
                            {' '}が、あなたとして monocore のデータにアクセスしようとしています。
                            許可すると、予定・日次メモ・inbox などを読み書きできます。
                        </p>
                        <p className="text-sm leading-6 text-neutral-500 break-all">
                            戻り先: {state.details.redirect_uri}
                        </p>
                        <div className="flex gap-2 sm:gap-4">
                            <Button
                                color="primary"
                                size="md"
                                className="flex-1"
                                onClick={() => void decide(true)}
                            >
                                許可
                            </Button>
                            <Button
                                color="secondary"
                                size="md"
                                className="flex-1"
                                onClick={() => void decide(false)}
                            >
                                拒否
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    )
}
