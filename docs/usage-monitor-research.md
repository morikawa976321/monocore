# 利用枠モニター: claude / agy / cursor の使用量の取り方(調査 2026-12-10)

monocore に claude・agy・cursor の利用枠を見るモニターを作るための、取得方法の調査。**実装はしていない。** 各項目に根拠の種類を付ける: **実測**(この PC で実行して確かめた)/ **コード読解**(手元の CLI のバンドルや公開 OSS のソースを読んだ。実行はしていない)/ **報告**(フォーラム・OSS の記述。未再現)。

## 結論

| | 取り方 | 状態 | コスト | 取れる値 |
| :--- | :--- | :--- | :--- | :--- |
| claude | `claude -p "/usage" --no-session-persistence --output-format json`(PowerShell から) | **実測で動く** | 約5秒、トークン0 | 5時間枠・週次(全モデル)・週次(Fable)の使用率、週次のリセット時刻 |
| agy | `agy usage --json` | **実測で動く** | 即時、トークン0 | モデル群ごとの 5時間・週次の残量率とリセット時刻 |
| cursor | 簡単な経路は無い。専用ログイン+Bearer で `GetCurrentPeriodUsage`(案A) | **未実行**(認証前の応答だけ実測) | ログインを1回やる必要がある | 月次の請求サイクル内の使用額・上限・残り(cents) |

claude と agy は今日そのまま使える。cursor だけが設計の分かれ目になる。

## 前提: 収集はローカル PC でしかできない

monocore は静的 SPA(Vercel)+ Supabase で、サーバ側のコードを持たない(`AGENTS.md` の Architecture)。3つの CLI の認証はこの PC にしか無いので、ブラウザや Vercel からは取れない。形は `scraper/` と同じ「PC のスケジュールタスクが取る → Supabase に書く → SPA が読む」になる。書き込みは `scraper/store.py` と同じ service_role(`docs/database.md` 1章。認証情報は `~/.monocore/config.json`)。置き場所(`scraper/` か `mf/ops`)は未決。

## claude

- **実測**: 上のコマンドの `result` に次の文面が入る(2026-12-10 の出力から抜粋)。

  ```
  Current session: 0% used
  Current week (all models): 93% used · resets Dec 10, 6pm (Asia/Tokyo)
  Current week (Fable): 42% used · resets Dec 10, 6pm (Asia/Tokyo)
  ```

  `num_turns` 0、`total_cost_usd` 0、所要 5.4 秒。続けて「24時間・7日の内訳」(リクエスト数・セッション数と、節約の提案の割合)が出る。内訳は「sessions on this machine only」で、枠の使用率そのものではない。
- **文面の癖**: 5時間枠は 0% のときリセット時刻が出ない。週次は年が無く、末尾に `(Asia/Tokyo)` が付く。人向けの文面なので、版が上がると形が変わりうる。
- **既存のパーサがある**: `mf/ops/queue_task.py` の `parse_usage`(テスト `ops/tests/queue-task.test.py`)。5時間・週次・Fable を読み、読めなければ `None` を返す。タイムゾーンの括弧は見ず、年は「現在に最も近い年」で補っている。モニターもこれを共用するか、同じ形で持つのがよい。
- **呼び方の注意**(`context-engine/03_tools/claude-code-cost.md`・`claude-code.md` の既知の知見): Git Bash から呼ぶと `/usage` がパス変換されてモデルへの質問になるので PowerShell から呼ぶ。並行して複数の `claude` が走っていると、起動直後に OAuth の更新競合で exit=1 になることがある(一過性)。読めなかった回は「不明」として記録し、「0%」や「枠なし」と混同しない。公式文書は「usage endpoint is rate limited」と書いている(`https://code.claude.com/docs/en/costs`)ので、叩く間隔は未決(実測していない)。
- **公式の構造化経路(コード読解ではなく公式文書、2026-12-10 に全文を読んだ)**: ステータスラインのコマンドが stdin で受ける JSON に `rate_limits.five_hour.used_percentage`(0〜100)、`rate_limits.five_hour.resets_at`(Unix epoch 秒)、`rate_limits.seven_day.*` がある(`https://code.claude.com/docs/en/statusline`)。出るのは Pro・Max・Ultra だけで、セッションの最初の API 応答の後に限る。リセットを過ぎた枠は欠ける。追加された版の記載は無い。**セッションの中でしか届かない**ので、対話セッションが開いていない間は更新されず、単独のモニターの主経路にはならない(補助にはなる)。設定は `~/.claude/settings.json` の変更になるので、使うなら本人の判断。
- 公式の OpenTelemetry のメトリクスは、トークン数・コスト・時間などで、利用枠の使用率は無い(`https://code.claude.com/docs/en/monitoring-usage`、末尾の約9千字は未読)。`/usage` の機械可読な出力・CLI フラグ・公式 API も文書に無い。`api.anthropic.com/api/oauth/usage` のような非公開エンドポイントは公式に記載が無く、調べていない。

## agy(Antigravity CLI)

- **実測**: `agy usage --json`(`--output-format json` の省略形)。`duration_seconds` 0、トークン0。認証は CLI 単独(`~/.gemini`)で、IDE のログインを流用していない(`context-engine/03_tools/antigravity.md`)。
- **構造**: `.command.data.groups[].buckets[]`。各 bucket は `id`・`name`・`window`(`"weekly"` か `"5h"`)・`remaining_fraction`(0〜1)・`reset_time`(ISO 8601 UTC)・`description`。`.response` には同じ内容のタブ区切りテキストも入る。

  | group | bucket id | 実測時点の残り | reset_time |
  | :--- | :--- | :--- | :--- |
  | Gemini Models | `gemini-weekly` | 92% | 2026-12-14T23:59:03Z |
  | Gemini Models | `gemini-5h` | 100% | 呼んだ時刻の5時間後 |
  | Claude and GPT models | `3p-weekly` | 14.6% | 2026-12-15T09:43:38Z |
  | Claude and GPT models | `3p-5h` | 100% | 無し |

- **罠**: 5時間枠が 100% のとき、`reset_time` は意味のある値ではない。2回の呼び出しで `12:00:38Z` → `12:07:07Z` と動き、どちらも呼んだ時刻の5時間後に一致した。`3p-5h` は `reset_time` 自体が欠ける。リセット時刻は使用中(100% 未満)のときだけ信用する。週次は固定の時刻が返る。
- 説明文(`description`)によると、枠はトークンのコストに比例して減り、モデル群の中で共有される。5時間枠はグローバルな需要の平滑化で、週次はプランに紐づく。
- 未確認: 枠が尽きたときの値(`remaining_fraction` 0 の形、エラーになるか)。

## cursor

### 手元で確かめたこと(実測・コード読解)

- `agent about --format json` と `agent status` は使用量を出さない(`subscriptionTier: "Pro"` までで、枠は無い)。
- **`cursor-agent -p "/usage"` は使えない。** `/usage` はスラッシュコマンドとして処理されず、通常のメッセージとしてモデルに渡った。113秒かかり、入力約1.4万・キャッシュ読込約4.3万・出力約1.4千トークンを消費して、「TUI で `/usage` を打て」と返ってきた。やらない。
- 対話の TUI には `/usage`(説明は「Show plan and on-demand usage」)がある(コード読解。バンドル `3378.index.js`、版 2026.12.04-3564be9)。実装は `api2.cursor.sh` の `aiserver.v1.DashboardService` の3つの RPC を並列に呼ぶ: `GetCurrentPeriodUsage`・`GetHardLimit`・`GetPlanInfo`。
- 応答のフィールド(CLI の proto 定義から): `GetCurrentPeriodUsage` は `billing_cycle_start`/`billing_cycle_end`、`plan_usage`(`total_spend`・`included_spend`・`bonus_spend`・`remaining`・`limit`・`auto_spend`・`api_spend`・`auto_limit`・`api_limit`・`auto_percent_used`・`api_percent_used`・`total_percent_used`)、`spend_limit_usage`(個人・プールの上限と使用額)、`display_message`。`GetPlanInfo` は `plan_name`・`included_amount_cents`・`included_usage_period`(MONTHLY か WEEKLY)。金額の単位は cents(報告されたフォーラムの実例で `limit`=2000)。
- 実在の確認(実測、認証なし): `POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage`(`Connect-Protocol-Version: 1`、ボディ `{}`)は 401 と `ERROR_NOT_LOGGED_IN` の JSON を返す。`GET https://cursor.com/api/usage-summary` も 401(`not_authenticated`)。
- **CLI のログインを別プロセスから流用してはいけない。** 手元の版では `%APPDATA%\Cursor\auth.json` は `{"storedIn":"os-secret-store"}` だけでトークンを持たない。Windows の実体は DPAPI で暗号化したファイル(コード読解: `windows-dpapi-file`)で、トークンは DPoP 束縛(`convertToDpop`)、リフレッシュトークンは更新のたびに回転する。別プロセスが更新すると CLI 本体のログインを壊しうる。`03_tools/cursor-agent.md` の「`cursor-agent login` で `%APPDATA%\Cursor\auth.json` にトークンができる」は、この版では当たらない。

### 公式 API は個人 Pro では使えない(公式文書+フォーラムの職員回答)

- Admin API・Analytics API は Enterprise 限定(他プランは 403 "Enterprise access required")。個人用のキーが通る Cloud Agents API(`api.cursor.com/v1/*`)は、1エージェントのトークン数を返すだけで、支出や残量は返さない。
- フォーラムの職員回答: 2026-03-11「CLI でプラン使用額は取れない」、2026-05「個人プラン向けの公開 API も CLI コマンドも無い」、2026-09-25「使用量データは Enterprise の機能」(`forum.cursor.com` のスレッド `usage-via-cli/154101`・`usage-api-cli-command/160967`・`how-to-get-cost-and-usage-data-using-cursor-api/172967`)。
- API キー(`--api-key`・`CURSOR_API_KEY`)で DashboardService を叩けた報告は無い。PyPI の cursor-usage の auth.py のコメントは、個人キーは Agent API にしか届かず、使用量系は "Invalid Team API Key" で拒否されるという(1つのソースだけ。再現していない)。この PC に該当の環境変数は無い。

### 取る経路の案(どちらも未実行)

- **案A(推奨候補): monocore 専用のログインを1つ作り、その Bearer で RPC を叩く。** [robinebers/openusage](https://github.com/robinebers/openusage)(MIT、macOS のメニューバーアプリ、2026-12-08 時点で更新あり)の方式(コード読解: `Sources/OpenUsage/Providers/Cursor/CursorUsageClient.swift`・`Services/DeviceProviderLogins.swift`)。流れは、PKCE でブラウザのログインを開き(`cursor.com/loginDeepControl`)、`api2.cursor.sh/auth/poll` で自前のトークンを受け取り、`Authorization: Bearer <access JWT>` で `GetCurrentPeriodUsage` を叩き、`api2.cursor.sh/oauth/token` で更新する。CLI や本体と別のセッションなので、それらのログインは壊れないはず。報告では有効期間は約60日。OpenUsage は DPoP なしの素の Bearer で動いているが、**この PC で通るかは未確認**。ログインはブラウザ操作が要るので、本人が1回やる必要がある。
- **案B(代替): ブラウザの Cookie で cursor.com の REST。** `Cookie: WorkosCursorSessionToken=<userId>%3A%3A<JWT>` で `GET /api/usage-summary` か `POST /api/dashboard/get-current-period-usage`(`Origin: https://cursor.com` が要る)。CodexBar・OpenUsage・cursor-usage が使う(報告)。Cookie を手で貼るので、期限切れのたびに貼り直しになる。
- **案C(最小): 使用率は取らず、枠切れだけ記録する。** 月次の枠が切れると cursor は `ActionRequiredError: … You're out of usage` を出し、`cursor-role.cmd` の終了コードは 69 になる(`03_tools/cursor-agent.md`)。この終了コードを `cursor-role.ps1` からイベントとして残す。% も残りも見えず、切れたあとにしか分からない。ログインの手間は無い。

### 値の読み方の注意

- `*_percent_used` は信用できない。フォーラムのバグ報告(2026-08)に、1288/2000(約64%)のとき `totalPercentUsed` が約3.7だった例がある。職員は別の内部指標で単純な割り算と一致しないと述べた。**`total_spend / limit` と `remaining` を自分で計算する。**
- アカウントの形が分かれうる。報告では、2026-11-30 に Cursor が Grok Build になり、統合アカウントは `membershipType` が `unified_*` で週次の共有プールになる。形が違うのでパースの分岐が要る。手元で裏が取れたのは、`cursor.com/docs/api` が 308 で `docs.grok.com` へ移ることと、CLI のヘルプに `GROK_BUILD_API_KEY` があること。この PC のアカウントが統合済みかは未確認(`subscriptionTier` は Pro)。
- 既存の OSS: [steipete/CodexBar](https://github.com/steipete/CodexBar)(macOS・Linux、2026-12-09 更新)。PyPI の cursor-usage は Windows 対応だが、cursor-agent の `auth.json` の `accessToken` を読む作りなので、トークンが入っていない現行の版では動かないはず(推測)。janekbaraniewski/openusage は IDE の `state.vscdb` を読むが、IDE を消してあるので使えない。Dwtexe/cursor-stats は 2026-03 にアーカイブ済み。

## 載せ方に効くこと

- 3つの値の形が違う。claude は使用率(%)、agy は残量率(0〜1)、cursor は使用額と上限(cents)。時刻も、claude は年なしの `Dec 10, 6pm (Asia/Tokyo)`、agy は ISO 8601 UTC、cursor は報告ではミリ秒エポックの文字列。共通の形(サービス・窓の種類・使用率・リセット時刻・観測時刻)に直す変換は、外部との境界で形が変わると静かに壊れる箇所なので、テストを書く価値がある(パーサの入力は上の実測の出力をそのまま使える)。
- 枠の窓が違う: claude と agy は 5時間+週次、cursor は月次(請求サイクル)。
- 面を足す判定(`docs/decisions.md` の冒頭): 読み取り専用の導出物で、使う場面が具体的に特定できていれば足してよい。その場面は本人の決定で、未決(例: queue-task の投入判断の確認用か、枠の消費を眺めるためか)。取得頻度も未決。
