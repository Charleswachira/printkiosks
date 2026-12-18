import { APP_CONFIG } from './config.js?v=pk-20261218-r10.3-full-printer-check';

const supabaseUrl = String(APP_CONFIG.supabaseUrl || '').trim().replace(/\/+$/, '');
const supabaseKey = String(APP_CONFIG.supabaseKey || APP_CONFIG.supabasePublishableKey || APP_CONFIG.supabaseAnonKey || '').trim();

export let supabase = null;
export let isSupabaseConfigured = false;
export let supabaseStartupError = '';
export const supabaseProjectUrl = supabaseUrl;
let initializationPromise = null;

/** Initialize Supabase only after the local interface has attached its handlers.
 * A blocked CDN must never prevent theme/password/form controls from working.
 */
export function initializeSupabase() {
  if (initializationPromise) return initializationPromise;
  initializationPromise = (async () => {
    if (!supabaseUrl) throw new Error('The Supabase project URL is missing from js/config.js.');
    if (!supabaseKey) throw new Error('The Supabase public API key is missing from js/config.js.');
    const parsedUrl = new URL(supabaseUrl);
    if (parsedUrl.protocol !== 'https:') throw new Error('The Supabase project URL must use HTTPS.');

    const sdkUrls = [
      'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm',
      'https://esm.sh/@supabase/supabase-js@2.120.0?bundle'
    ];
    const errors = [];
    let createClient = null;
    for (const sdkUrl of sdkUrls) {
      try {
        const sdk = await import(sdkUrl);
        if (typeof sdk.createClient !== 'function') throw new Error('The SDK did not expose createClient.');
        createClient = sdk.createClient;
        break;
      } catch (error) { errors.push(error?.message || String(error)); }
    }
    if (!createClient) throw new Error('The Supabase client library could not load. Check internet/CDN access and refresh. ' + errors.join(' | '));
    supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' },
      global: { headers: { 'X-Client-Info': `PrintKiosk/${APP_CONFIG.appVersion || 'pk-20261218-r10.3-full-printer-check'}` } }
    });
    isSupabaseConfigured = true;
    return supabase;
  })().catch(error => {
    supabaseStartupError = error?.message || String(error);
    isSupabaseConfigured = false;
    supabase = null;
    initializationPromise = null; // Allow a later retry after network recovery.
    throw error;
  });
  return initializationPromise;
}
