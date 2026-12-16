import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { setTestDb, closeDb, getDb, toBool } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { getSandboxWebhookSecret, initializeUssdBankCharge } from '../src/server/services/paymentService';
import { normalizeNigerianPhone } from '../src/server/services/ussd/africasTalkingAdapter';
import { createTestPgDb } from './helpers/pgTestDb';

let server: http.Server;
let baseUrl: string;

async function postUssd(
  params: {
    sessionId: string;
    serviceCode?: string;
    phoneNumber: string;
    text: string;
    networkCode?: string;
  },
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  const form = new URLSearchParams({
    sessionId: params.sessionId,
    serviceCode: params.serviceCode ?? '*384*123#',
    phoneNumber: params.phoneNumber,
    text: params.text,
    networkCode: params.networkCode ?? '62130',
  });

  const res = await fetch(`${baseUrl}/api/ussd/callback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...headers,
    },
    body: form.toString(),
  });
  return { status: res.status, body: await res.text() };
}

beforeAll(async () => {
  const pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

describe('Nítòsí Network-Mediated USSD Ordering & Payment Suite (30 Scenarios)', () => {
  it('1-3: launches initial menu and navigates to Food & Pharmacy search', async () => {
    const r0 = await postUssd({ sessionId: 'AT-001', phoneNumber: '+2348091000001', text: '' });
    expect(r0.status).toBe(200);
    expect(r0.body).toMatch(/^CON Welcome to Nitosi Osogbo/);
    expect(r0.body).toContain('1. Order Food');
    expect(r0.body).toContain('2. Pharmacy & Medicines');
    expect(r0.body).toContain('3. Check an order');

    const rFood = await postUssd({ sessionId: 'AT-001', phoneNumber: '+2348091000001', text: '1' });
    expect(rFood.body).toMatch(/^CON Enter food or kitchen name/);

    const rPharm = await postUssd({ sessionId: 'AT-002', phoneNumber: '+2348091000002', text: '' });
    expect(rPharm.body).toMatch(/^CON /);
    const rPharmStep = await postUssd({ sessionId: 'AT-002', phoneNumber: '+2348091000002', text: '2' });
    expect(rPharmStep.body).toMatch(/^CON Enter medicine or pharmacy name/);
  });

  it('4-7: performs live search, handles empty results, invalid selection, and quantity bounds', async () => {
    await postUssd({ sessionId: 'AT-004', phoneNumber: '+2348091000004', text: '' });
    await postUssd({ sessionId: 'AT-004', phoneNumber: '+2348091000004', text: '1' });

    const emptySearch = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*xyznonexistentfood',
    });
    expect(emptySearch.body).toMatch(/^CON No available food matches/);

    const jollofSearch = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*jollof',
    });
    expect(jollofSearch.body).toMatch(/^CON Select dish:/);
    expect(jollofSearch.body).toContain('Jollof');

    const invalidPick = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*jollof*99',
    });
    expect(invalidPick.body).toMatch(/^CON Invalid choice/);

    const validPick = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*jollof*1',
    });
    expect(validPick.body).toContain('Enter quantity (1-20)');

    const badQtyZero = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*jollof*1*0',
    });
    expect(badQtyZero.body).toContain('valid quantity between 1 and 20');

    const badQtyHigh = await postUssd({
      sessionId: 'AT-004',
      phoneNumber: '+2348091000004',
      text: '1*jollof*1*21',
    });
    expect(badQtyHigh.body).toContain('valid quantity between 1 and 20');
  });

  it('8, 10, 11, 12: guest USSD delivery flow calculates authoritative totals, creates USSD order & guest identity without JWT/fake email', async () => {
    const phone = '+2348092223344';
    const sid = 'AT-GUEST-FOOD-1';

    await postUssd({ sessionId: sid, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*jollof' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*jollof*1' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*jollof*1*2' });
    const areaStep = await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*jollof*1*2*1' });
    expect(areaStep.body).toContain('Select Osogbo delivery area');

    const streetStep = await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*jollof*1*2*1*1' });
    expect(streetStep.body).toContain('Enter street & landmark');

    const summaryStep = await postUssd({
      sessionId: sid,
      phoneNumber: phone,
      text: '1*jollof*1*2*1*1*14 Gbongan Road near GTBank',
    });
    expect(summaryStep.body).toMatch(/^CON 2x /);
    expect(summaryStep.body).toContain('Subtotal:');
    expect(summaryStep.body).toContain('Total:');
    expect(summaryStep.body).toContain('1. Confirm order');

    // Confirm order creates USSD order and prompts Bank USSD selection
    const confirmStep = await postUssd({
      sessionId: sid,
      phoneNumber: phone,
      text: '1*jollof*1*2*1*1*14 Gbongan Road near GTBank*1',
    });
    expect(confirmStep.body).toMatch(/^CON Order ORD-OSG-/);
    expect(confirmStep.body).toContain('GTBank');

    const db = getDb();
    const guestUser = (await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM users WHERE phone_normalized = $1 LIMIT 1',
      [normalizeNigerianPhone(phone)],
    ))!;
    expect(guestUser).toBeTruthy();
    expect(toBool(guestUser.is_ussd_guest)).toBe(true);
    expect(guestUser.email).toBeNull();
    expect(guestUser.password_hash).toBeNull();

    const orderRow = (await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1',
      [String(guestUser.id)],
    ))!;
    expect(orderRow.order_channel).toBe('USSD');
    expect(Number(orderRow.subtotal_kobo)).toBeGreaterThan(0);
    expect(Number(orderRow.total_kobo)).toBeGreaterThan(Number(orderRow.subtotal_kobo));

    // Cancellation test on separate session
    const sidCancel = 'AT-CANCEL-1';
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '1' });
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '1*jollof' });
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '1*jollof*1' });
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '1*jollof*1*1' });
    await postUssd({ sessionId: sidCancel, phoneNumber: phone, text: '1*jollof*1*1*2' });
    const cancelled = await postUssd({
      sessionId: sidCancel,
      phoneNumber: phone,
      text: '1*jollof*1*1*2*2',
    });
    expect(cancelled.body).toMatch(/^END Order cancelled/);
  });

  it('9, 13: existing registered customer dialing USSD gets saved address offer and order linked to their account', async () => {
    const db = getDb();
    const ada = (await db.queryOne<{ id: string; phone: string; saved_address: string }>(
      "SELECT id, phone, saved_address FROM users WHERE LOWER(email) = 'ada.customer@nitosi.ng' LIMIT 1",
    ))!;
    expect(ada.saved_address.length).toBeGreaterThan(3);

    const sid = 'AT-EXISTING-ADA-1';
    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '' });
    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1' });
    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof' });
    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof*1' });
    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof*1*1' });

    const savedOffer = await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof*1*1*1' });
    expect(savedOffer.body).toContain('Use saved address?');
    expect(savedOffer.body).toContain(ada.saved_address);

    await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof*1*1*1*1' });
    const confirmed = await postUssd({ sessionId: sid, phoneNumber: ada.phone, text: '1*jollof*1*1*1*1*1' });
    expect(confirmed.body).toMatch(/^CON Order ORD-OSG-/);

    const linkedOrder = (await db.queryOne<{ customer_id: string; order_channel: string }>(
      'SELECT customer_id, order_channel FROM orders WHERE idempotency_key = $1 LIMIT 1',
      [`ussd:${sid}`],
    ))!;
    expect(linkedOrder.customer_id).toBe(ada.id);
    expect(linkedOrder.order_channel).toBe('USSD');
  });

  it('14-17: enforces session expiry, duplicate callback idempotency, and graceful unknown session recovery', async () => {
    const db = getDb();

    // 14. Expired session blocks continuation
    const sidExp = 'AT-EXPIRED-1';
    await postUssd({ sessionId: sidExp, phoneNumber: '+2348093334455', text: '' });
    await db.execute('UPDATE ussd_sessions SET expires_at = $1 WHERE provider_session_id = $2', [
      new Date(Date.now() - 60_000).toISOString(),
      sidExp,
    ]);
    const expResp = await postUssd({ sessionId: sidExp, phoneNumber: '+2348093334455', text: '1' });
    expect(expResp.body).toMatch(/^END Your USSD session has expired/);

    // 15 & 17. Duplicate callback replay does NOT duplicate orders
    const sidDup = 'AT-DUP-1';
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '' });
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '1' });
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '1*jollof' });
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '1*jollof*1' });
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '1*jollof*1*1' });
    await postUssd({ sessionId: sidDup, phoneNumber: '+2348094445566', text: '1*jollof*1*1*2' });

    const firstConfirm = await postUssd({
      sessionId: sidDup,
      phoneNumber: '+2348094445566',
      text: '1*jollof*1*1*2*1',
    });
    const replayConfirm = await postUssd({
      sessionId: sidDup,
      phoneNumber: '+2348094445566',
      text: '1*jollof*1*1*2*1',
    });
    expect(firstConfirm.body).toBe(replayConfirm.body);

    const dupOrderCount = (
      await db.queryOne<{ c: number }>('SELECT COUNT(*)::int AS c FROM orders WHERE idempotency_key = $1', [
        `ussd:${sidDup}`,
      ])
    )!.c;
    expect(dupOrderCount).toBe(1);

    // 16. Unknown mid-session callback recovers gracefully with END
    const unknownRes = await postUssd({
      sessionId: 'AT-NEVER-STARTED-999',
      phoneNumber: '+2348094445566',
      text: '1*jollof*1',
    });
    expect(unknownRes.body).toMatch(/^END Session could not be resumed/);
  });

  it('18-19: rejects unauthorized callback secrets and unrecognized service codes', async () => {
    const prevSecret = process.env.USSD_CALLBACK_SECRET;
    const prevCode = process.env.USSD_SERVICE_CODE;
    try {
      process.env.USSD_CALLBACK_SECRET = 'at-top-secret-key';
      process.env.USSD_SERVICE_CODE = '*384*123#';

      const missingHeader = await postUssd({
        sessionId: 'AT-SEC-1',
        phoneNumber: '+2348095556677',
        text: '',
      });
      expect(missingHeader.status).toBe(401);

      const wrongServiceCode = await postUssd(
        {
          sessionId: 'AT-SEC-2',
          serviceCode: '*999*000#',
          phoneNumber: '+2348095556677',
          text: '',
        },
        { 'x-ussd-callback-secret': 'at-top-secret-key' },
      );
      expect(wrongServiceCode.status).toBe(403);

      const validHeader = await postUssd(
        {
          sessionId: 'AT-SEC-3',
          serviceCode: '*384*123#',
          phoneNumber: '+2348095556677',
          text: '',
        },
        { 'x-ussd-callback-secret': 'at-top-secret-key' },
      );
      expect(validHeader.status).toBe(200);
      expect(validHeader.body).toMatch(/^CON /);
    } finally {
      if (prevSecret === undefined) delete process.env.USSD_CALLBACK_SECRET;
      else process.env.USSD_CALLBACK_SECRET = prevSecret;
      if (prevCode === undefined) delete process.env.USSD_SERVICE_CODE;
      else process.env.USSD_SERVICE_CODE = prevCode;
    }
  });

  it('20-23: enforces food availability, pharmacy checkout pause, controlled substance block, and Rx gating over USSD', async () => {
    const db = getDb();
    const phone = '+2348096667788';

    // 22. Controlled substance (Tramadol) MUST be strictly blocked
    const sidCtrl = 'AT-PHARM-CTRL-1';
    await postUssd({ sessionId: sidCtrl, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sidCtrl, phoneNumber: phone, text: '2' });
    const tramResults = await postUssd({ sessionId: sidCtrl, phoneNumber: phone, text: '2*tramadol' });
    expect(tramResults.body).toContain('Controlled');
    const tramPick = await postUssd({ sessionId: sidCtrl, phoneNumber: phone, text: '2*tramadol*1' });
    expect(tramPick.body).toContain('Blocked:');
    expect(tramPick.body).toContain('controlled medicine');

    // 23a. Prescription-only (Augmentin) prompts for Rx ref
    const sidRx = 'AT-PHARM-RX-1';
    await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '2' });
    await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '2*augmentin' });
    const rxPrompt = await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '2*augmentin*1' });
    expect(rxPrompt.body).toContain("doctor's prescription ref");

    const rxWithRef = await postUssd({
      sessionId: sidRx,
      phoneNumber: phone,
      text: '2*augmentin*1*UNIOSUN-RX-101',
    });
    expect(rxWithRef.body).toContain('Rx UNIOSUN-RX-101 noted');
    await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '2*augmentin*1*UNIOSUN-RX-101*1' });
    await postUssd({ sessionId: sidRx, phoneNumber: phone, text: '2*augmentin*1*UNIOSUN-RX-101*1*2' });
    const rxConfirm = await postUssd({
      sessionId: sidRx,
      phoneNumber: phone,
      text: '2*augmentin*1*UNIOSUN-RX-101*1*2*1',
    });
    expect(rxConfirm.body).toMatch(/^CON Order ORD-OSG-/);
    const rxOrder = (await db.queryOne<{ status: string; prescription_reference: string }>(
      'SELECT status, prescription_reference FROM orders WHERE idempotency_key = $1 LIMIT 1',
      [`ussd:${sidRx}`],
    ))!;
    expect(rxOrder.status).toBe('AWAITING_PRESCRIPTION_VERIFICATION');
    expect(rxOrder.prescription_reference).toBe('UNIOSUN-RX-101');

    // 21. Pharmacy checkout disabled routes safely to free enquiry instead of order
    await db.execute("UPDATE system_configurations SET value = 'false' WHERE key = 'pharmacy_online_checkout_enabled'");
    const sidPaused = 'AT-PHARM-PAUSED-1';
    await postUssd({ sessionId: sidPaused, phoneNumber: phone, text: '' });
    const pausedNotice = await postUssd({ sessionId: sidPaused, phoneNumber: phone, text: '2' });
    expect(pausedNotice.body).toContain('Online medicine checkout is paused');
    await postUssd({ sessionId: sidPaused, phoneNumber: phone, text: '2*paracetamol' });
    const enqPrompt = await postUssd({ sessionId: sidPaused, phoneNumber: phone, text: '2*paracetamol*1' });
    expect(enqPrompt.body).toContain('free pharmacist availability enquiry');
    const enqSent = await postUssd({ sessionId: sidPaused, phoneNumber: phone, text: '2*paracetamol*1*1' });
    expect(enqSent.body).toMatch(/^END Enquiry ENQ-OSG-/);
    await db.execute("UPDATE system_configurations SET value = 'true' WHERE key = 'pharmacy_online_checkout_enabled'");

    // 20. Item goes unavailable right before confirmation -> blocked cleanly
    const sidStock = 'AT-UNAVAIL-1';
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '1' });
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '1*jollof' });
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '1*jollof*1' });
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '1*jollof*1*1' });
    await postUssd({ sessionId: sidStock, phoneNumber: phone, text: '1*jollof*1*1*2' });
    await db.execute("UPDATE menu_items SET is_available = FALSE WHERE name LIKE '%Jollof%'");
    const outOfStockRes = await postUssd({
      sessionId: sidStock,
      phoneNumber: phone,
      text: '1*jollof*1*1*2*1',
    });
    expect(outOfStockRes.body).toContain('unavailable');
    expect(
      await db.queryOne('SELECT id FROM orders WHERE idempotency_key = $1', [`ussd:${sidStock}`]),
    ).toBeUndefined();
    await db.execute("UPDATE menu_items SET is_available = TRUE WHERE name LIKE '%Jollof%'");
  });

  it('24-28: initiates bank USSD payment, handles live provider failure safely, and verifies idempotent/exact-amount webhooks', async () => {
    const db = getDb();
    const phone = '+2348097778899';
    const sid = 'AT-PAY-1';

    await postUssd({ sessionId: sid, phoneNumber: phone, text: '' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*suya' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*suya*1' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*suya*1*1' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*suya*1*1*2' });
    await postUssd({ sessionId: sid, phoneNumber: phone, text: '1*suya*1*1*2*1' });

    // 24. Sandbox bank selection returns dial instruction and keeps payment INITIALIZED
    const bankInit = await postUssd({
      sessionId: sid,
      phoneNumber: phone,
      text: '1*suya*1*1*2*1*1',
    });
    expect(bankInit.body).toMatch(/^END Order ORD-OSG-/);
    expect(bankInit.body).toContain('*737#');

    const orderRow = (await db.queryOne<{
      id: string;
      customer_id: string;
      total_kobo: number;
      payment_reference: string;
      payment_status: string;
    }>(
      'SELECT id, customer_id, total_kobo, payment_reference, payment_status FROM orders WHERE idempotency_key = $1 LIMIT 1',
      [`ussd:${sid}`],
    ))!;
    expect(orderRow.payment_status).toBe('INITIALIZED');

    // 25. Live bank USSD provider failure leaves order unpaid (FAILED), NOT PAID
    const prevFlwKey = process.env.FLW_SECRET_KEY;
    try {
      process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-mocked';
      const failedCharge = await initializeUssdBankCharge({
        orderId: orderRow.id,
        customerId: orderRow.customer_id,
        bankCode: '058',
        customerPhone: phone,
        customerEmail: 'buyer@nitosi.ng',
        fetchFn: async () =>
          new Response(JSON.stringify({ status: 'error', message: 'Gateway timeout' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          }),
      });
      expect(failedCharge.failed).toBe(true);
      const afterFail = (await db.queryOne<{ payment_status: string }>(
        'SELECT payment_status FROM orders WHERE id = $1',
        [orderRow.id],
      ))!;
      expect(afterFail.payment_status).toBe('FAILED');
    } finally {
      if (prevFlwKey === undefined) delete process.env.FLW_SECRET_KEY;
      else process.env.FLW_SECRET_KEY = prevFlwKey;
    }

    // Re-initialize sandbox reference cleanly so signature matches
    const reInit = await initializeUssdBankCharge({
      orderId: orderRow.id,
      customerId: orderRow.customer_id,
      bankCode: '058',
      customerPhone: phone,
    });
    expect(reInit.failed).toBe(false);
    expect(reInit.sandboxVerificationToken).toBeTruthy();

    // 28. Underpaid sandbox confirmation MUST be rejected with 409
    const badSig = crypto
      .createHmac('sha256', getSandboxWebhookSecret())
      .update(`${reInit.reference}:${orderRow.total_kobo - 1000}`)
      .digest('hex');

    const underpaidRes = await fetch(`${baseUrl}/api/payments/sandbox/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nitosi-sandbox-sig': badSig,
      },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: `evt-underpaid-${reInit.reference}`,
        reference: reInit.reference,
        amountKobo: orderRow.total_kobo - 1000,
        gatewayTransactionId: 'TXN-UNDERPAID',
        status: 'successful',
      }),
    });
    expect(underpaidRes.status).toBe(409);

    // 26. Exact amount sandbox confirmation marks USSD order PAID
    const paidRes = await fetch(`${baseUrl}/api/payments/sandbox/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nitosi-sandbox-sig': reInit.sandboxVerificationToken!,
      },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: `evt-paid-${reInit.reference}`,
        reference: reInit.reference,
        amountKobo: orderRow.total_kobo,
        gatewayTransactionId: 'TXN-USSD-PAID-1',
        status: 'successful',
      }),
    });
    expect(paidRes.status).toBe(200);
    const paidJson = (await paidRes.json()) as { paymentStatus: string; idempotentDuplicate: boolean };
    expect(paidJson.paymentStatus).toBe('PAID');
    expect(paidJson.idempotentDuplicate).toBe(false);

    // 27. Duplicate event id returns idempotentDuplicate: true
    const dupRes = await fetch(`${baseUrl}/api/payments/sandbox/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nitosi-sandbox-sig': reInit.sandboxVerificationToken!,
      },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: `evt-paid-${reInit.reference}`,
        reference: reInit.reference,
        amountKobo: orderRow.total_kobo,
        gatewayTransactionId: 'TXN-USSD-PAID-1',
        status: 'successful',
      }),
    });
    expect(dupRes.status).toBe(200);
    const dupJson = (await dupRes.json()) as { idempotentDuplicate: boolean };
    expect(dupJson.idempotentDuplicate).toBe(true);
  });

  it('29-30: Check an order returns caller-scoped orders and strictly blocks cross-customer phone leakage', async () => {
    const phoneA = '+2348098889900';
    const phoneB = '+2348091112233';

    // Phone A places a USSD order
    const sidOrder = 'AT-LOOKUP-CREATE-1';
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1*suya' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1*suya*1' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1*suya*1*1' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1*suya*1*1*2' });
    await postUssd({ sessionId: sidOrder, phoneNumber: phoneA, text: '1*suya*1*1*2*1' });

    // 29. Phone A checks order status via USSD Option 3 (dialing in local 0809... format!)
    const sidCheckA = 'AT-CHECK-A';
    await postUssd({ sessionId: sidCheckA, phoneNumber: '08098889900', text: '' });
    const listA = await postUssd({ sessionId: sidCheckA, phoneNumber: '08098889900', text: '3' });
    expect(listA.body).toMatch(/^CON Your recent orders:/);
    expect(listA.body).toContain('ORD-OSG-');

    const detailA = await postUssd({ sessionId: sidCheckA, phoneNumber: '08098889900', text: '3*1' });
    expect(detailA.body).toContain('Status:');
    expect(detailA.body).toContain('1. Pay now via Bank USSD');

    // 30. Phone B MUST NEVER see Phone A's orders
    const sidCheckB = 'AT-CHECK-B';
    await postUssd({ sessionId: sidCheckB, phoneNumber: phoneB, text: '' });
    const listB = await postUssd({ sessionId: sidCheckB, phoneNumber: phoneB, text: '3' });
    expect(listB.body).toMatch(/^END No recent Nitosi orders found/);
  });
});
