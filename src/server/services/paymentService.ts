import crypto from 'node:crypto';
import { getRequiredSessionSecret } from '../config/env';
import { getDb, toBool, toInt, withTransaction } from '../db/client';
import type { AuthUser } from '../../shared/types';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../middleware/errorHandler';
import { createNotificationSafe } from './jobScheduler';
import { trackAnalyticsEvent } from './analyticsService';
import { recordAuditLogSafe } from './adminService';

export interface PaymentInitializationResult {
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  reference: string;
  amountKobo: number;
  currency: 'NGN';
  mode: 'LIVE' | 'SANDBOX';
  checkoutUrl: string | null;
  sandboxVerificationToken?: string;
}

function getDeterministicSandboxWebhookSecret(): string {
  // Deterministic across serverless instances sharing SESSION_SECRET
  return crypto
    .createHmac('sha256', getRequiredSessionSecret())
    .update('nitosi-sandbox-webhook-v1')
    .digest('hex');
}

export function getWebhookSecret(provider: 'FLUTTERWAVE' | 'PAYSTACK'): string {
  if (provider === 'FLUTTERWAVE') {
    return process.env.FLW_WEBHOOK_HASH?.trim() || getDeterministicSandboxWebhookSecret();
  }
  return process.env.PAYSTACK_SECRET_KEY?.trim() || getDeterministicSandboxWebhookSecret();
}

export async function initializeOrderPayment(
  customer: AuthUser,
  orderId: string,
  overrideProvider?: 'FLUTTERWAVE' | 'PAYSTACK',
  requestId?: string,
): Promise<PaymentInitializationResult> {
  const db = getDb();
  const order = await db.queryOne<{
    id: string;
    customer_id: string;
    order_number: string;
    total_kobo: number;
    status: string;
    payment_status: string;
    payment_provider: 'FLUTTERWAVE' | 'PAYSTACK';
    payment_reference: string;
    requires_pharmacist_confirmation: boolean | number;
    requires_prescription_validation: boolean | number;
  }>(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
            payment_provider, payment_reference, requires_pharmacist_confirmation, requires_prescription_validation
     FROM orders WHERE id = $1 LIMIT 1`,
    [orderId],
  );

  if (!order) throw new NotFoundError('Order not found.');
  if (order.customer_id !== customer.id) throw new ForbiddenError('Cannot initialize payment for another customer.');
  if (order.payment_status === 'PAID') throw new ConflictError('Order is already paid.');

  const totalKobo = toInt(order.total_kobo);
  const provider = overrideProvider || order.payment_provider;
  const isRetryAfterFailure =
    order.payment_status === 'FAILED' ||
    order.status === 'PAYMENT_FAILED' ||
    provider !== order.payment_provider;

  const paymentReference = isRetryAfterFailure
    ? `${provider === 'FLUTTERWAVE' ? 'FLW' : 'PSK'}-NIT-${crypto.randomInt(100000, 999999)}`
    : order.payment_reference;

  const restoredStatus =
    order.status === 'PAYMENT_FAILED'
      ? toBool(order.requires_prescription_validation)
        ? 'AWAITING_PRESCRIPTION_VERIFICATION'
        : toBool(order.requires_pharmacist_confirmation)
          ? 'AWAITING_PHARMACY_CONFIRMATION'
          : 'PENDING'
      : order.status;

  const nowIso = new Date().toISOString();
  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE orders
       SET payment_status = 'INITIALIZED',
           payment_provider = $1,
           payment_reference = $2,
           status = $3,
           updated_at = $4
       WHERE id = $5`,
      [provider, paymentReference, restoredStatus, nowIso, orderId],
    );

    await tx.execute(
      `UPDATE payments
       SET status = 'INITIALIZED',
           provider = $1,
           reference = $2,
           updated_at = $3
       WHERE order_id = $4`,
      [provider, paymentReference, nowIso, orderId],
    );
  });

  await recordAuditLogSafe({
    actor: customer,
    action: 'PAYMENT_INITIALIZED',
    entityType: 'ORDER',
    entityId: orderId,
    requestId,
    details: `Payment initialized via ${provider} for ${order.order_number}`,
    metadata: { provider, reference: paymentReference, amountKobo: totalKobo },
  });

  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();

  if (provider === 'FLUTTERWAVE') {
    if (!flwKey) {
      throw new Error('Flutterwave is not configured. FLW_SECRET_KEY is missing.');
    }
    try {
      const resp = await fetch('https://api.flutterwave.com/v3/payments', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${flwKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          amount: Math.round(totalKobo / 100),
          currency: 'NGN',
          redirect_url: `${process.env.APP_URL || 'http://localhost:3000'}/?payment_ref=${paymentReference}`,
          customer: {
            email: customer.email,
            name: customer.fullName,
            phonenumber: customer.phone,
          },
          customizations: {
            title: 'Nítòsí Osogbo Order',
            description: `Order ${order.order_number}`,
          },
        }),
      });
      const json = (await resp.json()) as { status?: string; data?: { link?: string } };
      if (resp.ok && json.status === 'success' && json.data?.link) {
        return {
          provider: 'FLUTTERWAVE',
          reference: paymentReference,
          amountKobo: totalKobo,
          currency: 'NGN',
          mode: 'LIVE',
          checkoutUrl: json.data.link,
        };
      }
    } catch {
      // Fall back cleanly if outbound network unreachable
    }
  }

  if (provider === 'PAYSTACK') {
    if (!paystackKey) {
      throw new Error('Paystack is not configured. PAYSTACK_SECRET_KEY is missing.');
    }
    try {
      const resp = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reference: paymentReference,
          amount: totalKobo,
          currency: 'NGN',
          email: customer.email,
        }),
      });
      const json = (await resp.json()) as { status?: boolean; data?: { authorization_url?: string } };
      if (resp.ok && json.status && json.data?.authorization_url) {
        return {
          provider: 'PAYSTACK',
          reference: paymentReference,
          amountKobo: totalKobo,
          currency: 'NGN',
          mode: 'LIVE',
          checkoutUrl: json.data.authorization_url,
        };
      }
    } catch {
      // Fall back cleanly
    }
  }

  const sandboxSig = crypto
    .createHmac('sha256', getWebhookSecret(provider))
    .update(`${paymentReference}:${totalKobo}`)
    .digest('hex');

  return {
    provider,
    reference: paymentReference,
    amountKobo: totalKobo,
    currency: 'NGN',
    mode: 'SANDBOX',
    checkoutUrl: null,
    sandboxVerificationToken: sandboxSig,
  };
}

export const NIGERIAN_USSD_BANKS = [
  { code: '058', label: 'GTBank', dialHint: '*737#' },
  { code: '044', label: 'Access Bank', dialHint: '*901#' },
  { code: '011', label: 'First Bank', dialHint: '*894#' },
  { code: '033', label: 'UBA', dialHint: '*919#' },
  { code: '057', label: 'Zenith Bank', dialHint: '*966#' },
  { code: '050', label: 'Ecobank', dialHint: '*326#' },
] as const;

export interface UssdBankChargeResult {
  provider: 'FLUTTERWAVE';
  reference: string;
  orderNumber: string;
  amountKobo: number;
  bankCode: string;
  bankLabel: string;
  mode: 'LIVE' | 'SANDBOX';
  failed: boolean;
  bankInstruction: string;
  sandboxVerificationToken?: string;
}

export async function initializeUssdBankCharge(params: {
  orderId: string;
  customerId: string;
  bankCode: string;
  customerPhone: string;
  customerEmail?: string | null;
  customerName?: string;
  fetchFn?: typeof fetch;
}): Promise<UssdBankChargeResult> {
  const db = getDb();
  const bank = NIGERIAN_USSD_BANKS.find((b) => b.code === params.bankCode);
  if (!bank) {
    throw new ConflictError('Unsupported Nigerian bank USSD code.');
  }

  const order = await db.queryOne<{
    id: string;
    customer_id: string;
    order_number: string;
    total_kobo: number;
    status: string;
    payment_status: string;
    payment_provider: 'FLUTTERWAVE' | 'PAYSTACK';
    payment_reference: string;
  }>(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
            payment_provider, payment_reference
     FROM orders WHERE id = $1 LIMIT 1`,
    [params.orderId],
  );

  if (!order) throw new NotFoundError('Order not found.');
  if (order.customer_id !== params.customerId) {
    throw new ForbiddenError('Cannot initialize USSD payment for another customer.');
  }
  if (order.payment_status === 'PAID') {
    throw new ConflictError('Order is already paid.');
  }

  const totalKobo = toInt(order.total_kobo);
  const paymentReference =
    order.payment_provider === 'FLUTTERWAVE' && order.payment_status !== 'FAILED'
      ? order.payment_reference
      : `FLW-NIT-${crypto.randomInt(100000, 999999)}`;

  const nowIso = new Date().toISOString();
  await withTransaction(async (tx) => {
    await tx.execute(
      `UPDATE orders
       SET payment_status = 'INITIALIZED',
           payment_provider = 'FLUTTERWAVE',
           payment_reference = $1,
           updated_at = $2
       WHERE id = $3`,
      [paymentReference, nowIso, order.id],
    );

    await tx.execute(
      `UPDATE payments
       SET status = 'INITIALIZED',
           provider = 'FLUTTERWAVE',
           reference = $1,
           updated_at = $2
       WHERE order_id = $3`,
      [paymentReference, nowIso, order.id],
    );
  });

  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const email = params.customerEmail?.trim() || '';
  const fetchImpl = params.fetchFn || fetch;

  if (flwKey && email.includes('@')) {
    try {
      const resp = await fetchImpl('https://api.flutterwave.com/v3/charges?type=ussd', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${flwKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          account_bank: bank.code,
          amount: Math.round(totalKobo / 100),
          currency: 'NGN',
          email,
          phone_number: params.customerPhone,
          fullname: params.customerName || 'Nitosi Customer',
        }),
      });

      const json = (await resp.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        meta?: { authorization?: { note?: string } };
        data?: {
          payment_code?: string;
          meta?: { authorization?: { note?: string } };
        };
      };

      const note =
        json.meta?.authorization?.note ||
        json.data?.meta?.authorization?.note ||
        json.data?.payment_code ||
        null;

      if (resp.ok && json.status === 'success' && note) {
        return {
          provider: 'FLUTTERWAVE',
          reference: paymentReference,
          orderNumber: order.order_number,
          amountKobo: totalKobo,
          bankCode: bank.code,
          bankLabel: bank.label,
          mode: 'LIVE',
          failed: false,
          bankInstruction: note,
        };
      }

      const failIso = new Date().toISOString();
      await db.execute("UPDATE orders SET payment_status = 'FAILED', updated_at = $1 WHERE id = $2", [
        failIso,
        order.id,
      ]);
      await db.execute("UPDATE payments SET status = 'FAILED', updated_at = $1 WHERE order_id = $2", [
        failIso,
        order.id,
      ]);

      return {
        provider: 'FLUTTERWAVE',
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: totalKobo,
        bankCode: bank.code,
        bankLabel: bank.label,
        mode: 'LIVE',
        failed: true,
        bankInstruction: json.message || 'Bank USSD prompt failed. Please try another bank.',
      };
    } catch {
      const failIso = new Date().toISOString();
      await db.execute("UPDATE orders SET payment_status = 'FAILED', updated_at = $1 WHERE id = $2", [
        failIso,
        order.id,
      ]);
      await db.execute("UPDATE payments SET status = 'FAILED', updated_at = $1 WHERE order_id = $2", [
        failIso,
        order.id,
      ]);

      return {
        provider: 'FLUTTERWAVE',
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: totalKobo,
        bankCode: bank.code,
        bankLabel: bank.label,
        mode: 'LIVE',
        failed: true,
        bankInstruction: 'Bank USSD service unreachable. Your order is saved; retry anytime via Check an order.',
      };
    }
  }

  const sandboxSig = crypto
    .createHmac('sha256', getWebhookSecret('FLUTTERWAVE'))
    .update(`${paymentReference}:${totalKobo}`)
    .digest('hex');

  const nairaTotal = `N${Math.round(totalKobo / 100).toLocaleString('en-NG')}`;
  return {
    provider: 'FLUTTERWAVE',
    reference: paymentReference,
    orderNumber: order.order_number,
    amountKobo: totalKobo,
    bankCode: bank.code,
    bankLabel: bank.label,
    mode: 'SANDBOX',
    failed: false,
    bankInstruction: `SANDBOX TEST: Dial ${bank.dialHint} or confirm ${paymentReference} (${nairaTotal})`,
    sandboxVerificationToken: sandboxSig,
  };
}

export async function verifyAndProcessPaymentWebhook(params: {
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  eventId: string;
  reference: string;
  amountKobo: number;
  gatewayTransactionId: string;
  status: 'successful' | 'failed';
  signatureHeader?: string;
  rawBody?: string;
  requestId?: string;
}): Promise<{ idempotentDuplicate: boolean; orderStatus: string; paymentStatus: string }> {
  const secret = getWebhookSecret(params.provider);

  const expectedSandboxHmac = crypto
    .createHmac('sha256', secret)
    .update(`${params.reference}:${params.amountKobo}`)
    .digest('hex');

  const sig = params.signatureHeader?.trim() || '';
  const isLiveFlwMatch = params.provider === 'FLUTTERWAVE' && sig === secret;
  const isLivePaystackMatch =
    params.provider === 'PAYSTACK' &&
    Boolean(params.rawBody) &&
    sig === crypto.createHmac('sha512', secret).update(params.rawBody!).digest('hex');
  const isSandboxMatch = sig === expectedSandboxHmac;

  if (!isLiveFlwMatch && !isLivePaystackMatch && !isSandboxMatch) {
    throw new UnauthorizedError('Invalid payment webhook signature.');
  }

  const outcome = await withTransaction(async (tx) => {
    const duplicate = await tx.queryOne<{ id: string }>(
      'SELECT id FROM payment_webhook_events WHERE event_id = $1 LIMIT 1',
      [params.eventId],
    );

    const order = await tx.queryOne<{
      id: string;
      order_number: string;
      customer_id: string;
      total_kobo: number;
      status: string;
      payment_status: string;
      organisation_id: string;
      business_name: string;
    }>(
      `SELECT o.id, o.order_number, o.customer_id, o.total_kobo, o.status, o.payment_status, b.organisation_id, b.name AS business_name
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.payment_reference = $1 LIMIT 1`,
      [params.reference],
    );

    if (!order) throw new NotFoundError('Referenced order not found.');

    if (duplicate) {
      return {
        idempotentDuplicate: true,
        orderStatus: order.status,
        paymentStatus: order.payment_status,
        staffIds: [] as string[],
        order,
      };
    }

    const totalKobo = toInt(order.total_kobo);
    const nowIso = new Date().toISOString();
    await tx.execute(
      `INSERT INTO payment_webhook_events (id, provider, event_id, reference, payload_json, verified, processed_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, TRUE, $6)`,
      [
        crypto.randomUUID(),
        params.provider,
        params.eventId,
        params.reference,
        JSON.stringify({ reference: params.reference, amountKobo: params.amountKobo, status: params.status }),
        nowIso,
      ],
    );

    if (params.status === 'successful' && params.amountKobo < totalKobo) {
      throw new ConflictError('Webhook amount does not match server-calculated order total.');
    }

    if (params.status === 'successful') {
      await tx.execute(
        "UPDATE payments SET status = 'PAID', gateway_transaction_id = $1, updated_at = $2 WHERE order_id = $3",
        [params.gatewayTransactionId, nowIso, order.id],
      );
      await tx.execute("UPDATE orders SET payment_status = 'PAID', updated_at = $1 WHERE id = $2", [
        nowIso,
        order.id,
      ]);
      await tx.execute(
        'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [
          crypto.randomUUID(),
          order.id,
          order.status,
          `Payment verified by ${params.provider} webhook (${params.gatewayTransactionId}).`,
          'Payment Gateway',
          nowIso,
        ],
      );

      const staffRes = await tx.query<{ user_id: string }>(
        'SELECT user_id FROM organisation_memberships WHERE organisation_id = $1',
        [order.organisation_id],
      );

      return {
        idempotentDuplicate: false,
        orderStatus: order.status,
        paymentStatus: 'PAID',
        staffIds: staffRes.rows.map((s) => s.user_id),
        order,
      };
    }

    await tx.execute("UPDATE payments SET status = 'FAILED', updated_at = $1 WHERE order_id = $2", [nowIso, order.id]);
    await tx.execute("UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED', updated_at = $1 WHERE id = $2", [
      nowIso,
      order.id,
    ]);
    return {
      idempotentDuplicate: false,
      orderStatus: 'PAYMENT_FAILED',
      paymentStatus: 'FAILED',
      staffIds: [] as string[],
      order,
    };
  });

  if (!outcome.idempotentDuplicate && outcome.paymentStatus === 'PAID') {
    for (const userId of outcome.staffIds) {
      await createNotificationSafe({
        userId,
        title: `Paid order ${outcome.order.order_number}`,
        message: 'Verified payment received. Ready for team review and acceptance.',
        category: 'ORDER',
      });
    }
    await createNotificationSafe({
      userId: outcome.order.customer_id,
      title: `Payment confirmed for ${outcome.order.order_number}`,
      message: `Lovely! Your order is in — ${outcome.order.business_name} has received it.`,
      category: 'ORDER',
    });

    await trackAnalyticsEvent('payment_verified', 'CUSTOMER', {
      provider: params.provider,
      amountKobo: toInt(outcome.order.total_kobo),
    });

    await recordAuditLogSafe({
      actorId: outcome.order.customer_id,
      actorRole: 'SYSTEM',
      action: 'PAYMENT_CONFIRMED',
      entityType: 'ORDER',
      entityId: outcome.order.id,
      requestId: params.requestId,
      details: `Payment confirmed via ${params.provider} for ${outcome.order.order_number}`,
      metadata: { provider: params.provider, reference: params.reference },
    });
  }

  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus,
  };
}

export async function refundOrderPayment(
  actor: AuthUser,
  orderId: string,
  reason: string,
  requestId?: string,
): Promise<{ status: string }> {
  const nowIso = new Date().toISOString();
  const order = await withTransaction(async (tx) => {
    const found = await tx.queryOne<{
      id: string;
      order_number: string;
      customer_id: string;
      payment_status: string;
    }>('SELECT id, order_number, customer_id, payment_status FROM orders WHERE id = $1 LIMIT 1', [orderId]);
    if (!found) throw new NotFoundError('Order not found.');
    if (found.payment_status !== 'PAID') {
      throw new ConflictError('Only paid orders can be refunded.');
    }

    await tx.execute("UPDATE payments SET status = 'REFUNDED', updated_at = $1 WHERE order_id = $2", [
      nowIso,
      orderId,
    ]);
    await tx.execute("UPDATE orders SET payment_status = 'REFUNDED', status = 'CANCELLED', updated_at = $1 WHERE id = $2", [
      nowIso,
      orderId,
    ]);
    await recordAuditLogSafe(
      {
        actor,
        action: 'PAYMENT_REFUNDED',
        entityType: 'ORDER',
        entityId: orderId,
        requestId,
        details: reason,
      },
      tx,
    );
    return found;
  });

  await createNotificationSafe({
    userId: order.customer_id,
    title: `Refund processed for ${order.order_number}`,
    message: reason,
    category: 'ORDER',
  });

  return { status: 'REFUNDED' };
}
