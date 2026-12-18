import { initializeSupabase, supabase } from './supabase.js?v=pk-20261218-r10.3-full-printer-check';
const $ = (selector) => document.querySelector(selector);
const status = $('#approve-status');
const params = new URLSearchParams(location.search);
const sessionId = params.get('session');
const fragmentParams = new URLSearchParams(location.hash.replace(/^#/, ''));
const challenge = fragmentParams.get('code') || params.get('code');
const preferredBusinessId = params.get('business');
const preferredShopId = params.get('shop');
let currentUser = null;
let options = [];
function setStatus(message, type = '') { status.className = `pair-status${type ? ` is-${type}` : ''}`; status.querySelector('span:last-child').textContent = message; }
async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function esc(value = '') { return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
async function verifyRequest() {
  if (!window.isSecureContext || !window.crypto?.subtle) throw new Error('Secure approval requires the public HTTPS PrintKiosk website. Reopen the QR link using the deployed HTTPS address.');
  if (!sessionId || !challenge) throw new Error('The pairing link is incomplete. Scan the QR code on the laptop again.');
  const challengeHash = await sha256(challenge);
  const { data, error } = await supabase.rpc('get_printkiosk_laptop_pairing_status', { p_session_id: sessionId, p_challenge_hash: challengeHash });
  if (error) throw error;
  if (data.status !== 'pending') throw new Error(data.status === 'approved' ? 'This laptop has already been approved.' : 'This pairing QR has expired. Start again from the laptop.');
  $('#host-name').textContent = data.host_name || 'Shop laptop';
  $('#host-platform').textContent = `${data.platform || 'Computer'} · Temporary request · Expires in five minutes`;
  return challengeHash;
}
async function loadBusinesses() {
  const { data: memberships, error: memberError } = await supabase.from('organization_members').select('organization_id,role').eq('user_id', currentUser.id);
  if (memberError) throw memberError;
  const allowed = (memberships || []).filter(m => ['owner','regional_manager','branch_manager'].includes(m.role));
  if (!allowed.length) throw new Error('Your account is not an owner or authorised manager of any PrintKiosk business.');
  const ids = [...new Set(allowed.map(row => row.organization_id))];
  const { data: orgs, error: orgError } = await supabase.from('organizations').select('id,name').in('id', ids).eq('status','active');
  if (orgError) throw orgError;
  const roleMap = new Map(allowed.map(row => [row.organization_id, row.role]));
  options = (orgs || []).map(org => ({...org, role:roleMap.get(org.id)}));
  $('#business-select').innerHTML = options.map(org => `<option value="${esc(org.id)}">${esc(org.name)} · ${esc(org.role)}</option>`).join('');
  if (options.some(org => org.id === preferredBusinessId)) $('#business-select').value = preferredBusinessId;
  await loadShops();
  $('#approval-form').classList.remove('is-hidden');
  $('#phone-signin-form').classList.add('is-hidden');
  setStatus('Check the computer name, choose the correct shop and approve.', 'active');
}
async function loadShops() {
  const orgId = $('#business-select').value;
  const { data, error } = await supabase.from('locations').select('id,name,town,county').eq('organization_id',orgId).eq('status','active').order('created_at',{ascending:true});
  if (error) throw error;
  $('#shop-select').innerHTML = (data || []).map(shop => `<option value="${esc(shop.id)}">${esc(shop.name)}${shop.town ? ` · ${esc(shop.town)}` : ''}</option>`).join('');
  if (data?.some(shop => shop.id === preferredShopId)) $('#shop-select').value = preferredShopId;
  if (!data?.length) $('#shop-select').innerHTML = '<option value="">Add a shop in the business dashboard first</option>';
}
async function signedIn() {
  // getUser() can throw AuthSessionMissingError when a QR is opened on a
  // phone/browser with no existing login. That is a normal first-use state,
  // not a pairing failure. Read the persisted session first so we can show
  // the in-page sign-in form and keep this exact QR request alive.
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  currentUser = data?.session?.user || null;
  if (!currentUser) {
    $('#phone-signin-form').classList.remove('is-hidden');
    $('#approval-form').classList.add('is-hidden');
    setStatus('Sign in on this phone to authorise the laptop. This request will remain open.', 'active');
    return;
  }
  $('#phone-signin-form').classList.add('is-hidden');
  await loadBusinesses();
}
$('#business-select').addEventListener('change', () => loadShops().catch(error => setStatus(error.message, 'error')));
$('#phone-signin-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button'); button.disabled = true;
  try {
    const { error } = await supabase.auth.signInWithPassword({ email: $('#phone-email').value.trim(), password: $('#phone-password').value });
    if (error) throw error;
    await signedIn();
  } catch (error) { setStatus(error.message || 'Sign-in failed.', 'error'); }
  finally { button.disabled = false; }
});
$('#approval-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('#approve-button'); button.disabled = true; button.textContent = 'Approving laptop…';
  try {
    const challengeHash = await sha256(challenge);
    const { data, error } = await supabase.rpc('approve_printkiosk_laptop_pairing', {
      p_session_id: sessionId, p_challenge_hash: challengeHash,
      p_organization_id: $('#business-select').value, p_location_id: $('#shop-select').value
    });
    if (error) throw error;
    $('#approval-form').classList.add('is-hidden');
    $('#approved-result').classList.remove('is-hidden');
    $('#host-name').textContent = data.shop_name || 'Shop laptop';
    $('#host-platform').textContent = `${data.business_name || 'Business'} · Laptop authorised`;
    setStatus('Laptop approved successfully. Return to the laptop.', 'success');
  } catch (error) { setStatus(error.message || 'Could not approve this laptop.', 'error'); }
  finally { button.disabled = false; button.innerHTML = 'Approve and connect laptop <span>→</span>'; }
});
(async function init() {
  try {
    await initializeSupabase();
    await verifyRequest();
    await signedIn();
  } catch (error) { setStatus(error.message || 'Could not load the pairing request.', 'error'); }
})();
