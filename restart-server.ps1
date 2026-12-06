# Restart the India Stock Scanner server (the scheduled task) so it runs the latest code.
# Double-click restart.cmd, or run:  powershell -ExecutionPolicy Bypass -File restart-server.ps1 [-Force]
# -Force restarts even while a scan is running (the scan is cut off and starts again later).
param([switch]$Force)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $root 'logs\server.log'
$taskPath = '\IndiaStockScanner\'; $taskName = 'Server'
$linkFile = Join-Path $root 'config\remote.json'

function Say($text, $color = 'Gray') { Write-Host $text -ForegroundColor $color }

if (-not (Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue)) {
  Say 'The scheduled task \IndiaStockScanner\Server is not installed. Run install-schedule.ps1 first.' Red
  exit 1
}

# 1) do not cut off a scan by accident
try {
  $status = Invoke-RestMethod http://localhost:4500/api/status -TimeoutSec 5
  if ($status.job.running -and -not $Force) {
    Say "A scan is running ($([int]($status.job.frac * 100))%: $($status.job.msg))." Yellow
    $answer = Read-Host 'Restart anyway and cut it off? Type y to restart, anything else to cancel'
    if ($answer -ne 'y') { Say 'Cancelled. Nothing was changed.'; exit 0 }
  }
} catch { Say 'The server is not answering right now. Starting it.' Yellow }

# 2) stop this app's server (stopping the task alone can leave node running)
$procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*india-stock-scanner\src\server.js*' })
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
Say "Stopped $($procs.Count) server process(es)."
Stop-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

# 3) start it again through the task, so it keeps running after this window closes
Start-ScheduledTask -TaskPath $taskPath -TaskName $taskName
Say 'Starting...'
$up = $false
for ($i = 0; $i -lt 30 -and -not $up; $i++) {
  Start-Sleep -Seconds 1
  try { $up = (Invoke-WebRequest http://localhost:4500/ -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { }
}
if (-not $up) {
  Say 'The server did not come up within 30 seconds. Last log lines:' Red
  if (Test-Path $log) { Get-Content $log -Tail 5 }
  exit 1
}
Say 'Server is running at http://localhost:4500' Green
if (Test-Path $log) { Say ('Log: ' + (Get-Content $log -Tail 1)) }

# 4) check the permanent link (303 = it answers and asks for the password, which is correct)
$link = $null
try { $link = (Get-Content $linkFile -Raw | ConvertFrom-Json).url } catch { }
if (-not $link) { $link = 'https://stock-scanner.tail13d720.ts.net' }
try {
  $code = (Invoke-WebRequest $link -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction SilentlyContinue).StatusCode
} catch { $code = $_.Exception.Response.StatusCode.value__ }
if ($code -in 200, 302, 303) { Say "Link is working: $link" Green }
else { Say "Link did not answer as expected ($code): $link. Check that Tailscale is running." Yellow }
