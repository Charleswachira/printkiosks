$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:LOCALAPPDATA 'PrintKiosk'
$Agent = Join-Path $Root 'PrintKiosk-Agent.ps1'
$Config = Join-Path $Root 'connection.json'
if (-not (Test-Path -LiteralPath $Agent)) { throw "The PrintKiosk agent is missing: $Agent" }
if (-not (Test-Path -LiteralPath $Config)) { throw "The pairing configuration is missing: $Config" }
$TaskPath = '\'
$TaskName = 'PrintKiosk - Laptop Connector'
$PowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$Argument = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $Agent + '" -Background'
$Action = New-ScheduledTaskAction -Execute $PowerShell -Argument $Argument
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User ([Security.Principal.WindowsIdentity]::GetCurrent().Name)
$Principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 8 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Description 'PrintKiosk shop-laptop printer discovery and approved print-job connector.' -Force | Out-Null
$LogPath = Join-Path $Root 'logs\connector.log'
$StartedAt = Get-Date
try { Start-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath } catch { Write-Warning ('Could not start the scheduled connector immediately: ' + $_.Exception.Message) }
Write-Host ''
Write-Host 'PRINTKIOSK BACKGROUND CONNECTOR INSTALLED' -ForegroundColor Green
Write-Host 'The connector runs in the signed-in Windows user session to access the printer queues assigned to this Windows account.'
Write-Host 'Waiting for the first Windows scan and Supabase heartbeat result...' -ForegroundColor Cyan
$Deadline = (Get-Date).AddSeconds(30)
$FirstResultFound = $false
while ((Get-Date) -lt $Deadline -and -not $FirstResultFound) {
  if (Test-Path -LiteralPath $LogPath) {
    try {
      $LogItem = Get-Item -LiteralPath $LogPath -ErrorAction Stop
      if ($LogItem.LastWriteTime -ge $StartedAt.AddSeconds(-2)) {
        $LogLines = @(Get-Content -LiteralPath $LogPath -ErrorAction Stop)
        $FirstResultFound = [bool]($LogLines | Select-String -Pattern 'Windows printer scan complete|Windows printer discovery problem|CONNECTOR STARTUP ERROR|Connection problem:|Supabase heartbeat accepted' | Select-Object -Last 1)
      }
    } catch { }
  }
  if (-not $FirstResultFound) { Start-Sleep -Seconds 1 }
}
if ($FirstResultFound) {
  Write-Host ''
  Write-Host 'FIRST CONNECTOR DIAGNOSTICS' -ForegroundColor Cyan
  Write-Host '---------------------------------------------'
  Get-Content -LiteralPath $LogPath -Tail 70 | ForEach-Object { Write-Host $_ }
  Write-Host '---------------------------------------------'
} else {
  Write-Host 'The task was installed, but no first scan result appeared within 30 seconds.' -ForegroundColor Yellow
  try {
    $TaskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath $TaskPath -ErrorAction Stop
    Write-Host ('Task last result: {0} · last run: {1}' -f $TaskInfo.LastTaskResult,$TaskInfo.LastRunTime)
  } catch { Write-Host ('Task status could not be read: ' + $_.Exception.Message) }
  Write-Host ('Check the diagnostic log: ' + $LogPath)
}
Write-Host ''
Write-Host 'The connector starts automatically whenever this Windows account signs in.'
Write-Host ('Diagnostic log: ' + $LogPath)
Write-Host 'To stop it, open Task Scheduler → Task Scheduler Library → PrintKiosk - Laptop Connector.'
$RemoveScript = Join-Path -Path $Root -ChildPath 'Remove-PrintKiosk-Connector.ps1'
Write-Host ('To remove auto-start later, run: {0}' -f $RemoveScript)
Write-Host ''
