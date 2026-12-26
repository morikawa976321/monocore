# チャット欄のブリッジ(chat_bridge.py)を 1 分おきに起動するタスクを登録する。
#
# ■ 実行方法
#     pwsh -NoProfile -ExecutionPolicy Bypass -File .\register-task.ps1
#     pwsh -NoProfile -ExecutionPolicy Bypass -File .\register-task.ps1 -Unregister
#
# ■ 登録すると起きること
#     monocore にログインした本人がチャット欄に書いた発言が、この PC の Claude Code に渡るようになる
#     (届く範囲は docs/chat.md「安全」)。止めるときは -Unregister。発言は表に溜まるだけになる。
#
# ■ 登録の前に
#     1. 本番に chat_messages が無いと、毎回の問い合わせが失敗する。migration の適用(docs/database.md)が先。
#     2. この PC に ~/.monocore/config.json(envs.remote と user_id)と、Claude Code のログインが要る。
#
# ■ 1 分おきに --for 70 を起動する理由
#     常駐させると、落ちても気づけない(scraper/register-task.ps1 と同じ理由)。決まった時間だけ見張って終わる形なら、
#     落ちた回は次の 1 分で戻る。タスクスケジューラの繰り返しは 1 分が下限なので、これより細かくはできない。
#
# ■ 回から回へ、空白を作らずに引き継ぐ(MultipleInstances Parallel と --for 70)
#     新しい回は、前の回が働いている間、ブリッジのロックファイルが空くのを待ち、空いたらすぐ引き継ぐ(chat_bridge.py の
#     acquire_lock)。前の回は 70 秒見張るので、次の回が起動して待ち始めてから、約 10 秒重なる(10 秒は置いた値)。
#     同時に働くのは常に 1 つで、待っている回は問い合わせをしない。
#     2026-12-27 までは --for 55 と MultipleInstances IgnoreNew だった。返事を書いている最中に分が変わると、その分の起動が
#     捨てられ、書き終えた回もすぐ終わるので、次の起動まで誰も発言を見ていなかった(手元で実測: 35 秒。最大で約 1 分)。
#
# ■ Python は scraper/.venv の pythonw.exe を借りる
#     ブリッジは標準ライブラリしか使わないが、窓を出さない pythonw.exe が要る(理由は scraper/register-task.ps1)。
#     scraper の 2 つのタスクがタスクスケジューラから動かしているものを、そのまま使う。
#     Claude Code は chat_bridge.py が CREATE_NO_WINDOW で子プロセスとして呼ぶので、窓は出ない。
#
# ■ このファイルは UTF-8 BOM 付きで保存すること(scraper/register-task.ps1 と同じ理由。Windows PowerShell 5.1 対策)。
param(
    [string]$TaskName = "Monocore_ChatBridge",
    [switch]$Unregister
)

$ErrorActionPreference = "Stop"

$WorkDir = $PSScriptRoot
$PythonWExe = Join-Path (Split-Path $WorkDir -Parent) "scraper\.venv\Scripts\pythonw.exe"
$Script = Join-Path $WorkDir "chat_bridge.py"
$Config = Join-Path $env:USERPROFILE ".monocore\config.json"
$CurrentUser = "$env:USERDOMAIN\$env:USERNAME"

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "既存のタスクを解除しました: $TaskName"
}
if ($Unregister) {
    return
}

if (-not (Test-Path $PythonWExe)) {
    throw "pythonw.exe が見つかりません: $PythonWExe (先に scraper/.venv を作成してください)"
}
if (-not (Test-Path $Config)) {
    throw "設定ファイルが見つかりません: $Config (envs.remote と user_id が要る)"
}

# ブリッジは既定で本番(--env remote)を向く。
$action = New-ScheduledTaskAction -Execute $PythonWExe -Argument "-X utf8 `"$Script`" --for 70" -WorkingDirectory $WorkDir

# ログオン時に1回 + 0時起点で 1 分ごと。RepetitionDuration を省くと無期限になる。
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 1))
)

# MultipleInstances Parallel: 前の回が働いていても次の回を起こす(引き継ぎは上の説明)。
# ExecutionTimeLimit: 1回の返事は 5 分で打ち切られる(chat_bridge.py の REPLY_TIMEOUT_SECONDS)。続けて届いた発言を
# 順に答える分の余裕を見て 30 分にした(置いた値。測って決めた値ではない)。
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances Parallel `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

$principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Description "monocore: チャット欄の発言を 1 分おきに見て、この PC の Claude Code に渡し、返事を chat_messages に書く" `
    -Action $action `
    -Trigger $triggers `
    -Settings $settings `
    -Principal $principal | Out-Null

Write-Host "登録しました: $TaskName (1 分ごと)"
Write-Host "  実行: $PythonWExe -X utf8 `"$Script`" --for 70"
Write-Host "  ログ: $(Join-Path $env:USERPROFILE '.monocore\chat-bridge\bridge.log')"
