# Installs a Windows scheduled task for the current user (no admin rights needed):
#   IndiaStockScanner\Server - runs the scanner (http://localhost:4500) hidden in the background.
#     Starts at every log-on and every weekday at 08:30 IST, so the pre-open plan (08:45) and live
#     intraday signals (from 09:30) are ready. If it is already running, nothing new starts.
#     It keeps running (no time limit) and restarts automatically if it crashes.
#     Output goes to logs\server.log in this folder.
# Re-run this script any time; it replaces the old task. Remove with: .\install-schedule.ps1 -Uninstall
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$folder = '\IndiaStockScanner\'
$name = 'Server'

foreach ($n in $name, 'Tunnel') {
  if (Get-ScheduledTask -TaskPath $folder -TaskName $n -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskPath $folder -TaskName $n -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskPath $folder -TaskName $n -Confirm:$false
  }
}
# Stopping a task ends conhost but can leave its node (and cloudflared) child running; stop only this app's ones.
$mine = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -like "*$root\src\server.js*" -or $_.CommandLine -like "*$root\src\tunnel.js*" }
foreach ($p in $mine) {
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.ProcessId) AND Name='cloudflared.exe'" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
if ($Uninstall) { Write-Host 'India Stock Scanner scheduled tasks removed.'; return }

if (-not (Test-Path (Join-Path $root 'node_modules\lightweight-charts'))) {
  Write-Host 'Installing the chart library (first run only)...'
  Push-Location $root; try { npm install --no-audit --no-fund | Out-Null } finally { Pop-Location }
}

$node = (Get-Command node -ErrorAction Stop).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
# conhost --headless runs node without a console window popping up.
$conhost = "$env:SystemRoot\System32\conhost.exe"
$action = New-ScheduledTaskAction -Execute $conhost -Argument "--headless `"$node`" `"$root\src\server.js`" --log" -WorkingDirectory $root

$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$logon.Delay = 'PT1M'   # give the network a minute after log-on
$weekday = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At '08:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskPath $folder -TaskName $name -Action $action -Trigger @($logon, $weekday) `
  -Settings $settings -Principal $principal `
  -Description 'India Stock Scanner: NSE intraday + swing trade plan on http://localhost:4500 (logs in logs\server.log).' | Out-Null

# ---- Phones / other devices ----
# The permanent public link is Tailscale Funnel (configured once with: tailscale funnel --bg 4500).
# Tailscale keeps it running across restarts, so no task is needed. Link: see config\remote.json.
# (The old Cloudflare quick-tunnel task 'Tunnel' is removed above if present; src\tunnel.js remains as a fallback.)

$info = Get-ScheduledTask -TaskPath $folder -TaskName $name | Get-ScheduledTaskInfo
Write-Host ("Installed {0}{1}  next run: {2}" -f $folder, $name, $info.NextRunTime)
Write-Host 'Open http://localhost:4500 in your browser. Start it right now with:'
Write-Host "  Start-ScheduledTask -TaskPath '$folder' -TaskName '$name'"
