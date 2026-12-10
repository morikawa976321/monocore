# 利用枠(claude / agy / cursor)を定期に取って Supabase へ反映するタスクを登録する。
#
# ■ 実行方法
#     pwsh -NoProfile -ExecutionPolicy Bypass -File .\register-usage-task.ps1
#     pwsh -NoProfile -ExecutionPolicy Bypass -File .\register-usage-task.ps1 -IntervalMinutes 30
#     pwsh -NoProfile -ExecutionPolicy Bypass -File .\register-usage-task.ps1 -Unregister
#
# ■ 登録の前に
#     1. 本番に usage_windows が無いと、毎回の保存が失敗する。migration の適用(docs/database.md)が先。
#     2. cursor は専用ログインが要る(人の承認が1回): `python run_usage.py cursor-login --probe`。
#        ログインが無い間も claude と agy は取れ、cursor だけ last_error='auth_missing' になる。
#
# ■ 間隔(既定15分)は初期値で、測って決めたものではない
#     claude の使用量エンドポイントはレート制限される(公式文書)ので密にはしない、というだけ。
#     5時間枠と週次・月次が主なので、画面の鮮度に困ったら -IntervalMinutes で変える(再登録で置き換わる)。
#
# ■ このファイルは UTF-8 BOM 付きで保存すること(register-task.ps1 と同じ理由。Windows PowerShell 5.1 対策)。
#
# ■ pythonw.exe を直接 Execute する理由・ワンショットにする理由は register-task.ps1 と同じ。
#   claude / agy は run_usage.py が CREATE_NO_WINDOW で子プロセスとして呼ぶので、窓は出ない。
param(
    [string]$TaskName = "Monocore_UsageCollector",
    [int]$IntervalMinutes = 15,
    [switch]$Unregister
)

$ErrorActionPreference = "Stop"

$WorkDir = $PSScriptRoot
$PythonWExe = Join-Path $WorkDir ".venv\Scripts\pythonw.exe"
$Script = Join-Path $WorkDir "run_usage.py"
$CurrentUser = "$env:USERDOMAIN\$env:USERNAME"

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "既存のタスクを解除しました: $TaskName"
}
if ($Unregister) {
    return
}

if ($IntervalMinutes -lt 5) {
    throw "IntervalMinutes は 5 以上にしてください(claude の使用量エンドポイントはレート制限される)"
}
if (-not (Test-Path $PythonWExe)) {
    throw "pythonw.exe が見つかりません: $PythonWExe (先に .venv を作成してください)"
}

$action = New-ScheduledTaskAction -Execute $PythonWExe -Argument "`"$Script`"" -WorkingDirectory $WorkDir

# ログオン時に1回 + 0時起点で IntervalMinutes ごと。RepetitionDuration を省くと無期限になる。
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes))
)

# MultipleInstances IgnoreNew: 前の回が長引いても二重に走らせない。
# ExecutionTimeLimit 10分: CLI の呼び出しは1本90秒で打ち切る(run_usage.py)ので、3本でも十分に収まる。
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

$principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName $TaskName `
    -Description "monocore: claude / agy / cursor の利用枠を $IntervalMinutes 分ごとに取り、Supabase の usage_windows を更新する" `
    -Action $action `
    -Trigger $triggers `
    -Settings $settings `
    -Principal $principal | Out-Null

Write-Host "登録しました: $TaskName ($IntervalMinutes 分ごと)"
Write-Host "  実行: $PythonWExe `"$Script`""
Write-Host "  ログ: $(Join-Path $WorkDir 'logs\scraper.log')"
