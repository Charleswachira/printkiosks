import {
  adminClient, authenticatedUser, darajaRequest, json, makeStkPassword,
  mpesaConfiguration, normaliseKenyanPhone, options, requireManager,
  requirePost, timestampNairobi, verifyAttemptOwnership,
} from '../_shared/mpesa.ts';

Deno.serve(async (req: Request) => {
  const preflight = options(req);
  if (preflight) return preflight;
  const methodError = requirePost(req);
  if (methodError) return methodError;

  let attemptId: string | null = null;
  let providerRequestStarted = false;
  try {
    const body = await req.json();
    const jobId = String(body?.jobId || '');
    const organizationId = String(body?.organizationId || '');
    const amount = Number(body?.amount);
    const phoneNumber = normaliseKenyanPhone(body?.phoneNumber);
    if (!jobId || !organizationId) return json({ error: 'The print order or business could not be identified.' }, 400);
    if (!Number.isInteger(amount) || amount < 1 || amount > 250000) {
      return json({ error: 'The payment amount must be a whole KES amount between 1 and 250,000.' }, 400);
    }

    const { user, client } = await authenticatedUser(req);
    await requireManager(client, organizationId, user.id);
    const admin = adminClient();

    const config = mpesaConfiguration(); // Fail fast before changing an order if secrets are missing.

    const { data: job, error: jobError } = await admin.from('print_jobs')
      .select('id,station_id,customer_phone,status,amount').eq('id', jobId).maybeSingle();
    if (jobError || !job?.station_id) throw new Error('The selected print order could not be found.');
    if (!['uploaded', 'validated', 'awaiting_payment'].includes(job.status)) {
      return json({ error: 'This order is no longer waiting for payment. Refresh Print orders and check its current status.' }, 409);
    }

    const { data: station, error: stationError } = await admin.from('stations')
      .select('location_id').eq('id', job.station_id).single();
    if (stationError || !station?.location_id) throw new Error('The printer station could not be verified.');
    const { data: location, error: locationError } = await admin.from('locations')
      .select('organization_id').eq('id', station.location_id).single();
    if (locationError || location?.organization_id !== organizationId) {
      throw new Error('This print order does not belong to the selected business.');
    }

    const { data: existing, error: existingError } = await admin.from('mpesa_payment_attempts')
      .select('id,status,phone_number,amount,receipt_number').eq('job_id', jobId)
      .in('status', ['created', 'initiated', 'pending'])
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (existingError) throw new Error(`Could not check existing payment requests: ${existingError.message}`);
    if (existing) return json({
      error: 'A payment request is already active for this order. Check its status before sending another prompt.',
      attempt: existing,
    }, 409);

    const { data: created, error: createError } = await admin.from('mpesa_payment_attempts').insert({
      organization_id: organizationId,
      job_id: jobId,
      initiated_by: user.id,
      amount,
      currency: 'KES',
      phone_number: phoneNumber,
      account_reference: `PK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      status: 'created',
    }).select('*').single();
    if (createError || !created) {
      if (createError?.code === '23505') {
        const { data: active } = await admin.from('mpesa_payment_attempts')
          .select('id,status,phone_number,amount,receipt_number').eq('job_id', jobId)
          .in('status', ['created', 'initiated', 'pending'])
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        return json({ error: 'A payment request is already active for this order. Check its status before sending another prompt.', attempt: active || null }, 409);
      }
      throw new Error(`Could not create a payment record: ${createError?.message || 'Unknown database error.'}`);
    }
    attemptId = created.id;

    const { error: jobUpdateError } = await admin.from('print_jobs')
      .update({ amount, status: 'awaiting_payment' })
      .eq('id', jobId).in('status', ['uploaded', 'validated', 'awaiting_payment']);
    if (jobUpdateError) throw new Error(`Could not save the agreed order amount: ${jobUpdateError.message}`);

    const timestamp = timestampNairobi();
    const callbackUrl = new URL(`${Deno.env.get('SUPABASE_URL')}/functions/v1/mpesa-callback`);
    callbackUrl.searchParams.set('token', config.callbackToken);
    providerRequestStarted = true;
    const stk = await darajaRequest('/mpesa/stkpush/v1/processrequest', {
      BusinessShortCode: config.shortcode,
      Password: makeStkPassword(config.shortcode, config.passkey, timestamp),
      Timestamp: timestamp,
      TransactionType: config.transactionType,
      Amount: amount,
      PartyA: phoneNumber,
      PartyB: config.shortcode,
      PhoneNumber: phoneNumber,
      CallBackURL: callbackUrl.toString(),
      AccountReference: created.account_reference,
      TransactionDesc: `Print ${jobId.replaceAll('-', '').slice(0, 7)}`, // Daraja descriptions are kept within 13 characters.
    });

    if (String(stk.ResponseCode ?? '') !== '0' || !stk.CheckoutRequestID) {
      const detail = String(stk.ResponseDescription || stk.errorMessage || 'Safaricom did not accept the STK request.');
      await admin.from('mpesa_payment_attempts').update({
        status: 'failed', result_code: String(stk.ResponseCode ?? 'REQUEST_REJECTED'),
        result_description: detail.slice(0, 500), updated_at: new Date().toISOString(),
      }).eq('id', attemptId);
      return json({ error: detail }, 502);
    }

    const { data: saved, error: saveError } = await admin.from('mpesa_payment_attempts').update({
      status: 'initiated',
      checkout_request_id: String(stk.CheckoutRequestID),
      merchant_request_id: String(stk.MerchantRequestID || ''),
      result_description: String(stk.CustomerMessage || stk.ResponseDescription || 'STK prompt sent to customer.'),
      updated_at: new Date().toISOString(),
    }).eq('id', attemptId).select('*').single();
    if (saveError || !saved) throw new Error(`Safaricom accepted the prompt but PrintKiosk could not save its request ID: ${saveError?.message || 'Unknown database error.'}`);

    return json({ ok: true, status: 'initiated', attempt: saved, message: 'STK prompt sent. Wait for the customer and Safaricom confirmation.' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not start the M-Pesa request.';
    if (attemptId) {
      try {
        const admin = adminClient();
        const uncertain = providerRequestStarted;
        await admin.from('mpesa_payment_attempts').update({
          status: uncertain ? 'pending' : 'failed',
          result_description: (uncertain
            ? `Daraja request outcome is uncertain. Do not send another prompt until staff verifies whether the customer was charged. ${message}`
            : message).slice(0, 500),
          updated_at: new Date().toISOString(),
        }).eq('id', attemptId).in('status', ['created', 'initiated', 'pending']);
      } catch { /* The original response is more useful than a secondary cleanup failure. */ }
    }
    console.error('M-Pesa STK request failed:', message);
    return json({ error: message }, 400);
  }
});
