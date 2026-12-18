import { APP_CONFIG } from './config.js?v=pk-20261218-r10.3-full-printer-check';
import { supabase, initializeSupabase } from './supabase.js?v=pk-20261218-r10.3-full-printer-check';

const host = document.querySelector('#customer-content');
const params = new URLSearchParams(location.search);
const printerToken = params.get('printer'); // Legacy direct-printer URL remains supported.
const stationToken = params.get('station');
const previewMode = params.get('preview') === '1';
let activePrinterToken = printerToken;
let stationPrinterTargets = [];
const routeIdentity = stationToken || printerToken || 'no-printer';
const jobToken = params.get('job');
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const statusLabels = {
  upload_pending: 'Upload being confirmed', uploaded: 'Received · awaiting shop review',
  validated: 'Document checked', awaiting_payment: 'Awaiting payment',
  paid: 'Payment confirmed · waiting for printing', queued: 'In the shop print queue',
  printing: 'Being printed', submitted: 'Sent to printer · staff checking pages',
  completed: 'Completed · ready for collection', failed: 'Print issue · speak to the shop',
  cancelled: 'Cancelled', expired: 'Ticket expired'
};
const pendingKey = `printkiosk-pending-upload:${routeIdentity}`;
const uncertainKey = `printkiosk-order-create-uncertain:${routeIdentity}`;
let uncertainCreationMemory = null;
let activeTarget = null;
let trackingTimer = null;
let trackingBusy = false;
let lastTrackingData = null;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = window.setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => window.clearTimeout(timer));
}
function setTitle(title, description) {
  document.querySelector('#customer-title').textContent = title;
  document.querySelector('#customer-description').textContent = description;
}
function showError(message, options = {}) {
  const canRetry = options.retry !== false;
  host.innerHTML = `<section class="customer-card customer-error-state">
    <div class="customer-state-icon is-error" aria-hidden="true">!</div>
    <span class="eyebrow">WE COULD NOT CONTINUE</span>
    <h2>Something needs attention</h2>
    <p class="customer-state-message">${esc(message)}</p>
    <div class="customer-state-actions">${canRetry ? '<button class="customer-button" type="button" data-retry-page>Try again</button>' : ''}<a class="customer-button customer-button-secondary" href="./">Return to PrintKiosk</a></div>
    <p class="customer-help-note">Your order is not marked as received unless PrintKiosk confirms the upload. Ask the shop attendant for help if this message continues.</p>
  </section>`;
}
function amount(value, currency = 'KES') {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'Awaiting shop quotation';
  return `${currency} ${number.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unknown size';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function cleanPaperSizes(printer) {
  const raw = Array.isArray(printer?.supported_paper_sizes) ? printer.supported_paper_sizes : ['A4'];
  const sizes = raw.map(value => String(value ?? '').trim()).filter(value => value && value.length <= 40 && !/[<>\u0000-\u001f]/.test(value));
  return [...new Set(sizes.length ? sizes : ['A4'])];
}
function qrSvg(payload) {
  const QR = window.PrintKioskQR;
  if (!QR?.QRCode) throw new Error('The ticket QR generator did not load. Refresh this page and try again.');
  const qr = new QR.QRCode(0, QR.ErrorCorrectLevel.H);
  qr.addData(payload);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${count + 8} ${count + 8}" role="img" aria-label="Print order tracking QR code"><rect x="-4" y="-4" width="${count + 8}" height="${count + 8}" fill="#fff"/><path d="${path}" fill="#111"/></svg>`;
}
function normalizeResponse(data) {
  return Array.isArray(data) ? data[0] || null : data;
}
function readPending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
    if (value?.job?.job_id && value?.job?.tracking_token && value?.job?.storage_path) return value;
  } catch (_) { /* Continue with no resumable order. */ }
  return null;
}
function savePending(value) {
  try { sessionStorage.setItem(pendingKey, JSON.stringify(value)); } catch (_) { /* Keep it in memory for this page session. */ }
}
function clearPending() {
  try { sessionStorage.removeItem(pendingKey); } catch (_) { /* Nothing else to clear. */ }
}
function readUncertainCreation() {
  try {
    const value = JSON.parse(localStorage.getItem(uncertainKey) || 'null');
    if ((value?.routeIdentity === routeIdentity || value?.printerToken === activePrinterToken) && value?.startedAt) return value;
  } catch (_) { /* Use in-memory state when storage is unavailable. */ }
  return uncertainCreationMemory;
}
function saveUncertainCreation(value) {
  uncertainCreationMemory = value;
  try { localStorage.setItem(uncertainKey, JSON.stringify(value)); } catch (_) { /* The current page still blocks repeat submission. */ }
}
function clearUncertainCreation() {
  uncertainCreationMemory = null;
  try { localStorage.removeItem(uncertainKey); } catch (_) { /* Nothing else to clear. */ }
}
function trackingUrlFor(token) {
  const url = new URL('customer.html', location.href);
  url.search = '';
  url.searchParams.set('job', token);
  return url.toString();
}
function setBusy(button, text, busy = true) {
  if (!button) return;
  button.disabled = busy;
  if (busy) {
    button.dataset.originalLabel ||= button.textContent;
    button.textContent = text;
  } else if (button.dataset.originalLabel) {
    button.textContent = button.dataset.originalLabel;
  }
}

async function start() {
  document.querySelector('#customer-year').textContent = String(new Date().getFullYear());
  host.addEventListener('click', handlePortalClick);
  host.addEventListener('change', handlePortalChange);
  setTitle('Print at this shop', 'Choose an available printer, send your PDF and keep your order ticket.');
  if (previewMode) { renderCustomerPreview(); return; }
  try {
    await withTimeout(initializeSupabase(), 20000, 'The secure connection is taking too long. Check your internet connection and try again.');
  } catch (error) {
    showError(error.message || 'PrintKiosk could not connect securely.');
    return;
  }

  if (jobToken) {
    await showTracking();
    return;
  }
  if (stationToken) {
    await loadStationPortal();
    return;
  }
  if (printerToken) {
    await loadCurrentPortal();
    return;
  }
  setTitle('Scan the shop QR', 'Use the permanent customer QR displayed at the shop desk.');
  showError('This link does not include a shop-desk identity. Scan the customer QR displayed by the shop attendant.', { retry: false });
}

function renderCustomerPreview() {
  setTitle('Preview the customer experience', 'Explore the order journey on this phone. Preview mode never uploads a file or creates a real order.');
  const sample = [
    { token: 'preview-queue-a', target: { printer_name: 'Epson EcoTank · Front counter', manufacturer: 'Epson', model: 'Sample L-series', branch_name: 'Etlas demo shop', town: 'Nairobi', supports_color: true, supports_duplex: false, supported_paper_sizes: ['A4','A5','Letter'], max_upload_mb: 20, customer_uploads_enabled: true, printer_status: 'online' } },
    { token: 'preview-queue-b', target: { printer_name: 'HP LaserJet · Study desk', manufacturer: 'HP', model: 'Sample LaserJet', branch_name: 'Etlas demo shop', town: 'Nairobi', supports_color: false, supports_duplex: true, supported_paper_sizes: ['A4','Letter','Legal'], max_upload_mb: 20, customer_uploads_enabled: true, printer_status: 'online' } }
  ];
  stationPrinterTargets = sample;
  renderStationPrinterChoice({ station_name: 'ETLAS DEMO SHOP' }, sample);
}

async function loadStationPortal() {
  setTitle('Checking this shop desk', 'PrintKiosk is looking for printers currently connected to this shop laptop.');
  host.innerHTML = '<div class="loading-card customer-loading"><span class="customer-spinner"></span><div><b>Finding available printers</b><small>Only physical printers connected to this shop desk and verified by staff can receive an order.</small></div></div>';
  const savedPending = readPending();
  if (savedPending?.job?.job_id && savedPending?.routeIdentity === routeIdentity) { renderRecoveryCard(savedPending); return; }
  const savedUncertain = readUncertainCreation();
  if (savedUncertain?.routeIdentity === routeIdentity) { renderUncertainCreationCard(savedUncertain); return; }
  try {
    const { data, error } = await withTimeout(
      supabase.rpc('resolve_printkiosk_station', { p_station_token: stationToken }),
      18000,
      'The shop did not respond in time. Check your connection and try again.'
    );
    if (error) throw error;
    const desk = normalizeResponse(data);
    if (!desk?.station_id) throw new Error('This shop QR could not be recognised. Ask the attendant to check the customer QR at the counter.');
    const tokens = Array.isArray(desk.printer_tokens) ? desk.printer_tokens.map(value => String(value || '').trim()).filter(Boolean) : [];
    if (!tokens.length) {
      setTitle('This shop is not ready for print orders yet', 'The shop QR is working, but no test-verified physical printer is currently available.');
      host.innerHTML = `<section class="customer-card customer-error-state"><div class="customer-state-icon is-warning" aria-hidden="true">!</div><span class="eyebrow">SHOP TEMPORARILY UNAVAILABLE</span><h2>No available printer right now</h2><p class="customer-state-message">The shop laptop may be offline, its printer may be disconnected, or staff may still need to test a printer. Your file has not been uploaded and no order has been created.</p><div class="customer-alert customer-alert-info"><b>What to do</b><span>Please ask the attendant to reconnect the shop laptop or choose a physical printer that has passed its test print.</span></div><a class="customer-button customer-button-secondary" href="tel:+254712131275">Call Etlas Enterprise · 0712 131 275</a></section>`;
      return;
    }
    const checks = await Promise.all(tokens.map(async token => {
      try {
        const result = await supabase.rpc('resolve_printkiosk_printer', { p_printer_token: token });
        if (result.error) return { token, error: result.error };
        const target = normalizeResponse(result.data);
        if (!target || target.customer_uploads_enabled === false) return { token, unavailable: true };
        return { token, target };
      } catch (error) {
        return { token, error };
      }
    }));
    // A stale printer profile must not block another working printer at the same desk.
    // Only usable targets are offered; a partial failure is reported to the shop console.
    const failedChecks = checks.filter(item => item.error).length;
    stationPrinterTargets = checks.filter(item => item.target).map(item => ({ token: item.token, target: item.target }));
    if (!stationPrinterTargets.length) {
      if (failedChecks) throw new Error('We could not confirm the shop printers just now. Your file has not been uploaded and no order has been created. Please ask the attendant to refresh the laptop connector and check printer status.');
      throw new Error('The shop is connected, but no printer is currently accepting customer uploads. Ask the attendant to check the printer setup.');
    }
    if (failedChecks) console.warn(`PrintKiosk: ${failedChecks} printer route(s) could not be checked; continuing with the available verified printer(s).`);
    if (stationPrinterTargets.length === 1) {
      selectStationPrinter(stationPrinterTargets[0]);
      return;
    }
    renderStationPrinterChoice(desk, stationPrinterTargets);
  } catch (error) {
    showError(error.message || 'This shop is not ready to receive customer orders.');
  }
}
function selectStationPrinter(choice) {
  activePrinterToken = choice.token;
  if (previewMode) { activeTarget = choice.target; renderOrderForm(activeTarget); return; }
  activeTarget = choice.target;
  const pending = readPending();
  if (pending && (pending.routeIdentity === routeIdentity || pending.printerToken === activePrinterToken)) {
    renderRecoveryCard(pending);
    return;
  }
  const uncertain = readUncertainCreation();
  if (uncertain) {
    renderUncertainCreationCard(uncertain);
    return;
  }
  renderOrderForm(activeTarget);
}
function renderStationPrinterChoice(desk, candidates) {
  setTitle('Choose your printer', 'This shop desk has more than one printer ready. Select where you want your document printed.');
  host.innerHTML = `${previewMode ? '<div class="customer-preview-banner"><b>PREVIEW ONLY</b><span>Sample printers and sample shop data. No files are uploaded and no print jobs or payments can be created.</span></div>' : ''}<section class="customer-card customer-choice-card"><div class="customer-card-kicker">${esc(desk.station_name || 'SHOP DESK')} · ${previewMode ? 'SAMPLE PRINTERS' : 'LIVE PRINTERS'}</div><h2>Where would you like your document printed?</h2><p class="customer-choice-intro">Choose a printer that is ready now. The shop can change its equipment at any time, so this same QR code will keep working.</p><div class="customer-choice-list">${candidates.map((choice, index) => `<article class="customer-choice-item"><div class="customer-choice-icon" aria-hidden="true">▤</div><div class="customer-choice-copy"><b>${esc(choice.target.printer_name || `Printer ${index + 1}`)}</b><span>${esc([choice.target.branch_name, choice.target.town].filter(Boolean).join(' · ') || 'Available at this shop')}</span><small>${choice.target.supports_color ? 'Colour and black & white' : 'Black & white'} · ${choice.target.supports_duplex ? 'Two-sided available' : 'One-sided'}</small></div><button class="customer-button customer-choice-button" type="button" data-select-shop-printer="${index}">Choose this printer <span>→</span></button></article>`).join('')}</div><p class="customer-help-note">Need help? Etlas Enterprise · <a href="tel:+254712131275">0712 131 275</a></p></section>`;
}

async function loadPrinterPortal() {
  setTitle('Connecting to the shop', 'Checking the printer destination linked to this older QR code.');
  host.innerHTML = '<div class="loading-card customer-loading"><span class="customer-spinner"></span><div><b>Checking this printer</b><small>Connecting securely to the shop. This should only take a moment.</small></div></div>';
  try {
    const { data, error } = await withTimeout(
      supabase.rpc('resolve_printkiosk_printer', { p_printer_token: activePrinterToken }),
      18000,
      'The shop did not respond in time. Check your connection and try again.'
    );
    if (error) throw error;
    activeTarget = normalizeResponse(data);
    if (!activeTarget) throw new Error('This printer QR could not be found. Ask the shop to create a new customer QR for this printer.');
    if (activeTarget.customer_uploads_enabled === false) {
      setTitle('This shop is not accepting orders', 'The shop has temporarily paused new customer uploads.');
      showError('Please ask the shop attendant when customer uploads will reopen.', { retry: false });
      return;
    }
    const pending = readPending();
    if (pending && (pending.routeIdentity === routeIdentity || pending.printerToken === activePrinterToken)) {
      renderRecoveryCard(pending);
      return;
    }
    const uncertain = readUncertainCreation();
    if (uncertain && (uncertain.routeIdentity === routeIdentity || uncertain.printerToken === activePrinterToken)) {
      renderUncertainCreationCard(uncertain);
      return;
    }
    renderOrderForm(activeTarget);
  } catch (error) {
    showError(error.message || 'This printer is not ready to receive customer orders.');
  }
}

function renderOrderForm(target) {
  const printerName = target.printer_name || 'Selected printer';
  const shopName = target.branch_name || 'Print shop';
  const businessName = target.business_name || 'PrintKiosk';
  const maximum = Math.max(1, Math.min(50, Number(target.max_upload_mb) || 20));
  const paperSizes = cleanPaperSizes(target);
  const colourOptions = target.supports_color
    ? '<option value="black_white">Black & white</option><option value="color">Colour</option>'
    : '<option value="black_white">Black & white</option>';
  const sidesOptions = target.supports_duplex
    ? '<option value="simplex">One-sided</option><option value="duplex">Two-sided</option>'
    : '<option value="simplex">One-sided</option>';
  const offlineNotice = target.printer_status && target.printer_status !== 'online'
    ? '<div class="customer-alert customer-alert-warning"><b>Printer status needs checking</b><span>The shop will confirm availability before accepting payment or printing. You can still send your document.</span></div>'
    : '';

  setTitle('Print at this shop', 'Complete three quick steps. No account or app installation is required.');
  host.innerHTML = `${previewMode ? '<div class="customer-preview-banner"><b>PREVIEW ONLY · NO ORDER WILL BE CREATED</b><span>This screen is for reviewing the customer experience. Upload, payment and printer delivery are disabled in preview mode.</span></div>' : ''}<section class="customer-card customer-order-card">
    <div class="customer-printer-summary"><div class="customer-printer-icon" aria-hidden="true">▤</div><div><span class="eyebrow">YOU ARE SENDING TO</span><b>${esc(businessName)} · ${esc(printerName)}</b><small>${esc(shopName)}${target.town ? ` · ${esc(target.town)}` : ''}</small></div><span class="customer-secure-mark">Secure upload</span></div><div class="customer-route-note">This shop QR stays the same when printers are added, replaced or moved. If one verified printer is available it is selected automatically; if several are ready, choose the one you prefer.</div>
    ${offlineNotice}
    <div class="customer-stepper" aria-label="Order progress"><span class="is-current" data-step-indicator="1"><b>1</b> Your details</span><i></i><span data-step-indicator="2"><b>2</b> Print options</span><i></i><span data-step-indicator="3"><b>3</b> Review</span></div>
    <form id="customer-order-form" novalidate data-max-upload="${maximum}">
      <section class="customer-step is-active" data-step="1" aria-labelledby="customer-step-one-title">
        <div class="customer-step-heading"><span>STEP 1 OF 3</span><h2 id="customer-step-one-title">Who is placing this order?</h2><p>We only use these details to identify your order and contact you about it.</p></div>
        <div class="customer-form-grid">
          <div class="field"><label for="customer-name">Your name</label><input id="customer-name" name="customer_name" maxlength="100" autocomplete="name" required placeholder="e.g. Charlie Wanjiku"></div>
          <div class="field"><label for="customer-phone">Phone number</label><input id="customer-phone" name="customer_phone" maxlength="20" autocomplete="tel" inputmode="tel" required placeholder="07XX XXX XXX"><small class="hint">Use a Kenyan mobile number so the shop can reach you.</small></div>
        </div>
        <div class="field customer-file-field"><label for="customer-file">Choose your PDF</label><input id="customer-file" name="document" type="file" accept="application/pdf,.pdf" required><small class="hint">PDF only · Up to ${maximum} MB. Your document is sent securely to this shop.</small><div class="customer-file-summary" id="customer-file-summary">No document selected yet.</div></div>
        <div class="customer-step-actions"><span class="customer-step-note">No account or app installation required.</span><button class="customer-button customer-button-next" type="button" data-step-next>Continue to print options <span>→</span></button></div>
      </section>
      <section class="customer-step" data-step="2" aria-labelledby="customer-step-two-title" hidden>
        <div class="customer-step-heading"><span>STEP 2 OF 3</span><h2 id="customer-step-two-title">How should we print it?</h2><p>Choose the options you need. The shop will verify the final page count and price.</p></div>
        <div class="customer-form-grid customer-options-grid">
          <div class="field"><label for="page-count">Number of pages</label><input id="page-count" name="page_count" type="number" min="1" max="1000" step="1" inputmode="numeric" required value="1"><small class="hint">Enter the total pages in your PDF.</small></div>
          <div class="field"><label for="copies">Number of copies</label><input id="copies" name="copies" type="number" min="1" max="50" step="1" inputmode="numeric" value="1" required></div>
          <div class="field"><label for="color-mode">Print colour</label><select id="color-mode" name="color_mode">${colourOptions}</select></div>
          <div class="field"><label for="sides">Sides</label><select id="sides" name="sides">${sidesOptions}</select></div>
          <div class="field"><label for="paper-size">Paper size</label><select id="paper-size" name="paper_size">${paperSizes.map(size => `<option value="${esc(size)}">${esc(size)}</option>`).join('')}</select></div>
        </div>
        <div class="customer-alert customer-alert-info"><b>About your price</b><span>The shop reviews your document and confirms the final amount before printing. You will not be charged on this page.</span></div>
        <div class="customer-step-actions"><button class="customer-button customer-button-secondary" type="button" data-step-back>← Back</button><button class="customer-button customer-button-next" type="button" data-step-next>Review my order <span>→</span></button></div>
      </section>
      <section class="customer-step" data-step="3" aria-labelledby="customer-step-three-title" hidden>
        <div class="customer-step-heading"><span>STEP 3 OF 3</span><h2 id="customer-step-three-title">Check everything before sending</h2><p>Make sure the right document and print options are selected.</p></div>
        <div class="customer-review-grid" id="customer-review-grid"></div>
        <div class="customer-alert customer-alert-info"><b>What happens next?</b><span>Your PDF is sent to the shop privately. Staff check the document, confirm the amount with you and update this order ticket. Printing starts only after the shop confirms payment.</span></div>
        <div class="customer-step-actions"><button class="customer-button customer-button-secondary" type="button" data-step-back>← Change details</button><button class="customer-button customer-button-submit" id="submit-order" type="submit">Send PDF & create order ticket <span>→</span></button></div>
      </section>
      <div id="order-error" class="customer-inline-error" role="alert" hidden></div>
    </form>
  </section>
  <p class="customer-privacy-note"><span aria-hidden="true">▣</span> Your document is accessible only to the shop handling this order. Keep your job ticket private.</p>`;

  const form = document.querySelector('#customer-order-form');
  form.addEventListener('click', async event => {
    const next = event.target.closest('[data-step-next]');
    const back = event.target.closest('[data-step-back]');
    if (next) {
      const current = Number(next.closest('.customer-step')?.dataset.step || 1);
      if (!validateStep(form, current)) return;
      if (current === 2) updateOrderReview(form);
      setActiveStep(form, Math.min(3, current + 1));
    }
    if (back) {
      const current = Number(back.closest('.customer-step')?.dataset.step || 1);
      setActiveStep(form, Math.max(1, current - 1));
    }
  });
  form.addEventListener('submit', event => { if (previewMode) { event.preventDefault(); showInlineError('Preview complete. No file was uploaded, no payment was requested and no job was created. Use the live shop QR after a physical printer has been connected and test-verified.'); return; } submitOrder(event, target); });
  document.querySelector('#customer-file').addEventListener('change', event => {
    const file = event.target.files?.[0];
    const summary = document.querySelector('#customer-file-summary');
    summary.textContent = file ? `${file.name} · ${formatBytes(file.size)}` : 'No document selected yet.';
    summary.classList.toggle('has-file', Boolean(file));
  });
}

function validateStep(form, stepNumber) {
  const panel = form.querySelector(`[data-step="${stepNumber}"]`);
  if (!panel) return true;
  const requiredFields = [...panel.querySelectorAll('input[required], select[required], textarea[required]')];
  for (const field of requiredFields) {
    if (!field.checkValidity()) {
      field.reportValidity();
      field.focus({ preventScroll: false });
      return false;
    }
  }
  if (stepNumber === 1) {
    const phone = form.elements.customer_phone.value.replace(/[\s()-]/g, '');
    if (!/^(?:0[17]\d{8}|\+?254[17]\d{8})$/.test(phone)) {
      form.elements.customer_phone.setCustomValidity('Enter a valid Kenyan mobile number, for example 0712345678.');
      form.elements.customer_phone.reportValidity();
      form.elements.customer_phone.setCustomValidity('');
      return false;
    }
    const file = form.elements.document.files?.[0];
    const maximum = Number(form.dataset.maxUpload) || 20;
    if (file && file.size > maximum * 1024 * 1024) {
      showInlineError(`Your PDF is larger than this shop's ${maximum} MB upload limit.`);
      return false;
    }
  }
  if (stepNumber === 2) {
    const pages = Number(form.elements.page_count.value);
    const copies = Number(form.elements.copies.value);
    if (!Number.isInteger(pages) || pages < 1 || pages > 1000) {
      form.elements.page_count.reportValidity();
      return false;
    }
    if (!Number.isInteger(copies) || copies < 1 || copies > 50) {
      form.elements.copies.reportValidity();
      return false;
    }
  }
  return true;
}
function setActiveStep(form, nextStep) {
  form.querySelectorAll('.customer-step').forEach(section => {
    const active = Number(section.dataset.step) === nextStep;
    section.hidden = !active;
    section.classList.toggle('is-active', active);
  });
  document.querySelectorAll('[data-step-indicator]').forEach(indicator => {
    const number = Number(indicator.dataset.stepIndicator);
    indicator.classList.toggle('is-current', number === nextStep);
    indicator.classList.toggle('is-complete', number < nextStep);
  });
  document.querySelector('#order-error').hidden = true;
  const heading = form.querySelector(`[data-step="${nextStep}"] h2`);
  heading?.setAttribute('tabindex', '-1');
  heading?.focus({ preventScroll: true });
  document.querySelector('.customer-order-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function showInlineError(message) {
  const box = document.querySelector('#order-error');
  if (!box) return;
  box.textContent = message;
  box.hidden = false;
}
function updateOrderReview(form) {
  const file = form.elements.document.files?.[0];
  const values = Object.fromEntries(new FormData(form).entries());
  const colour = values.color_mode === 'color' ? 'Colour' : 'Black & white';
  const sides = values.sides === 'duplex' ? 'Two-sided' : 'One-sided';
  const summary = [
    ['Name', values.customer_name], ['Phone', values.customer_phone],
    ['Document', file ? `${file.name} · ${formatBytes(file.size)}` : 'No PDF selected'],
    ['Pages', `${Number(values.page_count)} page(s)`], ['Copies', String(values.copies)],
    ['Colour', colour], ['Sides', sides], ['Paper', values.paper_size]
  ];
  document.querySelector('#customer-review-grid').innerHTML = summary.map(([label, value]) => `<div><small>${esc(label)}</small><b>${esc(value)}</b></div>`).join('');
}
async function sha256File(file) {
  if (!crypto?.subtle) return '';
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function isValidPdf(file, maximumMb) {
  if (!file) throw new Error('Choose your PDF before continuing.');
  if (file.size <= 0) throw new Error('The selected file is empty. Choose a valid PDF.');
  if (file.size > maximumMb * 1024 * 1024) throw new Error(`Your PDF is larger than this shop's ${maximumMb} MB upload limit.`);
  if (!file.name.toLowerCase().endsWith('.pdf')) throw new Error('Only PDF documents are accepted. Choose a file ending in .pdf.');
  const header = new TextDecoder().decode(await file.slice(0, 5).arrayBuffer());
  if (header !== '%PDF-') throw new Error('This file does not appear to be a valid PDF. Choose the original PDF document.');
}
async function submitOrder(event, target) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!validateStep(form, 1)) { setActiveStep(form, 1); return; }
  if (!validateStep(form, 2)) { setActiveStep(form, 2); return; }
  const file = form.elements.document?.files?.[0];
  const maximum = Number(form.dataset.maxUpload) || 20;
  try { await isValidPdf(file, maximum); }
  catch (error) { setActiveStep(form, 1); showInlineError(error.message); return; }

  const button = document.querySelector('#submit-order');
  setBusy(button, 'Creating your secure order…');
  document.querySelector('#order-error').hidden = true;
  let responseReceived = false;
  let serverRejected = false;
  let progressTimer = null;
  let uncertain = null;
  try {
    const values = Object.fromEntries(new FormData(form).entries());
    const args = {
      p_customer_name: String(values.customer_name || '').trim(),
      p_customer_phone: String(values.customer_phone || '').trim(),
      p_original_filename: file.name,
      p_page_count: Number(values.page_count),
      p_copies: Number(values.copies),
      p_color_mode: values.color_mode,
      p_sides: values.sides,
      p_paper_size: values.paper_size,
      p_printer_token: activePrinterToken
    };
    uncertain = { printerToken: activePrinterToken, routeIdentity, startedAt: new Date().toISOString(), filename: file.name, fileSize: file.size };
    saveUncertainCreation(uncertain);
    progressTimer = window.setTimeout(() => {
      const box = document.querySelector('#order-error');
      if (box) {
        box.textContent = 'The shop server is still processing your order. Keep this page open and do not submit a second time.';
        box.hidden = false;
      }
      if (button) button.textContent = 'Still creating your order…';
    }, 15000);

    // Deliberately do not impose a client-side timeout on this insert RPC. A
    // timeout cannot cancel a server transaction and could let a second tap
    // create a duplicate. A network disconnect is handled as an uncertain result.
    const result = await supabase.rpc('create_printkiosk_public_printer_job', args);
    responseReceived = true;
    window.clearTimeout(progressTimer);
    if (result.error) {
      serverRejected = true;
      clearUncertainCreation();
      throw result.error;
    }
    const created = normalizeResponse(result.data);
    if (!created?.job_id || !created?.tracking_token || !created?.storage_path) {
      throw new Error('The shop returned an incomplete order ticket. The order may exist, so do not submit again. Ask the attendant to check the order list.');
    }
    let digest = '';
    try { digest = await sha256File(file); } catch (_) { /* File identity is best-effort; upload recovery still uses name and size. */ }
    const pending = {
      printerToken: activePrinterToken, routeIdentity, job: created, file: { name: file.name, size: file.size, lastModified: file.lastModified, sha256: digest },
      values: { customer_name: args.p_customer_name, customer_phone: args.p_customer_phone,
        page_count: args.p_page_count, copies: args.p_copies, color_mode: args.p_color_mode,
        sides: args.p_sides, paper_size: args.p_paper_size },
      savedAt: new Date().toISOString()
    };
    savePending(pending);
    clearUncertainCreation();
    await uploadAndFinalize(pending, file);
  } catch (error) {
    window.clearTimeout(progressTimer);
    if (!responseReceived || !serverRejected) {
      // The request may have reached Postgres before the phone lost its network.
      // Persist a block to prevent repeat submissions until the shop checks.
      if (!uncertain) uncertain = { printerToken: activePrinterToken, routeIdentity, startedAt: new Date().toISOString(), filename: file.name, fileSize: file.size };
      saveUncertainCreation(uncertain);
      renderUncertainCreationCard(uncertain, error.message || 'The shop did not return a complete order confirmation. Ask the attendant to check before trying again.');
      return;
    }
    // A complete PostgREST error response means the insert RPC rejected the
    // request; the customer may correct the issue and try again.
    clearUncertainCreation();
    setBusy(button, '', false);
    showInlineError(error.message || 'The order could not be created. Check your connection and try again.');
  }
}

function renderUncertainCreationCard(uncertain, detail = '') {
  const when = uncertain.startedAt ? new Date(uncertain.startedAt).toLocaleString('en-KE') : 'Recently';
  setTitle('Check your order before trying again', 'PrintKiosk did not receive a final response from the shop server.');
  host.innerHTML = `<section class="customer-card customer-recovery-card customer-uncertain-card">
    <div class="customer-state-icon is-warning" aria-hidden="true">!</div>
    <span class="eyebrow">ORDER STATUS NOT CONFIRMED</span>
    <h2>Do not send this order again yet</h2>
    <p>The request may already have reached the shop even though this browser did not receive the confirmation. Sending it again could create a duplicate order.</p>
    ${detail ? `<div class="customer-alert customer-alert-warning"><b>Connection message</b><span>${esc(detail)}</span></div>` : ''}
    <div class="customer-resume-summary"><div><small>Document</small><b>${esc(uncertain.filename || 'PDF document')}</b></div><div><small>Started</small><b>${esc(when)}</b></div><div><small>File size</small><b>${formatBytes(Number(uncertain.fileSize || 0))}</b></div></div>
    <div class="customer-alert customer-alert-info"><b>What to do now</b><span>Show this screen to the shop attendant. Ask them to search for your name, phone number and document before making a new order. Only continue after the attendant confirms that no order was created.</span></div>
    <button class="customer-button customer-button-secondary" type="button" data-clear-uncertain>Continue only after shop confirms no order exists</button>
    <p class="customer-help-note">This safety check is saved in this browser so a page refresh does not accidentally create a second order.</p>
  </section>`;
}

async function finalizePending(pending) {
  const { error } = await withTimeout(
    supabase.rpc('finalize_printkiosk_public_upload', {
      p_job_id: pending.job.job_id,
      p_tracking_token: pending.job.tracking_token
    }),
    18000,
    'The shop did not confirm the upload in time. Your order ticket has been saved for a safe retry.'
  );
  if (error) throw error;
}
async function uploadAndFinalize(pending, file) {
  setTitle('Sending your PDF securely', 'Keep this page open while PrintKiosk sends your document to the shop.');
  host.innerHTML = `<section class="customer-card customer-upload-progress"><span class="customer-spinner"></span><span class="eyebrow">SECURE DOCUMENT TRANSFER</span><h2>Uploading your PDF</h2><p>${esc(file.name)} · ${formatBytes(file.size)}</p><div class="customer-progress-track"><span></span></div><small id="upload-progress-message">Preparing the document for the shop…</small></section>`;
  try {
    const { error: uploadError } = await withTimeout(
      supabase.storage.from('print-job-files').upload(pending.job.storage_path, file, {
        contentType: 'application/pdf', upsert: false, cacheControl: '3600'
      }),
      90000,
      'The upload is taking too long. Keep this page open and use the retry option so PrintKiosk does not create a duplicate order.'
    );
    if (uploadError && !/(already exists|duplicate|409|object exists)/i.test(uploadError.message || '')) throw uploadError;
    const status = document.querySelector('#upload-progress-message');
    if (status) status.textContent = 'PDF sent. Confirming your order with the shop…';
    await finalizePending(pending);
    clearPending();
    showTicket(pending.job, pending.values, file.name);
  } catch (error) {
    // A lost upload response can still mean that the file reached storage. First
    // ask the database to finalize the same job; never create a second job here.
    try {
      await finalizePending(pending);
      clearPending();
      showTicket(pending.job, pending.values, file.name);
      return;
    } catch (_) { /* Keep the original order and offer an idempotent recovery path. */ }
    savePending(pending);
    renderRecoveryCard(pending, error.message || 'The upload could not be confirmed.');
  }
}

function renderRecoveryCard(pending, detail = '') {
  setTitle('Finish sending your order', 'PrintKiosk has already reserved an order ticket. Continue that same order instead of creating another one.');
  host.innerHTML = `<section class="customer-card customer-recovery-card">
    <div class="customer-state-icon is-warning" aria-hidden="true">↻</div>
    <span class="eyebrow">ORDER ${esc(pending.job.job_reference || '')}</span>
    <h2>Your order is saved but the PDF still needs confirmation</h2>
    <p>To avoid a duplicate order, choose the same PDF again. PrintKiosk will continue using the existing ticket.</p>
    ${detail ? `<div class="customer-alert customer-alert-warning"><b>What happened</b><span>${esc(detail)}</span></div>` : ''}
    <div class="customer-resume-summary"><div><small>Document</small><b>${esc(pending.file.name)}</b></div><div><small>File size</small><b>${formatBytes(pending.file.size)}</b></div><div><small>Order reference</small><b>${esc(pending.job.job_reference || 'Saved')}</b></div></div>
    <div class="field"><label for="retry-document">Select the same PDF</label><input type="file" id="retry-document" accept="application/pdf,.pdf"><small class="hint">Choose the original file you selected when you started this order.</small></div>
    <div id="recovery-error" class="customer-inline-error" role="alert" hidden></div>
    <button class="customer-button" type="button" data-resume-upload>Resume this order <span>→</span></button>
    <button class="customer-text-button" type="button" data-discard-pending>Cancel this unfinished attempt</button>
    <p class="customer-help-note">Cancelling this screen does not delete a saved database record. Ask the shop to cancel the incomplete order if it appears in their queue.</p>
  </section>`;
}

async function resumePendingUpload(button) {
  const pending = readPending();
  if (!pending) return loadCurrentPortal();
  const file = document.querySelector('#retry-document')?.files?.[0];
  const errorBox = document.querySelector('#recovery-error');
  if (!file) {
    errorBox.textContent = 'Choose the original PDF before resuming.';
    errorBox.hidden = false;
    return;
  }
  try {
    await isValidPdf(file, Math.max(1, Math.min(50, Number(activeTarget?.max_upload_mb) || 20)));
    if (file.name !== pending.file.name || file.size !== pending.file.size) throw new Error('Choose the same PDF file you selected when this order was created.');
    if (pending.file.sha256) {
      const digest = await sha256File(file);
      if (digest && digest !== pending.file.sha256) throw new Error('The selected PDF is not the same document. Choose the original file.');
    }
    setBusy(button, 'Resuming saved order…');
    await uploadAndFinalize(pending, file);
  } catch (error) {
    const currentError = document.querySelector('#recovery-error');
    if (currentError) { currentError.textContent = error.message || 'The order could not be resumed.'; currentError.hidden = false; }
    setBusy(button, '', false);
  }
}

function showTicket(job, values = {}, filename = '') {
  const trackingUrl = trackingUrlFor(job.tracking_token);
  const estimate = job.has_price_profile ? amount(job.amount_estimate, job.currency || 'KES') : 'Shop will confirm price';
  let ticketQr = '';
  try { ticketQr = qrSvg(trackingUrl); } catch (_) { ticketQr = '<div class="customer-qr-unavailable">QR unavailable. Use the tracking link below.</div>'; }
  setTitle('Your order has been received', 'Your document is with the shop. Keep this ticket so you can follow its progress.');
  host.innerHTML = `<section class="customer-card customer-ticket-card">
    <div class="customer-ticket-success"><span class="customer-state-icon is-success" aria-hidden="true">✓</span><div><span class="eyebrow">UPLOAD CONFIRMED</span><h2>Your PDF reached the shop</h2><p>The shop can now review your document and confirm the final cost.</p></div></div>
    <div class="customer-ticket-reference"><div><small>YOUR ORDER REFERENCE</small><b>${esc(job.job_reference || 'PrintKiosk order')}</b><span class="status-chip">Received · awaiting shop review</span></div><div class="customer-ticket-qr">${ticketQr}<small>Scan to track this order</small></div></div>
    <div class="customer-ticket-details">
      <div><small>Estimated amount</small><b>${esc(estimate)}</b></div><div><small>Copies</small><b>${Number(values.copies || 1)}</b></div>
      <div><small>Document</small><b>${esc(filename || values.original_filename || 'PDF document')}</b></div><div><small>Pages</small><b>${Number(values.page_count || 1)}</b></div>
      <div><small>Print mode</small><b>${esc(values.color_mode === 'color' ? 'Colour' : 'Black & white')} · ${esc(values.sides === 'duplex' ? 'Two-sided' : 'One-sided')}</b></div>
      <div><small>Paper size</small><b>${esc(values.paper_size || 'A4')}</b></div>
    </div>
    <div class="customer-alert customer-alert-info"><b>What to expect</b><span>The shop will review your PDF, confirm the final price and update this ticket. Wait for the shop to confirm that printing is complete before collecting.</span></div><p class="customer-help-note">Need help? Etlas Enterprise · <a href="tel:+254712131275">0712 131 275</a></p>
    <a class="customer-button customer-track-button" href="${esc(trackingUrl)}">Track my order <span>→</span></a>
    <div class="customer-ticket-actions"><button class="customer-button customer-button-secondary" type="button" data-copy-tracking="${esc(trackingUrl)}">Copy tracking link</button><button class="customer-button customer-button-secondary" type="button" data-print-ticket>Print ticket</button></div>
  </section>`;
}

function renderTracking(data, refreshing = false, refreshError = '') {
  const status = String(data.status || 'uploaded').toLowerCase();
  const ordered = ['uploaded', 'validated', 'awaiting_payment', 'paid', 'queued', 'printing', 'submitted', 'completed'];
  const currentIndex = ordered.indexOf(status);
  const progressItems = [
    ['uploaded', 'Received', 'The shop has your document.'],
    ['validated', 'Document checked', 'The shop has reviewed your PDF.'],
    ['awaiting_payment', 'Payment', 'The shop confirms the amount and payment.'],
    ['queued', 'Print queue', 'Your job is waiting for the printer.'],
    ['printing', 'Printing', 'The shop is printing your document.'],
    ['completed', 'Ready', 'The shop has confirmed the finished pages.']
  ];
  const steps = progressItems.map(([key, label, help], index) => {
    const reached = currentIndex >= 0 && (key === 'uploaded' ? currentIndex >= 0 : key === 'validated' ? currentIndex >= 1 : key === 'awaiting_payment' ? currentIndex >= 2 : key === 'queued' ? currentIndex >= 4 : key === 'printing' ? currentIndex >= 5 : currentIndex >= 7);
    const current = status === key || (key === 'queued' && status === 'paid') || (key === 'printing' && status === 'submitted');
    return `<li class="${reached ? 'is-reached' : ''} ${current ? 'is-current' : ''}"><span>${reached ? '✓' : index + 1}</span><div><b>${label}</b><small>${help}</small></div></li>`;
  }).join('');
  const exceptional = ['failed', 'cancelled', 'expired'].includes(status)
    ? `<div class="customer-alert customer-alert-warning"><b>${esc(statusLabels[status] || status)}</b><span>Please contact the shop using the details on your receipt or ask the attendant at the counter.</span></div>` : '';
  host.innerHTML = `<section class="customer-card customer-tracking-card">
    <div class="customer-tracking-header"><div><span class="eyebrow">PRIVATE ORDER TRACKING</span><h2>${esc(data.job_reference || 'Your print order')}</h2><p>${esc(data.business_name || 'PrintKiosk')} · ${esc(data.branch_name || 'Shop')}</p></div><button class="customer-refresh-button" type="button" data-track-refresh>${refreshing ? 'Refreshing…' : '↻ Refresh'}</button></div>
    <div class="customer-current-status"><span class="status-chip status-${esc(status)}">${esc(statusLabels[status] || status.replaceAll('_', ' '))}</span><small>Last checked ${new Date().toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })}</small></div>
    ${refreshError ? `<div class="customer-alert customer-alert-warning"><b>Could not refresh just now</b><span>${esc(refreshError)}</span></div>` : ''}
    ${exceptional}
    <ol class="customer-progress-list">${steps}</ol>
    <div class="customer-ticket-details">
      <div><small>Printer</small><b>${esc(data.printer_name || data.station_name || 'Shop printer')}</b></div>
      <div><small>Document</small><b>${esc(data.filename || 'PDF document')}</b></div>
      <div><small>Pages / copies</small><b>${Number(data.page_count || 0)} pages · ${Number(data.copies || 1)} copies</b></div>
      <div><small>Print options</small><b>${esc(data.color_mode || 'black_white')} · ${esc(data.sides || 'simplex')}</b></div>
      <div><small>Amount</small><b>${data.has_price_profile ? amount(data.amount, data.currency || 'KES') : 'Awaiting shop quotation'}</b></div>
      <div><small>Submitted</small><b>${data.created_at ? new Date(data.created_at).toLocaleString('en-KE') : 'Recently'}</b></div>
    </div>
    <div class="customer-alert customer-alert-info"><b>Before collecting</b><span>Wait until the shop confirms that the physical pages have printed correctly and your order is ready.</span></div>
    <div class="customer-ticket-actions"><button class="customer-button customer-button-secondary" type="button" data-copy-tracking="${esc(location.href)}">Copy tracking link</button><a class="customer-button customer-button-secondary" href="./">New order</a></div>
  </section>`;
}
async function refreshTracking(quiet = false) {
  if (trackingBusy) return;
  trackingBusy = true;
  if (!quiet && lastTrackingData) renderTracking(lastTrackingData, true);
  try {
    const { data, error } = await withTimeout(
      supabase.rpc('get_public_printkiosk_job', { p_tracking_token: jobToken }),
      15000,
      'The tracking service did not respond. Try refreshing again.'
    );
    if (error) throw error;
    const record = normalizeResponse(data);
    if (!record) throw new Error('This ticket could not be found or has expired.');
    lastTrackingData = record;
    renderTracking(record, false);
  } catch (error) {
    if (lastTrackingData) renderTracking(lastTrackingData, false, error.message || 'Network error.');
    else showError(error.message || 'Could not retrieve this order ticket.');
  } finally {
    trackingBusy = false;
    window.clearTimeout(trackingTimer);
    trackingTimer = window.setTimeout(() => {
      if (!document.hidden && jobToken) refreshTracking(true);
    }, 25000);
  }
}
async function showTracking() {
  setTitle('Track your print order', 'Use this private ticket to follow what is happening at the shop.');
  host.innerHTML = '<div class="loading-card customer-loading"><span class="customer-spinner"></span><div><b>Loading your order</b><small>Checking the latest update from the shop…</small></div></div>';
  await refreshTracking(false);
}

async function loadCurrentPortal() { if (stationToken) return loadStationPortal(); if (activePrinterToken) return loadPrinterPortal(); return start(); }

async function handlePortalClick(event) {
  const stationChoice = event.target.closest('[data-select-shop-printer]');
  if (stationChoice) { const choice = stationPrinterTargets[Number(stationChoice.dataset.selectShopPrinter)]; if (choice) selectStationPrinter(choice); return; }
  const retry = event.target.closest('[data-retry-page]');
  if (retry) { await start(); return; }
  const clearUncertain = event.target.closest('[data-clear-uncertain]');
  if (clearUncertain) {
    if (!window.confirm('Have you shown the order details to the shop attendant, and have they confirmed that no order was created? Continuing without that check could create a duplicate charge or print job.')) return;
    clearUncertainCreation();
    await loadCurrentPortal();
    return;
  }
  const resume = event.target.closest('[data-resume-upload]');
  if (resume) { await resumePendingUpload(resume); return; }
  const discard = event.target.closest('[data-discard-pending]');
  if (discard) {
    if (!window.confirm('Remove this saved recovery information from this browser? The shop may still see the incomplete order and may need to cancel it.')) return;
    clearPending();
    await loadCurrentPortal();
    return;
  }
  const refresh = event.target.closest('[data-track-refresh]');
  if (refresh) { await refreshTracking(false); return; }
  const copy = event.target.closest('[data-copy-tracking]');
  if (copy) {
    const url = copy.dataset.copyTracking;
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = 'Copied';
    } catch (_) {
      const input = document.createElement('textarea');
      input.value = url; input.setAttribute('readonly', ''); input.style.position = 'fixed'; input.style.opacity = '0';
      document.body.append(input); input.select();
      const copied = document.execCommand('copy'); input.remove();
      copy.textContent = copied ? 'Copied' : 'Copy unavailable';
    }
    return;
  }
  if (event.target.closest('[data-print-ticket]')) { window.print(); return; }
}
function handlePortalChange(event) {
  if (event.target.id === 'retry-document') {
    const file = event.target.files?.[0];
    const help = event.target.parentElement?.querySelector('.hint');
    if (file && help) help.textContent = `${file.name} · ${formatBytes(file.size)} selected.`;
  }
}

window.addEventListener('beforeunload', () => window.clearTimeout(trackingTimer));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) window.clearTimeout(trackingTimer);
  else if (jobToken && lastTrackingData) refreshTracking(true);
});
start();
