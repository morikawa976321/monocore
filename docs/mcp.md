# MCP サーバー — claude.ai のカスタムコネクタから monocore を読み書きする

claude.ai のコネクタ(Claude Duet など、クラウドで動くクライアント)から、予定(schedules)・日次メモ(schedule_day_notes)・inbox(inboxes)を読み書きするためのリモート MCP サーバー。2026-12-11 に最小版(ツールは `ping` と `check_access` だけ)を作り、ローカルで疎通を確かめた。2026-12-11 に本番へ関数を出し、OAuth サーバーを有効にした(外からの確認は「本番の確認」)。**claude.ai のコネクタ追加は、トークン交換の 400 で通らず、本人の判断で中断した**(下の「中断した時点の状態」)。ツールを足す作業は、コネクタが繋がるまで着手しない。

## 構成と、その形にした理由

```
claude.ai / Duet (クラウド) ──HTTPS──▶ Edge Function `mcp` (Streamable HTTP・ステートレス)
        │ OAuth 2.1 (PKCE S256)                  │ 受け取ったユーザーのトークンで PostgREST を呼ぶ(RLS が効く)
        ▼                                         ▼
Supabase Auth(認可サーバー)  ──同意──▶  SPA の /oauth/consent(src/components/auth/OAuthConsentClient.tsx)
```

- 置き場所は Supabase の Edge Function(`supabase/functions/mcp/index.ts`)。Duet はクラウドで動き、手元のファイルも localhost も見えないので、公開 HTTPS が要る。
- 認証は Supabase Auth を OAuth 2.1 の認可サーバーにする(beta。`supabase/config.toml` の `[auth.oauth_server]`)。発行されるアクセストークンは**ユーザー本人の JWT に `client_id` クレームが足されたもの**で、`auth.uid()` も RLS も通常のログインと同じに効く。したがってこの関数は **service_role のキーを持たない**。
- 採らなかった案: ①手元の PC に MCP を立てて外へ出す(PC の起動に依存。quick tunnel で Authorization が落ちる報告がある) ②service_role を持つ関数(認証を自前で作ることになり、漏れた時は全権) ③Vercel の関数(`vercel.json` の全パス `index.html` への rewrite と `/.well-known/` の相性を確かめる手間があり、Vercel + Supabase でコネクタが追加できない報告も未解決)。
- ローカル(Claude Code など)の読み書きは、今の `~/.claude/skills/monocore/monocore.py`(service_role)のまま。無人の定時ジョブ(`ops/lib/common.ps1`・`ops/queue_task.py`)が呼んでいて、OAuth のブラウザ承認を通せないため、MCP には置き換えない。

## ローカルで動かす・確かめる

1. 署名鍵を作る(初回だけ。ファイルは git 管理外)。`supabase/signing_keys.json` に `[]` を置いてから `npx supabase gen signing-key --algorithm ES256`(ファイルが無いと失敗する。`gen` は上書きを尋ねるので Y)。`config.toml` の `signing_keys_path` がこのファイルを指すので、新しい環境ではこの手順が `supabase start` より先に要る(ファイルが無いときの起動の失敗は未検証。レビューの指摘)。鍵を足さずに HS256 のままだと、関数がトークンを拒否する。
2. `npx supabase start`(`[functions.mcp]` の実体 `supabase/functions/mcp/index.ts` が無いと起動に失敗する)、別の端末で `npx supabase functions serve mcp`。
3. 同意画面を開くときは、開発サーバーを `127.0.0.1` で待ち受けさせる: プレビューの起動設定 `monocore-oauth`(`.claude/launch.json`。`npm run dev -- --host 127.0.0.1`)。Supabase は同意画面のオリジンが Site URL(`http://127.0.0.1:3000`)と一致しないと `unauthorized request origin` を返す。Vite 既定は `[::1]:3000` だけで待ち受けるため、`127.0.0.1` には届かない。
4. `node scripts/mcp-e2e-local.mjs`: クライアント登録 → 認可(PKCE)→ 同意 → トークン交換 → MCP の呼び出し → 401 の確認 → refresh までを通す。トークンは出力しない。

2026-12-11 の結果: 上のすべてが通った(トークンは ES256・`role=authenticated`・`client_id` 一致、`check_access` は RLS を通して自分の inbox の1行だけ見えた、署名を壊したトークンと無しは 401、refresh 後も `ping` が通る)。同意画面も実ブラウザで「許可」まで通り、戻り先に `code` と一致する `state` が付いた。拒否の経路は画面では確かめていない(同じ `redirect_url` で戻る)。

## 本番へ出す手順(本人の操作を含む)

1. Supabase ダッシュボード → Authentication → **OAuth Server**: 有効にし、認可パスを `/oauth/consent` にする。**Site URL は本番のアプリのオリジン**(同意画面がそこで配信される)。
2. Authentication → **OAuth Apps** → Add a new client: Redirect URI は `https://claude.ai/api/mcp/auth_callback`(完全一致)、種別は Confidential。Client ID と Client Secret(一度しか表示されない)を控える。動的クライアント登録(DCR)は有効にしない(互換クライアントなら誰でも登録できてしまうので、手動登録で足りるうちは使わない)。
3. 関数を出す: `npx supabase functions deploy mcp`(`verify_jwt = false` は config.toml から読まれる)。URL は `https://<project-ref>.supabase.co/functions/v1/mcp`。
4. claude.ai → Settings → Connectors → Add custom connector: 上の URL を入れ、Advanced settings に Client ID / Secret を入れる。
5. 本番の `…/functions/v1/mcp/oauth-protected-resource` と、認可サーバーのメタデータが返ることを curl で確かめる。

**`supabase config push` は使わない。** config.toml の `[auth]` をそのまま本番へ書くので、ローカル用の Site URL などで本番の認証設定を上書きする。

## 本番の確認(2026-12-11、外から curl)

- 未認証の `initialize` は 401 で、`WWW-Authenticate: Bearer resource_metadata="…/functions/v1/mcp/oauth-protected-resource"` が付く。
- `…/functions/v1/mcp/oauth-protected-resource` は `authorization_servers` に `…/auth/v1` を返す。
- 認可サーバーのメタデータは `authorization_endpoint`・`token_endpoint`・`jwks_uri` を持ち、`code_challenge_methods_supported` に S256、`grant_types_supported` に `authorization_code` と `refresh_token`、`token_endpoint_auth_methods_supported` に `client_secret_basic` / `client_secret_post` を含む。
- 確かめていないのは、本番の同意画面が Site URL のオリジンで開くこと(コネクタを追加するときに初めて通る)。

## 実測した落とし穴(2026-12-11)

- 管理 API(`/auth/v1/admin/oauth/clients`)を直接叩くとき、名前の項目は `client_name`。公式の cURL 例の `name` は 201 で通るが保存されない(ダッシュボードで作れば入る)。同意画面は名前が無くてもクライアント ID を出すようにしてある。
- ローカルでは、認可サーバーのメタデータは `/auth/v1/.well-known/oauth-authorization-server`(と `openid-configuration`)にある。RFC 8414 のパス挿入形 `/.well-known/oauth-authorization-server/auth/v1` は 404。**本番(OAuth サーバーを有効にした後)は両方 200 で、同じ内容が返る**。本番ではパス挿入形も通るので、claude.ai がどちらを探しても見つかる。有効にする前は両方 404(`feature_disabled`)。
- ゲートウェイの JWT 検証を切る `verify_jwt = false` が必須(切らないと未認証の discovery が関数に届かない)。
- 公式ガイドの `@supabase/server` は 1.6.0 以降、Supabase CLI は 2.117.0 以降が前提。HS256 のトークンは拒否される(本番の署名鍵は 2026-12-11 に ES256 を確認済み)。

## 権限の位置づけ

OAuth のスコープは `openid`・`email`・`profile`・`phone` だけで、独自のスコープでは絞れない。渡すトークンは**本人としてなんでもできる JWT**で、MCP のツールの範囲に収まる保証はトークンの側には無い(直接 PostgREST を叩けば、画面と同じ権限になる)。ツールの側で絞る(読み取りと追記を中心にし、全置換・削除は入れない)のに加えて、必要になったら `auth.jwt()->>'client_id'` を見る制限的な RLS で、コネクタ経由のトークンだけ書き込めない表を作れる。Duet は離席中も自律的に動き、スケジュール実行では確認を取らない場合がある(製品ページの記述)。

## 中断した時点の状態(2026-12-11)

**コネクタ追加の試行**: claude.ai のカスタムコネクタに本番の URL と OAuth App の Client ID / Secret を入れて接続した。認可 → 本番の同意画面での許可 → claude.ai の「最後の確認」画面までは通り、その後にデスクトップアプリが「接続を完了できませんでした」と出た(×2)。

**Supabase のログで見えたこと**: claude.ai のサーバー(`python-httpx`、発信元は Anthropic の US)の `POST /auth/v1/oauth/token` が **400 `invalid_credentials`(Invalid client credentials)** で断られていた。トークンが出ていないので、MCP 関数には一度も届いていない。つまり関数・メタデータ・同意画面・署名鍵の側は原因ではない(メタデータと同意画面は通っている)。

**直せなかった理由**: Secret を再生成して入れ直す手順を案内し、再試行して「まだだめ」と報告があった。再生成まで実際にやったか、再試行の `/oauth/token` の行が同じエラーだったかは、ログで確かめていない。切り分けられなかったのは次の2つで、どちらが原因かは未確定:
- Client ID / Secret の入力が違う(取り違え、空欄、前後の空白)。
- クライアント認証の方式の食い違い。Supabase の OAuth App(ダッシュボードで作成)の登録方式と、claude.ai が送る方式(`client_secret_basic` か `client_secret_post`)が一致していない。メタデータは両方を広告している。

**再開するなら**: 同じ試行をもう一度してから、Supabase のログの `/oauth/token` の行(`x_sb_error_code` と `request.headers.content_length`)と claude.ai のコネクタ設定の入力値を突き合わせる。それでも通らなければ、`anthropics/claude-ai-mcp` に、Supabase の OAuth サーバー(手動登録の Confidential クライアント)で `invalid_credentials` になる例が既にあるかを探す(#1301 は別の症状)。クライアント認証の方式を指定できる登録(管理 API の `token_endpoint_auth_method`)を試す手もある。

**本番に残っているもの**(戻すなら): デプロイ済みの Edge Function `mcp`(未認証は 401 を返すだけ)、有効にした OAuth サーバー、作成した OAuth App 1つ。使わない間は、OAuth サーバーを無効にして OAuth App を消せば、攻撃面は増えたままにならない。DB のスキーマ・データには何も加えていない。

## 未確認

- **Claude Duet が、claude.ai のカスタムコネクタを使えるか**。製品ページとヘルプ記事に MCP・カスタムコネクタの記述が無い。「Claude アカウントのコネクタを引き継ぐ」とだけある。最小版を出して、Duet から `ping` が呼べるかで確かめる。
- Supabase の OAuth サーバーが claude.ai の要件(DCR か手動登録・refresh token・10 秒以内のトークン応答)を満たすか。Supabase は CIMD に未対応で、手動登録を使う。`anthropics/claude-ai-mcp` の issue #640(ES256 に移して解決)、#1301(Vercel + Supabase でコネクタが追加できない。issuer のパスが原因と疑われ、未解決)が参考になる。

## 次にやること

ツール(`get_day`=予定と日次メモを同時に返す、`get_inbox`、`add_schedule`、`remove_schedule`、`append_day_note`、`append_inbox`)を足す。予定の書き込みは `replace_schedules_for_day_as`(service_role 専用)が使えないので、ユーザーのトークンで呼べて `updated_by='agent'` を付ける RPC を migration で足す。重なりの拒否・終了時刻の必須化は `monocore.py` と同じ規則を TypeScript で持つか、DB の RPC に寄せる(規則は今、`monocore.py`・`src/lib/schedules/text-format.ts`・`apply_default_schedules` にある)。
