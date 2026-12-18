import { APP_CONFIG } from './config.js?v=pk-20261218-r10.3-full-printer-check';
import { initializeSupabase, supabase } from './supabase.js?v=pk-20261218-r10.3-full-printer-check';
import { detectPrintKioskDeviceRole, setPrintKioskDeviceRole, clearPrintKioskDeviceRole } from './device-role.js?v=pk-20261218-r10.3-full-printer-check';

const V = 'pk-20261218-r10.3-full-printer-check';
const $ = selector => document.querySelector(selector);
const startButton = $('#start-pairing');
const downloadButton = $('#download-kit');
const restartButton = $('#restart-pairing');
const stage = $('#pair-stage');
const status = $('#pair-status');

let pairing = null;
let pollTimer = null;
let expiryTimer = null;
let installerBlob = null;
let approvedData = null;
let downloadBusy = false;

const detectedDevice = detectPrintKioskDeviceRole();
const phoneMode = detectedDevice.role === 'phone';
const forcePhoneButton = $('#force-phone-mode');
const forceLaptopButton = $('#force-laptop-mode');
const roleLabel = $('#device-role-label');
const pageEyebrow = $('#pair-page-eyebrow');
const pageHeading = $('#pair-page-heading');
const pageDescription = $('#pair-page-description');
if (phoneMode) {
  if (roleLabel) roleLabel.textContent = 'ADMIN PHONE · SCAN & APPROVE';
  if (pageEyebrow) pageEyebrow.textContent = 'STEP 2 · ADMIN PHONE ONLY';
  if (pageHeading) pageHeading.innerHTML = 'This phone scans<br><em>and approves.</em>';
  if (pageDescription) pageDescription.textContent = 'Use your phone Camera app to scan the temporary pairing QR displayed on the shop laptop. Sign in, confirm the laptop name and approve it. This phone does not create the pairing QR.';
} else {
  if (roleLabel) roleLabel.textContent = 'SHOP LAPTOP · QR CREATOR';
  if (pageEyebrow) pageEyebrow.textContent = 'STEP 1 · START ON THE SHOP LAPTOP';
  if (pageHeading) pageHeading.innerHTML = 'This laptop creates<br><em>the pairing QR.</em>';
  if (pageDescription) pageDescription.textContent = 'Keep this page open on the shop laptop. Your admin phone scans the one-time QR using its Camera app, signs in and approves this computer. The phone never creates the pairing QR.';
}
if (forcePhoneButton) {
  forcePhoneButton.classList.toggle('is-hidden', phoneMode);
  forcePhoneButton.addEventListener('click', () => { try { setPrintKioskDeviceRole('phone'); } catch { } location.reload(); });
}
if (forceLaptopButton) {
  forceLaptopButton.classList.toggle('is-hidden', !phoneMode);
}
const resetRoleButton = $('#reset-device-role');
if (resetRoleButton) resetRoleButton.addEventListener('click', () => { try { clearPrintKioskDeviceRole(); } catch { } location.reload(); });
const roleSource = $('#role-detection-source');
if (roleSource) roleSource.textContent = detectedDevice.source === 'manual' ? 'Role selected manually on this device.' : `Detected from ${detectedDevice.source.replaceAll('-', ' ')} (${detectedDevice.confidence} confidence).`;

function setStatus(message, type = '') {
  status.className = `pair-status${type ? ` is-${type}` : ''}`;
  const text = status.querySelector('span:last-child');
  if (text) text.textContent = message;
}

function bytesHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
function randomHex(size = 32) {
  return bytesHex(crypto.getRandomValues(new Uint8Array(size)));
}
function secureUuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesHex(bytes);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function pairingError(error) {
  const raw = String(error?.message || error?.details || error || 'Unknown pairing error');
  const code = String(error?.code || '');
  if (code === 'PGRST202' || /function .*begin_printkiosk_laptop_pairing.*(not found|schema cache)|could not find the function/i.test(raw)) return 'Supabase is missing the begin_printkiosk_laptop_pairing database function. The QR was generated locally but cannot be activated. The existing pairing database migration/function must be installed before scanning.';
  if (/permission denied|not allowed|row-level security|rls/i.test(raw)) return 'Supabase blocked the laptop-pairing request. Check the pairing RPC permissions and its SECURITY DEFINER / execute grant. The QR is not active.';
  if (/jwt|not authenticated|auth session|invalid token/i.test(raw)) return 'Supabase rejected this pairing session. Open the admin dashboard, sign in as the business owner, then retry pairing from the shop laptop.';
  if (/failed to fetch|networkerror|load failed/i.test(raw)) return 'The laptop could not reach Supabase. Check internet access, then retry. The displayed QR is not active yet.';
  return `Pairing server error (${code || 'no code'}): ${raw}. The QR is not active until the server confirms it.`;
}
function renderPairingQr(url, phase='preparing', detail='Activating secure pairing request…') {
  const svg = makeQrSvg(url);
  stage.innerHTML = `<div class="pair-qr-visual">${svg}<div class="pair-qr-phase ${phase}" role="status">${detail}</div></div>`;
  stage.dataset.pairingState = phase;
}
async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesHex(new Uint8Array(digest));
}
function makeQrSvg(payload) {
  if (!window.PrintKioskQR?.QRCode) throw new Error('The QR generator did not load. Refresh this page.');
  const qr = new window.PrintKioskQR.QRCode(0, window.PrintKioskQR.ErrorCorrectLevel.M);
  qr.addData(payload);
  qr.make();
  const modules = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < modules; y++) {
    for (let x = 0; x < modules; x++) {
      if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${modules + 8} ${modules + 8}" role="img" aria-label="Temporary laptop pairing QR"><rect x="-4" y="-4" width="${modules + 8}" height="${modules + 8}" fill="#fff"/><path d="${path}" fill="#111"/></svg>`;
}
function toBase64Utf8(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

async function buildOneFileInstaller(approval) {
  if (!pairing?.deviceId || !pairing?.agentSecret) {
    throw new Error('This browser no longer has the approved laptop setup in memory. Keep this page open while retrying.');
  }
  const loadText = async (path, label) => {
    const response = await fetch(`${path}?v=${V}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}. Refresh the website and retry.`);
    return (await response.text()).replace(/^\uFEFF/, '');
  };
  let psScript, installerScript, removerScript;
  try {
    [psScript, installerScript, removerScript] = await Promise.all([
      loadText('./agent/PrintKiosk-Agent.ps1', 'The laptop connector'),
      loadText('./agent/Install-PrintKiosk-Connector.ps1', 'The background installer'),
      loadText('./agent/Remove-PrintKiosk-Connector.ps1', 'The connector removal script')
    ]);
  } catch (error) {
    throw new Error(error.message || 'Could not download the Windows connector package. Check the laptop internet connection.');
  }
  if (!psScript.includes('PrintKiosk') || psScript.length < 1000 || !installerScript.includes('Register-ScheduledTask') || !removerScript.includes('Unregister-ScheduledTask')) {
    throw new Error('The Windows connector package is incomplete. Refresh the website and retry.');
  }

  const config = {
    app: 'PrintKiosk', appVersion: V,
    supabaseUrl: APP_CONFIG.supabaseUrl, supabaseAnonKey: APP_CONFIG.supabaseKey,
    deviceId: pairing.deviceId, agentSecret: pairing.agentSecret,
    shopName: approval.shop_name || 'PrintKiosk shop',
    businessName: approval.business_name || '',
    locationId: approval.location_id || null,
    organizationId: approval.organization_id || null
  };
  const payload = toBase64Utf8(JSON.stringify({
    config: JSON.stringify(config, null, 2), script: psScript,
    installer: installerScript, remover: removerScript
  }));
  const chunks = payload.match(/.{1,3000}/g) || [];
  if (!chunks.length) throw new Error('The connector package could not be generated. Press Retry setup download.');

  const unpackCommand = 'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "$f=\'%~f0\';$l=Get-Content -LiteralPath $f;$i=[Array]::IndexOf($l,\':PK_PAYLOAD_BEGIN\');if($i -lt 0){throw \'Setup payload missing\'};$b=($l[($i+1)..($l.Length-1)] -join \'\').Trim();$j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b));$o=ConvertFrom-Json $j;$d=Join-Path $env:LOCALAPPDATA \'PrintKiosk\';New-Item -ItemType Directory -Force -Path $d|Out-Null;[IO.File]::WriteAllText((Join-Path $d \'connection.json\'),[string]$o.config,[Text.UTF8Encoding]::new($false));[IO.File]::WriteAllText((Join-Path $d \'PrintKiosk-Agent.ps1\'),[string]$o.script,[Text.UTF8Encoding]::new($true));[IO.File]::WriteAllText((Join-Path $d \'Install-PrintKiosk-Connector.ps1\'),[string]$o.installer,[Text.UTF8Encoding]::new($true));[IO.File]::WriteAllText((Join-Path $d \'Remove-PrintKiosk-Connector.ps1\'),[string]$o.remover,[Text.UTF8Encoding]::new($true))"';
  const batch = [
    '@echo off', 'setlocal', 'title PrintKiosk - Background connector setup', 'echo.',
    'echo  PRINTKIOSK - LAPTOP SETUP',
    'echo  Installing the approved shop connector in the background.', 'echo.',
    'set "PK_HOME=%LOCALAPPDATA%\\PrintKiosk"',
    'if not exist "%PK_HOME%" mkdir "%PK_HOME%"',
    unpackCommand,
    'if errorlevel 1 (echo. & echo Setup could not unpack its files. & pause & exit /b 1)',
    'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PK_HOME%\\Install-PrintKiosk-Connector.ps1"',
    'if errorlevel 1 (echo. & echo The background connector could not be installed. & pause & exit /b 1)',
    'echo.', 'echo The connector is now running in the background.',
    'echo It starts automatically whenever this Windows account signs in.',
    'echo Diagnostics: %LOCALAPPDATA%\\PrintKiosk\\logs\\connector.log',
    'echo You can close this window.', 'pause', 'exit /b 0', ':PK_PAYLOAD_BEGIN', ...chunks
  ].join('\r\n');
  installerBlob = new Blob([batch], { type: 'application/octet-stream' });
}

function triggerDownload() {
  if (!installerBlob || !pairing) throw new Error('The setup file is not ready. Press Retry setup download.');
  const url = URL.createObjectURL(installerBlob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `PrintKiosk-Laptop-Setup-${pairing.deviceId.slice(0, 8)}.bat`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  downloadButton.disabled = false;
  downloadButton.textContent = 'Download setup file again';
  setStatus('Setup file is ready. Check the laptop Downloads folder. If your browser asks, allow this download.', 'success');
}

function showApprovedInstructions(approval) {
  startButton.classList.add('is-hidden');
  restartButton.classList.remove('is-hidden');
  downloadButton.classList.remove('is-hidden');
  downloadButton.disabled = false;
  downloadButton.textContent = 'Prepare and download laptop setup';
  setStatus(`Approved for ${approval.business_name} · ${approval.shop_name}.`, 'success');
  $('#pair-instructions').innerHTML = `<b>Approval saved — finish on this laptop</b><ol><li>PrintKiosk is preparing a one-file Windows setup.</li><li>When it downloads, open the browser Downloads list.</li><li>Double-click the file ending in <strong>.bat</strong>.</li><li>If Windows shows a security prompt, continue only because you initiated this setup and recognise the PrintKiosk file.</li><li>Allow PowerShell if Windows asks. Setup installs the connector in the background for this Windows account; it starts automatically whenever this account signs in.</li></ol><p><strong>If the file does not download:</strong> press <strong>Retry setup download</strong>. Your phone approval is already saved; you do not need to scan another QR.</p><a class="pair-return-button" href="index.html#printers">← Return to PrintKiosk · Devices & QR</a><p class="pair-return-hint">The admin phone has completed approval. You may now return to the dashboard; the connector runs in the background on this laptop.</p>`;
}

async function prepareAndDownload({ userInitiated = false } = {}) {
  if (!approvedData) {
    setStatus('The laptop has not been approved yet. Scan the QR with the admin phone first.', 'error');
    return;
  }
  if (downloadBusy) return;
  downloadBusy = true;
  downloadButton.disabled = true;
  downloadButton.textContent = 'Preparing setup file…';
  setStatus('Preparing the Windows connector from the saved approval. This can be retried without pairing again.', 'active');
  try {
    if (!installerBlob) await buildOneFileInstaller(approvedData);
    // On the initial asynchronous approval path the browser may block a download
    // without a user gesture. The visible button remains available for a user retry.
    triggerDownload();
  } catch (error) {
    downloadButton.disabled = false;
    downloadButton.textContent = 'Retry setup download';
    setStatus(`${error.message || 'The setup file could not be prepared.'} Phone approval is saved; press Retry setup download.`, 'error');
    $('#pair-instructions').innerHTML = `<b>Your laptop is already approved</b><p>The setup file did not finish downloading. Press <strong>Retry setup download</strong> below. Do not restart pairing and do not scan a new QR.</p><ol><li>Check that the laptop is online.</li><li>Press Retry setup download.</li><li>After it downloads, open Downloads and double-click the .bat file.</li></ol><a class="pair-return-button" href="index.html#printers">← Return to PrintKiosk · Devices & QR</a><p class="pair-return-hint">The admin phone has completed approval. You may now return to the dashboard; the connector runs in the background on this laptop.</p>`;
  } finally {
    downloadBusy = false;
  }
}

async function pollPairingStatus() {
  if (!pairing || !pairing.activated || approvedData) return;
  try {
    const { data, error } = await supabase.rpc('get_printkiosk_laptop_pairing_status', {
      p_session_id: pairing.sessionId,
      p_challenge_hash: pairing.challengeHash
    });
    if (error) throw error;
    if (!data || !data.status) throw new Error('Supabase returned no pairing status. Check get_printkiosk_laptop_pairing_status and its return shape.');
    if (data.status === 'approved') {
      window.clearInterval(pollTimer);
      pollTimer = null;
      window.clearTimeout(expiryTimer);
      approvedData = data;
      showApprovedInstructions(data);
      await prepareAndDownload();
      return;
    }
    if (data.status === 'expired' || data.status === 'rejected') {
      window.clearInterval(pollTimer);
      pollTimer = null;
      window.clearTimeout(expiryTimer);
      setStatus('This QR has expired or was rejected. Start again to create a fresh request.', 'error');
      restartButton.classList.remove('is-hidden');
      return;
    }
    setStatus('Waiting for your admin phone to scan and approve this laptop…', 'active');
  } catch (error) {
    // Keep polling after transient network failures. Do not discard this request.
    setStatus(`${pairingError(error)} Retrying automatically…`, 'error');
  }
}

function platformGuess() {
  const userAgent = navigator.userAgent || '';
  if (/Windows/i.test(userAgent)) return 'win32';
  if (/Mac OS X|Macintosh/i.test(userAgent)) return 'darwin';
  if (/Linux/i.test(userAgent)) return 'linux';
  return 'unknown';
}

async function startPairing() {
  if (phoneMode) {
    setStatus('This is the admin phone. It only scans the QR displayed on the shop laptop.', 'error');
    return;
  }
  startButton.disabled = true;
  startButton.textContent = 'Preparing secure QR…';
  restartButton.classList.add('is-hidden');
  setStatus('Creating a temporary, one-use pairing QR…', 'active');
  try {
    if (!window.isSecureContext || !window.crypto?.subtle || !window.crypto?.getRandomValues) {
      throw new Error('Secure pairing requires the public HTTPS PrintKiosk website. Do not open this file directly from Downloads.');
    }
    if (!window.PrintKioskQR?.QRCode) throw new Error('The local QR engine file js/qrcode.js did not load. Check that it was uploaded to the website root.');

    const sessionId = secureUuid();
    const deviceId = secureUuid();
    const challenge = randomHex(32);
    const agentSecret = randomHex(32);
    const challengeHash = await sha256(challenge);
    const agentSecretHash = await sha256(agentSecret);
    const qrUrl = new URL('./approve.html', location.href);
    qrUrl.searchParams.set('session', sessionId);
    qrUrl.hash = new URLSearchParams({ code: challenge }).toString();
    const preferredBusiness = new URLSearchParams(location.search).get('business');
    const preferredShop = new URLSearchParams(location.search).get('shop');
    if (preferredBusiness) qrUrl.searchParams.set('business', preferredBusiness);
    if (preferredShop) qrUrl.searchParams.set('shop', preferredShop);

    // Render locally before contacting the database. This separates QR-engine
    // failures from pairing-RPC failures, which previously left a blank card.
    pairing = { sessionId, deviceId, challenge, challengeHash, agentSecret, qrUrl: qrUrl.toString(), activated: false };
    renderPairingQr(pairing.qrUrl, 'preparing', 'QR created · activating with Supabase… Do not scan yet.');
    $('#browser-summary').textContent = `${navigator.userAgentData?.platform || navigator.platform || platformGuess()} · Shop laptop · QR generated locally`;
    setStatus('QR generated. Activating the secure one-time request with Supabase…', 'active');

    await initializeSupabase();
    if (!supabase) throw new Error('Supabase client did not initialise. Check the project URL, publishable key and network access.');
    const { data: beginResult, error } = await supabase.rpc('begin_printkiosk_laptop_pairing', {
      p_session_id: sessionId,
      p_device_id: deviceId,
      p_challenge_hash: challengeHash,
      p_agent_secret_hash: agentSecretHash,
      p_host_name: 'Shop laptop',
      p_platform: platformGuess()
    });
    if (error) throw error;
    if (beginResult === false || beginResult?.success === false || ['error','failed','rejected'].includes(String(beginResult?.status || '').toLowerCase())) {
      throw new Error(`Supabase did not activate this pairing session${beginResult?.status ? ` (status: ${beginResult.status})` : ''}.`);
    }

    pairing.activated = true;
    renderPairingQr(pairing.qrUrl, 'ready', 'ACTIVE · scan with the admin phone');
    setStatus('Pairing QR is active. Scan it using the admin phone.', 'active');
    startButton.classList.add('is-hidden');
    $('#pair-instructions').innerHTML = '<b>Use your admin phone now</b><ol><li>Open the phone Camera app and scan this active QR.</li><li>Sign in on the phone if asked.</li><li>Choose the correct business and shop.</li><li>Check the computer details and approve this laptop.</li><li>Return to this laptop and leave this page open.</li></ol><p><strong>Remember:</strong> This one-time QR is for staff pairing. Customers use the separate permanent QR printed beside each physical printer.</p>';

    pollTimer = window.setInterval(pollPairingStatus, 2500);
    expiryTimer = window.setTimeout(() => {
      if (!approvedData && pollTimer) {
        window.clearInterval(pollTimer);
        pollTimer = null;
        renderPairingQr(pairing.qrUrl, 'expired', 'EXPIRED · create a new pairing QR');
        setStatus('This pairing QR has expired. Start again to create a fresh request.', 'error');
        restartButton.classList.remove('is-hidden');
      }
    }, 300000);
    await pollPairingStatus();
  } catch (error) {
    const detail = pairingError(error);
    if (pairing?.qrUrl && !pairing.activated) {
      renderPairingQr(pairing.qrUrl, 'failed', 'NOT ACTIVE · do not scan');
      const diagnostic = document.createElement('p');
      diagnostic.className = 'pair-diagnostic';
      diagnostic.textContent = detail;
      stage.append(diagnostic);
    } else if (!pairing?.qrUrl) {
      stage.innerHTML = `<div class="qr-placeholder"><b>QR could not be generated</b><small>${detail}</small></div>`;
    }
    pairing = null;
    setStatus(detail, 'error');
    startButton.disabled = false;
    startButton.textContent = 'Retry pairing · create a fresh QR';
  }
}

document.addEventListener('click', event => {
  const manualLaptop = event.target.closest('#force-laptop-mode');
  if (!manualLaptop) return;
  event.preventDefault();
  try { localStorage.setItem('printkiosk-device-role', 'laptop'); } catch { /* Use browser detection on reload. */ }
  location.reload();
});

if (phoneMode) {
  startButton.classList.add('is-hidden');
  downloadButton.classList.add('is-hidden');
  restartButton.classList.add('is-hidden');
  $('#device-role-heading').textContent = 'This is the admin phone';
  $('#device-role-detail').textContent = 'Phones scan and approve. They do not create laptop pairing QR codes.';
  $('#browser-summary').textContent = 'Admin phone / tablet role · Scanner and approver only';
  stage.innerHTML = '<div class="pk-phone-role-card"><span class="pk-phone-role-icon">SCAN</span><b>No QR is created on this phone</b><p>Go to the shop laptop, open PrintKiosk → Devices & QR → Create pairing QR on this laptop. Then open your phone Camera app and scan the QR shown on the laptop.</p><a href="index.html#printers">Open admin dashboard <span>→</span></a></div>';
  setStatus('PHONE MODE · Use this phone to scan the QR shown on the shop laptop.', 'active');
  $('#pair-instructions').innerHTML = '<b>Do these steps in this order</b><ol><li>Leave this page open on the admin phone.</li><li>On the shop laptop, sign in to PrintKiosk and open <strong>Devices & QR</strong>.</li><li>Choose the correct shop and press <strong>Create pairing QR on this laptop</strong>.</li><li>Open the phone Camera app and scan the QR.</li><li>Sign in on the phone, select the business and shop, then approve.</li></ol><p><strong>Do not confuse the two QR codes:</strong> this is the staff laptop-pairing code, not a customer printer label.</p>';
} else {
  $('#device-role-heading').textContent = 'This browser is the shop laptop';
  $('#device-role-detail').textContent = 'This screen creates the one-time QR. Your admin phone only scans and approves it.';
  $('#browser-summary').textContent = `${navigator.userAgentData?.platform || navigator.platform || 'Desktop browser'} · Shop laptop role · Hardware details are collected after approval`;
  startButton.addEventListener('click', startPairing);
  setStatus('Ready. Start here on the shop laptop; do not start pairing on the phone.', 'active');
}

downloadButton.addEventListener('click', () => prepareAndDownload({ userInitiated: true }));
restartButton.addEventListener('click', () => location.reload());
