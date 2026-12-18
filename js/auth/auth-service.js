import { APP_CONFIG } from '../config.js?v=pk-20261218-r10.3-full-printer-check';
import { supabase, isSupabaseConfigured, supabaseStartupError } from '../supabase.js?v=pk-20261218-r10.3-full-printer-check';

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error(supabaseStartupError || 'Supabase could not be initialized. Refresh the app and check the connection.');
  }
}

function appRedirectUrl(query = '') {
  const base = new URL(APP_CONFIG.authRedirectPath || './index.html', window.location.href);
  if (query) base.search = query;
  return base.toString();
}

export async function signInWithPassword(email, password) {
  requireClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
  return data;
}

export async function createAccount({ email, password, fullName }) {
  requireClient();
  const redirectTo = appRedirectUrl();
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: {
      emailRedirectTo: redirectTo,
      data: fullName ? { full_name: fullName.trim() } : {}
    }
  });
  if (error) throw error;
  // With email confirmation enabled, Supabase can intentionally return an
  // obfuscated user with an empty identities array for an existing account.
  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error('An account may already exist for this email. Try signing in or use Forgot password.');
  }
  return data;
}

export async function signInWithGoogle() {
  requireClient();
  const redirectTo = new URL(APP_CONFIG.authRedirectPath || './index.html', window.location.href).toString();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: { prompt: 'select_account' }
    }
  });
  if (error) throw error;
  return data;
}

export async function requestPasswordReset(email) {
  requireClient();
  const redirectTo = appRedirectUrl('mode=recovery');
  const { data, error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
  if (error) throw error;
  return data;
}

export async function updatePassword(password) {
  requireClient();
  const { data, error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  requireClient();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function getVerifiedUser() {
  requireClient();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!sessionData.session) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  return data.user ?? null;
}

export function subscribeToAuthChanges(callback) {
  requireClient();
  return supabase.auth.onAuthStateChange((event, session) => {
    callback({ event, session });
  });
}
