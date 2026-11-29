/**
 * ビルドに埋め込む VITE_* の環境変数を確かめる(vite.config.mts がビルドのときに呼ぶ)。
 *
 * VITE_* の値は公開の JS にそのまま入る。取り違えてもビルドは通り、画面も出るので、使うまで気づけない:
 * - VITE_SUPABASE_URL にダッシュボードの URL を入れても、メールを送るときに初めて失敗した(docs/spa-migration.md)。
 * - 秘密鍵(sb_secret_ / service_role の JWT)を入れると、全権限の鍵がだれでも読める JS に載る。
 * - 開発用のログイン情報(VITE_DEV_AUTH_*)は .env.local にだけ置く約束(.env.example)。Vercel にあれば止める。
 *
 * 違反の説明の配列を返す(空なら問題なし)。
 */
export function findDeployEnvProblems(env, { onVercel }) {
    const problems = []
    const url = env.VITE_SUPABASE_URL
    const key = env.VITE_SUPABASE_PUBLISHABLE_KEY

    let parsed = null
    try {
        parsed = new URL(url ?? '')
    } catch {
        problems.push(`VITE_SUPABASE_URL が URL ではない: ${JSON.stringify(url ?? '')}`)
    }
    if (parsed) {
        const hosted = parsed.protocol === 'https:' && /^[a-z0-9]+\.supabase\.co$/.test(parsed.hostname) && parsed.pathname === '/'
        const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname)
        if (onVercel ? !hosted : !(hosted || local)) {
            problems.push(
                `VITE_SUPABASE_URL は API の URL(https://<project-ref>.supabase.co${onVercel ? '' : ' かローカルの http://127.0.0.1:<port>'})にする(ダッシュボードの URL は不可): ${url}`
            )
        }
    }

    if (!key) {
        problems.push('VITE_SUPABASE_PUBLISHABLE_KEY が無い')
    } else if (key.startsWith('sb_secret_') || jwtRole(key) === 'service_role') {
        problems.push('VITE_SUPABASE_PUBLISHABLE_KEY に秘密鍵が入っている。公開の JS に載るので publishable key(sb_publishable_…)にする')
    }

    if (onVercel) {
        for (const name of Object.keys(env).filter((n) => n.startsWith('VITE_DEV_AUTH_'))) {
            problems.push(`${name} は開発用。Vercel の環境変数から消す(.env.local にだけ置く)`)
        }
    }
    return problems
}

function jwtRole(token) {
    const payload = token.split('.')[1]
    if (!payload) return undefined
    try {
        return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).role
    } catch {
        return undefined
    }
}
