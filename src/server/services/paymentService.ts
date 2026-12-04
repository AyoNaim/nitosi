import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import type { AuthUser } from '../../shared/types';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../middleware/errorHandler';
import { createNotificationSafe } from './jobScheduler';
import { trackAnalyticsEvent } from './analyticsService';

export interface PaymentInitializationResult {
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  reference: string;
  amountKobo: number;
  currency: 'NGN';
  mode: 'LIVE' | 'SANDBOX';
  checkoutUrl: string | null;
  sandboxVerificationToken?: string;
}

const SANDBOX_WEBHOOK_SECRET = crypto.randomBytes(24).toString('hex');

export function getWebhookSecret(provider: 'FLUTTERWAVE' | 'PAYSTACK'): string {
  if (provider === 'FLUTTERWAVE') {
    return process.env.FLW_WEBHOOK_HASH?.trim() || SANDBOX_WEBHOOK_SECRET;
  }
  return process.env.PAYSTACK_SECRET_KEY?.trim() || SANDBOX_WEBHOOK_SECRET;
}

export async function initializeOrderPayment(
  customer: AuthUser,
  orderId: string,
  overrideProvider?: 'FLUTTERWAVE' | 'PAYSTACK',
): Promise<PaymentInitializationResult> {
  const db = getDb();
  const order = db
    .prepare(
      `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
              payment_provider, payment_reference, requires_pharmacist_confirmation, requires_prescription_validation
       FROM orders WHERE id = ? LIMIT 1`,
    )
    .get(orderId) as
    | {
        id: string;
        customer_id: string;
        order_number: string;
        total_kobo: number;
        status: string;
        payment_status: string;
        payment_provider: 'FLUTTERWAVE' | 'PAYSTACK';
        payment_reference: string;
        requires_pharmacist_confirmation: number;
        requires_prescription_validation: number;
      }
    | undefined;

  if (!order) throw new NotFoundError('Order not found.');
  if (order.customer_id !== customer.id) throw new ForbiddenError('Cannot initialize payment for another customer.');
  if (order.payment_status === 'PAID') throw new ConflictError('Order is already paid.');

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
      ? order.requires_prescription_validation === 1
        ? 'AWAITING_PRESCRIPTION_VERIFICATION'
        : order.requires_pharmacist_confirmation === 1
          ? 'AWAITING_PHARMACY_CONFIRMATION'
          : 'PENDING'
      : order.status;

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE orders
     SET payment_status = 'INITIALIZED',
         payment_provider = ?,
         payment_reference = ?,
         status = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(provider, paymentReference, restoredStatus, nowIso, orderId);

  db.prepare(
    `UPDATE payments
     SET status = 'INITIALIZED',
         provider = ?,
         reference = ?,
         updated_at = ?
     WHERE order_id = ?`,
  ).run(provider, paymentReference, nowIso, orderId);

  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();

  if (provider === 'FLUTTERWAVE' && flwKey) {
    try {
      const resp = await fetch('https://api.flutterwave.com/v3/payments', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${flwKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          amount: Math.round(order.total_kobo / 100),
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
          amountKobo: order.total_kobo,
          currency: 'NGN',
          mode: 'LIVE',
          checkoutUrl: json.data.link,
        };
      }
    } catch {
      // Fall back cleanly if outbound network unreachable
    }
  }

  if (provider === 'PAYSTACK' && paystackKey) {
    try {
      const resp = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reference: paymentReference,
          amount: order.total_kobo,
          currency: 'NGN',
          email: customer.email,
        }),
      });
      const json = (await resp.json()) as { status?: boolean; data?: { authorization_url?: string } };
      if (resp.ok && json.status && json.data?.authorization_url) {
        return {
          provider: 'PAYSTACK',
          reference: paymentReference,
          amountKobo: order.total_kobo,
          currency: 'NGN',
          mode: 'LIVE',
          checkoutUrl: json.data.authorization_url,
        };
      }
    } catch {
      // Fall back cleanly
    }
  }

  // Server-signed sandbox verification token (client cannot forge webhook without server HMAC)
  const sandboxSig = crypto
    .createHmac('sha256', getWebhookSecret(provider))
    .update(`${paymentReference}:${order.total_kobo}`)
    .digest('hex');

  return {
    provider,
    reference: paymentReference,
    amountKobo: order.total_kobo,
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

  const order = db
    .prepare(
      `SELECT id, customer_id, order_number, total_kobo, status, payment_status,
              payment_provider, payment_reference
       FROM orders WHERE id = ? LIMIT 1`,
    )
    .get(params.orderId) as
    | {
        id: string;
        customer_id: string;
        order_number: string;
        total_kobo: number;
        status: string;
        payment_status: string;
        payment_provider: 'FLUTTERWAVE' | 'PAYSTACK';
        payment_reference: string;
      }
    | undefined;

  if (!order) throw new NotFoundError('Order not found.');
  if (order.customer_id !== params.customerId) {
    throw new ForbiddenError('Cannot initialize USSD payment for another customer.');
  }
  if (order.payment_status === 'PAID') {
    throw new ConflictError('Order is already paid.');
  }

  const paymentReference =
    order.payment_provider === 'FLUTTERWAVE' && order.payment_status !== 'FAILED'
      ? order.payment_reference
      : `FLW-NIT-${crypto.randomInt(100000, 999999)}`;

  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE orders
     SET payment_status = 'INITIALIZED',
         payment_provider = 'FLUTTERWAVE',
         payment_reference = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(paymentReference, nowIso, order.id);

  db.prepare(
    `UPDATE payments
     SET status = 'INITIALIZED',
         provider = 'FLUTTERWAVE',
         reference = ?,
         updated_at = ?
     WHERE order_id = ?`,
  ).run(paymentReference, nowIso, order.id);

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
          amount: Math.round(order.total_kobo / 100),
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
          amountKobo: order.total_kobo,
          bankCode: bank.code,
          bankLabel: bank.label,
          mode: 'LIVE',
          failed: false,
          bankInstruction: note,
        };
      }

      // Live gateway returned error: keep order unpaid and record failed attempt cleanly
      db.prepare("UPDATE orders SET payment_status = 'FAILED', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        order.id,
      );
      db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(
        new Date().toISOString(),
        order.id,
      );

      return {
        provider: 'FLUTTERWAVE',
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: order.total_kobo,
        bankCode: bank.code,
        bankLabel: bank.label,
        mode: 'LIVE',
        failed: true,
        bankInstruction: json.message || 'Bank USSD prompt failed. Please try another bank.',
      };
    } catch {
      db.prepare("UPDATE orders SET payment_status = 'FAILED', updated_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        order.id,
      );
      db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(
        new Date().toISOString(),
        order.id,
      );

      return {
        provider: 'FLUTTERWAVE',
        reference: paymentReference,
        orderNumber: order.order_number,
        amountKobo: order.total_kobo,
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
    .update(`${paymentReference}:${order.total_kobo}`)
    .digest('hex');

  const nairaTotal = `N${Math.round(order.total_kobo / 100).toLocaleString('en-NG')}`;
  return {
    provider: 'FLUTTERWAVE',
    reference: paymentReference,
    orderNumber: order.order_number,
    amountKobo: order.total_kobo,
    bankCode: bank.code,
    bankLabel: bank.label,
    mode: 'SANDBOX',
    failed: false,
    bankInstruction: `SANDBOX TEST: Dial ${bank.dialHint} or confirm ${paymentReference} (${nairaTotal})`,
    sandboxVerificationToken: sandboxSig,
  };
}

export function verifyAndProcessPaymentWebhook(params: {
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  eventId: string;
  reference: string;
  amountKobo: number;
  gatewayTransactionId: string;
  status: 'successful' | 'failed';
  signatureHeader?: string;
  rawBody?: string;
}): { idempotentDuplicate: boolean; orderStatus: string; paymentStatus: string } {
  const secret = getWebhookSecret(params.provider);

  // Verify signature: either real Flutterwave verif-hash / Paystack HMAC-SHA512 OR server-issued sandbox HMAC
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

  return withTransaction((db) => {
    const duplicate = db
      .prepare('SELECT id FROM payment_webhook_events WHERE event_id = ? LIMIT 1')
      .get(params.eventId) as { id: string } | undefined;

    const order = db
      .prepare(
        `SELECT o.id, o.order_number, o.customer_id, o.total_kobo, o.status, o.payment_status, b.organisation_id, b.name as business_name
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.payment_reference = ? LIMIT 1`,
      )
      .get(params.reference) as
      | {
          id: string;
          order_number: string;
          customer_id: string;
          total_kobo: number;
          status: string;
          payment_status: string;
          organisation_id: string;
          business_name: string;
        }
      | undefined;

    if (!order) throw new NotFoundError('Referenced order not found.');

    if (duplicate) {
      return {
        idempotentDuplicate: true,
        orderStatus: order.status,
        paymentStatus: order.payment_status,
      };
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO payment_webhook_events (id, provider, event_id, reference, payload_json, verified, processed_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      crypto.randomUUID(),
      params.provider,
      params.eventId,
      params.reference,
      JSON.stringify({ reference: params.reference, amountKobo: params.amountKobo, status: params.status }),
      nowIso,
    );

    // Server amount verification check
    if (params.status === 'successful' && params.amountKobo < order.total_kobo) {
      throw new ConflictError('Webhook amount does not match server-calculated order total.');
    }

    if (params.status === 'successful') {
      db.prepare("UPDATE payments SET status = 'PAID', gateway_transaction_id = ?, updated_at = ? WHERE order_id = ?").run(
        params.gatewayTransactionId,
        nowIso,
        order.id,
      );
      db.prepare("UPDATE orders SET payment_status = 'PAID', updated_at = ? WHERE id = ?").run(nowIso, order.id);
      db.prepare(
        'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        crypto.randomUUID(),
        order.id,
        order.status,
        `Payment verified by ${params.provider} webhook (${params.gatewayTransactionId}).`,
        'Payment Gateway',
        nowIso,
      );

      const staff = db
        .prepare('SELECT user_id FROM organisation_memberships WHERE organisation_id = ?')
        .all(order.organisation_id) as { user_id: string }[];
      for (const m of staff) {
        createNotificationSafe({
          userId: m.user_id,
          title: `Paid order ${order.order_number}`,
          message: `Verified payment received. Ready for team review and acceptance.`,
          category: 'ORDER',
        });
      }
      createNotificationSafe({
        userId: order.customer_id,
        title: `Payment confirmed for ${order.order_number}`,
        message: `Lovely! Your order is in — ${order.business_name} has received it.`,
        category: 'ORDER',
      });

      trackAnalyticsEvent('payment_verified', 'CUSTOMER', {
        provider: params.provider,
        amountKobo: order.total_kobo,
      });

      return { idempotentDuplicate: false, orderStatus: order.status, paymentStatus: 'PAID' };
    }

    db.prepare("UPDATE payments SET status = 'FAILED', updated_at = ? WHERE order_id = ?").run(nowIso, order.id);
    db.prepare("UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED', updated_at = ? WHERE id = ?").run(
      nowIso,
      order.id,
    );
    return { idempotentDuplicate: false, orderStatus: 'PAYMENT_FAILED', paymentStatus: 'FAILED' };
  });
}

export function refundOrderPayment(actor: AuthUser, orderId: string, reason: string): { status: string } {
  const nowIso = new Date().toISOString();
  return withTransaction((db) => {
    const order = db
      .prepare('SELECT id, order_number, customer_id, payment_status FROM orders WHERE id = ? LIMIT 1')
      .get(orderId) as { id: string; order_number: string; customer_id: string; payment_status: string } | undefined;
    if (!order) throw new NotFoundError('Order not found.');
    if (order.payment_status !== 'PAID') {
      throw new ConflictError('Only paid orders can be refunded.');
    }

    db.prepare("UPDATE payments SET status = 'REFUNDED', updated_at = ? WHERE order_id = ?").run(nowIso, orderId);
    db.prepare("UPDATE orders SET payment_status = 'REFUNDED', status = 'CANCELLED', updated_at = ? WHERE id = ?").run(
      nowIso,
      orderId,
    );
    db.prepare(
      'INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      actor.id,
      actor.email,
      actor.role,
      'PAYMENT_REFUNDED',
      'ORDER',
      orderId,
      reason,
      nowIso,
    );
    createNotificationSafe({
      userId: order.customer_id,
      title: `Refund processed for ${order.order_number}`,
      message: reason,
      category: 'ORDER',
    });
    return { status: 'REFUNDED' };
  });
}
