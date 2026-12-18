$ErrorActionPreference = 'Stop'
$ProjectRef = 'ptkstyazbtzjqfcglunu'

Write-Host ''
Write-Host 'PRINTKIOSK · DATABASE + DARAJA SETUP' -ForegroundColor Cyan
Write-Host 'This script configures Daraja secrets and deploys the three secure Edge Functions.'
Write-Host 'It intentionally does not run supabase db push: this project already has live schema history that is not fully bundled in this repository.'
Write-Host 'It does not delete, reset, or recreate your existing PrintKiosk business data.'
Write-Host ''

if (-not (Get-Command supabase -ErrorAction SilentlyContinue)) {
  Write-Host 'Supabase CLI was not found.' -ForegroundColor Yellow
  Write-Host 'Install it first: https://supabase.com/docs/guides/cli/getting-started'
  Write-Host 'Then open PowerShell in this extracted folder and run this script again.'
  exit 1
}

function Read-SecretText([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

Write-Host 'STEP 1 / 4 · Check Supabase CLI authentication' -ForegroundColor Cyan
& supabase projects list *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host 'The CLI is not authenticated. Create a Supabase Personal Access Token at:' -ForegroundColor Yellow
  Write-Host 'https://supabase.com/dashboard/account/tokens'
  & supabase login
  if ($LASTEXITCODE -ne 0) { throw 'Supabase CLI login did not complete.' }
} else {
  Write-Host 'Existing Supabase CLI login is ready.' -ForegroundColor Green
}

Write-Host ''
Write-Host 'STEP 2 / 4 · Link the existing project' -ForegroundColor Cyan
Write-Host 'Supabase may ask for the database password you created for this project.'
& supabase link --project-ref $ProjectRef
if ($LASTEXITCODE -ne 0) { throw 'Could not link the existing Supabase project.' }

Write-Host ''
Write-Host 'STEP 3 / 4 · Preserve the existing database schema' -ForegroundColor Cyan
Write-Host 'The required shop-desk QR and R10.3 laptop-command migrations have already been applied to the connected project.' -ForegroundColor Green
Write-Host 'No database push, reset, table recreation or data migration will be run by this deployment script.'

Write-Host ''
Write-Host 'STEP 4 / 4 · Configure Daraja credentials' -ForegroundColor Cyan
Write-Host 'Use the credentials issued by your Safaricom Daraja app / business account.'
$consumerKey = Read-Host 'Daraja Consumer Key'
$consumerSecret = Read-SecretText 'Daraja Consumer Secret'
$shortcode = Read-Host 'M-Pesa Business Shortcode (Paybill or Till digits)'
$passkey = Read-SecretText 'Daraja Lipa na M-Pesa Passkey'
$environment = Read-Host 'Environment (sandbox or production) [sandbox]'
if ([string]::IsNullOrWhiteSpace($environment)) { $environment = 'sandbox' }
$environment = $environment.Trim().ToLowerInvariant()
if ($environment -notin @('sandbox','production')) { throw 'Environment must be sandbox or production.' }
$transactionType = Read-Host 'Transaction type (CustomerPayBillOnline or CustomerBuyGoodsOnline) [CustomerPayBillOnline]'
if ([string]::IsNullOrWhiteSpace($transactionType)) { $transactionType = 'CustomerPayBillOnline' }
if ($transactionType -notin @('CustomerPayBillOnline','CustomerBuyGoodsOnline')) { throw 'Transaction type must match the shortcode you use.' }
if ([string]::IsNullOrWhiteSpace($consumerKey) -or [string]::IsNullOrWhiteSpace($consumerSecret) -or [string]::IsNullOrWhiteSpace($shortcode) -or [string]::IsNullOrWhiteSpace($passkey)) {
  throw 'All four Daraja credential fields are required.'
}
if ($shortcode -notmatch '^\d{5,7}$') { throw 'The shortcode should contain 5 to 7 digits.' }

$random = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($random) } finally { $rng.Dispose() }
$callbackToken = ([BitConverter]::ToString($random)).Replace('-', '').ToLowerInvariant()
$envPath = Join-Path $env:TEMP ('printkiosk-mpesa-' + [Guid]::NewGuid().ToString('N') + '.env')
$lines = @(
  "MPESA_CONSUMER_KEY=$consumerKey",
  "MPESA_CONSUMER_SECRET=$consumerSecret",
  "MPESA_SHORTCODE=$shortcode",
  "MPESA_PASSKEY=$passkey",
  "MPESA_ENV=$environment",
  "MPESA_TRANSACTION_TYPE=$transactionType",
  "MPESA_CALLBACK_TOKEN=$callbackToken"
)
try {
  [IO.File]::WriteAllLines($envPath, $lines, [Text.UTF8Encoding]::new($false))
  & supabase secrets set --env-file $envPath --project-ref $ProjectRef --yes
  if ($LASTEXITCODE -ne 0) { throw 'Supabase did not save the Daraja Edge Function secrets.' }
}
finally {
  if (Test-Path $envPath) { Remove-Item -LiteralPath $envPath -Force }
  $consumerSecret = $null; $passkey = $null; $lines = $null
}

Write-Host ''
Write-Host 'Deploying secure M-Pesa functions…' -ForegroundColor Cyan
foreach ($functionName in @('mpesa-stk-push','mpesa-query','mpesa-callback')) {
  & supabase functions deploy $functionName --project-ref $ProjectRef
  if ($LASTEXITCODE -ne 0) { throw "Deploy failed for $functionName. Fix the CLI error and run this script again." }
}

Write-Host ''
Write-Host 'Existing database preserved; Daraja secrets and Edge Functions are deployed.' -ForegroundColor Green
Write-Host 'Next: upload the website contents to the existing GitHub Pages repository, then test with a sandbox payment.'
Write-Host 'Never paste a Daraja secret, Supabase secret key or database password into js/config.js.'
Write-Host ''
Read-Host 'Press Enter to close'
