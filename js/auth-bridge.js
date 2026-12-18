/*
 * PrintKiosk authentication safety bridge.
 * This classic script owns the auth forms in capture phase so a missing/late
 * ES-module bundle can never cause a browser-native form POST/reload.
 * It uses the same Supabase singleton as the main application.
 */
(() => {
  'use strict';
  const formIds = new Set(['sign-in-form', 'sign-up-form', 'reset-form', 'recovery-form']);
  const $ = (id) => document.getElementById(id);
  const feedbackIds = {
    'sign-in-form': 'signin-feedback',
    'sign-up-form': 'signup-feedback',
    'reset-form': 'reset-feedback',
    'recovery-form': 'recovery-feedback'
  };
  let clientPromise;
  let active = false;

  function feedback(form, message, kind = '') {
    const node = $(feedbackIds[form.id]);
    if (!node) return;
    node.textContent = message || '';
    node.classList.toggle('is-error', kind === 'error');
    node.classList.toggle('is-success', kind === 'success');
  }
  function busy(form, value, label) {
    const button = form.querySelector('button[type="submit"]');
    if (!button) return;
    const span = button.querySelector('span');
    if (value) {
      if (!button.dataset.bridgeLabel) button.dataset.bridgeLabel = span?.textContent || button.textContent.trim();
      button.disabled = true;
      if (span) span.textContent = label;
      else button.textContent = label;
      button.setAttribute('aria-busy', 'true');
    } else {
      button.disabled = false;
      if (span && button.dataset.bridgeLabel) span.textContent = button.dataset.bridgeLabel;
      button.removeAttribute('aria-busy');
    }
  }
  function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
  function friendly(error) {
    const raw = String(error?.message || 'Something went wrong. Please try again.');
    if (/invalid login credentials/i.test(raw)) return 'The email or password is incorrect. Check both and try again.';
    if (/email not confirmed/i.test(raw)) return 'This email address has not been confirmed. Check your inbox for the confirmation link.';
    if (/user already registered/i.test(raw)) return 'An account already exists for this email. Sign in instead.';
    if (/password should be at least|password is too short/i.test(raw)) return 'Choose a password with at least 8 characters.';
    if (/email address not authorized|email_address_not_authorized/i.test(raw)) return 'Supabase has email confirmation enabled but its default email service only sends to project team addresses. Configure custom SMTP or temporarily disable email confirmation for controlled testing.';
    if (/over_email_send_rate_limit|email rate limit exceeded/i.test(raw)) return 'Supabase reached its email sending limit. Wait for the limit to reset or configure custom SMTP.';
    if (/signups? not allowed|signups? disabled|signup_disabled/i.test(raw)) return 'New registrations are disabled in Supabase Auth. Enable Allow new users to sign up in Authentication settings.';
    if (/provider is not enabled|unsupported provider|google.*disabled/i.test(raw)) return 'Google sign-in is not enabled in Supabase yet. Enable Authentication → Sign In / Providers → Google and add the Google Web Client ID and Client Secret.';
    if (/redirect_uri_mismatch|redirect uri mismatch/i.test(raw)) return 'Google rejected the Supabase callback URL. In Google Cloud, add the exact Supabase callback shown under Google sign-in setup below as an Authorized redirect URI.';
    if (/origin_mismatch|origin mismatch/i.test(raw)) return 'Google rejected this website origin. Add the current website origin shown below to the OAuth client’s Authorized JavaScript origins.';
    if (/invalid_client|unauthorized_client|client authentication failed/i.test(raw)) return 'Google OAuth credentials are missing or incorrect. Check that the Web Client ID and Client Secret in Supabase exactly match the Google Cloud OAuth client.';
    if (/access_denied/i.test(raw)) return 'Google sign-in was cancelled or access was denied. Try again and complete the Google consent screen.';
    if (/redirect.*(not allowed|allowlist|whitelist)|invalid redirect/i.test(raw)) return 'Supabase rejected the return address. Add the exact GitHub Pages return URL, including /printkiosk/index.html, to Authentication → URL Configuration → Redirect URLs.';
    if (/rate limit|too many requests/i.test(raw)) return 'Too many attempts. Wait a little before trying again.';
    if (/invalid api key/i.test(raw)) return 'Supabase rejected the public API key. Check that the project URL and public key belong together.';
    if (/failed to fetch|networkerror|load failed|fetch failed/i.test(raw)) return 'Could not reach Supabase. Check your internet connection and try again.';
    return raw;
  }
  async function authModules() {
    if (!clientPromise) {
      clientPromise = (async () => {
        const sdk = await import('./supabase.js?v=pk-20261218-r10.3-full-printer-check');
        await sdk.initializeSupabase();
        const auth = await import('./auth/auth-service.js?v=pk-20261218-r10.3-full-printer-check');
        return auth;
      })().catch(error => { clientPromise = null; throw error; });
    }
    return clientPromise;
  }
  function finishSignIn(message) {
    const node = $('signin-feedback');
    if (node) {
      node.textContent = message;
      node.classList.remove('is-error');
      node.classList.add('is-success');
    }
    // Let the already-loaded dashboard consume the persisted Supabase session.
    // A reload here used to leave users stranded on the login page in some previews.
    window.__PRINTKIOSK_AUTH_PENDING__ = true;
    window.dispatchEvent(new Event('printkiosk:auth-success'));
  }
  async function handle(form) {
    if (active) return;
    active = true;
    const submitLabels = {
      'sign-in-form': 'Signing in…',
      'sign-up-form': 'Creating account…',
      'reset-form': 'Sending…',
      'recovery-form': 'Updating…'
    };
    const email = form.querySelector('input[type="email"]')?.value.trim() || '';
    const passwordInputIds = { 'sign-in-form': 'signin-password', 'sign-up-form': 'signup-password', 'recovery-form': 'recovery-password' };
    const password = $(passwordInputIds[form.id])?.value || '';
    feedback(form, '');
    try {
      if (form.id !== 'recovery-form' && !validEmail(email)) throw new Error('Enter a valid email address.');
      if (form.id === 'sign-in-form' && !password) throw new Error('Enter your password.');
      if (form.id === 'sign-up-form' && password.length < 8) throw new Error('Choose a password with at least 8 characters.');
      if (form.id === 'recovery-form') {
        const confirm = $('recovery-confirm')?.value || '';
        if (password.length < 8) throw new Error('Choose a password with at least 8 characters.');
        if (password !== confirm) throw new Error('The two passwords do not match.');
      }
      busy(form, true, submitLabels[form.id]);
      feedback(form, form.id === 'sign-in-form' ? 'Connecting securely to PrintKiosk…' : 'Processing your request…');
      const auth = await authModules();
      if (form.id === 'sign-in-form') {
        const result = await auth.signInWithPassword(email, password);
        if (!result?.user || !result?.session) throw new Error('Supabase did not return a valid signed-in session. Please try again.');
        finishSignIn('Sign-in successful. Opening PrintKiosk…');
        return;
      }
      if (form.id === 'sign-up-form') {
        const result = await auth.createAccount({ email, password, fullName: $('signup-name')?.value.trim() || '' });
        if (result?.session && result?.user) finishSignIn('Account created. Opening PrintKiosk…');
        else feedback(form, 'Your account request was accepted. Check your email for a confirmation link, then sign in.', 'success');
        return;
      }
      if (form.id === 'reset-form') {
        await auth.requestPasswordReset(email);
        feedback(form, 'If this email belongs to an account, a password reset link will arrive shortly. Check your inbox and spam folder.', 'success');
        return;
      }
      if (form.id === 'recovery-form') {
        await auth.updatePassword(password);
        feedback(form, 'Password updated. Returning to sign in…', 'success');
        window.setTimeout(() => window.location.replace(window.location.pathname), 700);
      }
    } catch (error) {
      feedback(form, friendly(error), 'error');
    } finally {
      if (!form.isConnected || form.id === 'sign-in-form' && document.visibilityState === 'hidden') return;
      busy(form, false);
      active = false;
    }
  }

  let googleBusy = false;
  document.addEventListener('click', async event => {
    const button = event.target.closest('#google-sign-in');
    if (!button || googleBusy) return;
    event.preventDefault();
    googleBusy = true;
    const feedbackNode = $('google-feedback');
    if (feedbackNode) { feedbackNode.textContent = 'Connecting to Google securely…'; feedbackNode.classList.remove('is-error'); }
    button.disabled = true;
    try {
      const auth = await authModules();
      await auth.signInWithGoogle();
      if (feedbackNode) feedbackNode.textContent = 'Opening Google sign-in…';
      // Supabase signInWithOAuth performs the browser redirect itself. Do not
      // navigate a second time here; doing so can race the SDK redirect.
    } catch (error) {
      if (feedbackNode) { feedbackNode.textContent = friendly(error); feedbackNode.classList.add('is-error'); }
      button.disabled = false;
      googleBusy = false;
    }
  }, true);

  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !formIds.has(form.id)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    handle(form);
  }, true);
  window.__PRINTKIOSK_AUTH_BRIDGE_LOADED__ = true;
  const originNode = $('google-app-origin');
  const returnNode = $('google-app-return');
  if (originNode) originNode.textContent = window.location.origin;
  if (returnNode) returnNode.textContent = new URL('./index.html', window.location.href).toString();

  window.addEventListener('error', event => {
    if (window.__PRINTKIOSK_APP_BOOTED__) return;
    const warning = $('config-warning');
    if (warning) {
      const sourcePath = event.filename ? event.filename.split('/').slice(-2).join('/') : '';
      const sourceLine = Number(event.lineno || 0);
      const locationHint = sourcePath ? ` (${sourcePath}${sourceLine ? `:${sourceLine}` : ''})` : '';
      warning.textContent = `Application startup error: ${event.message || 'A required script could not load.'}${locationHint}`;
      warning.classList.remove('is-hidden');
    }
  });
  window.addEventListener('unhandledrejection', event => {
    if (window.__PRINTKIOSK_APP_BOOTED__) return;
    const warning = $('config-warning');
    if (warning) {
      const reason = event.reason?.message || String(event.reason || 'A required startup task failed.');
      warning.textContent = `Application startup error: ${reason}`;
      warning.classList.remove('is-hidden');
    }
  });

  window.setTimeout(() => {
    if (window.__PRINTKIOSK_APP_BOOTED__) return;
    const warning = $('config-warning');
    if (warning && !warning.textContent.includes('startup error')) {
      warning.textContent = 'The dashboard application did not finish loading. Authentication controls are protected, but please reload this project preview and check that all files in the ZIP were extracted.';
      warning.classList.remove('is-hidden');
    }
  }, 7000);
})();
