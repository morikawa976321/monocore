# 利用枠モニター: claude / agy / cursor の使用量の取り方(調査 2026-12-10)

monocore に claude・agy・cursor の利用枠を見るモニターを作るための、取得方法の調査。収集側と画面は実装済み(末尾「実装」、`docs/decisions.md` の「利用枠モーダル」)。各項目に根拠の種類を付ける: **実測**(この PC で実行して確かめた)/ **コード読解**(手元の CLI のバンドルや公開 OSS のソースを読んだ。実行はしていない)/ **報告**(フォーラム・OSS の記述。未再現)。

## 結論

| | 取り方 | 状態 | コスト | 取れる値 |
| :--- | :--- | :--- | :--- | :--- |
| claude | `claude -p "/usage" --no-session-persistence --output-format json`(PowerShell から) | **実測で動く** | 約5秒、トークン0 | 5時間枠・週次(全モデル)・週次(Fable)の使用率、週次のリセット時刻 |
| agy | `agy usage --json` | **実測で動く** | 即時、トークン0 | モデル群ごとの 5時間・週次の残量率とリセット時刻 |
| cursor | 専用ログイン(PKCE)+ Bearer で `GetCurrentPeriodUsage`(案A) | **実測で動いた**(2026-12-10)。ただしログインに人の承認が1回要る | 数回のリクエスト、トークン0 | 月次サイクルの使用率(総合・auto・API)、サイクル終了時刻、プラン名 |

claude と agy はそのまま使える。cursor は、監視専用のログインを1回作れば同じ形で取れる(案A、実測)。残る設計は、そのトークンの保管と更新。

## 前提: 収集はローカル PC でしかできない

monocore は静的 SPA(Vercel)+ Supabase で、サーバ側のコードを持たない(`docs/DEVELOPMENT.md`)。3つの CLI の認証はこの PC にしか無いので、ブラウザや Vercel からは取れない。形は `scraper/` と同じ「PC のスケジュールタスクが取る → Supabase に書く → SPA が読む」になる。書き込みは `scraper/store.py` と同じ service_role(`docs/database.md` 1章。認証情報は `~/.monocore/config.json`)。置き場所は `scraper/`(Python・venv・設定・ログ・タスク登録の流儀が既にあるため。2026-12-10)。

## claude

- **実測**: 上のコマンドの `result` に次の文面が入る(2026-12-10 の出力から抜粋)。

  ```
  Current session: 0% used
  Current week (all models): 93% used · resets Dec 10, 6pm (Asia/Tokyo)
  Current week (Fable): 42% used · resets Dec 10, 6pm (Asia/Tokyo)
  ```

  `num_turns` 0、`total_cost_usd` 0、所要 5.4 秒。続けて「24時間・7日の内訳」(リクエスト数・セッション数と、節約の提案の割合)が出る。内訳は「sessions on this machine only」で、枠の使用率そのものではない。
- **文面の癖**: 5時間枠は 0% のときリセット時刻が出ない。0% 以外では `Current session: 11% used · resets Dec 10, 9pm (Asia/Tokyo)` と週次と同じ形で出る(実測 2026-12-10 17:05)。時刻は年が無く、末尾に `(Asia/Tokyo)` が付く。人向けの文面なので、版が上がると形が変わりうる。
- **既存のパーサがある**: `mf/ops/queue_task.py` の `parse_usage`(テスト `ops/tests/queue-task.test.py`)。5時間・週次・Fable を読み、読めなければ `None` を返す。タイムゾーンの括弧は見ず、年は「現在に最も近い年」で補っている。モニターもこれを共用するか、同じ形で持つのがよい。
- **呼び方の注意**(`context-engine/03_tools/claude-code-cost.md`・`claude-code.md` の既知の知見): Git Bash から呼ぶと `/usage` がパス変換されてモデルへの質問になるので PowerShell から呼ぶ。並行して複数の `claude` が走っていると、起動直後に OAuth の更新競合で exit=1 になることがある(一過性)。読めなかった回は「不明」として記録し、「0%」や「枠なし」と混同しない。公式文書は「usage endpoint is rate limited」と書いている(`https://code.claude.com/docs/en/costs`)ので、叩く間隔は30分にした(下の「実装」。レート制限の上限値は実測していない)。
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
- **枠が尽きたとき**(実測 2026-12-30、版 1.6.5): エラーにはならず、終了コード 0 で `3p-weekly` が `remaining_fraction` 0 と戻る時刻を返す。このとき同じ群の `3p-5h` は `"disabled": true` が付き、`reset_time` は無く、`remaining_fraction` は 1 になる(説明文は「the 5-hour limit does not currently apply」)。そのまま直すと使えない枠が「0% 使用」に見えるので、`disabled` の窓は行にしない(CLI の画面もこの窓を出さない)。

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
- CLI は API キーを `POST /auth/exchange_user_api_key`(`Authorization: Bearer <API キー>`)でセッションに交換する実装を持つ(コード読解)。交換後のトークンで DashboardService が通るかは未検証。通れば案Aのブラウザ承認を省けるが、キーの作成にダッシュボード操作が要る。
- API キー(`--api-key`・`CURSOR_API_KEY`)で DashboardService を直接叩けた報告は無い。PyPI の cursor-usage の auth.py のコメントは、個人キーは Agent API にしか届かず、使用量系は "Invalid Team API Key" で拒否されるという(1つのソースだけ。再現していない)。この PC に該当の環境変数は無い。

### 取る経路(案Aだけ実測。案B・案C は未実行)

- **案A(実測で動いた・推奨): monocore 専用のログインを1つ作り、その Bearer で RPC を叩く。** 方式の出どころは [robinebers/openusage](https://github.com/robinebers/openusage)(MIT、macOS のメニューバーアプリ)。2026-12-10 にこの PC で検証した(検証用スクリプトはトークンを表示も保存もせず、終了時に破棄した)。
  - **ログインの手順**(CLI の `login` 実装と同じ。バンドルで確認): 32バイトの乱数の base64url を verifier、その SHA-256 の base64url を challenge とし、`https://cursor.com/loginDeepControl?challenge=…&uuid=…&mode=login&redirectTarget=cli` を**人が開いて承認する**(1回)。承認前の `POST https://api2.cursor.sh/auth/poll`(ボディ `{"uuid","verifier"}`)は 404(経路が無い 404 とは本文が違う。空ボディは 400「uuid must be a string」)。承認すると 200 で `accessToken`・`refreshToken`・`authId`・`uuid`・`challenge`・`token_type` が返る。待ち時間は余裕を見る(1回目は8分の待ちで承認が来ず失敗し、30分に延ばした2回目で通った)。
  - **トークンの種類**: 両方とも従来形式の JWT(561文字、有効期限 60.0 日)。`session_rt_` 系(DPoP 署名が必須)ではないので、**DPoP は要らない**(実測)。CLI 本体は、受け取った従来形式のトークンを更新のときに `convert:"dpop"` で `session_rt_` へ変換する(コード読解)。monocore は変換しないので、従来形式のまま使える。
  - **使用量の取得**: `POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage`(`Authorization: Bearer <accessToken>`・`Connect-Protocol-Version: 1`・`Content-Type: application/json`・ボディ `{}`)が HTTP 200。`GetPlanInfo` も 200(`planName`「Pro」・`price`・`includedUsagePeriod` `INCLUDED_USAGE_PERIOD_MONTHLY`・`billingCycleEnd`・`nextUpgrade`)。
  - **更新**: `POST https://api2.cursor.sh/oauth/token`(ボディ `{"grant_type":"refresh_token","refresh_token":<JWT>}`、`client_id` なし)が 200 で、`access_token`・`id_token`・`shouldLogout` が返り(593文字の JWT。`refresh_token` は返らない)、新しい `access_token` でも `GetCurrentPeriodUsage` が 200。
  - **CLI 本体のログインは無傷**: 検証の後も `cursor-agent status` はログイン済み。別のセッションなので、本体の `os-secret-store` には触れていない。
  - **更新の連鎖**(実測。2回目のログインで `cursor-login --probe` を実行): 受け取った `accessToken` と `refreshToken` は**同じ値**。更新で得た `access_token` を次の `refresh_token` として渡して**更新できた**(OpenUsage のコードどおりの連鎖)。更新後も、更新前の `accessToken` は有効のままだった。つまり更新は「新しい JWT を発行して連鎖を延ばす」もので、元のトークンを失効させない。連鎖の先でも `GetCurrentPeriodUsage` は 200。
  - **未確認**: 連鎖を延ばし続けたとき、元のログインから60日を過ぎても連鎖が生き続けるか(更新ごとに有効期限が延びるのか、最初の60日で切れるのか)、60日後に切れたときの応答の形、`shouldLogout` が true になる条件。収集スクリプトは、更新が拒否されたら `auth_expired` として DB の `last_error` に記録する。画面はこれを読まない(最後に成功した値と「N分前」だけを出す)ので、再ログインが要るかは、「何時間も前」の表示を見た本人が、収集のログか DB の `last_error` で確かめる。
  - **保管**: 監視用のトークンは `~/.monocore/cursor-usage-auth.dat` に DPAPI(Windows のユーザー単位)で暗号化して置く。リポジトリ・docs・Supabase には置かない。ログインは最初と、連鎖が切れたときの再ログインで人の承認が要る。
- **案B(代替): ブラウザの Cookie で cursor.com の REST。** `Cookie: WorkosCursorSessionToken=<userId>%3A%3A<JWT>` で `GET /api/usage-summary` か `POST /api/dashboard/get-current-period-usage`(`Origin: https://cursor.com` が要る)。CodexBar・OpenUsage・cursor-usage が使う(報告)。Cookie を手で貼るので、期限切れのたびに貼り直しになる。
- **案C(最小): 使用率は取らず、枠切れだけ記録する。** 月次の枠が切れると cursor は `ActionRequiredError: … You're out of usage` を出し、`cursor-role.cmd` の終了コードは 69 になる(`03_tools/cursor-agent.md`)。この終了コードを `cursor-role.ps1` からイベントとして残す。% も残りも見えず、切れたあとにしか分からない。ログインの手間は無い。

### 値の読み方の注意

- **使用率は `planUsage.totalPercentUsed` を使う(CLI の `/usage` と同じ)。** CLI は `totalPercentUsed` があればそれを表示し、無いときだけ `includedSpend / limit × 100` にする(バンドルの関数 `d()`、コード読解)。内訳は `autoPercentUsed`・`apiPercentUsed`、リセット日は `billingCycleEnd`。実測(2026-12-10)は 75.6・81.5・16.2 で、CLI の文言「You've used 76% of your included total usage」「…16% of your included API usage」と一致した。
- **自分で `totalSpend / limit` を計算してはいけない。** 同じ応答で `totalSpend` 37415、`includedSpend` 2000、`bonusSpend` 35415(`totalSpend = includedSpend + bonusSpend`)、`limit` 2000(Pro の月額 $20 に当たる cents)だった。`totalSpend / limit` は 18.7、`includedSpend / limit` は 1.0 で、どちらも CLI の 76% に合わない。ボーナス分の扱いは分からず、どの割り算が「正しい」かは決められない。モニターは Cursor が表示する `totalPercentUsed` を写し、生の spend 系(`totalSpend`・`includedSpend`・`bonusSpend`・`limit`・`remainingBonus`)も一緒に記録して、意味が分かったときに再計算できるようにする。フォーラムのバグ報告(2026-08)には、1288/2000 のとき `totalPercentUsed` が約3.7になった例があり、職員は別の内部指標で単純な割り算と一致しないと述べた。
- **`displayMessage` の文面は枠切れの判定に使わない。** 実測では `displayMessage` が「You've hit your usage limit」なのに、`totalPercentUsed` は 76%、`autoModelSelectedDisplayMessage` は「You've used 76% of your included total usage」だった。何の上限に達した意味なのかは分からない。CLI の `/usage` が組み立てるのは `included`(3つの率)と `onDemand`(オンデマンドの使用額と上限)で、`displayMessage` は出てこない(コード読解)。
- **型と単位**(実測): `billingCycleStart`・`billingCycleEnd` はミリ秒エポックの**文字列**(実測の請求サイクルは 2026-11-19 22:14:55 JST から 2026-12-19 22:14:55 JST の30日)。金額は cents と読める。率は百分率(75.6 など)。値が 0 のときにフィールドが省略されるかは未確認。
- アカウントの形が分かれうる。報告では、2026-11-30 に Cursor が Grok Build になり、統合アカウントは `membershipType` が `unified_*` で週次の共有プールになる。形が違うのでパースの分岐が要る。手元で裏が取れたのは、`cursor.com/docs/api` が 308 で `docs.grok.com` へ移ることと、CLI のヘルプに `GROK_BUILD_API_KEY` があること。この PC のアカウントが統合済みかは未確認(`subscriptionTier` は Pro)。
- 既存の OSS: [steipete/CodexBar](https://github.com/steipete/CodexBar)(macOS・Linux、2026-12-09 更新)。PyPI の cursor-usage は Windows 対応だが、cursor-agent の `auth.json` の `accessToken` を読む作りなので、トークンが入っていない現行の版では動かないはず(推測)。janekbaraniewski/openusage は IDE の `state.vscdb` を読むが、IDE を消してあるので使えない。Dwtexe/cursor-stats は 2026-03 にアーカイブ済み。

## 載せ方に効くこと

- 3つの値の形が違う。claude は使用率(%)、agy は残量率(0〜1)、cursor は使用額と上限(cents)。時刻も、claude は年なしの `Dec 10, 6pm (Asia/Tokyo)`、agy は ISO 8601 UTC、cursor はミリ秒エポックの文字列(実測)。共通の形(サービス・窓の種類・使用率・リセット時刻・観測時刻)に直す変換は、外部との境界で形が変わると静かに壊れる箇所なので、テストを書く価値がある(パーサの入力は上の実測の出力をそのまま使える)。
- 枠の窓が違う: claude と agy は 5時間+週次、cursor は月次(請求サイクル)。
- 面を足す判定(`docs/decisions.md` の冒頭): 読み取り専用の導出物で、使う場面が具体的に特定できていれば足してよい。その場面は本人の決定で、未決(例: queue-task の投入判断の確認用か、枠の消費を眺めるためか)。取得頻度は30分に決めた(下の「実装」)。画面の決定は `docs/decisions.md` の「利用枠モーダル」。

## 実装(収集側。2026-12-10)

- **テーブル**: `usage_windows`(`supabase/migrations/20261210120000_add_usage_windows.sql`)。(サービス, 窓)につき1行の**最新値だけ**。履歴は持たない(消費ペースを見る場面が具体的になったら足す)。権限は authenticated が SELECT のみ、書けるのは service_role だけ(`supabase/db-tests/usage-windows.db.test.ts`)。Supabase の既定の権限は authenticated に ALL を付けるので、書き込みのポリシーが無い RLS だけに頼ると UPDATE / DELETE が黙って 0 行になる。migration で authenticated からも REVOKE して SELECT だけ付け直した。
- **失敗の持ち方**: 取れなかった回は値と `observed_at` を動かさず、そのサービスの行の `attempted_at` と `last_error`(分類コードだけ)を書く。画面は最後に成功した値と「Nm前」だけを出し、`last_error` は読まない(本人の決定。`docs/decisions.md` の「利用枠モーダル」)。取れていない値を 0% に見せない。`last_error` は調査用に DB へ残る。コードは `scraper/usage_store.py` の `ERROR_CODES`。
- **一度も成功していないサービス**(cursor のログイン前など)は書き込み先の行が無いので、`window_key='no_data'`・`used_percent` と `observed_at` が NULL・`last_error` に理由、の印の行を置く。そのサービスが初めて成功したら収集スクリプトが消す。値と観測時刻は一組、値の無い行は理由が必須、を CHECK で守る(cursor の review 役の指摘 2026-12-10 で足した。それまでは PATCH だけで、最初の失敗が DB に残らなかった)。画面は `no_data` の行を窓として出さず、一度も成功していないサービスのカードは理由なしの「未取得」と出す(理由は画面には出ない。知りたい人が DB の `last_error` を直接読む)。
- **コード**: `scraper/run_usage.py`(入口。3ソースを独立に取り、1つ失敗しても他は書く)、`usage_parsers.py`(3つの出力を行に直す。外部の出力の形が変わると静かに壊れる境界なので、読めない形は 0 にせず `ParseError`)、`usage_cursor.py`(cursor の専用ログイン・DPAPI のトークン保管・更新・取得)、`usage_store.py`(PostgREST への書き込み)。テストは `scraper/tests/test_usage_*.py` と `test_run_usage.py`。パーサのテストの入力は、この文書に載せた実測の出力そのもの。
- **使い方**:

  ```powershell
  # 取って表示するだけ(DB に書かない)
  scraper\.venv\Scripts\python.exe -X utf8 scraper\run_usage.py --dry-run
  # cursor のログインを作る(ブラウザで承認が1回要る。--probe は更新の連鎖を実測してから保存する)
  scraper\.venv\Scripts\python.exe -X utf8 scraper\run_usage.py cursor-login --probe
  # 定期実行のタスクを登録する(本番に migration を適用したあと。間隔の既定は30分)
  pwsh -NoProfile -ExecutionPolicy Bypass -File scraper\register-usage-task.ps1
  ```

- **取得の間隔は30分**(2026-12-10)。画面は古さの判定をせず「Nm前」だけを出し、失敗した回は値を更新しない(本人の決定)ので、本人は「何時間も前なら失敗」と読む。その読み方が効くよう、正常時の古さを30分以内に収める。claude の使用量エンドポイントはレート制限される(公式文書)が上限値は測っていない。1日48回で足りるかは未確認で、失敗が増えたら `-IntervalMinutes` で広げる。
- **claude と agy は CLI を子プロセスで呼ぶ**。`pythonw.exe`(窓なし)から呼ぶので `CREATE_NO_WINDOW` を付け、作業ディレクトリは temp にして claude がリポジトリの設定やフックを拾わないようにする。claude の呼び出しは約5秒、agy は即時、cursor は数回の HTTP。
- **cursor のトークンは `~/.monocore/cursor-usage-auth.dat`**(DPAPI)。ログやエラーメッセージにはトークンを出さない(例外は HTTP ステータスと分類コードだけを持つ)。消すと `auth_missing` になり、`cursor-login` で作り直す。
