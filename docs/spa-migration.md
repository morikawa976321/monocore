# 静的 SPA への移行(Next.js をやめた)

状態: **本番に反映済み(2026-11-23。「実装の結果」の節)**。2026-11-23 に本人が「React も Next.js も依存が多く、その変更や脆弱性の影響を受けやすい。フレームワークをよりシンプルなものに変えることを積極的に考えていきたい」と述べ、選択肢のうち「静的 SPA 案」で詰めることを選んだ。以下の構成・手順は AI の提案で、本人が採否を決めることにしていた3点(天気の地点の置き場所・再ログインの受け入れ・ルーター)は 2026-11-23 にすべて決まった(「決定済み」の節)。

## 実測(2026-11-23)

- **今の構成**: lock 598 パッケージ、実行時の依存 66(next の推移的 12 とプラットフォーム別バイナリを含む)。`npm audit` は 6 件(critical 1・high 4・moderate 1)。critical の next の Proxy バイパス(GHSA-6gpp-xcg3-4w24)は「Turbopack・App Router・`i18n.locales` が 1 つ」の組み合わせだけが対象で、i18n 未設定の monocore は該当しない。導入は next 16.2.10、最新は 16.4.6。他の 5 件(postcss・sharp・source-map-js・nanoid・baseline-browser-mapping)は個別に確認していない。
- **静的 SPA**(react・supabase-js・date-fns・lucide・wouter などで仮の lock を作った): lock 401、実行時 19、`npm audit` 0 件(同日の解決結果)。lock にはプラットフォーム別バイナリが 81 件入るが、実際に入るのは 1 組。
- React は react・react-dom・scheduler の 3 つで外部依存が無い。この案でも残る。
- Next 固有機能の使用: `next/*` の import は 12 ファイル(`next/link`・`next/navigation`・`next/font`・`next/server`・`next/headers`・`next-themes`、うち 1 つはテスト)。`'use client'` の無いページは `/login`・`/`・`/weather` の 3 つだけ。

## 決定済み

- **天気の地点はテーブル `weather_locations` に置く**(本人、2026-11-23。理由: 将来、複数の地点を切り替えたい)。1 行 1 地点で、列は `WeatherLocation` の `name` / `latitude` / `longitude` に `sort_order` を足したもの。RLS で本人の行だけ読める。migration は `20261123120000_add_weather_locations.sql`。実際の地点は公開リポジトリに置かないので、本人が SQL エディタか service_role のスクリプトで入れる(どちらも `user_id` の明示が要る。`docs/DEVELOPMENT.md` の表)。行が無いときは今と同じ東京駅。**この移行より前に作り、`/weather` の読み取りも先に切り替えた(2026-11-23)**。環境変数 `WEATHER_*` は読まない。今はサーバーが読むので、手順 2 ではその読み取りをブラウザ側に移すだけでよい。複数地点の切り替え(画面)は別の課題(monocore#5)。
- **再ログインを受け入れる**(本人、2026-11-23。「再ログインはするからいい」)。セッションの保存先が Cookie(`@supabase/ssr`)から localStorage(`supabase-js`)に変わるので、全端末で 1 回再ログイン(Magic Link)になる。
- **ルーターは自作**(本人、2026-11-23。「自作でよい」)。History API で `Link`・`usePathname`・params を書く(約 40 行、依存 0)。足りなくなったら wouter に替える。

## 実装の結果(2026-11-23)

移行の結果と、残っていること。移行前の設計・手順・確認項目は 2026-12-23 に削った(git 履歴)。

- **ファイル配置**: `src/app/**/page.tsx` は残し、`src/router.tsx` のルート表(画面ごとに `lazy`)から読む。ルーターは `src/lib/router/`(`match.ts` がパスの突き合わせ、`navigation.tsx` が `Link`・`usePathname`・`useParams`・`navigate`)。`src/app/layout.tsx` は `<html>`・`<body>` を持たない共通の枠で、`<html>`・`<body>`・タイトル・アイコンは `index.html`。`src/app/icon.png` は `public/icon.png` へ移し、`vercel.json` で `/favicon.ico` をそこへ転送する。
- **env**: `NEXT_PUBLIC_*` → `VITE_*`、`DEV_AUTH_*` → `VITE_DEV_AUTH_*`。Vite の設定は `vite.config.mts`(`.ts` だと package.json が `"type": "module"` でないため警告が出る)。
- **フォント**: 読み込まない。画面は Tailwind 既定のシステムフォントで描画される(Windows は Segoe UI など)。`next/font` で Geist・Geist Mono・Noto Sans JP を入れていたが、`globals.css` の `--font-sans: var(--font-geist-sans)…` が指す変数は next/font が body にだけ定義していて、`:root` の Tailwind のテーマ変数からは見えず、`font-sans` / `font-mono` は無効のまま既定の字体に落ちていた(旧版を開発サーバーで測ると、`body` の `font-family` は Tailwind 既定のシステムフォントの並びで、`document.fonts` の読み込み済みは 0 件)。つまり Geist・Noto Sans JP は一度も使われていなかった。SPA で woff2 を自己ホストして `--font-geist-*` を定義した最初の本番は、そのせいで初めて実際に使われて見た目が変わった(本人: 「スマホでは変わらないが、PCだと見た目が変わった。ちょっと太くなったような」「スマホでもアルファベットと数字は変わったかも」)ので、woff2 135 個(5.2MB)と `fonts.css` を削除して元の見た目に戻した(2026-11-23)。`font-mono` の見出し(`/` の「monocore」)とレポートのインラインコードも、旧版から等幅にはなっていない(システムフォントのまま)。Geist などを本当に使うなら、`--font-geist-*` を `:root` に定義し直す必要があり、そのとき見た目が変わる。
- **認証**: `AuthGate` が全画面を担う(`/auth/callback` は対象外)。ログイン済みで `/login` を開くと `/` へ戻す(プロキシがしていた)。`SIGNED_OUT` でレポートの本文と天気の手元の写しを消す。開発用の自動ログインは `AuthGate` が `import.meta.env.DEV` の中で `src/lib/auth/dev-login.ts` を動的に読んで行う(入れたらそのページを読み込み直すので、元のページに残る)。
- **`/reports/[slug]`**: 手元の本文を出す前に `getSession()` を確かめる。セッションが無いときは本文を出さない(確認済み)。確認できなかったとき(`error`。期限切れのトークンの更新が通信の失敗で通らない、など)も出さず、「ログインを確認できませんでした」と知らせる(sol の指摘。`AuthGate` は通信の失敗でログアウト扱いにしないので、ここで止める)。
- **画面の読み込み失敗**: `src/components/layout/RouteErrorBoundary.tsx` が、`lazy` の読み込み失敗(通信が切れた、デプロイのあとで古い画面が指すファイルが無い)や描画の例外を受け止め、サイドバーを残したまま「画面を読み込めませんでした」と「読み込み直す」を出す。別の画面へ移れば消える(sol の指摘。無いとアプリ全体が空白になる)。
- **`/weather`**: `useWeatherLocation`(ブラウザから `getDefaultWeatherLocation`)で地点を読んでから `WeatherView` を出す。読めなかったときは東京を出さず、失敗を出す。地点を読む1往復ぶん、サーバーが HTML に入れていたときより最初の表示が遅れる(測っていない)。
- **ESLint**: `typescript-eslint` + `eslint-plugin-react-hooks`(`globals`・`@eslint/js`)の flat config。`overrides` の `typescript-eslint` は直接の依存にしたので外した。
- **確かめたこと**: `docs/decisions.md`「Next.js をやめて静的 SPA(Vite)に移した」。vitest は全部通る(`proxy.test.ts` は消え、`src/lib/router/match.test.ts` を足した)。`tsc`・ESLint は 0 件。
- **本番への切り替え(2026-11-23)**: sol のレビューを通して main へ push、Vercel の Production に反映した。Preview の確認(配信の設定・未ログインの転送・長期キャッシュ)は通ったが、Preview でのメールのリンクによるログインと、`/schedules` の初回ロード時間の測定は、本人の指示(「検証は簡略化して。本番に deploy していい」)で省いた。全端末は一度だけ再ログインになる(セッションの保存先が Cookie から localStorage に変わったため)。
- **Vercel の環境変数で踏んだこと**: (1) `VITE_` で始まる変数は公開の値なので、Vercel の追加画面で「Sensitive(秘密)」にできない(`visibility: config` にする)。(2) `VITE_SUPABASE_URL` は API の URL(`https://<project-ref>.supabase.co`)で、Supabase ダッシュボードの URL(`https://supabase.com/dashboard/project/<project-ref>`)ではない。取り違えてもビルドは通り、ログイン画面も出て、メールを送るときに初めて失敗する。デプロイ後に `dist/assets/index-*.js` の中の接続先を確かめる(値は `VITE_` の変数としてビルドのときに埋め込まれるので、変えたら再デプロイが要る)。 2026-11-30 から、この取り違えと秘密鍵の混入はビルドが止める(`scripts/deploy-env.mjs`)。
- **まだのこと**: `/schedules` の初回ロード時間を `docs/decisions.md` の基準値(中央値 約 400ms)と同じ手順で測る(本番で)。Vercel の古い環境変数 `NEXT_PUBLIC_*`・`WEATHER_*` は使わなくなったので消せる。

## 期待できること / できないこと

- **できる**: 実行時の依存 66 → 19。サーバー実行環境(Next のサーバー・proxy・RSC・画像最適化)が無くなる。Next の更新と脆弱性への追従が要らなくなる。
- **できない**: 開発用ツールの依存(lock 上で約 380、うちプラットフォーム別バイナリ 81)は残る。React の更新追従も残る。速度の追加の改善は小さい。この移行の価値は、依存と攻撃面の削減にある。
