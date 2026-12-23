# monocore

静的 SPA(React + Vite)+ Supabase の個人用 OS。構成・DB・テスト・デザインの正本は docs/ にある。入口は [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。画面ごとの決定と理由は docs/decisions.md、デザインは README-design.md、DB は docs/database.md、MCP は docs/mcp.md。

## 作業ルール

- **ローカルの main で直接作業し、origin へ push してよい**(本人 2026-10-23: 「以後はローカルのmainで直接作業してそのままリモートにpushしていい」)。ブランチも PR も要らない。コミットはパス指定(`git add <path>` → `git commit -- <path>`)。ほかのセッションと index を共有している。
- **push の前に必ずレビューを受ける**(本人 2026-10-23: 「どの修正もsolレビューを受けてからPush」。sol は Codex の旧名で、cursor の review 役が引き継いだ)。コミットして `npm run check` を通し、`cursor-role.cmd review`(delegate スキル)にかけ、指摘を確かめて直してから push する。**migration の本番適用(`npx supabase db push --remote --yes`)も、レビューのあと。** `--remote` が無いとローカルに当たり、成功したように見える。
- チェック(lint・テスト・git フック)が落ちたら原因を直す。`--no-verify` で迂回しない。`eslint-disable` は、そうする理由を同じ行に `-- 理由` で書けるときだけ。機械で検出できる間違いを直したときは、文章の規則を足さずに検査を足す。
- `supabase config push` は実行しない(本番の認証設定がローカルの設定で上書きされる。docs/mcp.md)。
