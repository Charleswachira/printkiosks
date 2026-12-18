$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:LOCALAPPDATA 'PrintKiosk'
$Agent = Join-Path $Root 'PrintKiosk-Agent.ps1'
$Config = Join-Path $Root 'connection.json'
$LogFolder = Join-Path $Root 'logs'
$LogFile = Join-Path $LogFolder 'connector.log'
if (-not (Test-Path -LiteralPath $Agent)) { throw "The PrintKiosk agent is missing: $Agent" }
if (-not (Test-Path -LiteralPath $Config)) { throw "The pairing configuration is missing: $Config" }
if (-not (Test-Path -LiteralPath $LogFolder)) { New-Item -ItemType Directory -Path $LogFolder -Force | Out-Null }
function Write-InstallLog([string]$Message) {
  try { Add-Content -LiteralPath $LogFile -Value (('[{0}] INSTALLER · {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'),$Message)) -Encoding UTF8 } catch { }
}

# Validate the saved configuration without ever printing its pairing secret.
$SavedConfig = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($field in @('supabaseUrl','supabaseAnonKey','deviceId','agentSecret')) {
  if (-not $SavedConfig.$field) { throw "The saved pairing configuration is missing $field. Do not create another QR yet; check the approved setup file." }
}
$devicePrefix = ([string]$SavedConfig.deviceId).Substring(0,[Math]::Min(8,([string]$SavedConfig.deviceId).Length))
Write-InstallLog ("Starting connector refresh for approved device {0}." -f $devicePrefix)

$TaskPath = '\'
$TaskName = 'PrintKiosk - Laptop Connector'
$PowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$AgentFullPath = [IO.Path]::GetFullPath($Agent)
$AgentPattern = [regex]::Escape($AgentFullPath)

# The old scheduled task used MultipleInstances=IgnoreNew. Stop it first so an
# older process cannot keep stale in-memory pairing credentials after updates.
try {
  Stop-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue
  Write-InstallLog 'Requested stop of the previous scheduled connector task.'
} catch { Write-InstallLog ('Previous task stop returned: ' + $_.Exception.Message) }
Start-Sleep -Seconds 2

# Stop only PowerShell processes whose command line runs this exact agent file.
# Do not terminate unrelated PowerShell sessions or the current installer.
try {
  $oldProcesses = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | Where-Object {
    $_.ProcessId -ne $PID -and $_.Name -match '(?i)^powershell(\.exe)?$' -and $_.CommandLine -and $_.CommandLine -match $AgentPattern
  })
  foreach ($process in $oldProcesses) {
    try {
      Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction Stop
      Write-InstallLog ("Stopped previous connector process PID {0}." -f $process.ProcessId)
    } catch { Write-InstallLog ("Could not stop previous connector PID {0}: {1}" -f $process.ProcessId,$_.Exception.Message) }
  }
} catch { Write-InstallLog ('Could not enumerate old connector processes: ' + $_.Exception.Message) }
Start-Sleep -Seconds 3
try {
  $remainingProcesses = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | Where-Object {
    $_.ProcessId -ne $PID -and $_.Name -match '(?i)^powershell(\.exe)?$' -and $_.CommandLine -and $_.CommandLine -match $AgentPattern
  })
  if ($remainingProcesses.Count -gt 0) {
    throw 'An older PrintKiosk connector process is still running. The new connector was not started to avoid mixing pairing credentials. Close the old PowerShell connector or restart Windows, then run the repair file again.'
  }
} catch {
  if ($_.Exception.Message -like 'An older PrintKiosk connector process is still running*') { throw }
  throw ('Could not safely verify that the previous connector stopped: ' + $_.Exception.Message)
}

$Argument = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $AgentFullPath + '" -Background'
$Action = New-ScheduledTaskAction -Execute $PowerShell -Argument $Argument
$CurrentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser
$Principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 8 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Description 'PrintKiosk shop-laptop hardware inventory, printer discovery and approved print-job connector.' -Force | Out-Null
Write-InstallLog 'Updated the scheduled task to use the current connector script.'
$logStartTime = (Get-Date).AddSeconds(-1)
Start-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath
Write-InstallLog 'Requested start of the refreshed background connector.'

# Wait for the first diagnostics and the first Supabase response so setup does
# not report success merely because Windows accepted the scheduled task.
$freshLines = @()
$firstHeartbeatLine = $null
$deadline = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $deadline -and -not $firstHeartbeatLine) {
  if (Test-Path -LiteralPath $LogFile) {
    $tail = @(Get-Content -LiteralPath $LogFile -Tail 220 -ErrorAction SilentlyContinue)
    $freshLines = @($tail | Where-Object {
      if ($_ -match '^\[(?<stamp>\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]') {
        try { [datetime]::ParseExact($Matches.stamp,'yyyy-MM-dd HH:mm:ss',[Globalization.CultureInfo]::InvariantCulture) -ge $logStartTime }
        catch { $false }
      } else { $false }
    })
    $firstHeartbeatLine = $freshLines | Where-Object { $_ -match 'INITIAL CONNECTOR HEARTBEAT ACCEPTED BY SUPABASE|PRINTER INVENTORY REPORT ACCEPTED|FULL WINDOWS DIAGNOSTICS ACCEPTED BY SUPABASE|Supabase heartbeat accepted|Connection problem:' } | Select-Object -Last 1
  }
  if (-not $firstHeartbeatLine) { Start-Sleep -Seconds 1 }
}

Write-Host ''
Write-Host 'PRINTKIOSK BACKGROUND CONNECTOR REFRESHED' -ForegroundColor Green
Write-Host ('Approved device ID: ' + $devicePrefix + '…')
Write-Host 'Older connector instances were stopped and the current background task was started.'
Write-Host 'No new phone QR approval was created or requested.'
Write-Host ''
Write-Host 'FIRST CONNECTOR DIAGNOSTICS' -ForegroundColor Cyan
Write-Host '---------------------------------------------'
if ($freshLines.Count -gt 0) {
  $freshLines | Select-Object -Last 55 | ForEach-Object { Write-Host $_ }
} else {
  Write-Host 'The new agent has not written its first scan yet. Open the diagnostic log below.'
}
if (-not $firstHeartbeatLine) {
  Write-Host 'No printer inventory acceptance or Supabase error was logged within 60 seconds. The connector may still be scanning; open the log and check for the next report line.' -ForegroundColor Yellow
} elseif ($firstHeartbeatLine -match 'INITIAL CONNECTOR HEARTBEAT ACCEPTED BY SUPABASE|PRINTER INVENTORY REPORT ACCEPTED|FULL WINDOWS DIAGNOSTICS ACCEPTED BY SUPABASE|Supabase heartbeat accepted') {
  Write-Host 'The admin report was accepted by Supabase.' -ForegroundColor Green
} else {
  Write-Host 'The first report was rejected. The exact response is shown above; do not create another pairing QR.' -ForegroundColor Yellow
}
Write-Host '---------------------------------------------'
Write-Host ('Diagnostic log: ' + $LogFile)
Write-Host 'The printer inventory is sent first. Extended hardware diagnostics may continue in the background and upload when collection finishes.'
$RemoveScript = Join-Path -Path $Root -ChildPath 'Remove-PrintKiosk-Connector.ps1'
Write-Host ('To remove auto-start later, run: {0}' -f $RemoveScript)
Write-Host ''
