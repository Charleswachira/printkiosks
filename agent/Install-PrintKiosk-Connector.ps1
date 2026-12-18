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
try { Start-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath } catch { }
Write-Host ''
Write-Host 'PRINTKIOSK BACKGROUND CONNECTOR INSTALLED' -ForegroundColor Green
Write-Host 'The connector runs in the signed-in Windows user session to access the printer queues associated with this account.'
Write-Host 'It will start automatically whenever this Windows account signs in.'
Write-Host ('Diagnostic log: ' + (Join-Path $Root 'logs\connector.log'))
Write-Host 'To stop it, open Task Scheduler → Task Scheduler Library → PrintKiosk - Laptop Connector.'
$RemoveScript = Join-Path -Path $Root -ChildPath 'Remove-PrintKiosk-Connector.ps1'
Write-Host ('To remove auto-start later, run: {0}' -f $RemoveScript)
Write-Host ''
