import { supabase, initializeSupabase, isSupabaseConfigured, supabaseStartupError } from './supabase.js?v=pk-20261218-r10.4-live-report-qr';
import {
  signInWithPassword, createAccount, requestPasswordReset,
  updatePassword, signOut, getVerifiedUser, subscribeToAuthChanges
} from './auth/auth-service.js?v=pk-20261218-r10.4-live-report-qr';
import { inspectKnownTables, KNOWN_TABLES } from './services/database-diagnostics.js?v=pk-20261218-r10.4-live-report-qr';
import { showToast } from './components/toast.js?v=pk-20261218-r10.4-live-report-qr';
import { $, $$, setText, initialsFrom, formatDate } from './utils/dom.js?v=pk-20261218-r10.4-live-report-qr';
import { detectPrintKioskDeviceRole } from './device-role.js?v=pk-20261218-r10.4-live-report-qr';

const state = {
  user: null,
  tables: [],
  diagnosticsRunning: false,
  route: 'dashboard',
  authView: 'signin',
  organizations: [], selectedOrg: null, locations: [], stations: [], printers: [], prices: [], jobs: [], agents: [], inventory: [], printerCosts: [], printerProfit: [], members: [], membersError: '', auditLogs: [], paymentAttempts: [], paymentAttemptsError: '',
  workspaceError: '', auditError: '', loadingWorkspace: false, workspaceLoadedOnce: false, workspaceLoadSequence: 0, profitError: '',
  organizationSettings: {}, settingsError: '', profile: null
};

const DEFAULT_ORGANIZATION_SETTINGS = Object.freeze({
  customer_uploads_enabled: true, max_upload_mb: 20, business_phone: '', business_email: '', timezone: 'Africa/Nairobi'
});

const USER_PREFERENCES_KEY = 'printkiosk-user-preferences-v1';
const DEFAULT_USER_PREFERENCES = Object.freeze({
  density: 'comfortable',
  reducedMotion: false,
  highContrast: false,
  defaultRoute: 'dashboard',
  refreshSeconds: 0
});
let userPreferenceRefreshTimer = null;
function readUserPreferences() {
  try { return { ...DEFAULT_USER_PREFERENCES, ...JSON.parse(localStorage.getItem(USER_PREFERENCES_KEY) || '{}') }; }
  catch { return { ...DEFAULT_USER_PREFERENCES }; }
}
function saveUserPreference(key, value) {
  const current = readUserPreferences();
  const allowed = new Set(Object.keys(DEFAULT_USER_PREFERENCES));
  if (!allowed.has(key)) return current;
  current[key] = value;
  try { localStorage.setItem(USER_PREFERENCES_KEY, JSON.stringify(current)); } catch { /* Keep this session usable. */ }
  applyUserPreferences();
  return current;
}
function applyUserPreferences() {
  const prefs = readUserPreferences();
  document.documentElement.dataset.density = prefs.density === 'compact' ? 'compact' : 'comfortable';
  document.documentElement.dataset.reducedMotion = String(Boolean(prefs.reducedMotion));
  document.documentElement.dataset.highContrast = String(Boolean(prefs.highContrast));
  if (userPreferenceRefreshTimer) { clearInterval(userPreferenceRefreshTimer); userPreferenceRefreshTimer = null; }
  const seconds = Number(prefs.refreshSeconds || 0);
  if (state.user && seconds >= 30 && seconds <= 300) {
    userPreferenceRefreshTimer = window.setInterval(async () => {
      if (!state.user || document.visibilityState !== 'visible' || state.loadingWorkspace) return;
      try { await loadWorkspaceData(state.selectedOrg?.id); renderCurrentRoute(); }
      catch (error) { console.info('Scheduled workspace refresh skipped:', error?.message || error); }
    }, seconds * 1000);
  }
}

const ROUTES = {
  dashboard: { title: 'Overview', eyebrow: 'BUSINESS OVERVIEW', heading: 'Operational overview', description: 'A clear view of your PrintKiosk foundation and the systems connected to it.' },
  businesses: { title: 'Business', eyebrow: 'BUSINESS SETUP', heading: 'Business & shops', description: 'Use this area only when you run more than one separate business. Each business keeps its shops, staff and prices separate.' },
  locations: { title: 'Shops', eyebrow: 'YOUR SHOPS', heading: 'Your shops', description: 'Add a shop only when your business has more than one physical location. Shop names may repeat between businesses.' },
  stations: { title: 'Printers & QR', eyebrow: 'DEVICE CONNECTIONS', heading: 'Printers & QR', description: 'Connect a shop computer once, then manage every printer and its customer QR here.' },
  printers: { title: 'Devices & QR', eyebrow: 'CONNECTED DEVICES', heading: 'Computers, printers & QR', description: 'Pair the shop laptop with your admin phone, detect its printer, test it and create customer QR cards.' },
  performance: { title: 'Performance', eyebrow: 'PRINTER PERFORMANCE', heading: 'Printer performance', description: 'See each printer’s workload, estimated contribution and paper stock in one place.' },
  jobs: { title: 'Print orders', eyebrow: 'CUSTOMER ORDERS', heading: 'Print orders', description: 'Review customer uploads, open their documents and keep each order moving.' },
  payments: { title: 'Payments', eyebrow: 'FINANCIAL OPERATIONS', heading: 'Payments', description: 'Review server-verified M-Pesa requests, Safaricom receipts and cash confirmations.' },
  pricing: { title: 'Prices', eyebrow: 'SETTINGS', heading: 'Prices', description: 'Set prices for the whole business or a particular shop.' },
  audit: { title: 'Audit log', eyebrow: 'SECURITY & GOVERNANCE', heading: 'Audit log', description: 'A traceable record of important actions across PrintKiosk.' },
  team: { title: 'Team access', eyebrow: 'SETTINGS', heading: 'Team access', description: 'Manage who can access this business and what they are allowed to do.' },
  settings: { title: 'Settings', eyebrow: 'BUSINESS CONTROL CENTRE', heading: 'Settings', description: 'Manage business details, shops, devices, prices, team, orders and account access.' },
  account: { title: 'Account', eyebrow: 'PERSONAL SETTINGS', heading: 'Your account', description: 'Your authenticated PrintKiosk identity and current access status.' }
};

const MODULES = {
  businesses: { tables: ['organizations', 'organization_members'], next: 'Verify the organization ownership and organization_members role rules before enabling business registration or editing controls.' },
  locations: { tables: ['locations'], next: 'Verify the shop-to-business relationship, address fields and shop-level access policy.' },
  stations: { tables: ['stations'], next: 'PrintKiosk creates this behind the scenes. You never need to set it up.' },
  printers: { tables: ['printers','device_agents'], next: 'Pair a local PrintKiosk Agent, detect the actual OS printer and send a physical test page before marking the printer ready.' },
  jobs: { tables: ['print_jobs'], next: 'Verify order ownership, assigned printer, status transitions, retry behaviour and duplicate-print prevention before dispatching work.' },
  payments: { tables: ['mpesa_payment_attempts','payments'], next: 'M-Pesa requests are verified by the server through Daraja; test callbacks, status recovery, receipts and cash reconciliation before enabling live collection.' },
  pricing: { tables: ['price_profiles'], next: 'Verify the existing pricing model before implementing server-verified quotes and immutable order-price snapshots.' },
  audit: { tables: ['audit_logs'], next: 'Check who can read audit records, whether audit writes are append-only and whether important actions are recorded by trusted database code.' }
};

const TABLE_ICONS = {
  profiles: 'i-user', organizations: 'i-building', organization_members: 'i-user', locations: 'i-pin', stations: 'i-monitor', printers: 'i-printer',
  print_jobs: 'i-file', payments: 'i-wallet',
  price_profiles: 'i-tag', audit_logs: 'i-shield'
};

function setTheme(theme) {
  const selected = theme === 'dark' ? 'dark' : 'light';
  if (window.PrintKioskTheme?.set) {
    window.PrintKioskTheme.set(selected);
    return;
  }
  document.documentElement.dataset.theme = selected;
  try { localStorage.setItem('printkiosk-theme', selected); } catch { /* Theme still works for this session if storage is unavailable. */ }
}

function initializeTheme() {
  let saved = null;
  try { saved = localStorage.getItem('printkiosk-theme'); } catch { /* Use the system preference when storage is unavailable. */ }
  const system = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  setTheme(saved || system);
}

function downloadConnectorRepair(agentId) {
  const build = 'pk-20261218-r10.4-live-report-qr';
  const safeAgentId = String(agentId || '');
  if (!/^[0-9a-f-]{36}$/i.test(safeAgentId)) {
    showToast('The approved laptop ID is invalid. Refresh Devices & QR and try again.', 'error');
    return;
  }
  const agentUrl = new URL(`./agent/PrintKiosk-Agent.ps1?v=${build}`, location.href).href;
  const installerUrl = new URL(`./agent/Install-PrintKiosk-Connector.ps1?v=${build}`, location.href).href;
  const toBase64 = value => {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  };
  const agentUrl64 = toBase64(agentUrl);
  const installerUrl64 = toBase64(installerUrl);
  const expectedId = safeAgentId;
  const command = `$ErrorActionPreference='Stop';[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12;$root=Join-Path $env:LOCALAPPDATA 'PrintKiosk';$cfgPath=Join-Path $root 'connection.json';if(!(Test-Path -LiteralPath $cfgPath)){throw 'Saved PrintKiosk pairing configuration is missing.'};$cfg=Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8|ConvertFrom-Json;if([string]$cfg.deviceId -ne '${expectedId}'){throw 'The saved laptop pairing does not match the approved device shown in the admin dashboard. Do not create another QR. Return to the already-approved laptop setup and retrieve its matching setup file.'};$task='PrintKiosk - Laptop Connector';try{Stop-ScheduledTask -TaskName $task -TaskPath '\\' -ErrorAction SilentlyContinue}catch{};Start-Sleep -Seconds 2;$agent=Join-Path $root 'PrintKiosk-Agent.ps1';$pattern=[regex]::Escape([IO.Path]::GetFullPath($agent));Get-CimInstance Win32_Process -ErrorAction SilentlyContinue|Where-Object{$_.ProcessId -ne $PID -and $_.Name -match '(?i)^powershell(\\.exe)?$' -and $_.CommandLine -and $_.CommandLine -match $pattern}|ForEach-Object{Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue};Start-Sleep -Seconds 2;$items=@(@{name='PrintKiosk-Agent.ps1';url=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${agentUrl64}'))},@{name='Install-PrintKiosk-Connector.ps1';url=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${installerUrl64}'))});foreach($item in $items){$tmp=Join-Path $root ($item.name+'.new');$dest=Join-Path $root $item.name;Invoke-WebRequest -Uri $item.url -OutFile $tmp -UseBasicParsing -TimeoutSec 45;if((Get-Item -LiteralPath $tmp).Length -lt 1000){throw ('Downloaded file is incomplete: '+$item.name)};Move-Item -LiteralPath $tmp -Destination $dest -Force};& (Join-Path $root 'Install-PrintKiosk-Connector.ps1')`;
  const commandBytes = new Uint8Array(command.length * 2);
  for (let index = 0; index < command.length; index++) {
    const code = command.charCodeAt(index);
    commandBytes[index * 2] = code & 0xff;
    commandBytes[index * 2 + 1] = (code >> 8) & 0xff;
  }
  let commandBinary = '';
  for (let index = 0; index < commandBytes.length; index += 0x8000) commandBinary += String.fromCharCode(...commandBytes.subarray(index, index + 0x8000));
  const encodedCommand = btoa(commandBinary);
  const batch = [
    '@echo off', 'setlocal', 'title PrintKiosk approved connector repair',
    'echo.', 'echo  PRINTKIOSK - APPROVED CONNECTOR REPAIR',
    'echo  Updating the connector without creating a new phone pairing.', 'echo.',
    `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodedCommand}`,
    'if errorlevel 1 goto repair_failed',
    'echo.', 'echo Connector repair finished. Check the admin phone for the computer report.',
    'echo Diagnostic log: %LOCALAPPDATA%\\PrintKiosk\\logs\\connector.log',
    'pause', 'exit /b 0',
    ':repair_failed',
    'echo.', 'echo Repair did not complete. Read the error above; do not create another QR yet.',
    'pause', 'exit /b 1'
  ].join('\r\n');
  const blob = new Blob([batch], { type: 'application/octet-stream' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = `PrintKiosk-Connector-Repair-${safeAgentId.slice(0, 8)}.bat`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
  showToast('Repair file downloaded. Run it on this same shop laptop; it checks the approved device ID, stops the stale process and refreshes the background connector.', 'success');
}

function isAdminPhoneDevice() {
  return detectPrintKioskDeviceRole().role === 'phone';
}

function setFeedback(selector, message = '', type = '') {
  const element = $(selector);
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-error', type === 'error');
  element.classList.toggle('is-success', type === 'success');
}

function setButtonBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.querySelector('span')?.textContent || 'Continue';
    button.disabled = true;
    if (button.querySelector('span')) button.querySelector('span').textContent = label || 'Please wait…';
  } else {
    button.disabled = false;
    if (button.querySelector('span') && button.dataset.originalText) button.querySelector('span').textContent = button.dataset.originalText;
  }
}

function friendlyAuthError(error) {
  const message = String(error?.message || 'Something went wrong. Please try again.');
  if (/invalid login credentials/i.test(message)) return 'The email or password is incorrect. Check both and try again.';
  if (/email not confirmed/i.test(message)) return 'This email address has not been confirmed yet. Open the confirmation email, then sign in.';
  if (/user already registered/i.test(message)) return 'An account already exists for this email. Try signing in instead.';
  if (/password should be at least/i.test(message)) return 'Choose a longer password and try again.';
  if (/email address not authorized|email_address_not_authorized/i.test(message)) return 'Supabase email confirmation is using its restricted default mail service. Configure custom SMTP or temporarily disable confirmation for controlled testing.';
  if (/over_email_send_rate_limit|email rate limit exceeded/i.test(message)) return 'Supabase reached its email sending limit. Wait for it to reset or configure custom SMTP.';
  if (/signups? not allowed|signups? disabled|signup_disabled/i.test(message)) return 'New registrations are disabled in Supabase Auth. Enable Allow new users to sign up.';
  if (/provider is not enabled|unsupported provider|google.*disabled/i.test(message)) return 'Google sign-in is not enabled in Supabase. Enable Google in Authentication → Sign In / Providers and add the Google Web Client ID and Client Secret.';
  if (/redirect_uri_mismatch|redirect uri mismatch/i.test(message)) return 'Google rejected the Supabase callback URL. Add the exact project callback URL to the Google OAuth client’s Authorized redirect URIs.';
  if (/origin_mismatch|origin mismatch/i.test(message)) return 'Google rejected this website origin. Add this PrintKiosk site origin to the Google OAuth client’s Authorized JavaScript origins.';
  if (/invalid_client|unauthorized_client/i.test(message)) return 'Google OAuth Client ID or Client Secret is invalid. Compare the values in Google Cloud and Supabase.';
  if (/redirect.*(not allowed|allowlist|whitelist)|invalid redirect/i.test(message)) return 'Supabase rejected the return URL. Add the exact GitHub Pages URL (including /printkiosk/index.html) to Auth → URL Configuration → Redirect URLs.';
  if (/rate limit/i.test(message)) return 'Too many attempts. Wait a little before trying again.';
  if (/invalid api key/i.test(message)) return 'Supabase rejected the public API key. The app is using the active legacy anon key; verify that the project URL and key belong to the same project.';
  if (/failed to fetch|networkerror|load failed/i.test(message)) return 'The connection failed. Check your internet and confirm that the Supabase project is available.';
  return message;
}

function setAuthView(view) {
  state.authView = view;
  const forms = {
    signin: '#sign-in-form', signup: '#sign-up-form', reset: '#reset-form', recovery: '#recovery-form'
  };
  Object.entries(forms).forEach(([key, selector]) => $(selector)?.classList.toggle('is-hidden', key !== view));
  $('#google-auth-actions')?.classList.toggle('is-hidden', !['signin', 'signup'].includes(view));
  const googleFeedback = $('#google-feedback');
  if (googleFeedback) { googleFeedback.textContent = ''; googleFeedback.classList.remove('is-error', 'is-success'); }
  const content = {
    signin: ['WELCOME BACK', 'Sign in to your business account', 'Use your PrintKiosk account to continue.'],
    signup: ['GET STARTED', 'Create your PrintKiosk account', 'Set up your personal sign-in to get started.'],
    reset: ['ACCOUNT RECOVERY', 'Reset your password', 'We will send a secure reset link to your email address.'],
    recovery: ['CHOOSE A NEW PASSWORD', 'Secure your account', 'Set a new password to finish account recovery.']
  }[view];
  setText('#auth-eyebrow', content[0]);
  setText('#auth-title', content[1]);
  setText('#auth-description', content[2]);
  const switcher = $('#auth-switch');
  if (switcher) {
    switcher.classList.toggle('is-hidden', view === 'recovery');
    if (view === 'signup') switcher.innerHTML = '<span>Already have an account?</span><button type="button" class="text-button" data-auth-view="signin">Sign in</button>';
    else if (view === 'reset' || view === 'recovery') switcher.innerHTML = '<span>Remembered your password?</span><button type="button" class="text-button" data-auth-view="signin">Back to sign in</button>';
    else switcher.innerHTML = '<span>New to PrintKiosk?</span><button type="button" class="text-button" data-auth-view="signup">Create an account</button>';
  }
  ['#signin-feedback', '#signup-feedback', '#reset-feedback', '#recovery-feedback'].forEach(selector => setFeedback(selector));
}

function showAuth(message = '') {
  $('#app-view')?.classList.add('is-hidden');
  $('#auth-view')?.classList.remove('is-hidden');
  setAuthView(state.authView === 'recovery' ? 'recovery' : 'signin');
  if (message) setFeedback('#signin-feedback', message, 'error');
}

function workspaceStorageKey() { return `printkiosk-workspace:${state.user?.id || 'unknown'}`; }
function savedWorkspaceId() {
  try { return localStorage.getItem(workspaceStorageKey()); } catch { return null; }
}
function rememberWorkspace(id) {
  try { if (id) localStorage.setItem(workspaceStorageKey(), id); } catch { /* Workspace still works for this session. */ }
}
function refreshWorkspaceSwitcher() {
  const select = $('#workspace-select');
  if (!select) return;
  if (!state.organizations.length) {
    select.innerHTML = '<option value="">No business selected</option>';
    select.disabled = true;
    return;
  }
  select.disabled = false;
  select.innerHTML = state.organizations.map(org => `<option value="${esc(org.id)}">${esc(org.name)}</option>`).join('');
  select.value = state.selectedOrg?.id || '';
}
let agentPollingTimer = null;
let workspacePollingTimer = null;
let agentReportPollBusy = false;
async function refreshAgentReports() {
  if (!state.user || !state.selectedOrg || agentReportPollBusy || state.loadingWorkspace) return;
  const organizationId = state.selectedOrg.id;
  agentReportPollBusy = true;
  try {
    // Device cards only need the one frequently changing table. Avoid reloading
    // memberships, finance, orders, settings and inventory on every heartbeat.
    const { data, error } = await supabase.from('device_agents')
      .select('*').eq('organization_id', organizationId)
      .order('last_seen_at', { ascending: false });
    if (error) throw error;
    if (state.selectedOrg?.id !== organizationId) return;
    state.agents = data || [];
    if (['dashboard','stations','printers','performance'].includes(state.route)) renderCurrentRoute();
  } catch (error) {
    console.info('Laptop report refresh skipped:', error?.message || error);
  } finally {
    agentReportPollBusy = false;
  }
}
function startAgentStatusPolling() {
  if (!agentPollingTimer) {
    // A small, targeted read keeps the admin phone's laptop cards fresh without
    // reloading orders, payments, inventory and settings on every heartbeat.
    agentPollingTimer = window.setInterval(async () => {
      if (!state.user || !state.selectedOrg || state.loadingWorkspace || !['dashboard','stations','printers','performance'].includes(state.route)) return;
      if (document.visibilityState === 'hidden') return;
      const active = document.activeElement;
      if (active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
      if (document.querySelector('#resource-editor, #printkiosk-qr-modal')) return;
      await refreshAgentReports();
    }, 5000);
  }
  if (!workspacePollingTimer) {
    // Non-device business figures still refresh, but at a calmer interval and
    // only on routes where those figures are actually visible.
    workspacePollingTimer = window.setInterval(async () => {
      if (!state.user || !state.selectedOrg || state.loadingWorkspace || !['dashboard','performance'].includes(state.route)) return;
      if (document.visibilityState === 'hidden') return;
      if (document.querySelector('#resource-editor, #printkiosk-qr-modal')) return;
      try { await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute(); }
      catch (error) { console.info('Scheduled workspace refresh skipped:', error?.message || error); }
    }, 30000);
  }
}

async function loadProfileForUser(userId) {
  try {
    const { data, error } = await supabase.from('profiles')
      .select('id,full_name,phone,created_at')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw error;
    if (state.user?.id !== userId) return;
    state.profile = data || { id: userId, full_name: '', phone: '' };
    const displayName = state.profile.full_name?.trim() || state.user?.user_metadata?.full_name?.trim() || (state.user?.email || 'PrintKiosk user').split('@')[0];
    setText('#sidebar-user-name', displayName);
    setText('#sidebar-avatar', initialsFrom({ email: state.user?.email, user_metadata: { full_name: displayName } }));
    if (state.route === 'account') renderCurrentRoute();
  } catch (error) {
    console.warn('Profile could not be loaded:', error);
    if (state.user?.id === userId) state.profile = { id: userId, full_name: state.user?.user_metadata?.full_name || '', phone: '' };
  }
}

function showApp(user) {
  if (!user) return;
  const previousUserId = state.user?.id || null;
  if (previousUserId && previousUserId !== user.id) {
    state.organizations = []; state.selectedOrg = null; state.locations = []; state.stations = []; state.printers = [];
    state.prices = []; state.jobs = []; state.agents = []; state.inventory = []; state.printerCosts = []; state.printerProfit = [];
    state.members = []; state.auditLogs = []; state.paymentAttempts = []; state.paymentAttemptsError = ''; state.organizationSettings = {}; state.profile = null; state.workspaceLoadedOnce = false;
    state.workspaceError = ''; state.settingsError = ''; state.workspaceLoadSequence += 1;
  }
  state.user = user;
  loadProfileForUser(user.id);
  startAgentStatusPolling();
  $('#auth-view')?.classList.add('is-hidden');
  $('#app-view')?.classList.remove('is-hidden');
  const name = user.user_metadata?.full_name?.trim() || (user.email || 'PrintKiosk user').split('@')[0];
  const initials = initialsFrom(user);
  setText('#sidebar-user-name', name);
  setText('#sidebar-user-email', user.email || 'Signed in');
  setText('#sidebar-avatar', initials);
  setText('#topbar-account', initials);
  updateConnectionStatus();
  applyUserPreferences();
  const prefs = readUserPreferences();
  const desiredRoute = location.hash.replace('#', '') || prefs.defaultRoute || 'dashboard';
  navigateTo(ROUTES[desiredRoute] ? desiredRoute : 'dashboard', false);
  loadWorkspaceData().then(() => renderCurrentRoute());
}

window.addEventListener('printkiosk:auth-success', async () => {
  window.__PRINTKIOSK_AUTH_PENDING__ = false;
  try {
    const user = await getVerifiedUser();
    if (!user) throw new Error('The sign-in session could not be found after authentication. Please sign in again.');
    showApp(user);
    window.__PRINTKIOSK_AUTH_HANDLED__ = true;
    showToast('You are signed in to PrintKiosk.', 'success');
  } catch (error) {
    showAuth(friendlyAuthError(error));
  }
});
if (window.__PRINTKIOSK_AUTH_PENDING__) {
  window.dispatchEvent(new Event('printkiosk:auth-success'));
}

function updateConnectionStatus() {
  const pill = $('#connection-pill');
  if (!pill) return;
  const online = navigator.onLine;
  pill.classList.toggle('is-online', online);
  pill.classList.toggle('is-offline', !online);
  setText(pill.querySelector('span:last-child'), online ? 'Internet available' : 'Offline');
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}
function iconHTML(name) {
  const safeName = String(name || '').replace(/[^a-z0-9_-]/gi, '');
  return `<svg aria-hidden="true" focusable="false"><use href="#${safeName}"></use></svg>`;
}

function createStatusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `status-badge status-${status}`;
  const labels = {
    reachable: 'API reachable', restricted: 'Permission blocked', not_exposed: 'Not exposed',
    unauthorized: 'Sign-in required', error: 'Check failed', checking: 'Checking'
  };
  badge.textContent = labels[status] || status;
  return badge;
}

function createInventoryRow(record) {
  const row = document.createElement('div');
  row.className = 'inventory-row';
  const main = document.createElement('div');
  main.className = 'inventory-main';
  const ico = document.createElement('span');
  ico.className = 'inventory-icon';
  ico.append(icon(TABLE_ICONS[record.name] || 'i-file'));
  const copy = document.createElement('span');
  copy.className = 'inventory-copy';
  const title = document.createElement('b');
  title.textContent = record.name;
  const detail = document.createElement('small');
  detail.textContent = record.purpose;
  copy.append(title, detail);
  main.append(ico, copy);
  const badge = createStatusBadge(record.status || 'checking');
  const count = document.createElement('span');
  count.className = 'inventory-count';
  count.textContent = Number.isFinite(record.count) ? new Intl.NumberFormat('en-KE').format(record.count) : '—';
  count.title = 'Rows visible to the current signed-in user; may be an estimate.';
  row.append(main, badge, count);
  return row;
}

function metricCard(label, value, caption, iconName) {
  const card = document.createElement('article');
  card.className = `metric-card${value === '—' ? ' is-muted' : ''}`;
  const top = document.createElement('div');
  top.className = 'metric-card-top';
  const title = document.createElement('span');
  title.className = 'metric-card-label';
  title.textContent = label;
  const mark = document.createElement('span');
  mark.className = 'metric-icon';
  mark.append(icon(iconName));
  top.append(title, mark);
  const number = document.createElement('strong');
  number.className = 'metric-value';
  number.textContent = value;
  const sub = document.createElement('small');
  sub.className = 'metric-caption';
  sub.textContent = caption;
  card.append(top, number, sub);
  return card;
}

function tableRecord(name) {
  return state.tables.find(item => item.name === name) || { name, status: 'checking', count: null, purpose: '' };
}

function esc(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function kes(value) { return `KES ${Number(value || 0).toLocaleString('en-KE', {minimumFractionDigits:2, maximumFractionDigits:2})}`; }
function workspaceNotice() {
  if (state.workspaceError) return `<div class="notice is-error"><b>Your saved business could not be loaded.</b> ${esc(state.workspaceError)}<br><b>Do not create another business.</b> Your existing business has been preserved. Check the displayed database access error before changing any settings.</div>`;
  if (!state.selectedOrg) return `<div class="notice"><b>One-time setup:</b> Create your business, add a shop and connect the computer that uses your printer. PrintKiosk handles the technical routing in the background.</div>`;
  return '';
}
async function loadWorkspaceData(preferredWorkspaceId = null) {
  if (!state.user) return;
  const loadSequence = ++state.workspaceLoadSequence;
  state.loadingWorkspace = true;
  state.workspaceError = '';
  state.membersError = '';
  try {
    // Read the signed-in user's memberships explicitly. This avoids a fragile nested
    // relationship lookup and prevents selecting another user's workspace.
    const { data: memberships, error: membershipError } = await supabase
      .from('organization_members')
      .select('organization_id, role, created_at')
      .eq('user_id', state.user.id)
      .order('created_at', { ascending: true });
    if (membershipError) throw membershipError;
    if (loadSequence !== state.workspaceLoadSequence) return;

    const memberRows = memberships || [];
    if (!memberRows.length) {
      state.organizations = [];
      state.selectedOrg = null;
      state.locations = []; state.stations = []; state.printers = []; state.prices = []; state.jobs = []; state.agents = []; state.inventory = []; state.printerCosts = []; state.printerProfit = []; state.members = []; state.auditLogs = []; state.paymentAttempts = []; state.paymentAttemptsError = ''; state.auditError = ''; state.organizationSettings = { ...DEFAULT_ORGANIZATION_SETTINGS }; state.settingsError = '';
      state.workspaceLoadedOnce = true;
      refreshWorkspaceSwitcher();
      return;
    }

    const organizationIds = [...new Set(memberRows.map(m => m.organization_id).filter(Boolean))];
    const { data: organizations, error: organizationsError } = await supabase
      .from('organizations')
      .select('id,name,slug,status,business_type,created_at')
      .in('id', organizationIds)
      .order('created_at', { ascending: true });
    if (organizationsError) throw organizationsError;
    if (loadSequence !== state.workspaceLoadSequence) return;

    const roleByOrganization = new Map(memberRows.map(m => [m.organization_id, m.role]));
    state.organizations = (organizations || []).map(org => ({ ...org, role: roleByOrganization.get(org.id) || 'member' }));
    const preferred = preferredWorkspaceId || savedWorkspaceId();
    state.selectedOrg = state.organizations.find(org => org.id === preferred) || state.organizations[0] || null;
    if (state.selectedOrg) rememberWorkspace(state.selectedOrg.id);
    refreshWorkspaceSwitcher();

    if (!state.selectedOrg) {
      state.locations = []; state.stations = []; state.printers = []; state.prices = []; state.jobs = []; state.agents = []; state.inventory = []; state.printerCosts = []; state.printerProfit = []; state.members = []; state.auditLogs = []; state.paymentAttempts = []; state.paymentAttemptsError = ''; state.auditError = ''; state.organizationSettings = { ...DEFAULT_ORGANIZATION_SETTINGS }; state.settingsError = '';
      state.workspaceLoadedOnce = true;
      return;
    }

    const orgId = state.selectedOrg.id;
    const [locations, prices, auditLogs, agents, settings] = await Promise.all([
      supabase.from('locations').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }),
      supabase.from('price_profiles').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }),
      supabase.from('audit_logs').select('*').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(100),
      supabase.from('device_agents').select('*').eq('organization_id', orgId).order('last_seen_at', { ascending: false }),
      supabase.from('organization_settings').select('settings,updated_at').eq('organization_id', orgId).maybeSingle()
    ]);
    if (locations.error) throw locations.error;
    if (prices.error) throw prices.error;
    if (agents.error) throw agents.error;
    // Discard the entire response before touching shared state when the user
    // switched businesses while these parallel requests were in flight.
    if (loadSequence !== state.workspaceLoadSequence) return;
    state.locations = locations.data || [];
    state.prices = prices.data || [];
    state.agents = agents.data || [];
    state.settingsError = settings.error?.message || '';
    state.organizationSettings = { ...DEFAULT_ORGANIZATION_SETTINGS, ...(settings.error ? {} : (settings.data?.settings || {})) };
    state.auditError = auditLogs.error?.message || '';
    state.auditLogs = auditLogs.error ? [] : (auditLogs.data || []);

    const attemptsResult = await supabase.from('mpesa_payment_attempts').select('*')
      .eq('organization_id', orgId).order('created_at', { ascending: false }).limit(300);
    if (loadSequence !== state.workspaceLoadSequence) return;
    state.paymentAttemptsError = attemptsResult.error?.message || '';
    state.paymentAttempts = attemptsResult.error ? [] : (attemptsResult.data || []);

    const locationIds = state.locations.map(x => x.id);
    if (locationIds.length) {
      const stations = await supabase.from('stations').select('*').in('location_id', locationIds).order('created_at', { ascending: false });
      if (stations.error) throw stations.error;
      if (loadSequence !== state.workspaceLoadSequence) return;
      state.stations = stations.data || [];
    } else state.stations = [];

    const stationIds = state.stations.map(x => x.id);
    if (stationIds.length) {
      const [printers, jobs] = await Promise.all([
        supabase.from('printers').select('*').in('station_id', stationIds).order('created_at', { ascending: false }),
        supabase.from('print_jobs').select('*').in('station_id', stationIds).order('created_at', { ascending: false }).limit(300)
      ]);
      if (printers.error) throw printers.error;
      if (jobs.error) throw jobs.error;
      if (loadSequence !== state.workspaceLoadSequence) return;
      state.printers = printers.data || [];
      state.jobs = jobs.data || [];
      if (state.printers.length) {
        const printerIds = state.printers.map(x => x.id);
        const [inventory, costs, profit] = await Promise.all([
          supabase.from('printer_inventory').select('*').in('printer_id', printerIds),
          supabase.from('printer_cost_profiles').select('*').in('printer_id', printerIds),
          supabase.from('printkiosk_printer_profit_summary').select('*').eq('organization_id',orgId)
        ]);
        if (loadSequence !== state.workspaceLoadSequence) return;
        state.inventory = inventory.error ? [] : (inventory.data || []);
        state.printerCosts = costs.error ? [] : (costs.data || []);
        state.profitError = profit.error?.message || '';
        state.printerProfit = profit.error ? [] : (profit.data || []);
      } else { state.inventory = []; state.printerCosts = []; state.printerProfit = []; }
    } else {
      state.printers = [];
      state.jobs = [];
      state.inventory = []; state.printerCosts = []; state.printerProfit = [];
    }

    if (['owner', 'regional_manager', 'branch_manager'].includes(state.selectedOrg.role)) {
      const { data: members, error: membersError } = await supabase.rpc('list_printkiosk_members', { p_organization_id: orgId });
      if (loadSequence !== state.workspaceLoadSequence) return;
      if (membersError) state.membersError = membersError.message;
      state.members = members || [];
    } else state.members = [];
  } catch (error) {
    if (loadSequence !== state.workspaceLoadSequence) return;
    console.error('Workspace load failed:', error);
    state.workspaceError = error?.message || 'The database request failed.';
    // Keep the last known-good workspace visible. A secondary request failure
    // must never erase the selected business or reset progress to zero.
    refreshWorkspaceSwitcher();
  } finally {
    if (loadSequence === state.workspaceLoadSequence) {
      state.loadingWorkspace = false;
      if (state.selectedOrg && !state.workspaceError) state.workspaceLoadedOnce = true;
    }
  }
}

async function switchWorkspace(workspaceId) {
  const selected = state.organizations.find(org => org.id === workspaceId);
  if (!selected || selected.id === state.selectedOrg?.id) return;
  const routeToKeep = state.route;
  state.selectedOrg = selected;
  state.workspaceLoadedOnce = false;
  state.workspaceError = '';
  state.settingsError = '';
  state.workspaceLoadSequence += 1;
  rememberWorkspace(selected.id);
  state.locations = []; state.stations = []; state.printers = []; state.prices = []; state.jobs = []; state.agents = [];
  state.inventory = []; state.printerCosts = []; state.printerProfit = []; state.members = []; state.auditLogs = []; state.paymentAttempts = []; state.paymentAttemptsError = '';
  state.organizationSettings = { ...DEFAULT_ORGANIZATION_SETTINGS };
  refreshWorkspaceSwitcher();
  renderCurrentRoute();
  await loadWorkspaceData(selected.id);
  state.route = ROUTES[routeToKeep] ? routeToKeep : 'dashboard';
  renderCurrentRoute();
  showToast(`Switched to ${selected.name}.`, 'success');
}

function heading(title, eyebrow, desc, action='') {
  return `<div class="page-heading"><div><span class="eyebrow">${eyebrow}</span><h1>${title}</h1><p>${desc}</p></div>${action ? `<div class="page-heading-actions">${action}</div>`:''}</div>`;
}
function panel(title, subtitle, body) { return `<section class="panel"><div class="panel-header"><div><h2 class="panel-title">${title}</h2><p class="panel-subtitle">${subtitle}</p></div></div><div class="panel-body">${body}</div></section>`; }
function emptyState(title, detail) { return `<div class="empty-state"><b>${title}</b><p>${detail}</p></div>`; }
function routeButton(route, label, primary = false) {
  return `<button type="button" class="button ${primary ? 'button-primary' : 'button-secondary'}" data-route="${route}">${label} <span aria-hidden="true">→</span></button>`;
}
function setupSteps() {
  const laptopPaired = state.agents.some(agentIsOnline);
  const printerReady = state.printers.some(printer => printerConnectionState(printer).ready && !printer.capabilities?.is_virtual);
  const physicalQueueDetected = state.agents.some(agent => agentIsOnline(agent) && getAgentPrinters(agent).some(device => !device.isVirtual && device.queueKind !== 'virtual'));
  const printerStepDetail = printerReady ? 'A physical Windows printer is linked and its test page has been confirmed.' : physicalQueueDetected ? 'A physical queue is detected. Link it to a printer record, run a test page and confirm that paper physically came out.' : 'No physical printer queue is detected yet. Tap Scan printers now on the laptop card after connecting a real USB or Wi-Fi printer and installing its Windows driver. Fax, XPS, OneNote and Print to PDF do not count.';
  const customerQrReady = state.stations.some(station => Boolean(station.customer_qr_token) && state.agents.some(agent => agent.station_id === station.id && agentIsOnline(agent)));
  return [
    { key: 'business', label: 'Business created', route: 'businesses', done: Boolean(state.selectedOrg?.id), detail: 'Your business profile is saved.' },
    { key: 'shop', label: 'Shop added', route: 'businesses', done: state.locations.length > 0, detail: 'Add the physical shop where you print.' },
    { key: 'pair', label: 'Laptop connected to admin phone', route: 'printers', done: laptopPaired, detail: 'The shop laptop creates the QR. The admin phone scans and approves it.' },
    { key: 'printer', label: 'Physical printer linked and tested', route: 'printers', done: printerReady, detail: printerStepDetail },
    { key: 'pricing', label: 'Prices configured', route: 'pricing', done: state.prices.some(price => price.is_active), detail: 'Set active black-and-white and colour rates before customer orders.' },
    { key: 'customer-qr', label: 'Shop-desk customer QR ready', route: 'printers', done: customerQrReady, detail: 'The permanent desk QR unlocks after the laptop sends its first successful heartbeat. It stays the same when printers change.' }
  ];
}
function nextSetupStep() { return setupSteps().find(step => !step.done) || null; }
function renderSetupChecklist() {
  if (!state.workspaceLoadedOnce && state.loadingWorkspace) return `<div class="setup-loading"><span class="loading-spinner"></span><div><b>Loading your business setup</b><small>Checking your shops, laptop, printers and prices. The progress meter will appear when the saved records are read.</small></div></div>`;
  if (!state.workspaceLoadedOnce && state.workspaceError) return `<div class="setup-load-error"><b>Your saved setup could not be read</b><p>${esc(state.workspaceError)}</p><button class="button button-secondary" type="button" data-refresh-workspace>Retry loading business data</button></div>`;
  const steps = setupSteps();
  const completed = steps.filter(step => step.done).length;
  const next = nextSetupStep();
  const percent = Math.round((completed / steps.length) * 100);
  const rows = steps.map((step, index) => `<button type="button" class="setup-step${step.done ? ' is-complete' : ''}${next?.key === step.key ? ' is-next' : ''}" data-route="${step.route}"><span class="setup-step-number">${step.done ? '✓' : String(index + 1).padStart(2, '0')}</span><span class="setup-step-copy"><b>${step.label}</b><small>${step.done ? 'Completed' : step.detail}</small></span><span class="setup-step-arrow" aria-hidden="true">›</span></button>`).join('');
  const action = next ? routeButton(next.route, `Continue: ${next.label}`, true) : routeButton('dashboard', 'Open operations dashboard', true);
  return `<div class="setup-checklist"><div class="setup-progress-top"><div><b>${completed === steps.length ? 'Your business is ready' : 'Your shop setup'}</b><small>${completed} of ${steps.length} steps complete</small></div><strong>${percent}%</strong></div><div class="setup-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div><div class="setup-steps">${rows}</div><div class="setup-checklist-action">${action}</div></div>`;
}
function formField(label, name, type='text', required=true, placeholder='', extra='') {
  return `<label class="field-label" for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" ${required?'required':''} placeholder="${placeholder}" ${extra}>`;
}
function renderDashboard() {
  const host=$('#page-content');
  const next=nextSetupStep();
  const connectedAgents=state.agents.filter(agentIsOnline).length;
  const readyPrinters=state.printers.filter(p=>printerConnectionState(p).ready).length;
  const openJobs=state.jobs.filter(j=>!['completed','cancelled','failed'].includes(j.status)).length;
  const lowStock=state.inventory.filter(row=>Number(row.sheets_remaining)<=Number(row.reorder_level)).length;
  const driverAlerts=state.agents.reduce((count,agent)=>count+getAgentPrinters(agent).filter(device=>['low','out'].includes(device.paperCondition)||['low','out'].includes(device.consumableCondition)).length,0);
  const printerAlerts=lowStock+driverAlerts;
  const metricRows=[['Connected laptops',connectedAgents,'Shop computers reporting now'],['Ready printers',readyPrinters,`${state.printers.length} registered in this business`],['Open print orders',openJobs,'Orders not yet completed'],['Printer alerts',printerAlerts,'Paper / ink reported by driver or stock ledger']];
  const cards=metricRows.map(([label,value,detail])=>`<article class="metric-card v4-metric"><div class="metric-card-top"><span class="metric-card-label">${label}</span></div><strong class="metric-value">${value}</strong><small class="metric-caption">${detail}</small></article>`).join('');
  const firstShop = state.locations[0];
  const primaryAction = next?.key === 'pair' && firstShop && !isAdminPhoneDevice()
    ? `<button class="button button-primary" type="button" data-connect-computer="${esc(firstShop.id)}" data-organization-id="${esc(state.selectedOrg?.id || '')}">Create pairing QR on this laptop <span>→</span></button>`
    : next?.key === 'pair' && isAdminPhoneDevice()
      ? routeButton('printers', 'Phone: scan the laptop QR', true)
      : next ? `<button class="button button-primary" type="button" data-route="${next.route}">${next.key==='printer'?'Check printer':next.key==='business'?'Create your business':`Continue: ${next.label}`} <span>→</span></button>`
      : routeButton('printers','Open devices & QR',true);
  const recent=state.jobs.length?`<div class="table-wrap"><table><thead><tr><th>Document</th><th>Printer</th><th>Copies</th><th>Order value</th><th>Status</th></tr></thead><tbody>${state.jobs.slice(0,6).map(job=>`<tr><td>${esc(job.original_filename||'Untitled job')}</td><td>${esc(state.printers.find(printer=>printer.id===job.printer_id)?.printer_name||'Not assigned')}</td><td>${job.copies}</td><td>${kes(job.amount)}</td><td><span class="status-pill">${esc(job.status)}</span></td></tr>`).join('')}</tbody></table></div>`:emptyState('No print orders yet','Customer orders will appear here after they scan the permanent shop-desk QR and upload a PDF.');
  host.innerHTML=heading('Your printing business','PRINTKIOSK CONTROL CENTRE',state.selectedOrg?`${esc(state.selectedOrg.name)} · ${esc(state.selectedOrg.role)}`:'Set up your business to begin operations',primaryAction)+workspaceNotice()+`<section class="metrics-grid v4-metrics">${cards}</section>`+panel('Your setup journey','PrintKiosk guides you through each connection. You do not need to understand stations, ports or technical IDs.',renderSetupChecklist())+`<section class="v4-home-actions"><button type="button" data-route="printers"><b>Connect devices</b><small>Pair the admin phone and shop laptop, then detect printers.</small><span>→</span></button><button type="button" data-route="jobs"><b>Manage print orders</b><small>Review customer files and job progress.</small><span>→</span></button><button type="button" data-route="performance"><b>Printer performance</b><small>Track estimated contribution, costs and paper stock.</small><span>→</span></button></section>`+panel('Latest print orders','See what customers have sent to your printers',recent);
}

function selectOptions(items, valueKey, labelFn, placeholder) { return `<option value="">${placeholder}</option>`+items.map(x=>`<option value="${esc(x[valueKey])}">${esc(labelFn(x))}</option>`).join(''); }
function renderBusinesses() {
  const category = ({general_print:'General printing & photocopying',photo_large_format:'Photo, design & large format',specialist:'Specialist printing'})[state.selectedOrg?.business_type] || 'Printing business';
  const quickActions = [
    ['printers','Devices & QR','Connect the shop laptop, link printers and create customer QR cards.','i-monitor'],
    ['locations','Shops','Manage physical shop addresses and locations.','i-pin'],
    ['jobs','Print orders','Review customer PDFs, confirm payment and release print jobs.','i-file'],
    ['pricing','Prices','Maintain customer-facing page rates.','i-tag'],
    ['performance','Stock & costs','Track paper stock and printer operating costs.','i-printer'],
    ['team','Team access','Add staff and control business permissions.','i-user'],
    ['settings','All settings','Open business, payment, account and activity settings.','i-shield']
  ];
  const selectedHero = state.selectedOrg ? `<section class="business-hero"><div class="business-hero-main"><span class="eyebrow">CURRENT BUSINESS</span><h2>${esc(state.selectedOrg.name)}</h2><p>${esc(category)} · ${esc(state.selectedOrg.role)} · ${esc(state.selectedOrg.status)}</p><div class="business-hero-actions"><button type="button" class="button button-primary" data-route="printers">Open Devices & QR <span>→</span></button><button type="button" class="button button-secondary" data-route="jobs">View print orders</button><button type="button" class="button button-secondary" data-route="settings">Business settings</button></div></div><div class="business-hero-metric"><b>${state.locations.length}</b><small>shops</small><b>${state.agents.filter(agentIsOnline).length}</b><small>laptops online</small><b>${state.printers.filter(printer => printerConnectionState(printer).ready && !printer.capabilities?.is_virtual).length}</b><small>ready printers</small></div></section>` : '';
  const cards = state.organizations.length ? `<div class="record-list">${state.organizations.map(org => `<div class="record-card workspace-record${org.id === state.selectedOrg?.id ? ' is-selected' : ''}"><div><b>${esc(org.name)}</b><small>${esc(({general_print:'General printing',photo_large_format:'Photo & large format',specialist:'Specialist printing'})[org.business_type] || 'General printing')} · ${esc(org.status)} · ${esc(org.role)}</small></div>${org.id === state.selectedOrg?.id ? '<span class="status-pill">Currently open</span>' : `<button type="button" class="button button-secondary" data-open-workspace="${esc(org.id)}">Open business →</button>`}</div>`).join('')}</div>` : state.workspaceError ? emptyState('Business access needs attention','Your existing business cannot currently be read. Check the access message above before creating anything.') : emptyState('No business yet','Create your business once. You will add your shop below.');
  const createForm = state.workspaceError ? '' : `<form class="operation-form" data-form="business"><h3>${state.organizations.length ? 'Add another business' : 'Create your business'}</h3><p>Only create another business when it needs a separate team, shops and pricing.</p><div class="form-grid">${formField('Business name','name','text',true,'e.g. Campus Print Hub','maxlength="100"')}<label class="field-label" for="business-type">Printing category<select id="business-type" name="business_type"><option value="general_print">General printing & photocopying</option><option value="photo_large_format">Photo, design & large-format printing</option><option value="specialist">Specialist printing</option></select></label></div><button class="button button-primary" type="submit">${state.organizations.length ? 'Add business' : 'Create business'}</button></form>`;
  const shopForm = state.selectedOrg ? `<form class="operation-form" data-form="location"><h3>Add a shop</h3><p>A shop is a physical location. Do not create counters, stations or departments; PrintKiosk manages those internally.</p><div class="form-grid">${formField('Shop name','name','text',true,'e.g. Main Shop','maxlength="100"')}${formField('Town','town','text',false,'Thika')}${formField('County','county','text',false,'Kiambu')}${formField('Street / address','address','text',false,'Building or road')}</div><button class="button button-primary" type="submit">Save shop</button></form>` : emptyState('Create or open a business first','Your shop belongs to a business.');
  const shopList = state.locations.length ? `<div class="business-shop-grid">${state.locations.map(shop=>{const shopPrinters=state.printers.filter(p=>state.stations.find(st=>st.id===p.station_id)?.location_id===shop.id);const online=state.agents.filter(a=>a.location_id===shop.id&&agentIsOnline(a)).length;return `<article class="business-shop-card"><div class="business-shop-head"><span class="business-shop-icon"><svg><use href="#i-pin"/></svg></span><span class="status-pill">${esc(shop.status||'active')}</span></div><h3>${esc(shop.name)}</h3><p>${esc([shop.town,shop.county,shop.address].filter(Boolean).join(' · ')||'Address not added')}</p><div class="business-shop-stats"><span><b>${shopPrinters.length}</b><small>registered printers</small></span><span><b>${online}</b><small>laptops online</small></span></div><div class="business-shop-actions"><button type="button" class="button button-primary" data-connect-computer="${esc(shop.id)}" data-organization-id="${esc(state.selectedOrg?.id||'')}">Connect laptop</button><button type="button" class="button button-secondary" data-route="printers">Manage devices</button></div><div class="business-shop-admin">${resourceActions('branch',shop)}</div></article>`;}).join('')}</div>` : emptyState('No shops yet','Add your first physical shop to connect the laptop and printer.');
  const actions = selectedHero ? `<section class="business-actions-grid">${quickActions.map(([route,title,detail,icon])=>`<button type="button" class="business-action-card" data-route="${route}"><span class="business-action-icon"><svg><use href="#${icon}"/></svg></span><b>${title}</b><small>${detail}</small><span class="business-action-arrow">Open →</span></button>`).join('')}</section>` : '';
  const renamePanel = state.selectedOrg && isWorkspaceManager() ? panel('Business profile','Update the name shown to your staff and customers.',`<form class="operation-form" data-form="rename-business"><label class="field-label" for="business-new-name">Business name</label><input id="business-new-name" name="name" type="text" maxlength="100" required value="${esc(state.selectedOrg.name)}"><button class="button button-secondary" type="submit">Save business name</button></form>`) : '';
  return heading('Business & shops','YOUR BUSINESS','Your business is the centre of PrintKiosk. From here you can move directly to devices, orders, prices, stock, staff and settings.',routeButton('dashboard','Back to overview'))+workspaceNotice()+selectedHero+actions+panel('Your businesses',`${state.organizations.length} business(es) linked to this account`,cards)+panel('Shops','Each shop is a physical location with its own laptop and printers.',shopForm+shopList)+renamePanel;
}

function isWorkspaceManager() { return ['owner','regional_manager','branch_manager'].includes(state.selectedOrg?.role); }
function statusControl(resource, record) {
  if (!isWorkspaceManager()) return `<span class="status-pill">${esc(record.status)}</span>`;
  const choices = {
    branch: ['active','maintenance','suspended'],
    station: ['active','offline','maintenance','disabled'],
    printer: ['offline','error','maintenance']
  }[resource] || [];
  const agentOnline = resource === 'printer' && record.status === 'online'
    ? '<option value="online" selected disabled>online · agent reported</option>' : '';
  return `<select class="resource-status-select" aria-label="Change ${resource==='branch'?'shop':resource} status" data-resource-status="${resource}" data-record-id="${esc(record.id)}">${agentOnline}${choices.map(value => `<option value="${value}" ${value===record.status?'selected':''}>${value}</option>`).join('')}</select>`;
}
function resourceActions(resource, record) {
  const status = statusControl(resource, record);
  const edit = isWorkspaceManager()
    ? `<button type="button" class="button button-secondary" data-resource-edit="${resource}" data-record-id="${esc(record.id)}">Edit</button>` : '';
  const remove = state.selectedOrg?.role === 'owner'
    ? `<button type="button" class="button-danger" data-resource-delete="${resource}" data-record-id="${esc(record.id)}">Delete</button>` : '';
  return `<div class="resource-actions">${status}${edit}${remove}</div>`;
}

function renderLocations() {
  const form=state.selectedOrg?`<form class="operation-form" data-form="location"><h3>Add a shop</h3><p>Use the name customers and staff recognise, such as “Main Shop”, “Campus Shop” or “Town Centre”. The same shop name can be reused under another business.</p><div class="form-grid">${formField('Shop name','name','text',true,'e.g. Main Shop','maxlength="100"')}${formField('Town','town','text',false,'Thika')}${formField('County','county','text',false,'Kiambu')}${formField('Street / address','address','text',false,'Building, road or landmark')}</div><button class="button button-primary" type="submit">Add shop</button></form>`:emptyState('Set up your business first','Your shops belong to your business.')+routeButton('businesses','Create business',true);
  const list=state.locations.length?`<div class="record-list shop-list">${state.locations.map(location=>`<div class="record-card"><div><b>${esc(location.name)}</b><small>${esc([location.town,location.county,location.address].filter(Boolean).join(' · ')||'No address details added')}</small><small>${state.printers.filter(printer=>state.stations.find(station=>station.id===printer.station_id)?.location_id===location.id).length} printer(s) · ${state.agents.filter(agent=>agent.location_id===location.id&&agentIsOnline(agent)).length} computer(s) connected</small></div>${resourceActions('branch',location)}</div>`).join('')}</div>`:emptyState('No shops added yet','Add the physical shop where your first laptop and printer will be used.');
  return heading('Your shops','YOUR SHOPS','Your business can have one shop or many. The same shop name is allowed in another business.',routeButton('dashboard','Back to overview'))+workspaceNotice()+panel('Add a shop','This is the only location detail you need to manage.',form)+panel('Shops in this business',`${state.locations.length} shop(s)`,list);
}
function renderStations(){return renderPrinters();}

function currentDeploymentBaseUrl() {
  const path = location.pathname || '/';
  let directory;
  if (path.endsWith('/')) directory = path;
  else if (/\.html?$/i.test(path)) directory = path.slice(0, path.lastIndexOf('/') + 1) || '/';
  else directory = `${path}/`;
  return `${location.origin}${directory}`.replace(/\/$/, '');
}
function getPublicPortalBaseUrl() {
  const currentBase = currentDeploymentBaseUrl();
  try {
    const saved = localStorage.getItem('printkiosk-public-portal-url');
    if (saved) {
      const parsed = new URL(saved);
      // Legacy Netlify and hard-coded GitHub Pages paths must not override the
      // actual directory serving this app (root site vs /repository project site).
      if (parsed.hostname === 'peppy-strudel-fc2431.netlify.app' || parsed.hostname === 'charleswachira.github.io') {
        if (saved.replace(/\/$/, '') !== currentBase) localStorage.setItem('printkiosk-public-portal-url', currentBase);
        return currentBase;
      }
      return parsed.toString().replace(/\/$/, '');
    }
  } catch { /* fall through to the active deployment folder */ }
  if (location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1)$/i.test(location.hostname)) return currentBase;
  return '';
}

function publicPageUrl(page, parameter, token) {
  const base = getPublicPortalBaseUrl();
  if (!base) throw new Error('Set your public HTTPS portal URL first. A localhost preview cannot be scanned by a customer phone.');
  const url = new URL(page, base + '/');
  url.searchParams.set(parameter, token);
  return url.toString();
}
function makeQrSvg(payload) {
  if (!window.PrintKioskQR?.QRCode) throw new Error('The offline QR generator did not load. Refresh the app and try again.');
  const qr = new window.PrintKioskQR.QRCode(0, window.PrintKioskQR.ErrorCorrectLevel.M);
  qr.addData(payload); qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row=0; row<count; row++) for (let col=0; col<count; col++) if (qr.isDark(row,col)) path += `M${col} ${row}h1v1h-1z`;
  const size = count + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-4 -4 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect x="-4" y="-4" width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#111"/></svg>`;
}
function showQrCard({title,subtitle,url,kind='station'}) {
  const svg = makeQrSvg(url);
  document.querySelector('#printkiosk-qr-modal')?.remove();
  window.__PRINTKIOSK_QR_CARD__ = { title, subtitle, url, svg, kind };
  const isDeskCustomer = kind === 'station-customer';
  const isPrinter = kind === 'printer' || kind === 'printer-pending';
  const printerReady = kind === 'printer';
  const eyebrow = isDeskCustomer ? 'PERMANENT SHOP-DESK CUSTOMER QR' : isPrinter ? 'LEGACY PRINTER ROUTE' : kind === 'station' ? 'SHOP QR · LEGACY' : 'CUSTOMER ORDER TRACKING QR';
  const instruction = isDeskCustomer ? 'CUSTOMERS SCAN THIS LABEL TO SEND A PDF TO THIS SHOP' : isPrinter ? 'INTERNAL ROUTE · DO NOT PRINT AS THE CUSTOMER LABEL' : kind === 'station' ? 'LEGACY SHOP QR' : 'SCAN TO TRACK THIS PRINT ORDER';
  const usage = isDeskCustomer ? 'This permanent QR belongs to the shop desk, not a particular printer. Customers see only physical printers currently connected to the paired laptop and verified by staff. You can replace, move or add printers without reprinting this label.' : isPrinter ? 'This token is retained internally so existing order-creation functions can route a selected printer. New customer labels are shop-desk QR codes.' : kind === 'station' ? 'Legacy shop QR retained for backwards compatibility.' : 'Keep this order ticket private. Anyone with this link can see the public tracking status for this order.';
  const host = document.createElement('div'); host.id='printkiosk-qr-modal'; host.className='qr-modal';
  host.innerHTML = `<div class="qr-dialog" role="dialog" aria-modal="true" aria-label="${esc(title)} QR code"><button class="qr-close" type="button" data-qr-close aria-label="Close">×</button><div class="qr-print-card"><div class="qr-brand">PRINTKIOSK</div><span class="qr-card-eyebrow">${eyebrow}</span><h2>${esc(title)}</h2><p>${esc(subtitle)}</p><div class="qr-symbol">${svg}</div><strong>${instruction}</strong><small>${esc(url)}</small><div class="qr-foot">${usage}</div></div><div class="qr-actions"><button class="button button-secondary" type="button" data-qr-download-svg>SVG</button><button class="button button-secondary" type="button" data-qr-download-png>PNG</button><button class="button button-secondary" type="button" data-qr-copy-link>Copy link</button><button class="button button-primary" type="button" data-qr-open-link>Open customer page ↗</button><button class="button button-secondary" type="button" data-qr-print>Print label</button></div></div>`;
  document.body.append(host);
  host.querySelector('[data-qr-close]')?.focus();
}
async function downloadQrPng(card) {
  if (!card?.svg) throw new Error('QR image data is not available. Close this window and create the QR again.');
  const blob = new Blob([card.svg], { type: 'image/svg+xml;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.decoding = 'sync';
    const loaded = new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('The QR image could not be rasterised. Download SVG instead.')); });
    image.src = objectUrl;
    await loaded;
    const canvas = document.createElement('canvas');
    canvas.width = 1200; canvas.height = 1200;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('PNG export is not supported by this browser. Download SVG instead.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 40, 40, 1120, 1120);
    const png = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not create the PNG file.')), 'image/png'));
    const downloadUrl = URL.createObjectURL(png);
    const anchor = document.createElement('a'); anchor.href = downloadUrl;
    anchor.download = `PrintKiosk-${card.kind}-QR.png`; document.body.append(anchor); anchor.click(); anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 30000);
  } finally { URL.revokeObjectURL(objectUrl); }
}
function createPrinterQrToken() {
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure printer routing token generation requires HTTPS.');
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
async function openStationCustomerQr(stationId) {
  try {
    const station = state.stations.find(item => item.id === stationId);
    if (!station) throw new Error('This shop desk could not be found. Refresh Devices & QR and try again.');
    const liveAgent = state.agents.find(agent => agent.station_id === stationId && agentIsOnline(agent));
    if (!liveAgent) throw new Error('The customer QR is unlocked after this shop laptop completes its first successful connector heartbeat. Finish the laptop setup, then refresh Devices & QR.');
    const token = String(station.customer_qr_token || '').trim();
    if (token.length < 32) throw new Error('The shop-desk QR migration has not been applied yet. Confirm the shop-desk QR migration `20261218133241_202612180001_shop_desk_customer_qr.sql` is present in your existing Supabase project, then refresh. Do not reset or recreate any existing shop or printer data.');
    const branch = state.locations.find(item => item.id === station.location_id);
    const url = publicPageUrl('customer.html', 'station', token);
    showQrCard({
      title: `${branch?.name || 'Shop'} · Customer uploads`,
      subtitle: `${state.selectedOrg?.name || 'Etlas Enterprise'} · ${station.name || 'Shop desk'}`,
      url,
      kind: 'station-customer'
    });
  } catch (error) {
    showToast(error?.message || 'Could not prepare the shop customer QR.', 'error');
  }
}

function openJobQr(job) {
  if (!job.public_tracking_token) return showToast('This job has no customer tracking QR. Older staff-created jobs do not have public tracking tokens.','error');
  try {
    const url=publicPageUrl('customer.html','job',job.public_tracking_token);
    showQrCard({title:`Job ${String(job.id).replaceAll('-','').slice(0,8).toUpperCase()}`,subtitle:job.original_filename || 'Customer print job',url,kind:'job'});
  } catch(error) { showToast(error.message,'error'); }
}
function getShopStations(locationId) {
  return state.stations.filter(station=>station.location_id===locationId&&!['disabled','maintenance'].includes(station.status));
}
function preferredShopStation(locationId) {
  const stations=getShopStations(locationId);
  return stations.sort((a,b)=>{
    const printerCount=id=>state.printers.filter(printer=>printer.station_id===id).length;
    const agentCount=id=>state.agents.filter(agent=>agent.station_id===id).length;
    return printerCount(b.id)-printerCount(a.id) || agentCount(b.id)-agentCount(a.id) || new Date(b.created_at||0)-new Date(a.created_at||0);
  })[0] || null;
}
async function ensureBranchStation(location) {
  const existing=preferredShopStation(location.id);
  if(existing) return existing;
  const random=crypto.getRandomValues(new Uint8Array(5));
  const stationCode='PK-'+Array.from(random).map(byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();
  const {data,error}=await supabase.from('stations').insert({location_id:location.id,name:'Print desk',station_code:stationCode,status:'active'}).select().single();
  if(error) throw error;state.stations.unshift(data);return data;
}
function validTimestamp(value) { if (!value) return null; const time = Date.parse(value); return Number.isFinite(time) && time > 946684800000 ? new Date(time) : null; }
function safeDateLabel(value, fallback='Not reported') { const date=validTimestamp(value); return date ? formatDate(date) : fallback; }
function safeLastSeen(value) { return safeDateLabel(value, 'Never connected'); }
function relativeLastSeen(value) {
  const date = validTimestamp(value);
  if (!date) return 'No accepted check-in yet';
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 5) return 'Checked in just now';
  if (seconds < 60) return `Checked in ${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Checked in ${minutes}m ago`;
  return `Checked in ${Math.floor(minutes / 60)}h ago`;
}
function agentIsOnline(agent) { const date=validTimestamp(agent?.last_seen_at); if(!agent || agent.status!=='online' || !date) return false; const age=Date.now()-date.getTime(); return age<120000 && age>-300000; }
function getStationAgent(stationId) {
  return state.agents.filter(a=>a.station_id===stationId).sort((a,b)=>(validTimestamp(b.last_seen_at)?.getTime()||0)-(validTimestamp(a.last_seen_at)?.getTime()||0))[0] || null;
}
function asList(value) {
  if (Array.isArray(value)) return value;
  if (value === null || typeof value === 'undefined') return [];
  if (typeof value === 'string') return value ? [value] : [];
  if (typeof value === 'object') return Object.values(value);
  return [];
}
function getAgentPrinters(agent) {
  if (!agent) return [];
  return asList(agent.installed_printers);
}
const waitForAgentCommand = milliseconds => new Promise(resolve => window.setTimeout(resolve, milliseconds));
function printerConnectionState(printer) {
  const station=state.stations.find(s=>s.id===printer.station_id);
  const agent=printer.capabilities?.agent_device_id ? state.agents.find(item=>item.device_id===printer.capabilities.agent_device_id) : (station ? getStationAgent(station.id) : null);
  if (!agentIsOnline(agent)) return {ready:false,agentDetected:false,testVerified:false,label:agent?(validTimestamp(agent.last_seen_at)?'Laptop offline':'Setup not finished'):'No computer connected',detail:agent?(validTimestamp(agent.last_seen_at)?`Last connected ${safeLastSeen(agent.last_seen_at)}`:'Laptop approved; waiting for the setup file to be run'):'Connect the shop computer using the one-file setup download'};
  const localName=printer.capabilities?.local_printer_name;
  if (printer.capabilities?.is_virtual || printer.capabilities?.queue_kind === 'virtual') return {ready:false,agentDetected:false,testVerified:false,isVirtual:true,label:'Virtual queue · not a physical printer',detail:'Windows reports this as a virtual printer. It cannot receive customer print jobs or have a customer QR.'};
  if (!localName) return {ready:false,agentDetected:false,testVerified:false,label:'Not mapped',detail:'Choose the matching printer detected by Windows'};
  const detected=getAgentPrinters(agent).find(x=>x.name===localName);
  if (detected?.isVirtual || detected?.queueKind === 'virtual') return {ready:false,agentDetected:false,testVerified:false,isVirtual:true,label:'Virtual queue · not a physical printer',detail:'Choose a real Epson, Canon, HP or other physical printer queue instead.'};
  if (!detected) return {ready:false,agentDetected:false,testVerified:false,label:'Not detected',detail:`Windows no longer reports “${localName}”`};
  const savedPort=String(printer.capabilities?.detected_port||'').trim();
  if (savedPort && detected.portName && savedPort !== detected.portName) return {ready:false,agentDetected:true,testVerified:false,label:'Printer connection changed',detail:`Windows now reports port ${detected.portName}; this record was linked to ${savedPort}. Update the mapping and run a new physical test page.`};
  const savedPnp=String(printer.capabilities?.detected_pnp_instance_id||'').trim();
  const livePnp=String(detected.pnpDeviceInstanceId||'').trim();
  if (savedPnp && livePnp && savedPnp !== livePnp) return {ready:false,agentDetected:true,testVerified:false,label:'Physical device changed',detail:'Windows reports a different printer hardware identity. Re-link it and confirm a new physical test page.'};
  if (detected.workOffline || /offline|error/i.test(String(detected.status||''))) return {ready:false,agentDetected:false,testVerified:false,label:'Windows reports a problem',detail:`${detected.portName || 'Printer port'} · ${detected.status || 'check queue'}`};
  const testVerified=Boolean(printer.capabilities?.physical_test_verified_at && printer.capabilities?.physical_test_verified_name===localName);
  return {ready:testVerified,agentDetected:true,testVerified,label:testVerified?'Physical test verified':'Test page required',detail:`${agent.host_name} · ${detected.driverName || detected.name} · ${detected.portName || 'port unknown'}${testVerified?` · verified ${safeDateLabel(printer.capabilities.physical_test_verified_at, 'date not recorded')}`:' · print and confirm a test page'}`};
}
async function mapPrinterToWindows(printerId, localName) {
  const printer=state.printers.find(p=>p.id===printerId); if(!printer) return;
  const changed=(printer.capabilities?.local_printer_name||'')!==(localName||'');
  const cap={...(printer.capabilities||{}),local_printer_name:localName||null};
  if(changed){delete cap.physical_test_verified_at;delete cap.physical_test_verified_by;delete cap.physical_test_verified_name;}
  try {
    const {error}=await supabase.from('printers').update({capabilities:cap,status:'offline'}).eq('id',printerId);
    if(error) throw error;
    await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute();
    showToast(localName?'Printer linked to this computer. Send a test page, check the paper physically came out, then confirm it here.':'Printer mapping cleared.','success');
  } catch(error) { showToast(error.message || 'Could not save the printer mapping.','error'); }
}
async function requestAgentCommand(agent, commandType, printerName = null, button = null) {
  if (!agent || !agent.device_id || !state.selectedOrg?.id) throw new Error('The connected laptop or selected business is missing.');
  if (!isWorkspaceManager()) throw new Error('Only a business owner or authorised manager can run laptop checks.');
  const originalText = button?.textContent || '';
  if (button) { button.disabled = true; button.textContent = commandType === 'test_printer' ? 'Sending test page…' : commandType === 'full_diagnostics' ? 'Starting diagnostics…' : 'Scanning Windows…'; }
  try {
    const { data: commandId, error: requestError } = await supabase.rpc('request_printkiosk_agent_command_v1', {
      p_organization_id: state.selectedOrg.id,
      p_device_id: agent.device_id,
      p_command_type: commandType,
      p_printer_name: printerName
    });
    if (requestError) throw requestError;
    if (!commandId) throw new Error('The laptop did not accept the requested command.');
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const { data, error } = await supabase.rpc('get_printkiosk_agent_command_v1', { p_command_id: commandId });
      if (error) throw error;
      if (data && ['completed', 'failed'].includes(data.status)) return data;
      await waitForAgentCommand(1800);
    }
    throw new Error('The command is still waiting for the laptop. Keep its connector running and try refreshing the device report. The request remains recorded.');
  } finally {
    if (button) { button.disabled = false; button.textContent = originalText; }
  }
}
async function requestAgentPrinterScan(deviceId, button) {
  const agent = state.agents.find(item => item.device_id === deviceId);
  if (!agentIsOnline(agent)) return showToast('This laptop is offline. Reconnect the connector before scanning its printers.','error');
  try {
    const command = await requestAgentCommand(agent, 'scan_printers', null, button);
    if (command.status === 'failed') throw new Error(command.result?.message || 'Windows could not complete the printer scan.');
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    const result = command.result || {};
    showToast(result.message || `Windows scan complete · ${result.queue_count ?? '—'} queues · ${result.physical_count ?? '—'} physical printers.`, result.physical_count > 0 ? 'success' : 'info');
  } catch (error) { showToast(error.message || 'Could not request a Windows printer scan.','error'); }
}
async function requestAgentFullDiagnostics(deviceId, button) {
  const agent = state.agents.find(item => item.device_id === deviceId);
  if (!agentIsOnline(agent)) return showToast('This laptop is offline. Reconnect the connector before collecting diagnostics.','error');
  try {
    const command = await requestAgentCommand(agent, 'full_diagnostics', null, button);
    if (command.status === 'failed') throw new Error(command.result?.message || 'The diagnostics request failed.');
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    showToast(command.result?.message || 'Full Windows diagnostics have started. The report will update when collection finishes.','success');
  } catch (error) { showToast(error.message || 'Could not request full diagnostics.','error'); }
}
async function runAndConfirmPrinterTest(printerId, button) {
  const printer = state.printers.find(item => item.id === printerId);
  if (!printer) return showToast('This printer record is no longer loaded. Refresh Devices & QR.','error');
  const connection = printerConnectionState(printer);
  if (!connection.agentDetected) return showToast('The laptop must be online and this exact physical Windows queue must be detected.','error');
  if (printer.capabilities?.is_virtual || !printer.capabilities?.local_printer_name) return showToast('Only a mapped physical Windows printer can receive a test page.','error');
  const agent = state.agents.find(item => item.device_id === printer.capabilities?.agent_device_id) || state.agents.find(item => item.station_id === printer.station_id && agentIsOnline(item));
  if (!agentIsOnline(agent)) return showToast('The connected laptop is offline.','error');
  const queueName = printer.capabilities.local_printer_name;
  if (!window.confirm(`Print a real test page on “${queueName}” now? This will send paper to the selected physical printer. Virtual queues are blocked.`)) return;
  try {
    const command = await requestAgentCommand(agent, 'test_printer', queueName, button);
    const result = command.result || {};
    if (command.status !== 'completed' || result.ok !== true || result.windows_accepted !== true) {
      throw new Error(result.message || 'Windows did not accept the physical test page.');
    }
    if (!window.confirm(`Windows accepted a test page for “${queueName}”. Did a real sheet of paper physically come out of that printer?`)) {
      showToast('Test page was submitted to Windows, but physical output was not confirmed. This printer remains unavailable for customer orders.','info');
      return;
    }
    const capabilities = { ...(printer.capabilities || {}), physical_test_verified_at: new Date().toISOString(), physical_test_verified_by: state.user.id, physical_test_verified_name: queueName, last_physical_test_result: result };
    const { error } = await supabase.from('printers').update({ capabilities, status: 'online' }).eq('id', printerId);
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    showToast('Physical test page printed and confirmed. This printer is now eligible while it remains connected.','success');
  } catch (error) { showToast(error.message || 'Could not complete the physical printer test.','error'); }
}


async function addDetectedPrinter(button){
  const stationId=button.dataset.stationId,agentId=button.dataset.agentId,name=button.dataset.name,driver=button.dataset.driver||'',port=button.dataset.port||'';
  if(!stationId||!name)return;
  const detectedCandidate=state.agents.find(a=>a.device_id===agentId);
  const localCandidate=getAgentPrinters(detectedCandidate).find(item=>item.name===name);
  if(localCandidate?.isVirtual || localCandidate?.queueKind==='virtual') return showToast('This is a virtual Windows queue, not a physical printer. It cannot be registered for customer printing.','error');
  const selectedId=button.dataset.matchPrinterId||document.getElementById(button.dataset.matchSelectId||'')?.value||'';
  const existing=selectedId?state.printers.find(printer=>printer.id===selectedId):state.printers.find(printer=>printer.station_id===stationId&&printer.capabilities?.local_printer_name===name);
  const source=`${name} ${driver}`.toLowerCase();
  const manufacturer=['epson','hp','hewlett','canon','brother','ricoh','kyocera','xerox','lexmark','samsung','zebra','tsc','star'].find(brand=>source.includes(brand))||'Other';
  const connection=/usb/i.test(port)?'usb':/bluetooth/i.test(port)?'bluetooth':/(wifi|wi-fi)/i.test(port)?'wifi':/(tcp|ip_|wsd|ipp|network|ethernet)/i.test(port)?'network':'other';
  const detected=state.agents.find(a=>a.device_id===agentId);
  const detectedDevice=getAgentPrinters(detected).find(item=>item.name===name)||{};
  const reportedSizes=Array.isArray(detectedDevice.supportedPaperSizes)?detectedDevice.supportedPaperSizes.filter(Boolean):[];
  const capabilities={...(existing?.capabilities||{}),agent_device_id:agentId,local_printer_name:name,detected_driver:driver,detected_driver_version:detectedDevice.driverVersion||null,detected_port:port,detected_port_monitor:detectedDevice.portMonitorName||null,detected_port_description:detectedDevice.portDescription||null,detected_printer_host_address:detectedDevice.printerHostAddress||null,detected_pnp_instance_id:detectedDevice.pnpDeviceInstanceId||null,detected_pnp_manufacturer:detectedDevice.pnpDeviceManufacturer||null,detected_queue_kind:detectedDevice.queueKind||'physical',is_virtual:Boolean(detectedDevice.isVirtual),connection_test_required:true,driver_reported_color:typeof detectedDevice.supportsColor==='boolean'?detectedDevice.supportsColor:null,driver_reported_duplex:typeof detectedDevice.supportsDuplex==='boolean'?detectedDevice.supportsDuplex:null,paper_condition:detectedDevice.paperCondition||'not_reported',consumable_condition:detectedDevice.consumableCondition||'not_reported',last_detected_at:new Date().toISOString()};
  const samePhysicalMapping = Boolean(existing && existing.capabilities?.agent_device_id === agentId && existing.capabilities?.local_printer_name === name && String(existing.capabilities?.detected_port||'') === String(port||'') && String(existing.capabilities?.detected_pnp_instance_id||'') === String(detectedDevice.pnpDeviceInstanceId||'') && String(existing.capabilities?.detected_driver_version||'') === String(detectedDevice.driverVersion||''));
  if (!samePhysicalMapping) {
    delete capabilities.physical_test_verified_at;
    delete capabilities.physical_test_verified_by;
    delete capabilities.physical_test_verified_name;
  }
  button.disabled=true;button.textContent=existing?'Linking…':'Adding…';
  try{
    let error;
    const baseUpdates={capabilities,connection_type:connection,status:'offline'};
    if(typeof detectedDevice.supportsColor==='boolean') baseUpdates.supports_color=detectedDevice.supportsColor;
    if(typeof detectedDevice.supportsDuplex==='boolean') baseUpdates.supports_duplex=detectedDevice.supportsDuplex;
    if(reportedSizes.length) baseUpdates.supported_paper_sizes=reportedSizes;
    if(existing){
      ({error}=await supabase.from('printers').update(baseUpdates).eq('id',existing.id));
    }else{
      ({error}=await supabase.from('printers').insert({station_id:stationId,printer_name:name,manufacturer,model:driver||null,is_default:Boolean(detectedDevice.default),supports_color:typeof detectedDevice.supportsColor==='boolean'?detectedDevice.supportsColor:false,supports_duplex:typeof detectedDevice.supportsDuplex==='boolean'?detectedDevice.supportsDuplex:false,supported_paper_sizes:reportedSizes.length?reportedSizes:['A4'],capabilities,status:'offline',connection_type:connection,qr_token:createPrinterQrToken()}));
    }
    if(error)throw error;
    await loadWorkspaceData(state.selectedOrg.id);renderCurrentRoute();
    showToast(existing?'Windows queue linked to the existing printer record. Send a test page and confirm the physical output.':'Printer profile registered. It is not active yet: link a real Windows queue and confirm a physical test page. The customer QR belongs to the shop desk, not this printer.','success');
  }catch(error){button.disabled=false;button.textContent=existing?'Link existing printer':'Add printer';showToast(error?.message||'Could not add or connect this printer.','error');}
}
function openAddPrinterForShop(shopId){
  if(!isWorkspaceManager()) return showToast('Your role cannot add printers to this business.','error');
  const shop=state.locations.find(item=>item.id===shopId);
  if(!shop) return showToast('This shop could not be found. Refresh the page and try again.','error');
  document.querySelector('#resource-editor')?.remove();
  const modal=document.createElement('div');
  modal.id='resource-editor';
  modal.className='modal-backdrop';
  modal.innerHTML=`<section class="editor-modal pk-add-printer-modal" role="dialog" aria-modal="true" aria-labelledby="add-printer-title"><header><div><span class="eyebrow">PRINTER MANAGEMENT · ${esc(shop.name)}</span><h2 id="add-printer-title">Register a printer profile</h2><p>Add the printer to your shop records before the hardware is available, or while you are preparing the shop. This does not install a driver or connect a printer. When the hardware is available, link the exact Windows queue and confirm a physical test page before accepting customer orders.</p></div><button type="button" class="icon-button" data-editor-close aria-label="Close editor">×</button></header><form class="operation-form" data-form="add-printer-manual" data-location-id="${esc(shopId)}"><div class="editor-fields"><label class="field-label">Printer display name<input name="printer_name" maxlength="100" required placeholder="e.g. Epson EcoTank L3250"></label><label class="field-label">Manufacturer<input name="manufacturer" maxlength="80" placeholder="Epson"></label><label class="field-label">Model<input name="model" maxlength="100" placeholder="L3250"></label><label class="field-label">How is it connected?<select name="connection_type"><option value="usb">USB cable</option><option value="wifi">Wi-Fi</option><option value="network">Ethernet / network</option><option value="bluetooth">Bluetooth</option><option value="other">Other / shared</option></select></label><label class="field-label">Printer type<select name="printer_type"><option value="office">Office / document printer</option><option value="photo">Photo printer</option><option value="receipt_thermal">Receipt / thermal printer</option><option value="label_barcode">Label / barcode printer</option><option value="wide_format">Wide format / plotter</option><option value="other">Other printer</option></select></label><label class="field-label">Supported paper sizes<input name="supported_paper_sizes" maxlength="300" value="A4, A5, A6, Letter, Legal" placeholder="A4, A5, Letter"><small>Enter sizes supported by this printer, separated by commas. You can adjust these in Printer settings.</small></label><label class="check-field"><input type="checkbox" name="supports_color"> Supports colour printing</label><label class="check-field"><input type="checkbox" name="supports_duplex"> Supports automatic two-sided printing</label><label class="check-field"><input type="checkbox" name="is_default"> Make this the default printer for the shop</label></div><footer><button type="button" class="button button-secondary" data-editor-close>Cancel</button><button type="submit" class="button button-primary">Add printer</button></footer></form></section>`;
  document.body.append(modal);
  modal.querySelector('input[name="printer_name"]')?.focus();
}

async function revokeAgentConnection(deviceId){
  if(!state.selectedOrg)return;
  if(!window.confirm('Remove this computer from the shop? Its pairing key will stop working. You can connect it again later.'))return;
  try{
    const {error}=await supabase.rpc('revoke_printkiosk_agent',{p_organization_id:state.selectedOrg.id,p_device_id:deviceId});
    if(error)throw error;
    await loadWorkspaceData(state.selectedOrg.id);renderCurrentRoute();showToast('Computer removed and its pairing key revoked.','success');
  }catch(error){showToast(error?.message||'Could not remove this computer.','error');}
}

async function openJobFile(jobId) {
  const job=state.jobs.find(j=>j.id===jobId); if(!job?.file_path) return showToast('This job does not have an uploaded file.','error');
  try {
    const {data,error}=await supabase.storage.from('print-job-files').createSignedUrl(job.file_path,600);
    if(error) throw error;
    window.open(data.signedUrl,'_blank','noopener');
  } catch(error) { showToast(error.message || 'Could not create a secure document link. Check file access policies.','error'); }
}

function printerModelTokens(value) {
  return String(value||'').toLowerCase().match(/[a-z]{1,5}[- ]?\d{2,6}[a-z]?|\d{3,6}/g)||[];
}
function detectedPrinterMatches(printer, device) {
  const savedText=[printer.model,printer.printer_name,printer.manufacturer].filter(Boolean).join(' ');
  const deviceText=[device.name,device.driverName].filter(Boolean).join(' ');
  const savedTokens=printerModelTokens(savedText), foundTokens=printerModelTokens(deviceText);
  const modelMatch=savedTokens.some(token=>foundTokens.some(found=>token.replace(/[ -]/g,'')===found.replace(/[ -]/g,'')));
  const brand=String(printer.manufacturer||'').toLowerCase();
  const brandMatch=!brand||brand==='other'||deviceText.toLowerCase().includes(brand)|| (brand==='hewlett-packard'&&/hp|hewlett/i.test(deviceText));
  return modelMatch&&brandMatch;
}

function renderPrinters(){
  const portalBase=getPublicPortalBaseUrl();
  const adminPhone=isAdminPhoneDevice();
  const portalForm=`<div class="pk-customer-portal-tools"><form class="inline-portal-form" data-form="portal-url"><div><b>Customer upload website</b><small>The permanent customer QR belongs to a shop desk, not an individual printer.</small></div><input name="portal_url" type="url" inputmode="url" placeholder="https://your-shop-domain.example/" value="${esc(portalBase)}" required><button type="submit" class="button button-secondary">Save address</button></form><button type="button" class="button button-secondary" data-customer-preview>Preview customer page ↗</button></div>`;
  const roleGuide=adminPhone
    ? `<section class="pk-role-banner pk-role-phone"><div class="pk-role-icon">ADMIN<br>PHONE</div><div><span class="eyebrow">DEVICE ROLE · ADMIN PHONE / SCANNER</span><h2>Use this phone to approve shop laptops and manage your business.</h2><p>Open the Camera app and scan the <strong>temporary staff-pairing QR</strong> displayed on the shop laptop. Check the computer name, choose the correct business and shop, then approve it. This phone does not create the pairing code. Customers never use this QR.</p><div class="pk-role-steps"><span>1 · Laptop displays temporary QR</span><span>2 · Admin phone scans</span><span>3 · Admin approves laptop</span></div><div class="pk-role-actions"><button type="button" class="button button-secondary button-small" data-device-role="laptop">Use shop-laptop mode</button><button type="button" class="button button-secondary button-small" data-device-role="auto">Use automatic detection</button></div></div></section>`
    : `<section class="pk-role-banner pk-role-laptop"><div class="pk-role-icon">SHOP<br>LAPTOP</div><div><span class="eyebrow">DEVICE ROLE · SHOP LAPTOP / QR DISPLAY</span><h2>Use this computer to display the one-time staff-pairing QR and run the printer connector.</h2><p>Choose the correct shop and press <strong>Create pairing QR on this laptop</strong>. Your admin phone scans and approves this computer. After pairing, this laptop detects the real printers and sends accepted print jobs to them. It does not approve itself.</p><div class="pk-role-actions"><button type="button" class="button button-secondary button-small" data-device-role="phone">Use admin-phone mode</button><button type="button" class="button button-secondary button-small" data-device-role="auto">Use automatic detection</button></div></div></section>`;
  const shops=state.locations.map(location=>{
    const stationIds=new Set(getShopStations(location.id).map(item=>item.id));
    const agents=state.agents.filter(agent=>stationIds.has(agent.station_id)).sort((a,b)=>(validTimestamp(b.last_seen_at)?.getTime()||0)-(validTimestamp(a.last_seen_at)?.getTime()||0));
    const printers=state.printers.filter(printer=>stationIds.has(printer.station_id));
    const computerCards=agents.map(agent=>{
      const online=agentIsOnline(agent),detected=getAgentPrinters(agent),facts=agent.device_facts||{};
      const hasHeartbeat=Boolean(validTimestamp(agent.last_seen_at));
      const setupFailed=agent.status==='error';
      const statusLabel=online?'Online and reporting':setupFailed?'Setup attempted · connector reported an error':hasHeartbeat?'Paired · currently offline':'Approved · awaiting first successful check-in';
      const diagnosticsState=String(facts.diagnostics_status||'pending');
      const collecting=diagnosticsState==='collecting'||diagnosticsState==='pending';
      const pendingFact=diagnosticsState==='collecting'?'Collecting…':diagnosticsState==='partial'?'Not available in partial report':'Not yet reported';
      const networkAdapters=asList(facts.physical_network_adapters);
      const networkSummary=networkAdapters.length?networkAdapters.map(item=>[item.name,item.status,item.link_speed].filter(Boolean).join(' · ')).join(' | '):(collecting?'Collecting network details…':'No active physical adapter reported');
      const volumeFacts=asList(facts.system_volumes);
      const diskFacts=asList(facts.physical_disks);
      const memoryModules=asList(facts.memory_modules);
      const cpuSummary=[facts.cpu_cores?`${facts.cpu_cores} cores`:null,facts.logical_processors?`${facts.logical_processors} logical processors`:null].filter(Boolean).join(' · ');
      const volumeSummary=volumeFacts.length?volumeFacts.map(item=>`${item.drive||'Drive'} ${item.free_gb??'—'} GB free / ${item.total_gb??'—'} GB`).join(' | '):(facts.system_drive_total_gb?`${facts.system_drive_free_gb??'—'} GB free of ${facts.system_drive_total_gb} GB`:pendingFact);
      const operatingSystem=[facts.operating_system,facts.os_version,facts.os_build?`Build ${facts.os_build}`:''].filter(Boolean).join(' · ') || (agent.platform==='win32'?'Windows · details collecting':agent.platform||pendingFact);
      const deviceRows=[['Computer',[facts.computer_manufacturer,facts.computer_model].filter(Boolean).join(' ')||agent.host_name||'Shop laptop'],['Operating system',operatingSystem],['Processor',facts.processor||pendingFact],['CPU layout',cpuSummary||pendingFact],['Memory',facts.total_memory_gb?`${facts.free_memory_gb??'—'} GB free of ${facts.total_memory_gb} GB`:pendingFact],['Storage volumes',volumeSummary],['Physical disks',diskFacts.length?diskFacts.map(item=>[item.model,item.size_gb?`${item.size_gb} GB`:null].filter(Boolean).join(' · ')).join(' | '):pendingFact],['Architecture',facts.architecture||pendingFact],['BIOS',[facts.bios_manufacturer,facts.bios_version].filter(Boolean).join(' · ')||pendingFact],['Mainboard',[facts.baseboard_manufacturer,facts.baseboard_product].filter(Boolean).join(' · ')||pendingFact],['PowerShell',facts.powershell_version?`${facts.powershell_version} · ${facts.powershell_edition||'edition unknown'}`:pendingFact],['Print Spooler',facts.print_spooler_status||pendingFact],['Network adapters',networkSummary],['Windows print queues',`${facts.windows_printer_queue_count??detected.length} installed · ${facts.physical_printer_queue_count??'—'} physical`],['PnP hardware candidates',`${facts.printer_hardware_device_count??'—'} detected by Windows`],['Full diagnostics',diagnosticsState==='complete'?'Complete':diagnosticsState==='collecting'?'Collecting in background':diagnosticsState==='partial'?'Partial · check connector log':'Starting shortly']];
      const drivers=asList(facts.installed_printer_drivers);
      const pnpDevices=asList(facts.printer_pnp_devices);
      const printerHardware=asList(facts.printer_hardware_devices);
      const usbDevices=asList(facts.related_usb_printer_devices);
      const networkFacts=asList(facts.network_ip_configuration);
      const printWarnings=asList(facts.recent_print_service_warnings);
      const diagnosticsLabel=diagnosticsState==='complete'?'Complete':diagnosticsState==='partial'?'Needs review':diagnosticsState==='collecting'?'Collecting':online?'Starting soon':'Waiting';
      const diagnosticsTrackClass=diagnosticsState==='collecting'?'is-collecting':diagnosticsState==='complete'?'is-complete':diagnosticsState==='partial'?'is-partial':'is-idle';
      const diagnosticsTrackWidth=diagnosticsState==='complete'?100:diagnosticsState==='partial'?72:diagnosticsState==='collecting'?36:online?16:7;
      const diagnosticGroup=(title,items,render,empty='No details reported yet.')=>`<section class="pk-diagnostic-group"><b>${title}</b>${items.length?items.map(render).join(''):`<small class="pk-diagnostics-empty">${empty}</small>`}</section>`;
      const queueDiagnostics=detected.map(device=>{
        const yesNo=value=>value===null||typeof value==='undefined'?'Not reported':value?'Yes':'No';
        const rows=[
          ['Windows status',[device.status,device.workOffline?'Work offline':''].filter(Boolean).join(' · ')||'Not reported'],
          ['Driver',[device.driverName,device.driverManufacturer,device.driverVersion&&`v${device.driverVersion}`].filter(Boolean).join(' · ')||'Not reported'],
          ['Driver INF / major version',[device.driverInfPath,device.driverMajorVersion].filter(Boolean).join(' · ')||'Not reported'],
          ['Port',[device.portName,device.portMonitorName,device.portDescription,device.portProtocol].filter(Boolean).join(' · ')||'Not reported'],
          ['Network printer endpoint',[device.portHostAddress,device.portNumber?`port ${device.portNumber}`:'',device.portSnmpEnabled===null||typeof device.portSnmpEnabled==='undefined'?'':`SNMP ${yesNo(device.portSnmpEnabled)}`].filter(Boolean).join(' · ')||'Not reported'],
          ['Queue type / routing',[device.type,device.queueKind,device.customerPrintingAllowed===false?'Customer printing blocked':'Customer routing candidate'].filter(Boolean).join(' · ')||'Not reported'],
          ['Default queue',yesNo(device.default)],['Shared queue',yesNo(device.isShared)],['Physical / virtual',device.isVirtual?'Virtual · blocked':'Physical candidate'],
          ['Colour capability',yesNo(device.supportsColor)],['Duplex capability',yesNo(device.supportsDuplex)+(device.duplexMode?` · ${device.duplexMode}`:'')],
          ['Default paper',device.paperSizeDefault||'Not reported'],['Supported paper sizes',asList(device.supportedPaperSizes).join(', ')||'Not reported'],
          ['Print configuration',[device.configurationColor,device.configurationPrintQuality,device.configurationMediaType,device.configurationInputBin,device.configurationOutputBin].filter(Boolean).join(' · ')||'Not reported'],
          ['Copies / collate / N-up',[device.configurationCopies,device.configurationCollate,device.configurationNUp].filter(Boolean).join(' · ')||'Not reported'],
          ['Device / WMI',[device.pnpDeviceManufacturer,device.pnpDeviceStatus,device.wmiAvailability&&`Availability ${device.wmiAvailability}`,device.wmiPrinterStatus&&`WMI status ${device.wmiPrinterStatus}`].filter(Boolean).join(' · ')||'Not reported'],
          ['WMI capabilities',[...asList(device.wmiCapabilityDescriptions),...asList(device.wmiCapabilities).map(value=>`Code ${value}`)].join(', ')||'Not reported'],
          ['WMI paper sizes',asList(device.wmiPaperSizes).join(', ')||'Not reported'],
          ['Resolution / maximum copies',[device.wmiHorizontalResolution&&`${device.wmiHorizontalResolution} × ${device.wmiVerticalResolution||'?'}`,device.wmiMaxCopies?`${device.wmiMaxCopies} copies`:null,device.wmiPrintQuality?`Quality ${device.wmiPrintQuality}`:null].filter(Boolean).join(' · ')||'Not reported'],
          ['Driver-reported alert',[device.errorStateLabel,device.errorDescription].filter(Boolean).join(' · ')||'No alert reported'],
          ['Paper condition',({low:'Low paper',out:'Out of paper',not_reported:'Not reported by driver'})[device.paperCondition]||device.paperCondition||'Not reported'],
          ['Ink / toner condition',({low:'Low ink / toner',out:'Out of ink / toner',not_reported:'Not reported by driver'})[device.consumableCondition]||device.consumableCondition||'Not reported'],
          ['Queued jobs',`${device.queuedJobCount??0} job(s)`],
          ['Recent queued-job details',asList(device.queuedJobs).map(job=>[`#${job.id}`,job.status,job.submitted_time?safeDateLabel(job.submitted_time, ''):'',job.size_bytes?`${job.size_bytes} bytes`:null].filter(Boolean).join(' · ')).join(' | ')||'No active queued jobs reported']
        ];
        return `<details class="pk-diagnostic-group pk-queue-diagnostic"><summary>${esc(device.name||'Windows printer queue')} · ${device.isVirtual?'VIRTUAL / BLOCKED':'physical candidate'}</summary>${rows.map(([label,value])=>`<div class="pk-diagnostic-line"><span>${esc(label)}</span><strong>${esc(String(value))}</strong></div>`).join('')}</details>`;
      }).join('');
      const diagnosticsHtml=`<details class="pk-diagnostics-details"><summary>Full Windows diagnostics · ${drivers.length} drivers · ${printerHardware.length} PnP printer candidates · ${usbDevices.length} USB references · ${detected.length} print queues</summary><div class="pk-diagnostics-content">${diagnosticGroup('Installed printer drivers',drivers.slice(0,40),item=>`<div class="pk-diagnostic-line"><span>${esc(item.name||'Driver')}</span><strong>${esc([item.manufacturer,item.version&&`v${item.version}`,item.inf_path].filter(Boolean).join(' · ')||'Version not reported')}</strong></div>`)}${diagnosticGroup('Physical disks',diskFacts,item=>`<div class="pk-diagnostic-line"><span>${esc(item.model||'Disk')}</span><strong>${esc([item.manufacturer,item.interface_type,item.media_type,item.size_gb&&`${item.size_gb} GB`,item.status].filter(Boolean).join(' · '))}</strong></div>`)}${diagnosticGroup('Storage volumes',volumeFacts,item=>`<div class="pk-diagnostic-line"><span>${esc(item.drive||'Drive')} · ${esc(item.volume_name||'')}</span><strong>${esc([item.free_gb!==null&&`${item.free_gb} GB free`,item.total_gb!==null&&`${item.total_gb} GB total`,item.file_system].filter(Boolean).join(' · '))}</strong></div>`)}${diagnosticGroup('RAM modules',memoryModules,item=>`<div class="pk-diagnostic-line"><span>${esc(item.manufacturer||'Memory module')}</span><strong>${esc([item.capacity_gb&&`${item.capacity_gb} GB`,item.configured_speed_mhz&&`${item.configured_speed_mhz} MHz`,item.speed_mhz&&`rated ${item.speed_mhz} MHz`].filter(Boolean).join(' · '))}</strong></div>`)}${diagnosticGroup('Printer devices (Device Manager)',pnpDevices.slice(0,40),item=>`<div class="pk-diagnostic-line"><span>${esc(item.name||'Printer device')}</span><strong>${esc([item.manufacturer,item.status,item.present===false?'Not present':'Present',item.problem_code?`Problem ${item.problem_code}`:''].filter(Boolean).join(' · '))}</strong></div>`)}${diagnosticGroup('Printer hardware detected (Plug and Play)',printerHardware.slice(0,80),item=>`<div class="pk-diagnostic-line"><span>${esc(item.name||'Printer hardware')}</span><strong>${esc([item.manufacturer,item.class,item.status,item.problem_code?`Problem ${item.problem_code}`:'',item.source].filter(Boolean).join(' · '))}</strong></div>`,'No printer-like hardware was found in the current Plug and Play scan. A physical USB or network printer may still need its vendor driver.')}${diagnosticGroup('Related USB devices',usbDevices.slice(0,30),item=>`<div class="pk-diagnostic-line"><span>${esc(item.name||'USB device')}</span><strong>${esc([item.manufacturer,item.class,item.status].filter(Boolean).join(' · '))}</strong></div>`)}${diagnosticGroup('Network address details',networkFacts.slice(0,8),item=>`<div class="pk-diagnostic-line"><span>${esc(item.adapter||'Network adapter')} · IPv4 ${esc(asList(item.ipv4_addresses).join(', ')||'not reported')} · gateway ${esc(asList(item.default_gateways).join(', ')||'not reported')}</span><strong>DNS: ${esc(asList(item.dns_servers).join(', ')||'Not reported')}</strong></div>`)}<section class="pk-diagnostic-group"><b>Full Windows printer queues</b>${queueDiagnostics||'<small class="pk-diagnostics-empty">No queue details have been reported.</small>'}</section>${diagnosticGroup('Recent PrintService warnings',printWarnings.slice(0,12),item=>`<div class="pk-diagnostic-line"><span>Event ${esc(item.id)} · ${esc(item.level)}</span><strong>${esc(item.time_utc?safeDateLabel(item.time_utc, 'Time not reported'):item.provider||'Time not reported')}</strong></div>`,'No warnings reported, or the Windows operational log is unavailable.')}</div></details>`;
      const hardwareCandidates=printerHardware.filter(item=>!detected.some(queue=>(String(queue.pnpDeviceInstanceId||'')&&String(queue.pnpDeviceInstanceId)===String(item.instance_id||''))||(String(queue.name||'').toLowerCase()===String(item.name||'').toLowerCase())));
      const hardwareNotice=online&&hardwareCandidates.length?`<div class="pk-empty-inline"><b>Windows sees ${hardwareCandidates.length} possible printer hardware device(s), but these are not yet installed print queues.</b><p>${hardwareCandidates.map(item=>esc(item.name||'Printer device')).join(' · ')}. Install the manufacturer driver, finish adding the printer in Windows, then run Scan printers now again. A Device Manager sighting alone is not proof that printing works.</p></div>`:'';
      const detectedHtml=online&&detected.length?detected.map(device=>{
        const existing=printers.find(printer=>printer.capabilities?.local_printer_name===device.name&&(!printer.capabilities?.agent_device_id||printer.capabilities.agent_device_id===agent.device_id));
        const existingPortMatches=!existing || !existing.capabilities?.detected_port || !device.portName || existing.capabilities.detected_port===device.portName;
        const existingPnpMatches=!existing || !existing.capabilities?.detected_pnp_instance_id || !device.pnpDeviceInstanceId || existing.capabilities.detected_pnp_instance_id===device.pnpDeviceInstanceId;
        const remapRequired=Boolean(existing && (!existingPortMatches || !existingPnpMatches));
        const matches=printers.filter(printer=>!printer.capabilities?.local_printer_name&&detectedPrinterMatches(printer,device));
        const isVirtual=Boolean(device.isVirtual || device.queueKind==='virtual');
        const attrs=`data-add-detected-printer data-agent-id="${esc(agent.device_id)}" data-station-id="${esc(agent.station_id)}" data-name="${esc(device.name)}" data-driver="${esc(device.driverName||'')}" data-port="${esc(device.portName||'')}"`;
        const action=isVirtual?'<span class="pk-tag pk-tag-warn">Virtual queue · blocked</span>':remapRequired?`<button class="button button-primary button-small" type="button" ${attrs} data-match-printer-id="${esc(existing.id)}">Update mapping · retest</button>`:existing?'<span class="pk-tag pk-tag-good">Already linked</span>':matches.length===1?`<button class="button button-primary button-small" type="button" ${attrs} data-match-printer-id="${esc(matches[0].id)}">Link existing record</button>`:`<button class="button button-primary button-small" type="button" ${attrs}>Register this detected printer</button>`;
        const alerts=[device.paperCondition==='low'?'Paper low':device.paperCondition==='out'?'Paper empty':'',device.consumableCondition==='low'?'Ink / toner low':device.consumableCondition==='out'?'Ink / toner empty':''].filter(Boolean);
        return `<div class="pk-detected-row"><span class="pk-device-icon">${iconHTML('i-printer')}</span><div class="pk-row-copy"><b>${esc(device.name)}</b><small>${esc([device.driverName,device.portName,device.status].filter(Boolean).join(' · ')||'Detected by operating system')}</small>${alerts.length?`<em>${esc(alerts.join(' · '))} · driver report</em>`:''}</div>${action}</div>`;
      }).join(''):'<div class="pk-empty-inline">'+(online?(printerHardware.length?'Windows sees possible printer hardware, but no Windows print queue is installed for it yet. Install the printer manufacturer driver, finish adding the printer in Windows, then tap Scan printers now again.':'No printer-like hardware or Windows print queue was found in the latest scan. Connect the printer by USB or shop Wi-Fi, install its official Windows driver, then tap Scan printers now again.'):'No successful live report has arrived yet. Keep the laptop connector open and check its connection message. Printer detection will appear here after the first accepted heartbeat.')+'</div>';
      return `<article class="pk-computer-card"><div class="pk-computer-head"><span class="pk-device-icon pk-laptop-icon">${iconHTML('i-monitor')}</span><div class="pk-computer-title"><b>${esc(agent.host_name||'Shop laptop')}</b><small>${esc(agent.platform==='win32'?'Windows':(agent.platform||'Computer'))} · ${hasHeartbeat?`Connector ${esc(agent.agent_version||'version unknown')}`:'Connector version pending first check-in'}</small></div><span class="pk-state ${online?'is-online':setupFailed?'is-error':hasHeartbeat?'is-offline':'is-waiting'}"><i></i>${online?'ONLINE':setupFailed?'SETUP ERROR':hasHeartbeat?'OFFLINE':'SETUP PENDING'}</span></div><div class="pk-status-explain"><b>${statusLabel}</b><span>${online?`The approved laptop is connected. ${relativeLastSeen(agent.last_seen_at)}. The admin phone checks for new laptop data automatically every 5 seconds.`:setupFailed?`The connector ran but stopped with an error: ${esc(agent.last_error||'No error details were reported.')}. Fix the displayed issue and run the setup file again from Downloads; you do not need another phone approval.`:hasHeartbeat?`Last check-in: ${safeLastSeen(agent.last_seen_at)}. Open the connector on the laptop to reconnect.`:'The phone approval is saved, but PrintKiosk has not received a successful heartbeat from this laptop. The connector may be running while its connection is being rejected. Check the connector window for the detailed Supabase response, then use Repair / start connector if needed.'}</span></div><div class="pk-live-report"><div class="pk-live-report-head"><span>HARDWARE & PRINTER DIAGNOSTICS</span><b class="${diagnosticsTrackClass}">${diagnosticsLabel}</b></div><div class="pk-live-report-track ${diagnosticsTrackClass}"><span style="width:${diagnosticsTrackWidth}%"></span></div><small>${online?(diagnosticsState==='complete'?'System inventory is complete. Printer discovery remains available for rescans.':diagnosticsState==='partial'?'The laptop is connected, but part of the inventory needs review. Check the connector log for details.':diagnosticsState==='collecting'?'Basic heartbeat accepted. The extended Windows inventory is collecting in the background.':'The laptop is online. Extended hardware checks are about to start.'):'The last accepted laptop report will appear here after the connector checks in.'}</small></div><div class="pk-facts-grid">${deviceRows.map(([label,value])=>`<div><small>${label}</small><b>${esc(value)}</b></div>`).join('')}</div><div class="pk-section-line"><b>Printers found on this laptop</b><span>${online?detected.length:'—'} found</span></div><div class="pk-detected-list">${detectedHtml}${hardwareNotice}</div>${diagnosticsHtml}<div class="pk-card-actions">${online?`<button class="button button-secondary" type="button" data-agent-scan="${esc(agent.device_id)}">Scan printers now</button><button class="button button-secondary" type="button" data-agent-full-check="${esc(agent.device_id)}">Refresh full diagnostics</button><button class="button button-primary" type="button" data-station-customer-qr="${esc(agent.station_id)}">Create / show customer QR for this desk</button>`:`<button class="button button-secondary" type="button" disabled title="The laptop must report its first successful heartbeat before the customer QR is released.">Customer QR unlocks when laptop is online</button>`}${!adminPhone?`<button class="button button-secondary" type="button" data-agent-repair="${esc(agent.device_id)}">Update / repair connector on this laptop</button>`:''}<button class="button-danger" type="button" data-agent-revoke="${esc(agent.device_id)}">Remove laptop</button></div><p class="pk-caution">This QR stays with the shop desk. Customers can choose any currently connected, test-verified physical printer; changing printer hardware does not change the QR.</p></article>`;
    }).join('');
    const noComputers=agents.length?'':`<div class="pk-first-connect"><div class="pk-first-connect-icon">01</div><div><span class="eyebrow">FIRST CONNECTION</span><h3>No laptop is paired with this shop yet.</h3><p>${adminPhone?'You are on the admin phone. Do not create a QR here. Open the same PrintKiosk website on the shop laptop; the laptop will create the pairing QR for you to scan.':'You are on a computer browser. Use the action below to create the pairing QR on this laptop. Your admin phone scans it using its camera.'}</p></div></div>`;
    const printerCards=printers.length?printers.map(printer=>{
      const connection=printerConnectionState(printer),driver=printer.capabilities?.detected_driver||printer.model||printer.manufacturer||'Operating-system driver';
      const sameModel=printers.some(other=>other.id!==printer.id&&other.model&&String(other.model).toLowerCase()===String(printer.model||'').toLowerCase()&&String(other.manufacturer||'').toLowerCase()===String(printer.manufacturer||'').toLowerCase());
      const routingNote = connection.ready
        ? '<p class="pk-printer-meta">Available through this shop desk’s customer QR. The shop can change printer assignments without changing the customer label.</p>'
        : '<p class="pk-caution">This printer is not yet eligible for customer orders. Link its Windows queue and confirm a physical test page first.</p>';
      return `<article class="pk-printer-card"><div class="pk-printer-head"><span class="pk-device-icon">${iconHTML('i-printer')}</span><div class="pk-row-copy"><b>${esc(printer.printer_name)}</b><small>${esc([printer.manufacturer,printer.model,driver].filter(Boolean).join(' · '))}</small><span class="pk-state ${connection.ready?'is-online':connection.agentDetected?'is-waiting':'is-offline'}"><i></i>${connection.ready?'READY · TEST VERIFIED':connection.agentDetected?'DETECTED · TEST REQUIRED':'NOT READY'}</span></div></div><p class="pk-printer-detail">${esc(connection.detail)}</p>${printer.capabilities?.detected_port?`<div class="pk-printer-meta"><span>Port: ${esc(printer.capabilities.detected_port)}</span><span>Driver: ${esc(printer.capabilities.detected_driver_version||'Version not reported')}</span></div>`:''}${sameModel?'<p class="pk-caution">Another record has the same model. Keep separate records only for separate physical devices.</p>':''}${routingNote}<div class="pk-card-actions">${connection.agentDetected?`<button type="button" class="button button-primary" data-printer-run-test="${esc(printer.id)}">${connection.testVerified?'Run test page again':'Send physical test page'}</button>`:''}<button type="button" class="button button-secondary" data-resource-edit="printer" data-record-id="${esc(printer.id)}">Printer settings</button>${state.selectedOrg?.role==='owner'?`<button type="button" class="button-danger" data-resource-delete="printer" data-record-id="${esc(printer.id)}">Remove</button>`:''}</div></article>`;
    }).join(''):'<div class="pk-empty-inline">No printer profiles are registered for this shop yet. You can register a profile before the hardware is available, or pair the laptop first and use a Windows-discovered queue. In both cases, the printer stays inactive until the exact Windows queue is linked and a physical test page is confirmed.</div>';
    const onlineCount=agents.filter(agentIsOnline).length;
    const pairingAction=adminPhone?`<div class="pk-phone-scan-note"><b>Phone action</b><span>Open the admin phone Camera app and scan the temporary pairing QR shown on the shop laptop. Approve the laptop after checking its name. Do not use a printer customer QR here.</span></div>`:`<button class="button button-primary pk-pair-cta" type="button" title="Create the one-time pairing QR on this shop laptop" data-connect-computer="${esc(location.id)}" data-organization-id="${esc(state.selectedOrg?.id||'')}">${agents.length?'Pair another laptop':'Create pairing QR on this laptop'} <span aria-hidden="true">→</span></button>`;
    return `<section class="pk-shop-card"><header class="pk-shop-head"><div><span class="eyebrow">SHOP</span><h2>${esc(location.name)}</h2><p>${esc([location.town,location.county].filter(Boolean).join(' · ')||'Shop location')}</p></div><div class="pk-shop-summary"><b>${printers.length}</b><small>registered printers</small></div></header><div class="pk-shop-body"><section class="pk-zone"><div class="pk-zone-head"><div><span class="eyebrow">STEP 1 · PHONE + LAPTOP</span><h3>Pair the shop laptop with your admin phone</h3><p>The shop laptop displays a one-time approval QR. Your admin phone scans it and approves the laptop. This QR is temporary and is never given to customers.</p></div><span class="pk-counter">${onlineCount}/${agents.length} online</span></div>${noComputers}${pairingAction}<div class="pk-qr-separation-note"><b>Staff pairing QR · temporary</b><span>Displayed on the shop laptop, scanned by the admin phone, expires after five minutes and is used only to approve that computer.</span></div>${computerCards}</section><section class="pk-zone"><div class="pk-zone-head"><div><span class="eyebrow">STEP 2 · PRINTER INVENTORY</span><h3>Manage the printers available at this desk</h3><p>Add a printer profile now, or link a queue the laptop has already found. A profile is only a record; the actual Windows queue must be linked and physically test-printed before customers can use it. The customer QR belongs to the shop desk, so you never need to reprint it when you add, replace or move printers.</p></div><div class="pk-zone-tools"><span class="pk-counter">${printers.filter(p=>printerConnectionState(p).ready).length}/${printers.length} ready</span>${isWorkspaceManager()?`<button class="button button-secondary" type="button" data-add-shop-printer="${esc(location.id)}">＋ Register printer profile</button>`:''}</div></div><div class="pk-qr-separation-note"><b>Customer QR · one per shop desk</b><span>Displayed from the connected laptop card above. It routes customers to printers that are currently connected, physical and test-verified. Printer changes do not require a new customer QR.</span></div><div class="pk-printer-list">${printerCards}</div></section></div></section>`;
  }).join('');
  const emptyShops=`<div class="pk-empty-inline"><b>No shop has been added yet.</b><p>First create your business, then add the physical shop where the laptop and printer are located.</p>${routeButton('businesses','Set up business and shop',true)}</div>`;
  const emptyBusiness=`<div class="pk-empty-inline"><b>No business selected.</b><p>Open your existing business first. Do not create a duplicate business just to pair a laptop.</p>${routeButton('businesses','Open business setup',true)}</div>`;
  return heading('Devices & printer setup','CONNECT · DETECT · TEST · SERVE CUSTOMERS','The shop laptop creates a one-time pairing QR; the admin phone scans and approves it. The laptop then discovers printers, while one permanent shop-desk QR routes customers to whichever verified printers are currently available.',routeButton('dashboard','Back to overview'))+workspaceNotice()+roleGuide+`<section class="pk-flow-banner"><div class="pk-flow-step"><span>1</span><div><b>Shop laptop</b><small>Create the one-time pairing QR here.</small></div></div><div class="pk-flow-arrow">→</div><div class="pk-flow-step"><span>2</span><div><b>Admin phone</b><small>Scan the laptop QR and approve the shop.</small></div></div><div class="pk-flow-arrow">→</div><div class="pk-flow-step"><span>3</span><div><b>Printers</b><small>Discover, link and test any printer on this laptop.</small></div></div></section>`+(state.selectedOrg?(shops||emptyShops):emptyBusiness)+panel('Customer QR destination','This is the public HTTPS website customers reach after scanning the permanent QR for a shop desk.',portalForm);
}

function renderPricing() {
  const form=state.selectedOrg?`<form class="operation-form" data-form="price"><h3>Create a price profile</h3><div class="form-grid">${formField('Profile name','name','text',true,'Standard shop rates')}${formField('Black & white per page (KES)','black_white_price','number',true,'5','min="0" step="0.01"')}${formField('Colour per page (KES)','color_price','number',true,'20','min="0" step="0.01"')}<label class="field-label">Apply prices to<select name="scope"><option value="organization">Every shop in this business</option><option value="location">One specific shop</option></select></label><label class="field-label">Shop (only for one-shop pricing)<select name="location_id">${selectOptions(state.locations,'id',x=>x.name,'Choose a shop')}</select></label></div><button class="button button-primary" type="submit">Save price profile</button></form>`:emptyState('Create a business first','Pricing profiles are business-scoped.');
  const list=state.prices.length?`<div class="record-list">${state.prices.map(p=>`<div class="record-card"><div><b>${esc(p.name)}</b><small>${esc(p.scope==='organization'?'All shops':p.scope==='location'?'One shop':'Older saved pricing')} · B&W ${kes(p.black_white_price)} / page · Colour ${kes(p.color_price)} / page</small></div><div class="resource-actions">${isWorkspaceManager()?`<button type="button" class="button button-secondary" data-resource-edit="price_profile" data-record-id="${esc(p.id)}">Edit</button><button type="button" class="button ${p.is_active?'button-secondary':'button-primary'}" data-price-active="${esc(p.id)}" data-active="${p.is_active?'true':'false'}">${p.is_active?'Deactivate':'Activate'}</button>`:`<span class="status-pill">${p.is_active?'Active':'Inactive'}</span>`}${state.selectedOrg?.role==='owner'?`<button type="button" class="button-danger" data-resource-delete="price_profile" data-record-id="${esc(p.id)}">Delete</button>`:''}</div></div>`).join('')}</div>`:emptyState('No prices configured','Set your per-page prices before customer checkout is enabled.');
  const action=state.prices.length?routeButton('dashboard','Finish setup',true):'';
  return settingsSubnav()+heading('Prices','BUSINESS SETTINGS','Configure your own black-and-white and colour rates in Kenyan shillings.',`${routeButton('settings','Back to Settings')}${action}`)+workspaceNotice()+panel('New price profile','Set prices for all shops or give one shop its own rates.',form)+panel('Your pricing',`${state.prices.length} profile(s)`,list);
}
function renderPerformance() {
  if (!state.selectedOrg) return heading('Printer performance','OPERATIONS','Create or open a business to view printer performance.') + workspaceNotice();
  const inventoryAlerts = [];
  const blocks = state.printers.map(printer => {
    const printerInventory = state.inventory.filter(row=>row.printer_id===printer.id);
    const inv = printerInventory.find(row => String(row.paper_size).toLowerCase()==='a4') || printerInventory[0];
    const costProfile = state.printerCosts.find(row=>row.printer_id===printer.id);
    const cost = costProfile || {};
    const economicsConfigured = Boolean(costProfile && printerInventory.length);
    const summary = state.printerProfit.find(row=>row.printer_id===printer.id) || {};
    const jobs = state.jobs.filter(job=>job.printer_id===printer.id && ['paid','queued','printing','completed'].includes(job.status));
    const orderValue = Number(summary.expected_revenue ?? jobs.reduce((sum,job)=>sum+Number(job.amount||0),0));
    const pages = Number(summary.billable_pages ?? jobs.reduce((sum,job)=>sum+Math.max(0,Number(job.page_count||0))*Math.max(1,Number(job.copies||1)),0));
    const sheets = jobs.reduce((sum,job)=>sum+(job.sides==='duplex'?Math.ceil(Number(job.page_count||0)/2):Number(job.page_count||0))*Math.max(1,Number(job.copies||1)),0);
    const paperCost = jobs.reduce((sum,job)=>{
      const jobSheets=(job.sides==='duplex'?Math.ceil(Number(job.page_count||0)/2):Number(job.page_count||0))*Math.max(1,Number(job.copies||1));
      const jobStock=printerInventory.find(row=>String(row.paper_size).toLowerCase()===String(job.paper_size||'').toLowerCase());
      return sum+jobSheets*Number(jobStock?.cost_per_sheet||0);
    },0);
    const printCost = jobs.reduce((sum,job)=>sum+(job.color_mode==='color'?Number(cost.color_cost_per_page||0):Number(cost.black_cost_per_page||0))*Number(job.page_count||0)*Number(job.copies||1)+Number(cost.maintenance_cost_per_job||0),0);
    const activeDays=new Set(jobs.map(job=>String(job.created_at||'').slice(0,10)).filter(Boolean)).size;
    const estimatedCost = economicsConfigured ? Number(summary.estimated_direct_cost ?? (paperCost+printCost+(Number(cost.fixed_daily_cost||0)*activeDays))) : null;
    const contribution = economicsConfigured ? Number(summary.estimated_contribution ?? (orderValue-estimatedCost)) : null;
    printerInventory.filter(row=>Number(row.sheets_remaining)<=Number(row.reorder_level)).forEach(row=>inventoryAlerts.push(`${printer.printer_name} · ${row.paper_size}: ${row.sheets_remaining} sheets remaining`));
    const supports = (Array.isArray(printer.supported_paper_sizes)?printer.supported_paper_sizes:['A4']);
    return `<article class="performance-printer-card"><div class="performance-card-head"><div><span class="eyebrow">PRINTER</span><h3>${esc(printer.printer_name)}</h3><small>${esc([printer.manufacturer,printer.model].filter(Boolean).join(' · ')||'Model not recorded')}</small></div><span class="status-pill">${esc(printer.status)}</span></div><div class="performance-stats"><div><small>Order value (all records)*</small><b>${kes(orderValue)}</b></div><div><small>Estimated cost</small><b>${estimatedCost===null?'Set costs first':kes(estimatedCost)}</b></div><div><small>Estimated contribution</small><b class="${contribution===null?'':contribution>=0?'positive-value':'negative-value'}">${contribution===null?'Incomplete':kes(contribution)}</b></div><div><small>Billable pages</small><b>${pages.toLocaleString('en-KE')}</b></div></div>${printerInventory.length?`<div class="printer-stock-snapshot"><b>Recorded paper stock</b><div>${printerInventory.map(row=>`<span>${esc(row.paper_size)}: <strong>${Number(row.sheets_remaining).toLocaleString('en-KE')}</strong> sheets${Number(row.sheets_remaining)<=Number(row.reorder_level)?' · reorder soon':''}</span>`).join('')}</div></div>`:'<div class="printer-stock-snapshot"><b>No paper baseline recorded</b><small>Enter the number of sheets currently available to start stock tracking.</small></div>'}<form class="operation-form compact-form" data-form="printer-economics" data-printer-id="${esc(printer.id)}"><h4>Add or update one paper size and its running costs</h4><div class="form-grid"><label class="field-label">Paper size<select name="paper_size">${supports.map(size=>`<option value="${esc(size)}" ${String(inv?.paper_size||'A4').toLowerCase()===String(size).toLowerCase()?'selected':''}>${esc(size)}</option>`).join('')}</select></label><label class="field-label">Stock remaining (sheets)<input name="sheets_remaining" type="number" min="0" step="1" required value="${esc(inv?.sheets_remaining??0)}"></label><label class="field-label">Low-stock warning at<input name="reorder_level" type="number" min="0" step="1" required value="${esc(inv?.reorder_level??100)}"></label><label class="field-label">Paper cost per sheet (KES)<input name="cost_per_sheet" type="number" min="0" step="0.0001" value="${esc(inv?.cost_per_sheet??0)}"></label><label class="field-label">Black & white running cost/page (KES)<input name="black_cost_per_page" type="number" min="0" step="0.0001" value="${esc(cost.black_cost_per_page??0)}"></label><label class="field-label">Colour running cost/page (KES)<input name="color_cost_per_page" type="number" min="0" step="0.0001" value="${esc(cost.color_cost_per_page??0)}"></label><label class="field-label">Maintenance cost/job (KES)<input name="maintenance_cost_per_job" type="number" min="0" step="0.01" value="${esc(cost.maintenance_cost_per_job??0)}"></label><label class="field-label">Fixed daily cost (KES)<input name="fixed_daily_cost" type="number" min="0" step="0.01" value="${esc(cost.fixed_daily_cost??0)}"></label></div><button class="button button-primary" type="submit">Save stock & costs</button></form>${inv&&Number(inv.sheets_remaining)<=Number(inv.reorder_level)?`<div class="stock-alert">Low paper stock · Reorder soon</div>`:''}</article>`;
  }).join('');
  return heading('Printer performance','BUSINESS INTELLIGENCE','See each printer’s recorded job value, estimated running costs, contribution and paper stock.',routeButton('dashboard','Back to overview'))+workspaceNotice()+`<div class="notice performance-note"><b>How the numbers work</b><span>Order value uses PrintKiosk job amounts. Cost and contribution appear after you record a paper stock line and printer cost assumptions; they are estimates, not audited profit or confirmed cash receipts. Paper stock is deducted when staff mark a job completed; physical sensors are used only where the printer driver reports them.</span></div>`+(inventoryAlerts.length?`<section class="stock-alert-panel"><b>Stock needing attention</b>${inventoryAlerts.map(a=>`<div>${esc(a)}</div>`).join('')}</section>`:'')+(blocks||emptyState('No printers yet','Connect a laptop and register its detected printer to start tracking performance.'));
}

function renderTeam() {
  if (!state.selectedOrg) return settingsSubnav()+heading('Team access','BUSINESS SETTINGS','Manage business access.',routeButton('settings','Back to Settings')) + workspaceNotice();
  const isOwner = state.selectedOrg.role === 'owner';
  const roles = [
    ['owner','Owner — full business administration'],
    ['regional_manager','Regional manager — multiple shops'],
    ['branch_manager','Shop manager — day-to-day operations'],
    ['station_operator','Shop operator — day-to-day print orders'],
    ['finance_admin','Finance admin — finance workflows'],
    ['support_admin','Support admin — support workflows']
  ];
  const roleOptions = (current) => roles.map(([value,label]) => `<option value="${value}" ${value===current?'selected':''}>${label}</option>`).join('');
  const members = state.members.length ? `<div class="team-list">${state.members.map(member => `<div class="team-member"><div class="team-member-id"><span class="team-member-avatar">${esc((member.full_name || member.email || 'U').slice(0,1).toUpperCase())}</span><span><b>${esc(member.full_name || member.email || 'Business member')}</b><small>${esc(member.email || 'Email unavailable')} · Joined ${safeDateLabel(member.joined_at, 'date unavailable')}</small></span></div><div class="team-member-controls"><select aria-label="Role for ${esc(member.email || member.member_user_id)}" data-member-role="${esc(member.member_user_id)}" ${isOwner?'':'disabled'}>${roleOptions(member.role)}</select>${isOwner ? `<button type="button" class="button button-danger" data-member-remove="${esc(member.member_user_id)}">Remove</button>` : `<span class="status-pill">${esc(member.role)}</span>`}</div></div>`).join('')}</div>` : emptyState('No team members listed', state.membersError || 'Only registered PrintKiosk accounts can be added to this business.');
  const addForm = isOwner ? `<form class="operation-form" data-form="team-member"><h3>Add a team member</h3><p>The person must already have a PrintKiosk account. Enter the same email they use to sign in.</p>${formField('Team member email','email','email',true,'person@example.com','autocomplete="email"')}<label class="field-label" for="member-role">Business role<select id="member-role" name="role" required>${roleOptions('branch_manager')}</select></label><button class="button button-primary" type="submit">Add member to business</button></form>` : `<div class="notice"><b>Read-only team access.</b> Only a business owner can add members, change roles or remove access.</div>`;
  const scope = `<div class="admin-permissions"><div><b>Owner</b><small>Full control of this business: team access, shops, computers, printers, prices and orders.</small></div><div><b>Regional / shop managers</b><small>Can maintain shops and operational records, but cannot grant ownership or remove the last owner.</small></div><div><b>Specialist roles</b><small>Shop operations, finance and support roles are separated for future least-privilege workflows.</small></div></div>`;
  return settingsSubnav()+heading('Team access','BUSINESS SETTINGS',`Manage access to ${esc(state.selectedOrg.name)}. The business owner has full administrative control.`,routeButton('settings','Back to Settings')) + workspaceNotice() + panel('Business administration', 'Your role and authority in this business.', `<div class="owner-banner"><span class="owner-shield">♜</span><div><b>${isOwner ? 'You are the business owner' : `Your role: ${esc(state.selectedOrg.role)}`}</b><small>${isOwner ? 'You can administer this business and delegate roles to other registered PrintKiosk users.' : 'Your current permissions are limited by your assigned role.'}</small></div></div>${scope}`) + panel('Team members', `${state.members.length} member(s) in this business`, members + (state.membersError ? `<p class="form-feedback is-error">${esc(state.membersError)}</p>` : '')) + (isOwner ? panel('Add or invite access', 'Add an existing PrintKiosk account by email.', addForm) : '');
}

function renderJobs() {
  const rows=state.jobs.length?`<div class="table-wrap"><table><thead><tr><th>Customer / file</th><th>Print options</th><th>Estimate</th><th>Status</th><th>Actions</th></tr></thead><tbody>${state.jobs.map(j=>{
    const printer=state.printers.find(p=>p.id===j.printer_id);
    const ready=Boolean(printer && printerConnectionState(printer).ready && !printer.capabilities?.is_virtual);
    const managed=Boolean(j.file_path && j.status!=='upload_pending');
    const canSend=j.status==='paid' && ready && isWorkspaceManager();
    const error=j.print_error?`<small class="job-print-error">${esc(j.print_error)}</small>`:'';
    const allowedTransitions={
      upload_pending:[],uploaded:['validated','awaiting_payment','paid','failed','cancelled'],
      validated:['awaiting_payment','paid','failed','cancelled'],awaiting_payment:['paid','failed','cancelled'],
      paid:['cancelled'],queued:[],printing:[],submitted:['completed'],failed:['paid','cancelled'],
      completed:[],cancelled:[],expired:['cancelled']
    };
    const statusChoices=allowedTransitions[j.status]||[];
    const statusControl=statusChoices.length?`<select aria-label="Update order ${esc(j.original_filename||j.id)}" data-job-status="${esc(j.id)}"><option value="">Update order…</option>${statusChoices.map(x=>`<option value="${x}">${x==='paid'?'Confirm CASH received':x==='completed'?'Confirm paper collected':x.replaceAll('_',' ')}</option>`).join('')}</select>`:'';
    const latestAttempt = state.paymentAttempts.find(attempt => attempt.job_id === j.id);
    const canRequestMpesa = isWorkspaceManager() && ['uploaded','validated','awaiting_payment'].includes(j.status);
    const activeMpesa = latestAttempt && ['created','initiated','pending'].includes(latestAttempt.status);
    const mpesaAction = canRequestMpesa ? (activeMpesa
      ? `<button type="button" class="button button-secondary" data-mpesa-query="${esc(latestAttempt.id)}">Check M-Pesa status</button>`
      : `<button type="button" class="button button-secondary" data-mpesa-start="${esc(j.id)}">Request M-Pesa</button>`) : '';
    const mpesaDetail = latestAttempt ? `<small class="payment-attempt-note">M-Pesa: ${esc(latestAttempt.status)}${latestAttempt.receipt_number?` · Receipt ${esc(latestAttempt.receipt_number)}`:''}${latestAttempt.result_description?` · ${esc(latestAttempt.result_description)}`:''}</small>` : '';
    const action=`<div class="job-actions">${managed?`<button type="button" class="button button-secondary" data-job-file="${esc(j.id)}">Open PDF</button>`:''}${j.public_tracking_token?`<button type="button" class="button button-secondary" data-job-qr="${esc(j.id)}">Job ticket QR</button>`:''}${mpesaAction}${canSend?`<button type="button" class="button button-primary" data-job-send="${esc(j.id)}">Send to printer →</button>`:''}${statusControl}</div>`;
    const printerStatus=printer?`${esc(printer.printer_name)}${ready?' · physical test verified':' · not ready'}`:'Not assigned';
    return `<tr><td><b>${esc(j.customer_name||'Customer')}</b><small>${esc(j.original_filename||'No filename')} · ${esc(j.customer_phone||'')}</small>${error}</td><td>${esc(j.color_mode)} · ${esc(j.sides)} · ${j.copies} copy/copies · ${j.page_count} pages<small>${printerStatus}</small></td><td>${kes(j.amount)}${j.pricing_snapshot?.requires_staff_confirmation?'<small>Staff must confirm final document and amount.</small>':''}${mpesaDetail}</td><td><span class="status-pill status-${esc(j.status)}">${esc(j.status.replaceAll('_',' '))}</span>${j.status==='submitted'?'<small>Windows accepted the PDF job. Check the printer output before marking completed.</small>':''}</td><td>${action}</td></tr>`;
  }).join('')}</tbody></table></div>`:emptyState('No print jobs yet','Customers scan the shop-desk QR, choose an available printer, upload a PDF and receive a tracking ticket. Orders appear here for staff review.');
  const steps=`<div class="print-flow-steps"><div><b>1 · Review</b><small>Open the PDF and confirm the selected printer, page count and print options.</small></div><div><b>2 · Confirm payment</b><small>Confirm CASH manually, or send a Daraja STK prompt and wait for server verification before dispatch.</small></div><div><b>3 · Send to printer</b><small>The laptop connector downloads the private PDF and sends it to the mapped Windows printer.</small></div><div><b>4 · Confirm collection</b><small>Mark completed only after paper physically comes out and the customer receives it.</small></div></div>`;
  const warning=state.workspaceError?`<div class="notice is-error">${esc(state.workspaceError)}</div>`:'';
  return heading('Print orders','CUSTOMER ORDER WORKFLOW','Review customer PDFs, verify payment, send paid work to a physically tested printer and confirm the finished pages.',routeButton('dashboard','Back to overview'))+workspaceNotice()+warning+panel('Order workflow','Printing is never released before staff approval.',steps)+panel('Incoming & active orders',`${state.jobs.length} recent order(s) · private PDF files`,rows)+`<div class="notice"><b>Important:</b> the connector reports when Windows accepts the PDF for printing. It cannot prove paper physically came out. A staff member must verify output before marking the order completed. M-Pesa is only marked paid after a Daraja callback or server-side status query verifies the STK transaction.</div>`;
}

function settingsSubnav() {
  return `<nav class="settings-subnav" aria-label="Workspace settings"><button type="button" data-route="pricing" class="${state.route==='pricing'?'is-current':''}">Prices</button><button type="button" data-route="team" class="${state.route==='team'?'is-current':''}">Team access</button><button type="button" data-route="payments" class="${state.route==='payments'?'is-current':''}">Payments</button><button type="button" data-route="audit" class="${state.route==='audit'?'is-current':''}">Activity log</button></nav>`;
}
function renderSettings() {
  const prefs = { ...DEFAULT_ORGANIZATION_SETTINGS, ...(state.organizationSettings || {}) };
  const manager = isWorkspaceManager();
  const disabled = manager ? '' : 'disabled';
  const userPrefs = readUserPreferences();
  const toggle = (name, title, description, value) => `<label class="setting-toggle-row"><span class="setting-toggle-copy"><b>${title}</b><small>${description}</small></span><span class="setting-switch"><input type="checkbox" name="${name}" ${value ? 'checked' : ''} ${disabled}><i aria-hidden="true"></i></span></label>`;
  const appearance = `<section class="settings-feature-card"><div class="settings-feature-heading"><span class="settings-feature-icon">◐</span><div><h3>Appearance & accessibility</h3><p>These preferences apply to this browser and sync across PrintKiosk pages on this device.</p></div></div>
    <div class="settings-preference-row"><div><b>Colour theme</b><small>Choose a comfortable theme for the dashboard, customer portal and pairing screens.</small></div><div class="settings-theme-options"><button type="button" class="settings-theme-choice" data-user-theme="light" aria-pressed="${(document.documentElement.dataset.theme||'light')==='light'}"><span class="theme-swatch theme-swatch-light"></span>Light</button><button type="button" class="settings-theme-choice" data-user-theme="dark" aria-pressed="${document.documentElement.dataset.theme==='dark'}"><span class="theme-swatch theme-swatch-dark"></span>Dark</button></div></div>
    <label class="settings-preference-row"><span><b>Interface density</b><small>Compact mode fits more orders and records on screen.</small></span><select data-user-pref="density"><option value="comfortable" ${userPrefs.density==='comfortable'?'selected':''}>Comfortable</option><option value="compact" ${userPrefs.density==='compact'?'selected':''}>Compact</option></select></label>
    <label class="settings-preference-row"><span><b>Reduce motion</b><small>Reduce animated transitions and movement throughout the dashboard.</small></span><input type="checkbox" data-user-pref="reducedMotion" ${userPrefs.reducedMotion?'checked':''}></label>
    <label class="settings-preference-row"><span><b>High contrast</b><small>Increase text and border contrast for easier reading.</small></span><input type="checkbox" data-user-pref="highContrast" ${userPrefs.highContrast?'checked':''}></label>
  </section>`;
  const workflow = `<section class="settings-feature-card"><div class="settings-feature-heading"><span class="settings-feature-icon">⌘</span><div><h3>Daily workflow</h3><p>Choose what opens first and how often the dashboard refreshes live business data.</p></div></div>
    <label class="settings-preference-row"><span><b>Startup page</b><small>The page PrintKiosk opens after sign-in when no direct link is supplied.</small></span><select data-user-pref="defaultRoute"><option value="dashboard" ${userPrefs.defaultRoute==='dashboard'?'selected':''}>Overview</option><option value="printers" ${userPrefs.defaultRoute==='printers'?'selected':''}>Devices & QR</option><option value="jobs" ${userPrefs.defaultRoute==='jobs'?'selected':''}>Print orders</option><option value="performance" ${userPrefs.defaultRoute==='performance'?'selected':''}>Performance</option></select></label>
    <label class="settings-preference-row"><span><b>Automatic dashboard refresh</b><small>Refreshes business records while this page is visible. Does not trigger duplicate print jobs.</small></span><select data-user-pref="refreshSeconds"><option value="0" ${Number(userPrefs.refreshSeconds)===0?'selected':''}>Off</option><option value="30" ${Number(userPrefs.refreshSeconds)===30?'selected':''}>Every 30 seconds</option><option value="60" ${Number(userPrefs.refreshSeconds)===60?'selected':''}>Every minute</option><option value="120" ${Number(userPrefs.refreshSeconds)===120?'selected':''}>Every 2 minutes</option><option value="300" ${Number(userPrefs.refreshSeconds)===300?'selected':''}>Every 5 minutes</option></select></label>
    <div class="settings-shortcut-tip"><kbd>Ctrl</kbd> + <kbd>K</kbd><span>Open the PrintKiosk quick command menu from anywhere in the dashboard.</span></div>
    <button type="button" class="button button-secondary" data-user-pref-reset>Restore personal defaults</button>
  </section>`;
  const profileForm = `<form class="operation-form settings-form" data-form="organization-settings">
    <div class="settings-section-head"><span class="settings-section-icon">B</span><div><h3>Business contact & regional settings</h3><p>These details belong to the selected business and are kept separate from your other businesses.</p></div></div>
    <div class="form-grid settings-form-grid">
      <label class="field-label" for="setting-business-phone">Business phone<input id="setting-business-phone" name="business_phone" type="tel" maxlength="24" placeholder="e.g. 0712 345 678" value="${esc(prefs.business_phone || '')}" ${disabled}></label>
      <label class="field-label" for="setting-business-email">Business email<input id="setting-business-email" name="business_email" type="email" maxlength="160" placeholder="orders@example.co.ke" value="${esc(prefs.business_email || '')}" ${disabled}></label>
      <label class="field-label" for="setting-timezone">Business time zone<select id="setting-timezone" name="timezone" ${disabled}><option value="Africa/Nairobi" ${prefs.timezone === 'Africa/Nairobi' ? 'selected' : ''}>East Africa Time · Nairobi</option><option value="Africa/Kampala" ${prefs.timezone === 'Africa/Kampala' ? 'selected' : ''}>East Africa Time · Kampala</option><option value="UTC" ${prefs.timezone === 'UTC' ? 'selected' : ''}>UTC</option></select></label>
    </div>
    <div class="settings-section-head settings-section-spaced"><span class="settings-section-icon">C</span><div><h3>Customer portal controls</h3><p>Control the public PDF order experience for this business.</p></div></div>
    ${toggle('customer_uploads_enabled','Accept customer PDF uploads','When disabled, new uploads are blocked by the database while existing tracking links remain available.',prefs.customer_uploads_enabled !== false)}
    <label class="field-label settings-limit-label" for="setting-max-upload">Maximum customer PDF size<select id="setting-max-upload" name="max_upload_mb" ${disabled}>${[5,10,15,20].map(n=>`<option value="${n}" ${Number(prefs.max_upload_mb || 20)===n?'selected':''}>${n} MB</option>`).join('')}</select><small class="hint">This business limit cannot exceed the private PDF bucket's 20 MB maximum.</small></label>
    <div class="settings-safety-box"><b>Protected print controls</b><p>Payment verification, staff review and physical printer testing remain mandatory and cannot be switched off here.</p></div>
    ${state.settingsError ? `<div class="notice is-error">Business settings could not be read: ${esc(state.settingsError)}</div>` : ''}
    ${manager ? '<div class="settings-save-row"><span class="settings-save-note">Business controls apply to every authorised staff member in this workspace.</span><button class="button button-primary" type="submit">Save business settings</button></div>' : '<div class="notice">You can view these settings, but only a business owner or manager can change them.</div>'}
  </form>`;
  const choices=[
    ['businesses','Business profile','Identity and ownership'],['locations','Shops & locations','Physical locations'],['printers','Devices & QR','Computers and printer setup'],
    ['pricing','Prices','Rates and price profiles'],['performance','Stock & costs','Consumables and cost records'],['team','Team & permissions','Staff roles'],
    ['jobs','Print orders','Customer orders'],['payments','Payments','M-Pesa and cash reconciliation'],['audit','Activity log','Business activity'],['account','My account','Personal profile and sign-in']
  ];
  const links=`<section class="settings-link-grid">${choices.map(([route,title,detail])=>`<button type="button" class="settings-link-card" data-route="${route}"><span><b>${title}</b><small>${detail}</small></span><i aria-hidden="true">→</i></button>`).join('')}</section>`;
  return heading('Settings','YOUR WORKSPACE, YOUR WAY','Control how PrintKiosk looks, behaves and handles customer orders.',routeButton('dashboard','Back to overview'))+workspaceNotice()+`<div class="settings-feature-grid">${appearance}${workflow}</div>`+panel('Business rules','Contact details and customer portal behaviour',profileForm)+panel('Business administration','Open the operational area you need. These pages contain the relevant records and controls.',links)+`<div class="notice settings-payment-note"><b>Payment safety:</b> orders are released only after authorised payment verification. Daraja STK payments are verified server-side before a print job can be dispatched.</div>`;
}

function renderReadOnly(route) {
  if(route==='payments') {
    const providerPaid = state.paymentAttempts.filter(attempt=>attempt.status==='paid');
    const providerPending = state.paymentAttempts.filter(attempt=>['created','initiated','pending'].includes(attempt.status));
    const providerFailed = state.paymentAttempts.filter(attempt=>['failed','expired','cancelled'].includes(attempt.status));
    const total = providerPaid.reduce((sum,attempt)=>sum+Number(attempt.amount||0),0);
    const rows=state.paymentAttempts.length?`<div class="table-wrap"><table><thead><tr><th>Order / customer</th><th>Amount</th><th>M-Pesa status</th><th>Receipt</th><th>Action</th></tr></thead><tbody>${state.paymentAttempts.slice(0,50).map(attempt=>{
      const job=state.jobs.find(row=>row.id===attempt.job_id);
      const canQuery=isWorkspaceManager()&&['created','initiated','pending'].includes(attempt.status);
      return `<tr><td><b>${esc(job?.original_filename||'Print order')}</b><small>${esc(job?.customer_name||'Customer')} · ${esc(attempt.phone_number||'')} · ${safeDateLabel(attempt.created_at, 'date unavailable')}</small></td><td>${kes(attempt.amount)}</td><td><span class="status-pill status-${esc(attempt.status)}">${esc(attempt.status)}</span><small>${esc(attempt.result_description||'')}</small></td><td>${esc(attempt.receipt_number||'Not returned')}</td><td>${canQuery?`<button type="button" class="button button-secondary" data-mpesa-query="${esc(attempt.id)}">Check status</button>`:'—'}</td></tr>`;
    }).join('')}</tbody></table></div>`:emptyState('No M-Pesa requests yet','Open Print orders, review the PDF and final quote, then send an M-Pesa payment prompt to the customer.');
    const summary=`<section class="metrics-grid v4-metrics"><article class="metric-card v4-metric"><span class="metric-card-label">Verified M-Pesa total</span><strong class="metric-value">${kes(total)}</strong><small class="metric-caption">Server-confirmed successful STK transactions</small></article><article class="metric-card v4-metric"><span class="metric-card-label">Pending requests</span><strong class="metric-value">${providerPending.length}</strong><small class="metric-caption">Awaiting customer action or provider confirmation</small></article><article class="metric-card v4-metric"><span class="metric-card-label">Unsuccessful / expired</span><strong class="metric-value">${providerFailed.length}</strong><small class="metric-caption">Not counted as received revenue</small></article></section>`;
    const warning=state.paymentAttemptsError?`<div class="notice is-error"><b>Daraja records are not available yet.</b> ${esc(state.paymentAttemptsError)} Apply the included migration and deploy the three Edge Functions before using M-Pesa.</div>`:'';
    return settingsSubnav()+heading('Payments','FINANCIAL OPERATIONS','Track server-verified M-Pesa STK requests, provider receipts and unsuccessful attempts.',`${routeButton('settings','Back to Settings')}${routeButton('jobs','Open print orders',true)}`)+workspaceNotice()+warning+summary+panel('Daraja payment attempts',`${state.paymentAttempts.length} payment attempt(s) for this business`,rows)+`<div class="notice settings-payment-note"><b>Payment integrity:</b> the browser cannot mark an M-Pesa request paid. PrintKiosk relies on the Safaricom callback or an authenticated server-side STK query. A cash payment remains a separate manual confirmation.</div>`;
  }
  const auditList = state.auditError ? `<div class="notice is-error">Audit history is restricted for this account: ${esc(state.auditError)}. Other business areas remain available.</div>` : state.auditLogs.length ? `<div class="audit-list">${state.auditLogs.map(item => `<article class="audit-item"><span class="audit-mark">✓</span><div><b>${esc(item.action.replaceAll('.', ' · '))}</b><small>${esc(item.target_type || 'business')} ${esc(item.target_id || '')} · ${safeDateLabel(item.created_at, 'date unavailable')}</small><code>${esc(JSON.stringify(item.details || {}))}</code></div></article>`).join('')}</div>` : emptyState('No audit events yet','Owner actions such as business creation, team changes and status changes will appear here.');
  return settingsSubnav()+heading('Activity log','BUSINESS SETTINGS','Review workspace activity and administrative changes.',routeButton('settings','Back to Settings'))+workspaceNotice()+panel('Audit history',`Latest ${state.auditLogs.length} event(s) · read-only history`,auditList);
}
function renderModule(route) {
  const host=$('#page-content');
  const renderers={businesses:renderBusinesses,locations:renderLocations,stations:renderPrinters,printers:renderPrinters,performance:renderPerformance,pricing:renderPricing,jobs:renderJobs,team:renderTeam,settings:renderSettings,payments:()=>renderReadOnly('payments'),audit:()=>renderReadOnly('audit')};
  host.innerHTML=(renderers[route]||renderBusinesses)();
}

function renderAccount() {
  const profile = state.profile || {};
  const fullName = profile.full_name || state.user?.user_metadata?.full_name || '';
  const phone = profile.phone || state.user?.user_metadata?.phone || '';
  const providers = state.user?.app_metadata?.providers || state.user?.identities?.map(item => item.provider) || [];
  const providerLabel = [...new Set(providers)].map(item => item === 'google' ? 'Google' : item === 'email' ? 'Email & password' : item).join(' · ') || 'Supabase Auth';
  const created = state.user?.created_at ? new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium' }).format(new Date(state.user.created_at)) : 'Not available';
  const displayName = fullName.trim() || state.user?.email?.split('@')[0] || 'PrintKiosk account';
  const body = `<div class="account-profile-summary"><span class="account-large-avatar">${esc(initialsFrom({email:state.user?.email,user_metadata:{full_name:displayName}}))}</span><div><h2>${esc(displayName)}</h2><p>${esc(state.user?.email || 'Email unavailable')}</p><span class="status-pill status-online">Signed in securely</span></div></div>
    <form class="operation-form account-profile-form" data-form="profile">
      <div class="settings-section-head"><span class="settings-section-icon">ME</span><div><h3>Personal details</h3><p>Your profile belongs to your PrintKiosk account and is shared across businesses you are authorised to access.</p></div></div>
      <div class="form-grid"><label class="field-label" for="account-full-name">Full name<input id="account-full-name" name="full_name" maxlength="120" autocomplete="name" required value="${esc(fullName)}" placeholder="Your name"></label><label class="field-label" for="account-phone">Phone number<input id="account-phone" name="phone" maxlength="24" autocomplete="tel" value="${esc(phone)}" placeholder="07XX XXX XXX"></label></div>
      <div class="settings-save-row"><span class="settings-save-note">Changes save to your account profile.</span><button class="button button-primary" type="submit">Save profile</button></div>
    </form>
    <div class="account-details"><div class="detail-item"><small>Sign-in method</small><b>${esc(providerLabel)}</b></div><div class="detail-item"><small>Account created</small><b>${esc(created)}</b></div><div class="detail-item"><small>Current business</small><b>${esc(state.selectedOrg ? `${state.selectedOrg.name} · ${state.selectedOrg.role}` : 'No business selected')}</b></div><div class="detail-item"><small>Session</small><b>Authenticated in this browser</b></div></div>
    <div class="account-actions"><button type="button" class="button button-secondary" id="sign-out-button">Sign out</button></div>`;
  $('#page-content').innerHTML = heading('Your account','PERSONAL SETTINGS','Manage the personal details connected to your PrintKiosk sign-in.',routeButton('dashboard','Back to overview')) + `<section class="panel account-card">${body}</section>`;
}

function renderCurrentRoute() {
  if (!state.user) return;
  if (state.route === 'dashboard') renderDashboard();
  else if (state.route === 'account') renderAccount();
  else renderModule(state.route);
  setText('#breadcrumb-current', ROUTES[state.route]?.title || 'Overview');
  const sidebarRoute = ['pricing','team','payments','audit'].includes(state.route) ? 'settings' : state.route;
  $$('.side-nav [data-route]').forEach(link => link.classList.toggle('is-active', link.dataset.route === sidebarRoute));
}

function navigateTo(route, updateHistory = true) {
  if (route === 'stations') route = 'printers';
  if (!ROUTES[route]) route = 'dashboard';
  state.route = route;
  if (updateHistory && location.hash !== `#${route}`) history.pushState({route}, '', `#${route}`);
  renderCurrentRoute();
  closeSidebar();
  window.scrollTo(0, 0);
}
function syncRouteFromBrowserHistory() {
  const route = location.hash.replace(/^#/, '') || 'dashboard';
  if (state.user && ROUTES[route] && route !== state.route) navigateTo(route, false);
}

function openSidebar() {
  $('#sidebar')?.classList.add('is-open');
  $('#sidebar-backdrop')?.classList.add('is-visible');
}

function closeSidebar() {
  $('#sidebar')?.classList.remove('is-open');
  $('#sidebar-backdrop')?.classList.remove('is-visible');
}

async function runDiagnostics({ quiet = false } = {}) {
  if (!state.user || state.diagnosticsRunning) return;
  state.diagnosticsRunning = true;
  const refresh = $('#refresh-diagnostics');
  if (refresh) {
    refresh.disabled = true;
    refresh.dataset.label = refresh.textContent;
    refresh.textContent = 'Checking…';
  }
  try {
    state.tables = await inspectKnownTables();
    renderCurrentRoute();
    const reachable = state.tables.filter(item => item.status === 'reachable').length;
    const restricted = state.tables.filter(item => item.status === 'restricted').length;
    if (!quiet) {
      showToast(`${reachable} of ${state.tables.length} table checks succeeded${restricted ? `; ${restricted} are permission-restricted` : ''}.`, reachable ? 'success' : 'info');
    }
  } catch (error) {
    showToast(friendlyAuthError(error), 'error');
  } finally {
    state.diagnosticsRunning = false;
  }
}

function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function handleSignIn(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const email = $('#signin-email').value.trim();
  const password = $('#signin-password').value;
  const button = form.querySelector('button[type="submit"]');
  if (!validateEmail(email) || !password) return setFeedback('#signin-feedback', 'Enter a valid email address and your password.', 'error');
  setFeedback('#signin-feedback', 'Signing in securely…');
  setButtonBusy(button, true, 'Signing in…');
  try {
    const { user } = await signInWithPassword(email, password);
    showApp(user);
    showToast('You are signed in to PrintKiosk.', 'success');
  } catch (error) {
    setFeedback('#signin-feedback', friendlyAuthError(error), 'error');
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleSignUp(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const fullName = $('#signup-name').value.trim();
  const email = $('#signup-email').value.trim();
  const password = $('#signup-password').value;
  const button = form.querySelector('button[type="submit"]');
  if (!validateEmail(email)) return setFeedback('#signup-feedback', 'Enter a valid email address.', 'error');
  if (password.length < 8) return setFeedback('#signup-feedback', 'Use a password with at least 8 characters.', 'error');
  setButtonBusy(button, true, 'Creating account…');
  setFeedback('#signup-feedback', 'Creating your account…');
  try {
    const data = await createAccount({ email, password, fullName });
    if (data.session && data.user) {
      showApp(data.user);
      showToast('Your PrintKiosk account has been created.', 'success');
    } else {
      setFeedback('#signup-feedback', 'Account created. Check your email for the confirmation link, then return here to sign in. Email confirmation is controlled by your Supabase Auth settings.', 'success');
    }
  } catch (error) {
    setFeedback('#signup-feedback', friendlyAuthError(error), 'error');
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleReset(event) {
  event.preventDefault();
  const email = $('#reset-email').value.trim();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  if (!validateEmail(email)) return setFeedback('#reset-feedback', 'Enter the email address linked to your account.', 'error');
  setButtonBusy(button, true, 'Sending…');
  setFeedback('#reset-feedback', 'Requesting a password reset…');
  try {
    await requestPasswordReset(email);
    setFeedback('#reset-feedback', 'If the account exists, a password reset email will arrive shortly. Check your inbox and spam folder.', 'success');
  } catch (error) {
    setFeedback('#reset-feedback', friendlyAuthError(error), 'error');
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleRecovery(event) {
  event.preventDefault();
  const password = $('#recovery-password').value;
  const confirm = $('#recovery-confirm').value;
  const button = event.currentTarget.querySelector('button[type="submit"]');
  if (password.length < 8) return setFeedback('#recovery-feedback', 'Use a password with at least 8 characters.', 'error');
  if (password !== confirm) return setFeedback('#recovery-feedback', 'The two passwords do not match.', 'error');
  setButtonBusy(button, true, 'Updating…');
  try {
    await updatePassword(password);
    $('#recovery-form').reset();
    history.replaceState(null, '', location.pathname);
    state.authView = 'signin';
    showAuth();
    showToast('Your password has been updated. Sign in with the new password.', 'success');
  } catch (error) {
    setFeedback('#recovery-feedback', friendlyAuthError(error), 'error');
  } finally {
    setButtonBusy(button, false);
  }
}

async function handleSignOut() {
  const button = $('#sign-out-button');
  if (button) button.disabled = true;
  try {
    await signOut();
    state.user = null;
    state.profile = null;
    state.tables = [];
    state.authView = 'signin';
    showAuth();
    showToast('You have been signed out.', 'success');
  } catch (error) {
    showToast(friendlyAuthError(error), 'error');
    if (button) button.disabled = false;
  }
}

async function submitOperation(form) {
  const operation = form.dataset.form;
  const data = new FormData(form);
  const values = Object.fromEntries(data.entries());
  if (operation === 'profile') {
    const fullName = String(values.full_name || '').trim();
    const phone = String(values.phone || '').trim();
    if (fullName.length < 2 || fullName.length > 120) return showToast('Enter your name using 2 to 120 characters.', 'error');
    if (phone.length > 24) return showToast('Phone number is too long.', 'error');
    const button = form.querySelector('button[type="submit"]');
    if (button) { button.disabled = true; button.textContent = 'Saving profile…'; }
    try {
      const { error } = await supabase.from('profiles').upsert({ id: state.user.id, full_name: fullName, phone: phone || null }, { onConflict: 'id' });
      if (error) throw error;
      state.profile = { ...(state.profile || {}), id: state.user.id, full_name: fullName, phone };
      state.user = { ...state.user, user_metadata: { ...(state.user.user_metadata || {}), full_name: fullName, phone } };
      setText('#sidebar-user-name', fullName);
      setText('#sidebar-avatar', initialsFrom({ email: state.user.email, user_metadata: { full_name: fullName } }));
      setText('#topbar-account', initialsFrom({ email: state.user.email, user_metadata: { full_name: fullName } }));
      renderCurrentRoute();
      showToast('Your profile has been saved.', 'success');
    } catch (error) {
      showToast(error?.message || 'Could not save your profile.', 'error');
    } finally {
      if (button && button.isConnected) { button.disabled = false; button.textContent = 'Save profile'; }
    }
    return;
  }
  if (state.workspaceError) return showToast('Your saved business could not be loaded. Do not create another business; resolve the displayed access error first.', 'error');
  if (!state.selectedOrg && operation !== 'business' && operation !== 'team-member') return showToast('Create or open a business first.', 'error');
  if (operation === 'organization-settings') {
    if (state.settingsError) return showToast('Settings could not be read safely. Refresh the business data before saving so existing preferences are not overwritten.', 'error');
    if (!isWorkspaceManager()) return showToast('Only a business owner or manager can change business settings.', 'error');
    const button = form.querySelector('button[type="submit"]');
    if (button) { button.disabled = true; button.textContent = 'Saving settings…'; }
    const maxUpload = Number(values.max_upload_mb || 20);
    if (!Number.isInteger(maxUpload) || maxUpload < 5 || maxUpload > 20) {
      if (button) { button.disabled = false; button.textContent = 'Save business settings'; }
      return showToast('Choose a PDF limit between 5 MB and 20 MB; the private storage bucket is limited to 20 MB.', 'error');
    }
    const settings = {
      ...DEFAULT_ORGANIZATION_SETTINGS,
      ...(state.organizationSettings || {}),
      customer_uploads_enabled: data.has('customer_uploads_enabled'),
      max_upload_mb: maxUpload,
      business_phone: String(values.business_phone || '').trim(),
      business_email: String(values.business_email || '').trim(),
      timezone: ['Africa/Nairobi','Africa/Kampala','UTC'].includes(values.timezone) ? values.timezone : 'Africa/Nairobi'
    };
    try {
      const { error } = await supabase.from('organization_settings').upsert({
        organization_id: state.selectedOrg.id,
        settings,
        updated_by: state.user.id
      }, { onConflict: 'organization_id' });
      if (error) throw error;
      state.organizationSettings = settings;
      state.settingsError = '';
      renderCurrentRoute();
      showToast('Business settings saved for this workspace.', 'success');
    } catch (error) {
      showToast(error?.message || 'Could not save business settings.', 'error');
    } finally {
      if (button && button.isConnected) { button.disabled = false; button.textContent = 'Save business settings'; }
    }
    return;
  }
  if (operation === 'printer-economics') {
    const printerId = form.dataset.printerId;
    if (!isWorkspaceManager()) return showToast('Your role cannot change printer stock or cost settings.', 'error');
    const button = form.querySelector('button[type="submit"]');
    if (button) { button.disabled=true; button.textContent='Saving…'; }
    try {
      const numericFields=['sheets_remaining','reorder_level','cost_per_sheet','black_cost_per_page','color_cost_per_page','maintenance_cost_per_job','fixed_daily_cost'];
      const numbers=Object.fromEntries(numericFields.map(name=>[name,values[name]===''||values[name]===undefined?0:Number(values[name])]));
      for(const [name,value] of Object.entries(numbers)) if(!Number.isFinite(value)||value<0) throw new Error(`Enter a valid non-negative number for ${name.replaceAll('_',' ')}.`);
      if(!Number.isInteger(numbers.sheets_remaining)||!Number.isInteger(numbers.reorder_level)) throw new Error('Stock and low-stock warning must be whole sheet counts.');
      const stock = { printer_id: printerId, paper_size: String(values.paper_size||'A4'), paper_label: String(values.paper_size||'A4')+' paper', sheets_remaining: numbers.sheets_remaining, reorder_level: numbers.reorder_level, cost_per_sheet: numbers.cost_per_sheet, updated_by: state.user.id };
      const cost = { printer_id: printerId, black_cost_per_page: numbers.black_cost_per_page, color_cost_per_page: numbers.color_cost_per_page, maintenance_cost_per_job: numbers.maintenance_cost_per_job, fixed_daily_cost: numbers.fixed_daily_cost, updated_by: state.user.id };
      const { error: stockError } = await supabase.from('printer_inventory').upsert(stock,{onConflict:'printer_id,paper_size'});
      if (stockError) throw stockError;
      const { error: costError } = await supabase.from('printer_cost_profiles').upsert(cost,{onConflict:'printer_id'});
      if (costError) throw costError;
      await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute(); showToast('Printer stock and cost assumptions saved.','success');
    } catch(error) { showToast(error.message||'Could not save printer economics.','error'); }
    finally { if(button){button.disabled=false;button.textContent='Save stock & costs';} }
    return;
  }
  if (operation === 'add-printer-manual') {
    if (!isWorkspaceManager()) return showToast('Your role cannot add printers to this business.','error');
    const submit=form.querySelector('button[type="submit"]');
    const original=submit?.textContent||'Add printer';
    if(submit){submit.disabled=true;submit.textContent='Adding printer…';}
    try{
      const shop=state.locations.find(item=>item.id===form.dataset.locationId);
      if(!shop) throw new Error('The selected shop is no longer available. Refresh and try again.');
      const name=String(values.printer_name||'').trim();
      if(name.length<2) throw new Error('Enter a printer name with at least two characters.');
      const station=await ensureBranchStation(shop);
      const shopStationIds=new Set(state.stations.filter(item=>item.location_id===shop.id).map(item=>item.id));
      const duplicate=state.printers.find(item=>shopStationIds.has(item.station_id)&&String(item.printer_name||'').trim().toLowerCase()===name.toLowerCase());
      if(duplicate) throw new Error(`A printer called “${duplicate.printer_name}” is already registered in this shop. Edit or link that record instead of creating a duplicate.`);
      const sizes=[...new Set(String(values.supported_paper_sizes||'A4').split(',').map(x=>x.trim()).filter(x=>x&&x.length<=40))];
      const row={station_id:station.id,printer_name:name,manufacturer:String(values.manufacturer||'').trim()||null,model:String(values.model||'').trim()||null,connection_type:values.connection_type||'other',is_default:data.has('is_default'),supports_color:data.has('supports_color'),supports_duplex:data.has('supports_duplex'),supported_paper_sizes:sizes.length?sizes:['A4'],capabilities:{agent_required:true,local_printer_name:null,printer_type:values.printer_type||'office',setup_source:'manual'},status:'offline',qr_token:createPrinterQrToken()};
      const {error}=await supabase.from('printers').insert(row);
      if(error) throw error;
      await loadWorkspaceData(state.selectedOrg.id);
      document.querySelector('#resource-editor')?.remove();
      navigateTo('printers');
      showToast('Printer profile saved as Not connected. When the printer is available, connect it to a shop laptop, link its Windows queue and confirm a physical test page.','success');
    }catch(error){showToast(error?.message||'Could not add the printer. Check your business permissions.','error');}
    finally{if(submit){submit.disabled=false;submit.textContent=original;}}
    return;
  }
  if (operation === 'resource-edit') {
    const editorData = new FormData(form);
    const resource = form.dataset.resource;
    const id = form.dataset.recordId;
    const patch = Object.fromEntries(editorData.entries());
    let table = '', updates = {};
    if (resource === 'branch') { table = 'locations'; updates = { name: String(patch.name || '').trim(), town: patch.town || null, county: patch.county || null, address: patch.address || null }; }
    else if (resource === 'station') { table = 'stations'; updates = { name: String(patch.name || '').trim(), station_code: String(patch.station_code || '').trim().toUpperCase() }; }
    else if (resource === 'printer') { const savedPrinter=state.printers.find(item=>item.id===id); table = 'printers'; updates = { printer_name: String(patch.printer_name || '').trim(), manufacturer: patch.manufacturer || null, model: patch.model || null, connection_type: patch.connection_type, supports_color: editorData.has('supports_color'), supports_duplex: editorData.has('supports_duplex'), supported_paper_sizes: [...new Set(String(patch.supported_paper_sizes||'A4').split(',').map(value=>value.trim()).filter(value=>value&&value.length<=40))], capabilities: {...(savedPrinter?.capabilities||{}),printer_type:patch.printer_type||'office'}, is_default: editorData.has('is_default') }; }
    else if (resource === 'price_profile') { table = 'price_profiles'; updates = { name: String(patch.name || '').trim(), black_white_price: Number(patch.black_white_price), color_price: Number(patch.color_price) }; }
    if (!table) return showToast('Unsupported record type.', 'error');
    const submit = form.querySelector('button[type="submit"]');
    if (submit) { submit.disabled = true; submit.textContent = 'Saving…'; }
    try {
      const { error } = await supabase.from(table).update(updates).eq('id', id);
      if (error) throw error;
      await loadWorkspaceData(state.selectedOrg.id);
      document.querySelector('#resource-editor')?.remove();
      renderCurrentRoute();
      showToast('Changes saved.', 'success');
    } catch (error) {
      showToast(error?.message || 'Could not save these changes.', 'error');
    } finally { if (submit) { submit.disabled = false; submit.textContent = 'Save changes'; } }
    return;
  }
  const wasFirstRecord = operation === 'location' ? state.locations.length === 0
    : operation === 'station' ? state.stations.length === 0
    : operation === 'printer' ? state.printers.length === 0
    : operation === 'price' ? state.prices.length === 0 : false;
  const button=form.querySelector('button[type="submit"]');
  const originalLabel=button?.textContent || 'Save';
  if(button){button.disabled=true;button.textContent='Saving…';}
  try {
    let result;
    if(operation==='portal-url') {
      const raw=String(values.portal_url||'').trim();
      let parsed; try { parsed=new URL(raw); } catch { throw new Error('Enter a valid public portal URL.'); }
      if(parsed.protocol!=='https:' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Use a clean public HTTPS base URL without credentials, query parameters or a hash.');
      localStorage.setItem('printkiosk-public-portal-url',parsed.toString().replace(/\/$/,''));
      renderCurrentRoute(); showToast('Public QR destination saved on this device.','success'); return;
    } else if(operation==='business') {
      const {data:orgId,error}=await supabase.rpc('create_printkiosk_business_v4',{p_business_name:String(values.name||'').trim(),p_business_type:String(values.business_type||'general_print')});
      if(error) throw error; if(!orgId) throw new Error('The business was not created.');
      rememberWorkspace(orgId);
    } else if(operation==='location') {
      result=await supabase.from('locations').insert({organization_id:state.selectedOrg.id,name:values.name.trim(),town:values.town||null,county:values.county||null,address:values.address||null}).select().single();
      if(result.data){try{await ensureBranchStation(result.data);}catch(stationError){console.warn('Internal print routing will be created when a computer is connected:',stationError);}}
    } else if(operation==='station') {
      result=await supabase.from('stations').insert({location_id:values.location_id,name:values.name.trim(),station_code:values.station_code.trim().toUpperCase(),status:'active'}).select().single();
    } else if(operation==='printer') {
      const caps={agent_required:true,local_printer_name:null,duplex_note:'Automatic duplex is only enabled when confirmed by the printer driver.'};
      result=await supabase.from('printers').insert({station_id:values.station_id,printer_name:values.printer_name.trim(),manufacturer:values.manufacturer.trim(),model:values.model.trim(),connection_type:values.connection_type,is_default:data.has('is_default'),supports_color:data.has('supports_color'),supports_duplex:data.has('supports_duplex'),supported_paper_sizes:['A4','A5','A6','B5','Letter','Legal','10 x 15 cm','13 x 18 cm','DL envelope','No. 10 envelope','C6 envelope'],capabilities:caps,status:values.status||'offline',qr_token:createPrinterQrToken()}).select().single();
    } else if(operation==='rename-business') {
      if (!isWorkspaceManager()) throw new Error('Your role cannot change the business name.');
      const cleanName = String(values.name || '').trim();
      if (cleanName.length < 2 || cleanName.length > 100) throw new Error('Business name must be between 2 and 100 characters.');
      result = await supabase.from('organizations').update({ name: cleanName }).eq('id', state.selectedOrg.id).select().single();
    } else if(operation==='team-member') {
      if (state.selectedOrg.role !== 'owner') throw new Error('Only the business owner can add team members.');
      const { error } = await supabase.rpc('add_printkiosk_member', { p_organization_id: state.selectedOrg.id, p_email: String(values.email || '').trim(), p_role: values.role });
      if (error) throw error;
      await loadWorkspaceData(state.selectedOrg.id);
      navigateTo('team');
      showToast('Team member added or role updated.', 'success');
      return;
    } else if(operation==='price') {
      const scope=values.scope; const row={organization_id:state.selectedOrg.id,name:values.name.trim(),scope,black_white_price:Number(values.black_white_price),color_price:Number(values.color_price),currency:'KES',is_active:true,location_id:scope==='location'?values.location_id||null:null,station_id:null};
      if(scope==='location'&&!row.location_id) throw new Error('Choose the shop that should use these prices.');
      result=await supabase.from('price_profiles').insert(row).select().single();
    }
    if(result?.error) throw result.error;
    await loadWorkspaceData(operation === 'business' ? savedWorkspaceId() : state.selectedOrg?.id);
    if (state.workspaceError) {
      renderCurrentRoute();
      throw new Error(`The record was saved, but the workspace could not refresh: ${state.workspaceError}`);
    }

    const nextRoute = operation === 'business' ? (state.selectedOrg ? 'businesses' : null)
      : operation === 'rename-business' ? 'businesses'
      : operation === 'location' && wasFirstRecord ? 'stations'
      : operation === 'station' && wasFirstRecord ? 'printers'
      : operation === 'printer' && wasFirstRecord ? 'pricing'
      : operation === 'price' && wasFirstRecord ? 'dashboard' : null;
    const nextMessages = {
      business: 'Business created. Next, add your first shop.',
      location: 'Shop saved. Next, connect a computer and its printers.',
      station: 'Internal printer routing saved.',
      printer: 'Printer saved. Next, configure your prices.',
      price: 'Pricing saved. Your initial workspace setup is complete.'
    };
    if (nextRoute) navigateTo(nextRoute);
    else renderCurrentRoute();
    showToast(nextRoute ? (nextMessages[operation] || 'Saved successfully.') : 'Saved successfully.', 'success');
  } catch(error) {
    console.error('Operation failed:',error);
    showToast(error?.message||'Could not save this record. Check the database migration and permissions.', 'error');
  } finally { if(button){button.disabled=false;button.textContent=originalLabel;} }
}
function openResourceEditor(resource, recordId) {
  if (!isWorkspaceManager()) return showToast('Your role cannot edit operational records.', 'error');
  const collection = { branch: state.locations, station: state.stations, printer: state.printers, price_profile: state.prices }[resource];
  const record = collection?.find(item => item.id === recordId);
  if (!record) return showToast('That record is no longer loaded. Refresh this page and try again.', 'error');
  const fields = {
    branch: `<label class="field-label">Shop name<input name="name" maxlength="100" required value="${esc(record.name)}"></label><label class="field-label">Town<input name="town" value="${esc(record.town || '')}"></label><label class="field-label">County<input name="county" value="${esc(record.county || '')}"></label><label class="field-label">Address<input name="address" value="${esc(record.address || '')}"></label>`,
    station: `<label class="field-label">Station name<input name="name" maxlength="100" required value="${esc(record.name)}"></label><label class="field-label">Station code<input name="station_code" maxlength="30" required value="${esc(record.station_code)}"></label>`,
    printer: `<label class="field-label">Printer name<input name="printer_name" maxlength="100" required value="${esc(record.printer_name)}"></label><label class="field-label">Manufacturer<input name="manufacturer" value="${esc(record.manufacturer || '')}"></label><label class="field-label">Model<input name="model" value="${esc(record.model || '')}"></label><label class="field-label">Connection type<select name="connection_type"><option value="usb" ${record.connection_type==='usb'?'selected':''}>USB cable</option><option value="wifi" ${record.connection_type==='wifi'?'selected':''}>Wi-Fi</option><option value="network" ${record.connection_type==='network'?'selected':''}>Ethernet / network</option><option value="bluetooth" ${record.connection_type==='bluetooth'?'selected':''}>Bluetooth</option><option value="other" ${record.connection_type==='other'?'selected':''}>Other / shared printer</option></select></label><label class="check-field"><input type="checkbox" name="supports_color" ${record.supports_color?'checked':''}> Supports colour</label><label class="check-field"><input type="checkbox" name="supports_duplex" ${record.supports_duplex?'checked':''}> Automatic duplex</label><label class="field-label">Printer type<select name="printer_type"><option value="office" ${(record.capabilities?.printer_type||'office')==='office'?'selected':''}>Office / document printer</option><option value="photo" ${record.capabilities?.printer_type==='photo'?'selected':''}>Photo printer</option><option value="receipt_thermal" ${record.capabilities?.printer_type==='receipt_thermal'?'selected':''}>Receipt / thermal printer</option><option value="label_barcode" ${record.capabilities?.printer_type==='label_barcode'?'selected':''}>Label / barcode printer</option><option value="wide_format" ${record.capabilities?.printer_type==='wide_format'?'selected':''}>Wide format / plotter</option><option value="other" ${record.capabilities?.printer_type==='other'?'selected':''}>Other printer</option></select><small class="field-help">Choose the closest type. The manufacturer's driver still controls the physical output; specialist receipt, label and plotter modes need a model-specific test.</small></label><label class="field-label printer-paper-sizes-label">Paper sizes this printer supports<input name="supported_paper_sizes" maxlength="300" value="${esc((Array.isArray(record.supported_paper_sizes)?record.supported_paper_sizes:['A4']).join(', '))}" placeholder="A4, A5, Letter"><small>Enter the sizes shown by the printer driver, separated by commas. Examples include A3, A4, A5, 58 mm receipt, 80 mm receipt and 4 x 6 in label.</small></label><label class="check-field"><input type="checkbox" name="is_default" ${record.is_default?'checked':''}> Default printer</label>`,
    price_profile: `<label class="field-label">Profile name<input name="name" maxlength="100" required value="${esc(record.name)}"></label><label class="field-label">Black & white per page (KES)<input name="black_white_price" type="number" min="0" step="0.01" required value="${esc(record.black_white_price)}"></label><label class="field-label">Colour per page (KES)<input name="color_price" type="number" min="0" step="0.01" required value="${esc(record.color_price)}"></label>`
  }[resource];
  if (!fields) return;
  document.querySelector('#resource-editor')?.remove();
  const modal = document.createElement('div');
  modal.id = 'resource-editor';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `<section class="editor-modal" role="dialog" aria-modal="true" aria-labelledby="resource-editor-title"><header><div><span class="eyebrow">BUSINESS ADMINISTRATION</span><h2 id="resource-editor-title">Edit ${resource==='branch'?'shop':resource.replace('_',' ')}</h2></div><button type="button" class="icon-button" data-editor-close aria-label="Close editor">×</button></header><form class="operation-form" data-form="resource-edit" data-resource="${resource}" data-record-id="${esc(record.id)}"><div class="editor-fields">${fields}</div><footer><button type="button" class="button button-secondary" data-editor-close>Cancel</button><button type="submit" class="button button-primary">Save changes</button></footer></form></section>`;
  document.body.append(modal);
  modal.querySelector('input,select')?.focus();
}

async function deleteWorkspaceResource(resource, recordId) {
  if (state.selectedOrg?.role !== 'owner') return showToast('Only the business owner can delete business records.', 'error');
  const labels = { branch: 'shop', station: 'internal routing record', printer: 'printer', price_profile: 'price profile' };
  const label = labels[resource] || 'record';
  if (!window.confirm(`Permanently delete this ${label}? The app will preserve dependent records by refusing deletion when other records still reference it.`)) return;
  try {
    const { error } = await supabase.rpc('delete_printkiosk_resource', {
      p_organization_id: state.selectedOrg.id,
      p_resource: resource,
      p_record_id: recordId
    });
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    showToast(`${label[0].toUpperCase()}${label.slice(1)} deleted.`, 'success');
  } catch (error) {
    showToast(error?.message || `Could not delete this ${label}. Check whether another record depends on it.`, 'error');
  }
}

async function updateResourceStatus(resource, recordId, status, select) {
  if (!isWorkspaceManager()) return showToast('Your role cannot change operational status.', 'error');
  select.disabled = true;
  try {
    const { error } = await supabase.rpc('set_printkiosk_resource_status', {
      p_organization_id: state.selectedOrg.id,
      p_resource: resource,
      p_record_id: recordId,
      p_status: status
    });
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    showToast(`${resource[0].toUpperCase()}${resource.slice(1)} status updated.`, 'success');
  } catch (error) {
    showToast(error?.message || 'Could not update this status.', 'error');
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
  } finally { select.disabled = false; }
}

async function setPriceProfileActive(priceId, active) {
  if (!isWorkspaceManager()) return showToast('Your role cannot change pricing profiles.', 'error');
  try {
    const { error } = await supabase.rpc('set_printkiosk_price_active', {
      p_organization_id: state.selectedOrg.id,
      p_price_profile_id: priceId,
      p_active: !active
    });
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id);
    renderCurrentRoute();
    showToast(`Price profile ${active ? 'deactivated' : 'activated'}.`, 'success');
  } catch (error) { showToast(error?.message || 'Could not update this price profile.', 'error'); }
}

async function changeMemberRole(userId, role, select) {
  if (!state.selectedOrg || state.selectedOrg.role !== 'owner') return showToast('Only the business owner can change team roles.', 'error');
  if (role === 'owner' && !window.confirm('Grant this member full owner control of the business?')) {
    await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute(); return;
  }
  select.disabled = true;
  try {
    const { error } = await supabase.rpc('set_printkiosk_member_role', { p_organization_id: state.selectedOrg.id, p_member_user_id: userId, p_role: role });
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute();
    showToast('Team role updated.', 'success');
  } catch (error) {
    showToast(error?.message || 'Could not change this role.', 'error');
    await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute();
  } finally { select.disabled = false; }
}

async function removeTeamMember(userId) {
  if (!state.selectedOrg || state.selectedOrg.role !== 'owner') return showToast('Only the business owner can remove team members.', 'error');
  const member = state.members.find(row => row.member_user_id === userId);
  if (!window.confirm(`Remove ${member?.email || 'this member'} from ${state.selectedOrg.name}? Their PrintKiosk account will not be deleted.`)) return;
  try {
    const { error } = await supabase.rpc('remove_printkiosk_member', { p_organization_id: state.selectedOrg.id, p_member_user_id: userId });
    if (error) throw error;
    await loadWorkspaceData(state.selectedOrg.id); renderCurrentRoute();
    showToast("Business access removed. The person's account remains intact.", 'success');
  } catch (error) { showToast(error?.message || 'Could not remove this member.', 'error'); }
}

async function sendJobToPrinter(jobId, button) {
  const job=state.jobs.find(row=>row.id===jobId);
  if(!job) return showToast('This order is no longer in the loaded list. Refresh Print orders.','error');
  if(job.status!=='paid') return showToast('Confirm receipt of the final payment before sending this order to print.','error');
  const printer=state.printers.find(row=>row.id===job.printer_id);
  if(!printer || !printerConnectionState(printer).ready || printer.capabilities?.is_virtual) return showToast('The assigned physical printer is not ready. Check the laptop, mapping and physical test first.','error');
  if(!isWorkspaceManager()) return showToast('Your role cannot dispatch print orders. Ask the business owner or shop manager.','error');
  const original=button?.textContent||'Send to printer';
  if(button){button.disabled=true;button.textContent='Preparing secure PDF…';}
  try {
    const {data:signed,error:signedError}=await supabase.storage.from('print-job-files').createSignedUrl(job.file_path,3600);
    if(signedError) throw signedError;
    if(!signed?.signedUrl) throw new Error('Supabase did not create a private PDF download link.');
    if(button) button.textContent='Adding to laptop queue…';
    const {data,error}=await supabase.rpc('enqueue_printkiosk_print_job',{
      p_job_id:job.id,p_printer_id:printer.id,p_signed_download_url:signed.signedUrl
    });
    if(error) throw error;
    await loadWorkspaceData(state.selectedOrg?.id);
    renderCurrentRoute();
    showToast(`Order queued for ${printer.printer_name}. Keep the shop laptop connector open.`, 'success');
  } catch(error) {
    showToast(error?.message||'Could not queue this PDF for printing.','error');
    if(button){button.disabled=false;button.textContent=original;}
  }
}

function openMpesaRequestDialog(jobId) {
  if (!isWorkspaceManager()) return showToast('Only a business owner or authorised manager can request payment.','error');
  const job=state.jobs.find(row=>row.id===jobId);
  if (!job || !['uploaded','validated','awaiting_payment'].includes(job.status)) return showToast('This order is not ready for a payment request. Refresh the order first.','error');
  document.querySelector('#mpesa-request-modal')?.remove();
  const modal=document.createElement('div'); modal.id='mpesa-request-modal'; modal.className='qr-modal';
  modal.innerHTML=`<section class="editor-modal pk-add-printer-modal mpesa-request-dialog" role="dialog" aria-modal="true" aria-labelledby="mpesa-request-title"><header><div><span class="eyebrow">SECURE M-PESA CHECKOUT</span><h2 id="mpesa-request-title">Request customer payment</h2><p>Open and inspect the PDF first. Confirm the final KES amount with the customer before sending the STK prompt.</p></div><button type="button" class="icon-button" data-mpesa-close aria-label="Close">×</button></header><form id="mpesa-request-form" class="operation-form"><input type="hidden" name="job_id" value="${esc(job.id)}"><div class="editor-fields"><label class="field-label">Final amount (KES)<input name="amount" type="number" min="1" max="250000" step="1" inputmode="numeric" required value="${Math.max(1,Math.round(Number(job.amount)||1))}"><small>Enter a whole number in Kenyan shillings. Check the page count and print settings before confirming.</small></label><label class="field-label">Customer M-Pesa phone<input name="phone_number" type="tel" inputmode="tel" autocomplete="tel" maxlength="18" required value="${esc(job.customer_phone||'')}" placeholder="0712 345 678"><small>Use a Kenyan Safaricom number that can receive an STK prompt.</small></label><label class="check-field"><input type="checkbox" name="quote_confirmed" required> I have checked the PDF and agreed this final amount with the customer.</label></div><footer><button type="button" class="button button-secondary" data-mpesa-close>Cancel</button><button type="submit" class="button button-primary">Send M-Pesa prompt</button></footer><p class="hint">The print job will not be released until Daraja confirms payment. Do not ask the customer to share their M-Pesa PIN.</p></form></section>`;
  document.body.append(modal);
  modal.querySelector('input[name="amount"]')?.focus();
}
async function startMpesaPayment(form) {
  if (!isWorkspaceManager()) return showToast('Your account cannot request M-Pesa payments.','error');
  const data=new FormData(form);
  if (!data.get('quote_confirmed')) return showToast('Confirm the reviewed PDF and agreed quote before sending the prompt.','error');
  const amountValue=Number(data.get('amount'));
  if (!Number.isInteger(amountValue)||amountValue<1||amountValue>250000) return showToast('Enter a whole KES amount between 1 and 250,000.','error');
  const jobId=String(data.get('job_id')||'');
  const button=form.querySelector('button[type="submit"]');
  if(button){button.disabled=true;button.textContent='Contacting M-Pesa…';}
  try {
    const {data:result,error}=await supabase.functions.invoke('mpesa-stk-push',{body:{jobId,organizationId:state.selectedOrg?.id,amount:amountValue,phoneNumber:String(data.get('phone_number')||'').trim()}});
    if(error) throw error;
    if(result?.error) throw new Error(result.error);
    document.querySelector('#mpesa-request-modal')?.remove();
    showToast('M-Pesa prompt requested. Ask the customer to check their phone; PrintKiosk will wait for verified status.','success');
    await loadWorkspaceData(state.selectedOrg?.id); renderCurrentRoute();
  } catch(error) {
    showToast(error?.message||'Could not start the M-Pesa request. Check the Daraja setup and try again.','error');
    if(button){button.disabled=false;button.textContent='Retry M-Pesa prompt';}
  }
}
async function refreshMpesaPayment(attemptId,button=null) {
  if (!isWorkspaceManager()) return showToast('Your account cannot query M-Pesa payment status.','error');
  const original=button?.textContent||'Check status';
  if(button){button.disabled=true;button.textContent='Checking…';}
  try {
    const {data:result,error}=await supabase.functions.invoke('mpesa-query',{body:{attemptId,organizationId:state.selectedOrg?.id}});
    if(error) throw error;
    if(result?.error) throw new Error(result.error);
    const status=result?.status||result?.attempt?.status||'pending';
    showToast(result?.requiresManualCheck ? result.message : (status==='paid'?'M-Pesa payment verified by Daraja.':`M-Pesa status: ${status}.`),result?.requiresManualCheck?'info':(status==='paid'?'success':'info'));
    await loadWorkspaceData(state.selectedOrg?.id); renderCurrentRoute();
  } catch(error) {
    showToast(error?.message||'Could not check the M-Pesa status.','error');
    if(button){button.disabled=false;button.textContent=original;}
  }
}

async function updateJobStatus(id,status,select) {
  const job=state.jobs.find(row=>row.id===id);
  const allowedTransitions={upload_pending:[],uploaded:['validated','awaiting_payment','paid','failed','cancelled'],validated:['awaiting_payment','paid','failed','cancelled'],awaiting_payment:['paid','failed','cancelled'],paid:['cancelled'],queued:[],printing:[],submitted:['completed'],failed:['paid','cancelled'],completed:[],cancelled:[],expired:['cancelled']};
  if(!job || !(allowedTransitions[job.status]||[]).includes(status)) { showToast('That order transition is not allowed. Refresh Print orders and follow the payment / printing sequence.','error'); if(select)select.value=''; return; }
  if(status==='paid' && !window.confirm('Confirm this is a CASH payment: you opened and checked the PDF, agreed the final amount with the customer, and physically received the cash. For M-Pesa, use Request M-Pesa and wait for the Daraja result instead.')) { select.value=''; return; }
  if(status==='completed' && !window.confirm('Confirm that the pages physically came out correctly and the customer has received the completed order? PrintKiosk will record paper use at this point.')) { select.value=''; return; }
  select.disabled=true;
  try { const {error}=await supabase.from('print_jobs').update({status}).eq('id',id); if(error) throw error; showToast('Order status updated.', 'success'); await loadWorkspaceData(state.selectedOrg?.id); renderCurrentRoute(); }
  catch(error){showToast(error?.message||'Could not update job status.', 'error'); select.value='';}
  finally{select.disabled=false;}
}

const QUICK_COMMANDS = [
  ['dashboard','Overview',"See today's shop activity"],['printers','Devices & QR','Connect shop laptops, verify printer queues and manage the shop QR'],
  ['jobs','Print orders','Review customer PDFs and dispatch work'],['businesses','Business profile','Manage your business and shops'],
  ['pricing','Prices','Change customer print rates'],['performance','Performance','Review stock and printer costs'],
  ['team','Team access','Manage staff permissions'],['payments','Payments','Review M-Pesa attempts and receipts'],
  ['settings','Settings','Appearance and workspace preferences'],['account','My account','Profile and sign out'],['audit','Activity log','Review important business actions']
];
function closeCommandPalette() { document.querySelector('#pk-command-palette')?.remove(); }
function openCommandPalette() {
  if (!state.user) return;
  closeCommandPalette();
  const modal=document.createElement('div'); modal.id='pk-command-palette'; modal.className='pk-command-backdrop';
  modal.innerHTML=`<section class="pk-command-dialog" role="dialog" aria-modal="true" aria-labelledby="pk-command-title"><div class="pk-command-head"><div><small>PRINTKIOSK QUICK LAUNCHER</small><h2 id="pk-command-title">Where do you want to go?</h2></div><button type="button" class="icon-button" data-command-close aria-label="Close">×</button></div><input id="pk-command-search" type="search" placeholder="Search orders, devices, settings…" autocomplete="off"><div class="pk-command-list">${QUICK_COMMANDS.map(([route,title,detail],index)=>`<button type="button" class="pk-command-item" data-command-route="${route}" data-command-search="${(title+' '+detail).toLowerCase()}"><span class="pk-command-index">${String(index+1).padStart(2,'0')}</span><span><b>${title}</b><small>${detail}</small></span><kbd>↵</kbd></button>`).join('')}</div><footer><span><kbd>Esc</kbd> Close</span><span><kbd>Ctrl</kbd> <kbd>K</kbd> Open launcher</span></footer></section>`;
  document.body.append(modal);
  const input=modal.querySelector('#pk-command-search'); input.focus();
  modal.addEventListener('input',event=>{ if(event.target!==input)return; const query=input.value.trim().toLowerCase(); modal.querySelectorAll('[data-command-route]').forEach(item=>item.classList.toggle('is-hidden',!item.dataset.commandSearch.includes(query))); });
  modal.addEventListener('click',event=>{ if(event.target===modal||event.target.closest('[data-command-close]')) closeCommandPalette(); const item=event.target.closest('[data-command-route]'); if(item){const route=item.dataset.commandRoute;closeCommandPalette();navigateTo(route);} });
  modal.addEventListener('keydown',event=>{ if(event.key==='Escape'){event.preventDefault();closeCommandPalette();} if(event.key==='Enter'){const first=[...modal.querySelectorAll('[data-command-route]')].find(item=>!item.classList.contains('is-hidden')); if(first){event.preventDefault();first.click();}} });
}
function applyPreferenceControl(control) {
  const key=control.dataset.userPref;
  if(!key)return;
  let value=control.type==='checkbox'?control.checked:control.value;
  if(key==='refreshSeconds') value=Number(value);
  saveUserPreference(key,value);
  showToast('Personal preference saved on this device.','success');
  if(key==='density'||key==='highContrast'||key==='reducedMotion') renderCurrentRoute();
}

function bindEvents() {
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openCommandPalette(); return; }
    if (event.key === 'Escape') closeCommandPalette();
    if (event.key === 'Escape' && document.querySelector('#printkiosk-qr-modal')) {
      document.querySelector('#printkiosk-qr-modal')?.remove();
      document.body.classList.remove('qr-printing');
      delete window.__PRINTKIOSK_QR_CARD__;
    }
  });
  $('#sign-in-form')?.addEventListener('submit', handleSignIn);
  $('#sign-up-form')?.addEventListener('submit', handleSignUp);
  $('#reset-form')?.addEventListener('submit', handleReset);
  $('#recovery-form')?.addEventListener('submit', handleRecovery);
  document.addEventListener('click', event => {
    const themeChoice = event.target.closest('[data-user-theme]');
    if (themeChoice) { setTheme(themeChoice.dataset.userTheme); renderCurrentRoute(); showToast('Colour theme updated across PrintKiosk.','success'); return; }
    if (event.target.closest('[data-user-pref-reset]')) { try { localStorage.removeItem(USER_PREFERENCES_KEY); } catch { } applyUserPreferences(); renderCurrentRoute(); showToast('Personal preferences restored to defaults.','success'); return; }
    if (event.target.closest('[data-open-command-palette]')) { openCommandPalette(); return; }
    const openWorkspace = event.target.closest('[data-open-workspace]');
    if (openWorkspace) { switchWorkspace(openWorkspace.dataset.openWorkspace); return; }
    const qrClose=event.target.closest('[data-qr-close]'); if(qrClose || event.target.id==='printkiosk-qr-modal'){document.querySelector('#printkiosk-qr-modal')?.remove();document.body.classList.remove('qr-printing');delete window.__PRINTKIOSK_QR_CARD__;return;}
    if(event.target.closest('[data-mpesa-close]')){document.querySelector('#mpesa-request-modal')?.remove();return;}
    const mpesaStart=event.target.closest('[data-mpesa-start]'); if(mpesaStart){openMpesaRequestDialog(mpesaStart.dataset.mpesaStart);return;}
    const mpesaQuery=event.target.closest('[data-mpesa-query]'); if(mpesaQuery){void refreshMpesaPayment(mpesaQuery.dataset.mpesaQuery,mpesaQuery);return;}
    if(event.target.closest('[data-customer-preview]')){try{window.open(publicPageUrl('customer.html','preview','1'),'_blank','noopener,noreferrer');}catch(error){showToast(error.message||'Could not open the customer preview.','error');}return;}
    const stationQr=event.target.closest('[data-station-customer-qr]'); if(stationQr){void openStationCustomerQr(stationQr.dataset.stationCustomerQr);return;}
    const roleOverride=event.target.closest('[data-device-role]'); if(roleOverride){try{if(roleOverride.dataset.deviceRole==='auto')localStorage.removeItem('printkiosk-device-role');else localStorage.setItem('printkiosk-device-role',roleOverride.dataset.deviceRole);}catch{} renderCurrentRoute(); showToast(roleOverride.dataset.deviceRole==='auto'?'Automatic device detection restored.':roleOverride.dataset.deviceRole==='phone'?'This browser is now set to admin phone / scanner mode.':'This browser is now set to shop laptop / QR creator mode.','success'); return;}
    const repairAgent=event.target.closest('[data-agent-repair]'); if(repairAgent){downloadConnectorRepair(repairAgent.dataset.agentRepair);return;}
    const connectComputer=event.target.closest('[data-connect-computer], [data-reconnect-shop]'); if(connectComputer){const shopId=connectComputer.dataset.connectComputer||connectComputer.dataset.reconnectShop;const url=new URL('connect.html',location.href);url.searchParams.set('business',connectComputer.dataset.organizationId||state.selectedOrg?.id||'');url.searchParams.set('shop',shopId);location.href=url.toString();return;}
    const addShopPrinter=event.target.closest('[data-add-shop-printer]'); if(addShopPrinter){openAddPrinterForShop(addShopPrinter.dataset.addShopPrinter);return;}
    const addDetected=event.target.closest('[data-add-detected-printer]'); if(addDetected){addDetectedPrinter(addDetected);return;}
    const agentScan=event.target.closest('[data-agent-scan]'); if(agentScan){void requestAgentPrinterScan(agentScan.dataset.agentScan,agentScan);return;}
    const agentFullCheck=event.target.closest('[data-agent-full-check]'); if(agentFullCheck){void requestAgentFullDiagnostics(agentFullCheck.dataset.agentFullCheck,agentFullCheck);return;}
    const revokeAgent=event.target.closest('[data-agent-revoke]'); if(revokeAgent){revokeAgentConnection(revokeAgent.dataset.agentRevoke);return;}
    const jobQr=event.target.closest('[data-job-qr]'); if(jobQr){const row=state.jobs.find(x=>x.id===jobQr.dataset.jobQr);if(row)openJobQr(row);return;}
    const runTest=event.target.closest('[data-printer-run-test]'); if(runTest){void runAndConfirmPrinterTest(runTest.dataset.printerRunTest,runTest);return;}
    const fileButton=event.target.closest('[data-job-file]'); if(fileButton){openJobFile(fileButton.dataset.jobFile);return;}
    const sendJob=event.target.closest('[data-job-send]'); if(sendJob){sendJobToPrinter(sendJob.dataset.jobSend,sendJob);return;}
    if(event.target.closest('[data-refresh-workspace]')){loadWorkspaceData(state.selectedOrg?.id).then(()=>renderCurrentRoute());return;}
    const qrCard=window.__PRINTKIOSK_QR_CARD__;
    if(event.target.closest('[data-qr-download-svg]')){if(qrCard){const blob=new Blob([qrCard.svg],{type:'image/svg+xml;charset=utf-8'});const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=`PrintKiosk-${qrCard.kind}-QR.svg`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);}return;}
    if(event.target.closest('[data-qr-download-png]')){const button=event.target.closest('[data-qr-download-png]');if(qrCard){button.disabled=true;button.textContent='Preparing…';downloadQrPng(qrCard).then(()=>showToast('QR PNG downloaded. Keep the white border intact when printing.','success')).catch(error=>showToast(error.message||'Could not download PNG.','error')).finally(()=>{button.disabled=false;button.textContent='PNG';});}return;}
    if(event.target.closest('[data-qr-copy-link]')){if(qrCard){const copyText=async()=>{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(qrCard.url);return;}const field=document.createElement('textarea');field.value=qrCard.url;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();const ok=document.execCommand('copy');field.remove();if(!ok)throw new Error('Clipboard access is not available.');};copyText().then(()=>showToast('Customer QR link copied.','success')).catch(error=>showToast(error.message||'Could not copy the link.','error'));}return;}
    if(event.target.closest('[data-qr-open-link]')){if(qrCard){window.open(qrCard.url,'_blank','noopener,noreferrer');}return;}
    if(event.target.closest('[data-qr-print]')){document.body.classList.add('qr-printing');setTimeout(()=>window.print(),80);return;}
    const editorClose = event.target.closest('[data-editor-close]');
    if (editorClose) { document.querySelector('#resource-editor')?.remove(); return; }
    if (event.target.id === 'resource-editor') { event.target.remove(); return; }
    const editResource = event.target.closest('[data-resource-edit]');
    if (editResource) { openResourceEditor(editResource.dataset.resourceEdit, editResource.dataset.recordId); return; }
    const deleteResource = event.target.closest('[data-resource-delete]');
    if (deleteResource) { deleteWorkspaceResource(deleteResource.dataset.resourceDelete, deleteResource.dataset.recordId); return; }
    const priceToggle = event.target.closest('[data-price-active]');
    if (priceToggle) { setPriceProfileActive(priceToggle.dataset.priceActive, priceToggle.dataset.active === 'true'); return; }
    const removeMember = event.target.closest('[data-member-remove]');
    if (removeMember) { removeTeamMember(removeMember.dataset.memberRemove); return; }
    const routeLink = event.target.closest('[data-route]');
    if (routeLink) {
      event.preventDefault();
      navigateTo(routeLink.dataset.route);
      return;
    }
    if (event.target.closest('#refresh-diagnostics')) runDiagnostics();
    if (event.target.closest('#sign-out-button')) handleSignOut();
    if (event.target.closest('#topbar-account')) navigateTo('account');
    if (event.target.closest('#sidebar-open')) openSidebar();
    if (event.target.closest('#sidebar-close, #sidebar-backdrop')) closeSidebar();
  });
  document.addEventListener('change', event => {
    const preferenceControl = event.target.closest('[data-user-pref]');
    if (preferenceControl) { applyPreferenceControl(preferenceControl); return; }
    const printerMap=event.target.closest('[data-printer-map]'); if(printerMap){mapPrinterToWindows(printerMap.dataset.printerMap,printerMap.value);return;}
    const workspaceSelect = event.target.closest('#workspace-select');
    if (workspaceSelect && workspaceSelect.value) { switchWorkspace(workspaceSelect.value); return; }
    const resourceStatus = event.target.closest('[data-resource-status]');
    if (resourceStatus) { updateResourceStatus(resourceStatus.dataset.resourceStatus, resourceStatus.dataset.recordId, resourceStatus.value, resourceStatus); return; }
    const memberRoleSelect = event.target.closest('[data-member-role]');
    if (memberRoleSelect) { changeMemberRole(memberRoleSelect.dataset.memberRole, memberRoleSelect.value, memberRoleSelect); return; }
    const jobSelect = event.target.closest('[data-job-status]');
    if (jobSelect && jobSelect.value) updateJobStatus(jobSelect.dataset.jobStatus, jobSelect.value, jobSelect);
  });
  document.addEventListener('submit', async event => {
    const mpesaForm=event.target.closest('#mpesa-request-form');
    if(mpesaForm){event.preventDefault();await startMpesaPayment(mpesaForm);return;}
    const form = event.target.closest('form[data-form]'); if (!form) return;
    event.preventDefault(); await submitOperation(form);
  });
  window.addEventListener('hashchange', syncRouteFromBrowserHistory);
  window.addEventListener('popstate', syncRouteFromBrowserHistory);
  window.addEventListener('online', updateConnectionStatus);
  window.addEventListener('offline', updateConnectionStatus);
}

async function initializeAuth() {
  const year = $('#auth-year');
  if (year) year.textContent = String(new Date().getFullYear());
  try {
    await initializeSupabase();
  } catch (error) {
    const message = supabaseStartupError || error?.message || 'Supabase could not initialize. Check your connection and refresh.';
    const warning = $('#config-warning');
    if (warning) { warning.textContent = message; warning.classList.remove('is-hidden'); }
    showAuth(message);
    return;
  }
  if (!isSupabaseConfigured || !supabase) {
    const message = supabaseStartupError || 'Supabase could not initialize. Refresh the app and check the connection.';
    const warning = $('#config-warning');
    if (warning) { warning.textContent = message; warning.classList.remove('is-hidden'); }
    showAuth(message);
    return;
  }

  // Surface OAuth provider errors rather than silently dropping the user back at sign-in.
  const oauthParams = new URLSearchParams(location.search);
  const oauthError = oauthParams.get('error_description') || oauthParams.get('error');
  const oauthErrorMessage = oauthError ? (() => { const decoded = (() => { try { return decodeURIComponent(oauthError.replace(/\+/g, ' ')); } catch { return oauthError; } })(); return friendlyAuthError(new Error(decoded)); })() : '';
  if (oauthErrorMessage) showAuth(oauthErrorMessage);
  // Password reset links return to this page with ?mode=recovery.
  const recoveryMode = new URLSearchParams(location.search).get('mode') === 'recovery';
  if (recoveryMode) state.authView = 'recovery';
  try {
    const user = await getVerifiedUser();
    if (recoveryMode) showAuth();
    else if (user) showApp(user);
    else if (!state.user) showAuth(oauthErrorMessage);
  } catch (error) {
    console.warn('PrintKiosk auth session check failed:', error);
    showAuth(oauthErrorMessage || 'Your session could not be verified. Check your connection and sign in again.');
  }

  subscribeToAuthChanges(({ event, session }) => {
    // Supabase invokes this callback within its auth lock. Defer follow-up UI work.
    window.setTimeout(async () => {
      if (event === 'PASSWORD_RECOVERY') {
        state.authView = 'recovery';
        showAuth();
        return;
      }
      if (event === 'SIGNED_OUT') {
        state.user = null; applyUserPreferences(); state.tables = []; state.authView = 'signin';
        state.organizations = []; state.selectedOrg = null; state.locations = []; state.stations = []; state.printers = [];
        state.prices = []; state.jobs = []; state.agents = []; state.inventory = []; state.printerCosts = []; state.printerProfit = [];
        state.members = []; state.auditLogs = []; state.paymentAttempts = []; state.paymentAttemptsError = ''; state.organizationSettings = {}; state.profile = null; state.workspaceError = ''; state.settingsError = '';
        state.workspaceLoadedOnce = false; state.workspaceLoadSequence += 1;
        showAuth();
        return;
      }
      if (event === 'SIGNED_IN' && session?.user) {
        try {
          const user = await getVerifiedUser();
          if (user) showApp(user);
        } catch (error) {
          showAuth('Your account session could not be verified. Please sign in again.');
        }
      }
    }, 0);
  });
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./service-worker.js?v=pk-20261218-r10.4-live-report-qr', { scope: './' });
  } catch (error) {
    // Service workers require HTTPS or localhost. The app remains usable without PWA mode.
    console.info('PrintKiosk PWA registration skipped:', error.message);
  }
}

window.addEventListener('afterprint', () => document.body.classList.remove('qr-printing'));
initializeTheme();
applyUserPreferences();
bindEvents();
window.__PRINTKIOSK_APP_BOOTED__ = true;
initializeAuth();
registerServiceWorker();
