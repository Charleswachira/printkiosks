import {
  adminClient, json, markAttemptPaid, mpesaConfiguration,
  normaliseKenyanPhone, options, queryStk, type MpesaAttempt,
} from '../_shared/mpesa.ts';

function itemValue(items: unknown, name: string): unknown {
  if (!Array.isArray(items)) return null;
  const match = items.find((item) => item && typeof item === 'object' && (item as Record<string, unknown>).Name === name);
  return match && typeof match === 'object' ? (match as Record<string, unknown>).Value : null;
}

Deno.serve(async (req: Request) => {
  const preflight = options(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  try {
    const config = mpesaConfiguration();
    const url = new URL(req.url);
    const supplied = url.searchParams.get('token') || '';
    if (supplied.length !== config.callbackToken.length || supplied !== config.callbackToken) {
      return json({ error: 'Invalid callback token.' }, 401);
    }

    const body = await req.json();
    const callback = (body?.Body?.stkCallback || body?.stkCallback) as Record<string, unknown> | undefined;
    const checkoutId = String(callback?.CheckoutRequestID || '');
    const resultCode = String(callback?.ResultCode ?? '');
    const resultDescription = String(callback?.ResultDesc || 'Safaricom payment callback received.').slice(0, 500);
    if (!checkoutId) return json({ error: 'Missing checkout request identifier.' }, 400);

    const admin = adminClient();
    const { data: attempt, error } = await admin.from('mpesa_payment_attempts')
      .select('*').eq('checkout_request_id', checkoutId).maybeSingle();
    if (error || !attempt) {
      // Acknowledge unknown callbacks so the provider does not keep delivering an
      // event that belongs to a different environment or has not reached this app.
      console.error('M-Pesa callback did not match a stored checkout request.');
      return json({ ResultCode: 0, ResultDesc: 'Callback received.' });
    }
    const now = new Date().toISOString();
    if (attempt.status === 'paid' && resultCode !== '0') {
      return json({ ResultCode: 0, ResultDesc: 'Already processed.' });
    }
    if (resultCode !== '0') {
      const status = resultCode === '1032' ? 'cancelled' : resultCode === '1037' ? 'expired' : 'failed';
      await admin.from('mpesa_payment_attempts').update({
        status, result_code: resultCode || null, result_description: resultDescription,
        updated_at: now, completed_at: now,
      }).eq('id', attempt.id).neq('status', 'paid');
      return json({ ResultCode: 0, ResultDesc: 'Callback received.' });
    }

    const metadata = callback?.CallbackMetadata as Record<string, unknown> | undefined;
    const items = metadata?.Item;
    const actualAmount = Number(itemValue(items, 'Amount'));
    const rawPhone = itemValue(items, 'PhoneNumber');
    const receiptRaw = itemValue(items, 'MpesaReceiptNumber');
    const receipt = receiptRaw ? String(receiptRaw).slice(0, 32) : null;
    let actualPhone = '';
    try { actualPhone = normaliseKenyanPhone(rawPhone); } catch { /* The strict comparison below will reject an absent or malformed number. */ }

    if (!Number.isFinite(actualAmount) || actualAmount !== Number(attempt.amount) || actualPhone !== attempt.phone_number || !receipt) {
      await admin.from('mpesa_payment_attempts').update({
        status: 'failed', result_code: 'CALLBACK_VALIDATION_FAILED',
        result_description: 'Callback details did not match the requested amount, customer phone and receipt. Staff review required.',
        updated_at: now, completed_at: now,
      }).eq('id', attempt.id).neq('status', 'paid');
      return json({ ResultCode: 0, ResultDesc: 'Callback received; validation requires review.' });
    }

    // A status query can confirm payment before a delayed callback arrives. In that
    // case, validate the late callback and save its receipt without downgrading paid.
    if (attempt.status === 'paid') {
      if (!attempt.receipt_number) {
        const { error: receiptError } = await admin.from('mpesa_payment_attempts')
          .update({ receipt_number: receipt, updated_at: now })
          .eq('id', attempt.id).eq('status', 'paid').is('receipt_number', null);
        if (receiptError) throw new Error(`Payment is already verified but its Safaricom receipt could not be saved: ${receiptError.message}`);
      }
      return json({ ResultCode: 0, ResultDesc: 'Already processed; receipt checked.' });
    }

    // A callback is not treated as payment success by itself. Query Safaricom's
    // checkout request endpoint before changing the print job to paid.
    try {
      const query = await queryStk(checkoutId);
      if (String(query.ResultCode ?? '') !== '0') {
        await admin.from('mpesa_payment_attempts').update({
          status: 'pending', result_code: String(query.ResultCode ?? ''),
          result_description: 'Customer callback received; waiting for Safaricom transaction query confirmation.',
          updated_at: now,
        }).eq('id', attempt.id).neq('status', 'paid');
        return json({ ResultCode: 0, ResultDesc: 'Callback received; transaction query is pending.' });
      }
      await markAttemptPaid(admin, attempt as MpesaAttempt, receipt, resultDescription);
    } catch (queryError) {
      const message = queryError instanceof Error ? queryError.message : 'Transaction query not available.';
      await admin.from('mpesa_payment_attempts').update({
        status: 'pending', result_description: `Callback received; confirmation query pending. ${message}`.slice(0, 500),
        updated_at: now,
      }).eq('id', attempt.id).neq('status', 'paid');
    }

    return json({ ResultCode: 0, ResultDesc: 'Callback received.' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Callback could not be processed.';
    console.error('M-Pesa callback processing failed:', message);
    // Return an error for malformed/unexpected requests; successful callbacks are
    // acknowledged after safely recording or retaining the pending state.
    return json({ error: message }, 400);
  }
});
