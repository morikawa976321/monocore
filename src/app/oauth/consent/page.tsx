import { OAuthConsentClient } from '@/src/components/auth/OAuthConsentClient'

export default function OAuthConsentPage() {
    // 認可サーバーが ?authorization_id=… 付きで送ってくる(supabase/config.toml の authorization_url_path)。
    const authorizationId = new URLSearchParams(window.location.search).get('authorization_id')

    return <OAuthConsentClient authorizationId={authorizationId} />
}
