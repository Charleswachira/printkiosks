import {
  adminClient, authenticatedUser, json, markAttemptPaid, options,
  queryStk, requireManager, requirePost, verifyAttemptOwnership,
  type MpesaAttempt,
} from '../_shared/mpesa.ts';

Deno.serve(async (req: Request) => {
  const preflight = options(req);
  if (preflight) return preflight;
  const methodError = requirePost(req);
  if (methodError) return methodError;
  try {
    const body = await req.json();
    const attemptId = String(body?.attemptId || '');
    const organizationId = String(body?.organizationId || '');
    if (!attemptId || !organizationId) return json({ error: 'The payment request or business could not be identified.' }, 400);

    const { user, client } = await authenticatedUser(req);
    await requireManager(client, organizationId, user.id);
    const admin = adminClient();
    const { data: attempt, error: attemptError } = await admin.from('mpesa_payment_attempts')
      .select('*').eq('id', attemptId).maybeSingle();
    if (attemptError || !attempt) return json({ error: 'This M-Pesa payment attempt was not found.' }, 404);
    await verifyAttemptOwnership(admin, attempt as MpesaAttempt, organizationId);
    if (attempt.status === 'paid') return json({ ok: true, status: 'paid', attempt });
    if (!attempt.checkout_request_id) return json({
      ok: true, status: 'pending', requiresManualCheck: true, attempt,
      message: 'Safaricom did not return a checkout request ID, so PrintKiosk cannot query this attempt automatically. Do not send another STK prompt yet. Check the merchant statement or Daraja support first; this pending attempt blocks duplicate requests until it is reconciled.',
    });

    const query = await queryStk(String(attempt.checkout_request_id));
    const resultCode = String(query.ResultCode ?? '');
    const description = String(query.ResultDesc || query.ResponseDescription || 'Awaiting Safaricom confirmation.').slice(0, 500);
    const now = new Date().toISOString();

    if (resultCode === '0') {
      await markAttemptPaid(admin, attempt as MpesaAttempt, null, description);
      const { data: updated } = await admin.from('mpesa_payment_attempts').select('*').eq('id', attemptId).single();
      return json({ ok: true, status: 'paid', attempt: updated || { ...attempt, status: 'paid' }, message: 'Safaricom confirmed payment.' });
    }

    const knownFailure = resultCode === '1032' ? 'cancelled'
      : resultCode === '1037' ? 'expired'
      : ['1', '2001'].includes(resultCode) ? 'failed'
      : null;
    const nextStatus = knownFailure || 'pending';
    const { data: updated, error: updateError } = await admin.from('mpesa_payment_attempts').update({
      status: nextStatus,
      result_code: resultCode || null,
      result_description: description,
      updated_at: now,
      ...(nextStatus === 'failed' || nextStatus === 'cancelled' || nextStatus === 'expired' ? { completed_at: now } : {}),
    }).eq('id', attemptId).neq('status', 'paid').select('*').single();
    if (updateError) throw new Error(`Could not save the payment status: ${updateError.message}`);
    return json({ ok: true, status: nextStatus, attempt: updated, message: description });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not query the M-Pesa payment status.';
    console.error('M-Pesa query failed:', message);
    return json({ error: message }, 400);
  }
});
