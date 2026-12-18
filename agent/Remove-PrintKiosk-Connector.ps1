$TaskName = 'PrintKiosk - Laptop Connector'
$TaskPath = '\'
try { Stop-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue } catch { }
try { Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Confirm:$false -ErrorAction SilentlyContinue; Write-Host 'PrintKiosk auto-start has been removed. Your shop, orders and Supabase data are unchanged.' -ForegroundColor Green } catch { Write-Host $_.Exception.Message -ForegroundColor Red }
