# docs/ の索引

| ファイル | 中身 | いつ読むか |
| :--- | :--- | :--- |
| `DEVELOPMENT.md` | 実装済みの構造・ルート・テーブル・投入経路・禁止事項・デザインの規約・テスト・migration の手順。入口 | 開発を始めるとき、まずここ |
| `design.md` | 実装が守る制約(決定済み・理由つき)と、まだ決まっていないこと | 面を足す・消す・結線を変える前 |
| `decisions.md` | 面ごとに選んだことと理由。面を足す/減らす判定基準の運用 | 既存の面を触る前、「なぜこうなっているか」を知りたいとき |
| `database.md` | Supabase の権限(service_role と `auth.uid()`)・migration の運用・`gen types`・観測・暴走クライアントの止め方・障害記録 | migration を書く前、DB の異常を調べるとき |
| `supabase-backup.md` | 定期/手動バックアップ、本番→ローカル同期、復元(inbox の直前値、dead tuple からの復元) | バックアップを取る/戻すとき |
| `mcp.md` | claude.ai のカスタムコネクタ(Claude Duet など)から monocore を読み書きする MCP サーバー。構成と理由、ローカルでの動かし方、本番へ出す手順、実測した落とし穴、未確認の点 | MCP のツールを足す・本番へ出す・OAuth まわりが動かないとき |
| `usage-monitor-research.md` | claude・agy・cursor の利用枠(5時間・週次・月次)を取る方法の調査。実測で動く経路、cursor の案A(専用ログイン+Bearer)の検証結果と未確認点、値の形の違い | 利用枠モニターを作る・取得方法を直すとき |
| `free-time-model.md` | 睡眠・非自由・自由の数え方の形式的な定義、方式の比較、守る性質、本人判断カードと決定 | `src/lib/schedules/free-time.ts` を直すとき |
| `spa-migration.md` | Next.js をやめて静的 SPA(Vite)へ移した経緯・実測・決定・結果 | なぜ Next.js でないのか、環境変数や認証まわりの経緯を知りたいとき |
| `directory_structure.md` | ディレクトリ構成・フォルダの役割・開発フロー・コーディングスタイル | 新しいファイルを置く場所に迷ったとき |

コードの特定行に紐づく罠(PostgREST のキー集合・`+` のエンコード、楽観ロックの戻り値の符号、自動保存の effect 依存など)は、そのコード・migration のコメントが正。ここの文書はそれらを重複して書かず、参照先を示すだけにする。実装済みの構造・投入経路・禁止事項は `DEVELOPMENT.md`。
