import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export type MpesaAttempt = {
  id: string;
  organization_id: string;
  job_id: string;
  initiated_by: string;
  amount: number;
  phone_number: string;
  checkout_request_id: string | null;
  merchant_request_id: string | null;
  receipt_number: string | null;
  status: string;
  result_description: string | null;
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}

export function options(req: Request): Response | null {
  return req.method === 'OPTIONS'
    ? new Response('ok', { headers: corsHeaders })
    : null;
}

export function requirePost(req: Request): Response | null {
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  return null;
}

function namedKey(envName: string, fallbackName: string): string {
  const bundle = Deno.env.get(envName);
  if (bundle) {
    try {
      const parsed = JSON.parse(bundle) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // Fall through to the single-value / legacy environment variables.
    }
  }
  return Deno.env.get(fallbackName) || '';
}

export function adminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const secret = namedKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_SECRET_KEY') || '';
  if (!url || !secret) throw new Error('Supabase Edge Function secret key is not available.');
  return createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function authenticatedUser(req: Request): Promise<{ user: { id: string; email?: string }; client: SupabaseClient }> {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const publishable = namedKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '';
  const authorization = req.headers.get('Authorization') || '';
  if (!url || !publishable || !authorization.startsWith('Bearer ')) {
    throw new Error('Sign in to PrintKiosk before requesting an M-Pesa payment.');
  }
  const client = createClient(url, publishable, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new Error('Your PrintKiosk session could not be verified. Sign in again.');
  return { user: data.user, client };
}

export async function requireManager(client: SupabaseClient, organizationId: string, userId: string): Promise<void> {
  const { data, error } = await client.from('organization_members')
    .select('role').eq('organization_id', organizationId).eq('user_id', userId)
    .in('role', ['owner', 'regional_manager', 'branch_manager']).maybeSingle();
  if (error) throw new Error(`Could not verify your business permissions: ${error.message}`);
  if (!data) throw new Error('Only an authorised business owner or manager can manage M-Pesa requests.');
}

export function normaliseKenyanPhone(value: unknown): string {
  let phone = String(value ?? '').replace(/[\s()-]/g, '');
  if (phone.startsWith('+')) phone = phone.slice(1);
  if (/^0[17]\d{8}$/.test(phone)) phone = `254${phone.slice(1)}`;
  else if (/^[17]\d{8}$/.test(phone)) phone = `254${phone}`;
  if (!/^254[17]\d{8}$/.test(phone)) {
    throw new Error('Enter a valid Kenyan mobile number, such as 0712 345 678 or 0112 345 678.');
  }
  return phone;
}

export function timestampNairobi(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (key: string) => parts.find(part => part.type === key)?.value || '';
  return `${get('year')}${get('month')}${get('day')}${get('hour')}${get('minute')}${get('second')}`;
}

export function mpesaConfiguration() {
  const consumerKey = Deno.env.get('MPESA_CONSUMER_KEY') || '';
  const consumerSecret = Deno.env.get('MPESA_CONSUMER_SECRET') || '';
  const shortcode = Deno.env.get('MPESA_SHORTCODE') || '';
  const passkey = Deno.env.get('MPESA_PASSKEY') || '';
  const environment = (Deno.env.get('MPESA_ENV') || 'sandbox').toLowerCase();
  const transactionType = Deno.env.get('MPESA_TRANSACTION_TYPE') || 'CustomerPayBillOnline';
  const callbackToken = Deno.env.get('MPESA_CALLBACK_TOKEN') || '';
  if (!consumerKey || !consumerSecret || !shortcode || !passkey || !callbackToken) {
    throw new Error('Daraja is not configured. Add the required MPESA_* values in Supabase Edge Function Secrets.');
  }
  if (!/^\d{5,7}$/.test(shortcode)) throw new Error('MPESA_SHORTCODE must be your approved Paybill or Till number.');
  if (environment !== 'sandbox' && environment !== 'production') throw new Error('MPESA_ENV must be sandbox or production.');
  if (transactionType !== 'CustomerPayBillOnline' && transactionType !== 'CustomerBuyGoodsOnline') {
    throw new Error('MPESA_TRANSACTION_TYPE must match your Safaricom Paybill or Till product.');
  }
  if (callbackToken.length < 32) throw new Error('MPESA_CALLBACK_TOKEN must contain at least 32 characters.');
  return {
    consumerKey, consumerSecret, shortcode, passkey, environment, transactionType, callbackToken,
    baseUrl: environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke',
  };
}

async function darajaAccessToken(config: ReturnType<typeof mpesaConfiguration>): Promise<string> {
  const credentials = btoa(`${config.consumerKey}:${config.consumerSecret}`);
  const response = await fetch(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    method: 'GET', headers: { Authorization: `Basic ${credentials}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    throw new Error(`Daraja authentication failed (${response.status}). Check the Consumer Key, Consumer Secret and selected environment.`);
  }
  return String(payload.access_token);
}

export async function darajaRequest(path: string, body: Record<string, unknown>) {
  const config = mpesaConfiguration();
  const token = await darajaAccessToken(config);
  const response = await fetch(`${config.baseUrl}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload.errorMessage || payload.error || `HTTP ${response.status}`;
    throw new Error(`Daraja request failed: ${String(detail).slice(0, 220)}`);
  }
  return payload as Record<string, unknown>;
}

export function makeStkPassword(shortcode: string, passkey: string, timestamp: string): string {
  return btoa(`${shortcode}${passkey}${timestamp}`);
}

export async function queryStk(checkoutRequestId: string) {
  const config = mpesaConfiguration();
  const timestamp = timestampNairobi();
  return await darajaRequest('/mpesa/stkpushquery/v1/query', {
    BusinessShortCode: config.shortcode,
    Password: makeStkPassword(config.shortcode, config.passkey, timestamp),
    Timestamp: timestamp,
    CheckoutRequestID: checkoutRequestId,
  });
}

export async function markAttemptPaid(admin: SupabaseClient, attempt: MpesaAttempt, receipt: string | null, description: string) {
  const now = new Date().toISOString();
  if (attempt.status === 'paid') {
    if (receipt && !attempt.receipt_number) {
      const { error: receiptError } = await admin.from('mpesa_payment_attempts').update({ receipt_number: receipt, updated_at: now }).eq('id', attempt.id).eq('status', 'paid').is('receipt_number', null);
      if (receiptError) throw new Error(`Payment is verified but the Safaricom receipt could not be saved: ${receiptError.message}`);
    }
    return;
  }
  const { data: job, error: jobReadError } = await admin.from('print_jobs')
    .select('id,status').eq('id', attempt.job_id).maybeSingle();
  if (jobReadError) throw new Error(`Payment was verified but the print order status could not be read: ${jobReadError.message}`);
  let finalDescription = description;
  if (!job || !['awaiting_payment', 'uploaded', 'validated'].includes(job.status)) {
    finalDescription = `${description} Payment verified; order requires staff review because its status is ${job?.status || 'unknown'}.`;
  } else {
    const { error: jobUpdateError } = await admin.from('print_jobs')
      .update({ status: 'paid', amount: attempt.amount })
      .eq('id', attempt.job_id).in('status', ['awaiting_payment', 'uploaded', 'validated']);
    if (jobUpdateError) throw new Error(`Payment verified, but the order could not be moved to paid: ${jobUpdateError.message}`);
  }
  const { error } = await admin.from('mpesa_payment_attempts').update({
    status: 'paid', receipt_number: receipt, result_code: '0', result_description: finalDescription,
    updated_at: now, completed_at: now,
  }).eq('id', attempt.id);
  if (error) throw new Error(`Could not store the verified M-Pesa result: ${error.message}`);
}

export async function verifyAttemptOwnership(admin: SupabaseClient, attempt: MpesaAttempt, organizationId: string) {
  if (attempt.organization_id !== organizationId) throw new Error('This payment attempt belongs to another business.');
  const { data: job, error: jobError } = await admin.from('print_jobs')
    .select('id,station_id').eq('id', attempt.job_id).single();
  if (jobError || !job?.station_id) throw new Error('The print job could not be verified for this business.');
  const { data: station, error: stationError } = await admin.from('stations')
    .select('location_id').eq('id', job.station_id).single();
  if (stationError || !station?.location_id) throw new Error('The printer station could not be verified.');
  const { data: location, error: locationError } = await admin.from('locations')
    .select('organization_id').eq('id', station.location_id).single();
  if (locationError || location?.organization_id !== organizationId) {
    throw new Error('This print job is not linked to the selected business.');
  }
}

export async function verifyDarajaPaid(checkoutRequestId: string): Promise<Record<string, unknown>> {
  const result = await queryStk(checkoutRequestId);
  if (String(result.ResultCode ?? '') !== '0') {
    throw new Error(String(result.ResultDesc || result.ResponseDescription || 'Daraja has not confirmed successful payment yet.'));
  }
  return result;
}
