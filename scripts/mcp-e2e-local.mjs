// ローカルの Supabase と MCP の Edge Function(supabase/functions/mcp)に対して、claude.ai のコネクタが行う
// OAuth 2.1 の手順を再現して疎通を確かめる。登録 → 認可(PKCE S256)→ 同意 → トークン交換 → MCP の呼び出し →
// 401 の確認 → refresh。トークンは出力しない(クレーム名と真偽だけ出す)。テスト用のクライアントは最後に消す。
// 前提と設計は docs/mcp.md。先に `npx supabase start` と `npx supabase functions serve mcp` を動かしておく。
// ローカルの開発ユーザー(src/lib/auth/dev-bypass.ts の値)でログインする。本番には使えない。
//   使い方: node scripts/mcp-e2e-local.mjs
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(new URL('../package.json', import.meta.url))
const { createClient } = require('@supabase/supabase-js')

const st = JSON.parse(execSync('npx supabase status -o json', { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] }).toString())
const API = st.API_URL
const SECRET = st.SECRET_KEY
const PUB = st.PUBLISHABLE_KEY
const MCP = `${API}/functions/v1/mcp`
const REDIRECT = 'http://127.0.0.1:8976/callback'
const log = (label, value) => console.log(`${label}: ${value}`)
const b64url = (buf) => Buffer.from(buf).toString('base64url')

// 1. OAuth クライアントを登録する(本番では手動登録。ここでは管理 API)
const reg = await fetch(`${API}/auth/v1/admin/oauth/clients`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SECRET}`, apikey: SECRET, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'e2e-local', redirect_uris: [REDIRECT], client_type: 'public', token_endpoint_auth_method: 'none' }),
})
const client = await reg.json()
log('1. クライアント登録', `${reg.status} client_id=${client.client_id ? 'あり' : 'なし ' + JSON.stringify(client)}`)
if (!client.client_id) process.exit(1)

// 2. 開発ユーザーでログインする
const sb = createClient(API, PUB, { auth: { persistSession: false, autoRefreshToken: false } })
let { error: signInError } = await sb.auth.signInWithPassword({ email: 'dev@localhost', password: 'local-dev-password' })
if (signInError) {
    await sb.auth.signUp({ email: 'dev@localhost', password: 'local-dev-password' })
    ;({ error: signInError } = await sb.auth.signInWithPassword({ email: 'dev@localhost', password: 'local-dev-password' }))
}
log('2. 開発ユーザーのログイン', signInError ? 'NG ' + signInError.message : 'OK')
if (signInError) process.exit(1)

// 3. 認可リクエスト(PKCE S256)→ 同意画面へのリダイレクトから authorization_id を取る
const verifier = b64url(crypto.randomBytes(32))
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
const state = b64url(crypto.randomBytes(8))
const authUrl = new URL(`${API}/auth/v1/oauth/authorize`)
for (const [k, v] of Object.entries({
    response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, state,
    code_challenge: challenge, code_challenge_method: 'S256', resource: MCP,
})) authUrl.searchParams.set(k, v)
const authRes = await fetch(authUrl, { redirect: 'manual' })
const loc = authRes.headers.get('location') ?? ''
const consentUrl = loc ? new URL(loc, API) : null
const authorizationId = consentUrl?.searchParams.get('authorization_id')
log('3. 認可リクエスト', `${authRes.status} → ${consentUrl ? consentUrl.origin + consentUrl.pathname : '(location なし)'} authorization_id=${authorizationId ? 'あり' : 'なし'}`)
if (!authorizationId) { console.log(await authRes.text()); process.exit(1) }

// 4. 同意(同意画面 src/components/auth/OAuthConsentClient.tsx と同じ SDK 呼び出し)
const { data: details, error: detailsError } = await sb.auth.oauth.getAuthorizationDetails(authorizationId)
log('4a. 認可の詳細', detailsError ? 'NG ' + detailsError.message : `client=${details.client?.name} scope="${details.scope}" redirect_uri=${details.redirect_uri}`)
const { data: approved, error: approveError } = await sb.auth.oauth.approveAuthorization(authorizationId)
log('4b. 許可', approveError ? 'NG ' + approveError.message : 'OK')
if (approveError) process.exit(1)
const cb = new URL(approved.redirect_url)
const code = cb.searchParams.get('code')
log('4c. リダイレクト先', `${cb.origin}${cb.pathname} code=${code ? 'あり' : 'なし'} state一致=${cb.searchParams.get('state') === state}`)

// 5. トークン交換
const tokenRes = await fetch(`${API}/auth/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier }),
})
const tok = await tokenRes.json()
log('5. トークン交換', `${tokenRes.status} access_token=${tok.access_token ? 'あり' : 'なし'} refresh_token=${tok.refresh_token ? 'あり' : 'なし'} expires_in=${tok.expires_in} token_type=${tok.token_type}`)
if (!tok.access_token) { console.log(JSON.stringify(tok)); process.exit(1) }
const claims = JSON.parse(Buffer.from(tok.access_token.split('.')[1], 'base64url').toString())
const header = JSON.parse(Buffer.from(tok.access_token.split('.')[0], 'base64url').toString())
log('   トークンのヘッダ/クレーム', `alg=${header.alg} role=${claims.role} aud=${claims.aud} client_id一致=${claims.client_id === client.client_id} sub=${claims.sub ? 'あり' : 'なし'}`)

// 6. MCP を呼ぶ
async function mcp(method, params, token = tok.access_token) {
    const res = await fetch(MCP, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const text = await res.text()
    const dataLine = text.split('\n').find((l) => l.startsWith('data:'))
    let body
    try { body = JSON.parse(dataLine ? dataLine.slice(5) : text) } catch { body = text.slice(0, 200) }
    return { status: res.status, body }
}
const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } })
log('6a. initialize', `${init.status} server=${init.body?.result?.serverInfo?.name}@${init.body?.result?.serverInfo?.version} protocol=${init.body?.result?.protocolVersion}`)
const list = await mcp('tools/list', {})
log('6b. tools/list', `${list.status} ${(list.body?.result?.tools ?? []).map((t) => t.name).join(', ')}`)
const ping = await mcp('tools/call', { name: 'ping', arguments: {} })
log('6c. ping', `${ping.status} ${JSON.stringify(ping.body?.result?.content)}`)
const access = await mcp('tools/call', { name: 'check_access', arguments: {} })
log('6d. check_access', `${access.status} ${JSON.stringify(access.body?.result ?? access.body)}`)

// 7. 負のケース
const noToken = await mcp('tools/list', {}, null)
log('7a. トークン無し', `${noToken.status} (401 が期待値)`)
const badToken = await mcp('tools/list', {}, tok.access_token.slice(0, -4) + 'AAAA')
log('7b. 署名を壊したトークン', `${badToken.status} (401 が期待値)`)

// 8. refresh(Claude は refresh token を必須とする)
const refRes = await fetch(`${API}/auth/v1/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id }),
})
const ref = await refRes.json()
log('8. refresh', `${refRes.status} access_token=${ref.access_token ? 'あり' : 'なし'}`)
if (ref.access_token) {
    const pingAfter = await mcp('tools/call', { name: 'ping', arguments: {} }, ref.access_token)
    log('   refresh 後の ping', `${pingAfter.status} ${JSON.stringify(pingAfter.body?.result?.content)}`)
}

// 後始末: 登録したテストクライアントを消す
const del = await fetch(`${API}/auth/v1/admin/oauth/clients/${client.client_id}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${SECRET}`, apikey: SECRET },
})
log('後始末(クライアント削除)', del.status)
