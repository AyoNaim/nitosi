import crypto from 'node:crypto';
import {
  getAppBaseUrl,
  getAppEnvironment,
  getRequiredSessionSecret,
  isProductionLikeRuntime,
} from '../config/env';
import { getDb, toBool, toInt, withTransaction } from '../db/client';
import type { AuthUser } from '../../shared/types';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../middleware/errorHandler';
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

export interface PaymentVerificationResult {
  idempotentDuplicate: boolean;
  orderId: string;
  orderNumber: string;
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  reference: string;
  orderStatus: string;
  paymentStatus: string;
  message?: string;
}

function generatePaymentReference(provider: 'FLUTTERWAVE' | 'PAYSTACK'): string {
  const prefix = provider === 'FLUTTERWAVE' ? 'FLW' : 'PSK';
  const timePart = Date.now().toString(36).toUpperCase().slice(-4);
  const randPart = crypto.randomInt(1000, 9999);
  return `${prefix}-NIT-${timePart}${randPart}`;
}

export function canUseSandboxPaymentFallback(): boolean {
  if (getAppEnvironment() === 'test') {
    return true;
  }
  if (!isProductionLikeRuntime() && process.env.NITOSI_PAYMENT_MODE?.trim().toUpperCase() === 'SANDBOX') {
    return true;
  }
  return false;
}

function resolveCheckoutOrigin(requestOrigin?: string): string {
  if (requestOrigin) {
    try {
      const parsed = new URL(requestOrigin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Fall back below
    }
  }
  return getAppBaseUrl() || 'http://localhost:3000';
}

function resolveGatewayCustomerEmail(customer: Pick<AuthUser, 'id' | 'email'>): string {
  const raw = customer.email?.trim() || '';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return raw;
  }
  const cleanId = customer.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'guest';
  return `customer-${cleanId}@nitosi.ng`;
}

export function sanitizeHttpsCheckoutUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function timingSafeHexOrStringEqual(actual: string, expected: string): boolean {
  if (!actual || !expected) return false;
  const aBuf = Buffer.from(actual, 'utf8');
  const bBuf = Buffer.from(expected, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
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
  options?: {
    requestOrigin?: string;
    fetchFn?: typeof fetch;
  },
): Promise<PaymentInitializationResult> {
  const cleanOrderId = orderId.trim();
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
    [cleanOrderId],
  );

  if (!order) throw new NotFoundError('Order not found.');
  if (order.customer_id !== customer.id) throw new ForbiddenError('Cannot initialize payment for another customer.');
  if (order.payment_status === 'PAID') throw new ConflictError('Order is already paid.');

  const totalKobo = toInt(order.total_kobo);
  if (totalKobo <= 0) {
    throw new ConflictError('Order total must be greater than zero to initialize payment.');
  }

  const provider = overrideProvider || order.payment_provider;
  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();

  if (provider === 'FLUTTERWAVE' && !flwKey && !canUseSandboxPaymentFallback()) {
    throw new ServiceUnavailableError(
      'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'Flutterwave checkout is not configured on the server. Set FLW_SECRET_KEY in environment variables.',
    );
  }
  if (provider === 'PAYSTACK' && !paystackKey && !canUseSandboxPaymentFallback()) {
    throw new ServiceUnavailableError(
      'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'Paystack checkout is not configured on the server. Set PAYSTACK_SECRET_KEY in environment variables.',
    );
  }

  const shouldRotateReference =
    order.payment_status !== 'PENDING' ||
    order.status === 'PAYMENT_FAILED' ||
    provider !== order.payment_provider;

  const paymentReference = shouldRotateReference
    ? generatePaymentReference(provider)
    : order.payment_reference;

  const restoredStatus =
    order.status === 'PAYMENT_FAILED'
      ? toBool(order.requires_prescription_validation)
        ? 'AWAITING_PRESCRIPTION_VERIFICATION'
        : toBool(order.requires_pharmacist_confirmation)
          ? 'AWAITING_PHARMACY_CONFIRMATION'
          : 'PENDING'
      : order.status;

  const fetchImpl = options?.fetchFn || fetch;
  const appOrigin = resolveCheckoutOrigin(options?.requestOrigin);
  const customerEmail = resolveGatewayCustomerEmail(customer);
  const callbackUrl = `${appOrigin}/?payment_provider=${provider}&payment_ref=${encodeURIComponent(paymentReference)}&order_id=${encodeURIComponent(cleanOrderId)}`;

  let liveCheckoutUrl: string | null = null;

  if (provider === 'FLUTTERWAVE' && flwKey) {
    try {
      const resp = await fetchImpl('https://api.flutterwave.com/v3/payments', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${flwKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tx_ref: paymentReference,
          amount: Number((totalKobo / 100).toFixed(2)),
          currency: 'NGN',
          redirect_url: callbackUrl,
          customer: {
            email: customerEmail,
            name: customer.fullName,
            phonenumber: customer.phone || '',
          },
          meta: {
            orderId: cleanOrderId,
            orderNumber: order.order_number,
            customerId: customer.id,
          },
          customizations: {
            title: 'Nítòsí Osogbo Order',
            description: `Order ${order.order_number}`,
          },
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        data?: { link?: string };
      };
      const checkoutUrl = sanitizeHttpsCheckoutUrl(json.data?.link);
      if (!resp.ok || json.status !== 'success' || !checkoutUrl) {
        throw new AppError(
          502,
          'PAYMENT_GATEWAY_ERROR',
          json.message || 'Flutterwave could not initialize this payment session. Please try again.',
        );
      }
      liveCheckoutUrl = checkoutUrl;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        502,
        'PAYMENT_GATEWAY_ERROR',
        'Unable to reach Flutterwave payment gateway right now. Please try again.',
      );
    }
  } else if (provider === 'PAYSTACK' && paystackKey) {
    try {
      const resp = await fetchImpl('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reference: paymentReference,
          amount: totalKobo,
          currency: 'NGN',
          email: customerEmail,
          callback_url: callbackUrl,
          metadata: {
            orderId: cleanOrderId,
            orderNumber: order.order_number,
            customerId: customer.id,
          },
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string };
      };
      const checkoutUrl = sanitizeHttpsCheckoutUrl(json.data?.authorization_url);
      if (!resp.ok || !json.status || !checkoutUrl) {
        throw new AppError(
          502,
          'PAYMENT_GATEWAY_ERROR',
          json.message || 'Paystack could not initialize this payment session. Please try again.',
        );
      }
      liveCheckoutUrl = checkoutUrl;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        502,
        'PAYMENT_GATEWAY_ERROR',
        'Unable to reach Paystack payment gateway right now. Please try again.',
      );
    }
  }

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
      [provider, paymentReference, restoredStatus, nowIso, cleanOrderId],
    );

    await tx.execute(
      `UPDATE payments
       SET status = 'INITIALIZED',
           provider = $1,
           reference = $2,
           updated_at = $3
       WHERE order_id = $4`,
      [provider, paymentReference, nowIso, cleanOrderId],
    );
  });

  await recordAuditLogSafe({
    actor: customer,
    action: 'PAYMENT_INITIALIZED',
    entityType: 'ORDER',
    entityId: cleanOrderId,
    requestId,
    details: `Payment initialized via ${provider} for ${order.order_number}`,
    metadata: { provider, reference: paymentReference, amountKobo: totalKobo },
  });

  if (liveCheckoutUrl) {
    return {
      provider,
      reference: paymentReference,
      amountKobo: totalKobo,
      currency: 'NGN',
      mode: 'LIVE',
      checkoutUrl: liveCheckoutUrl,
    };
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
    order.payment_provider === 'FLUTTERWAVE' && order.payment_status === 'PENDING'
      ? order.payment_reference
      : generatePaymentReference('FLUTTERWAVE');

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
          amount: Number((totalKobo / 100).toFixed(2)),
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

async function recordVerifiedPaymentOutcome(params: {
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  eventId: string;
  reference: string;
  amountKobo: number;
  gatewayTransactionId: string;
  status: 'successful' | 'failed';
  verificationSource: 'WEBHOOK' | 'GATEWAY_VERIFY';
  requestId?: string;
}): Promise<{
  idempotentDuplicate: boolean;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  paymentStatus: string;
}> {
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

    if (duplicate || (params.status === 'successful' && order.payment_status === 'PAID')) {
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
        JSON.stringify({
          reference: params.reference,
          amountKobo: params.amountKobo,
          status: params.status,
          source: params.verificationSource,
        }),
        nowIso,
      ],
    );

    if (params.status === 'successful' && params.amountKobo < totalKobo) {
      throw new ConflictError('Payment amount does not match server-calculated order total.');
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
          `Payment verified via ${params.provider} (${params.gatewayTransactionId}).`,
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
    await tx.execute(
      "UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED', updated_at = $1 WHERE id = $2",
      [nowIso, order.id],
    );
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
      details: `Payment confirmed via ${params.provider} (${params.verificationSource}) for ${outcome.order.order_number}`,
      metadata: { provider: params.provider, reference: params.reference },
    });
  }

  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderId: outcome.order.id,
    orderNumber: outcome.order.order_number,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus,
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
  const sig = params.signatureHeader?.trim() || '';
  const flwWebhookSecret = process.env.FLW_WEBHOOK_HASH?.trim() || '';
  const paystackSecret = process.env.PAYSTACK_SECRET_KEY?.trim() || '';

  const isLiveFlwMatch =
    params.provider === 'FLUTTERWAVE' &&
    Boolean(flwWebhookSecret) &&
    timingSafeHexOrStringEqual(sig, flwWebhookSecret);

  const isLivePaystackMatch =
    params.provider === 'PAYSTACK' &&
    Boolean(paystackSecret) &&
    Boolean(params.rawBody) &&
    timingSafeHexOrStringEqual(
      sig,
      crypto.createHmac('sha512', paystackSecret).update(params.rawBody!).digest('hex'),
    );

  const sandboxAllowed =
    canUseSandboxPaymentFallback() ||
    (params.provider === 'FLUTTERWAVE' ? !flwWebhookSecret : !paystackSecret);

  const expectedSandboxHmac = crypto
    .createHmac('sha256', getWebhookSecret(params.provider))
    .update(`${params.reference}:${params.amountKobo}`)
    .digest('hex');

  const isSandboxMatch = sandboxAllowed && timingSafeHexOrStringEqual(sig, expectedSandboxHmac);

  if (!isLiveFlwMatch && !isLivePaystackMatch && !isSandboxMatch) {
    throw new UnauthorizedError('Invalid payment webhook signature.');
  }

  const outcome = await recordVerifiedPaymentOutcome({
    provider: params.provider,
    eventId: params.eventId,
    reference: params.reference,
    amountKobo: params.amountKobo,
    gatewayTransactionId: params.gatewayTransactionId,
    status: params.status,
    verificationSource: 'WEBHOOK',
    requestId: params.requestId,
  });

  return {
    idempotentDuplicate: outcome.idempotentDuplicate,
    orderStatus: outcome.orderStatus,
    paymentStatus: outcome.paymentStatus,
  };
}

export async function verifyOrderPaymentWithGateway(
  actor: AuthUser,
  input: {
    reference: string;
    orderId?: string;
    provider?: 'FLUTTERWAVE' | 'PAYSTACK';
    transactionId?: string;
    gatewayStatus?: string;
  },
  requestId?: string,
  options?: { fetchFn?: typeof fetch },
): Promise<PaymentVerificationResult> {
  const cleanRef = input.reference.trim();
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
  }>(
    `SELECT id, customer_id, order_number, total_kobo, status, payment_status, payment_provider, payment_reference
     FROM orders
     WHERE payment_reference = $1
     LIMIT 1`,
    [cleanRef],
  );

  if (!order) {
    throw new NotFoundError('Payment reference not found.');
  }
  if (input.orderId && input.orderId.trim() !== order.id) {
    throw new ConflictError('Payment reference does not match the specified order.');
  }
  if (actor.role !== 'ADMIN' && order.customer_id !== actor.id) {
    throw new ForbiddenError('Cannot verify payment for another customer’s order.');
  }

  const provider = input.provider || order.payment_provider;

  if (order.payment_status === 'PAID') {
    return {
      idempotentDuplicate: true,
      orderId: order.id,
      orderNumber: order.order_number,
      provider,
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: 'PAID',
    };
  }

  const fetchImpl = options?.fetchFn || fetch;

  if (provider === 'PAYSTACK') {
    const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!paystackKey) {
      throw new ServiceUnavailableError(
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        'Paystack verification is not configured on the server. Set PAYSTACK_SECRET_KEY.',
      );
    }

    let json: {
      status?: boolean;
      message?: string;
      data?: {
        id?: string | number;
        status?: string;
        reference?: string;
        amount?: number;
        currency?: string;
      };
    };
    try {
      const resp = await fetchImpl(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(order.payment_reference)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${paystackKey}` },
        },
      );
      json = (await resp.json().catch(() => ({}))) as typeof json;
      if (!resp.ok || !json.status || !json.data) {
        throw new AppError(
          502,
          'PAYMENT_GATEWAY_ERROR',
          json.message || 'Could not verify transaction with Paystack.',
        );
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Unable to reach Paystack verification endpoint.');
    }

    if (json.data.reference && json.data.reference !== order.payment_reference) {
      throw new ConflictError('Gateway verification reference mismatch.');
    }
    if (json.data.currency && json.data.currency.toUpperCase() !== 'NGN') {
      throw new ConflictError('Unsupported payment currency returned by Paystack.');
    }

    const txStatus = String(json.data.status || '').toLowerCase();
    if (txStatus === 'success') {
      const result = await recordVerifiedPaymentOutcome({
        provider: 'PAYSTACK',
        eventId: `verify:PAYSTACK:${order.payment_reference}:${json.data.id ?? 'ok'}`,
        reference: order.payment_reference,
        amountKobo: toInt(json.data.amount),
        gatewayTransactionId: String(json.data.id || order.payment_reference),
        status: 'successful',
        verificationSource: 'GATEWAY_VERIFY',
        requestId,
      });
      return {
        idempotentDuplicate: result.idempotentDuplicate,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        provider: 'PAYSTACK',
        reference: order.payment_reference,
        orderStatus: result.orderStatus,
        paymentStatus: result.paymentStatus,
      };
    }

    if (txStatus === 'failed' || txStatus === 'reversed') {
      const result = await recordVerifiedPaymentOutcome({
        provider: 'PAYSTACK',
        eventId: `verify:PAYSTACK:${order.payment_reference}:failed:${json.data.id ?? '0'}`,
        reference: order.payment_reference,
        amountKobo: toInt(json.data.amount),
        gatewayTransactionId: String(json.data.id || order.payment_reference),
        status: 'failed',
        verificationSource: 'GATEWAY_VERIFY',
        requestId,
      });
      return {
        idempotentDuplicate: result.idempotentDuplicate,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        provider: 'PAYSTACK',
        reference: order.payment_reference,
        orderStatus: result.orderStatus,
        paymentStatus: result.paymentStatus,
        message: 'Paystack reported that this payment attempt failed.',
      };
    }

    return {
      idempotentDuplicate: false,
      orderId: order.id,
      orderNumber: order.order_number,
      provider: 'PAYSTACK',
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: order.payment_status,
      message: 'Payment has not been completed at Paystack yet. You can complete or retry payment anytime.',
    };
  }

  // FLUTTERWAVE
  const flwKey = process.env.FLW_SECRET_KEY?.trim();
  if (!flwKey) {
    throw new ServiceUnavailableError(
      'PAYMENT_GATEWAY_NOT_CONFIGURED',
      'Flutterwave verification is not configured on the server. Set FLW_SECRET_KEY.',
    );
  }

  if (input.gatewayStatus?.toLowerCase() === 'cancelled') {
    return {
      idempotentDuplicate: false,
      orderId: order.id,
      orderNumber: order.order_number,
      provider: 'FLUTTERWAVE',
      reference: order.payment_reference,
      orderStatus: order.status,
      paymentStatus: order.payment_status,
      message: 'Checkout was cancelled before payment completed. Your order stays saved so you can retry anytime.',
    };
  }

  const cleanTxId = input.transactionId?.trim();
  const verifyUrl =
    cleanTxId && /^[A-Za-z0-9_-]+$/.test(cleanTxId)
      ? `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(cleanTxId)}/verify`
      : `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(order.payment_reference)}`;

  let flwJson: {
    status?: string;
    message?: string;
    data?: {
      id?: string | number;
      tx_ref?: string;
      status?: string;
      amount?: number | string;
      charged_amount?: number | string;
      currency?: string;
    };
  };
  try {
    const resp = await fetchImpl(verifyUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${flwKey}` },
    });
    flwJson = (await resp.json().catch(() => ({}))) as typeof flwJson;
    if (!resp.ok || flwJson.status !== 'success' || !flwJson.data) {
      throw new AppError(
        502,
        'PAYMENT_GATEWAY_ERROR',
        flwJson.message || 'Could not verify transaction with Flutterwave.',
      );
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', 'Unable to reach Flutterwave verification endpoint.');
  }

  if (flwJson.data.tx_ref && flwJson.data.tx_ref !== order.payment_reference) {
    throw new ConflictError('Gateway verification reference mismatch.');
  }
  if (flwJson.data.currency && flwJson.data.currency.toUpperCase() !== 'NGN') {
    throw new ConflictError('Unsupported payment currency returned by Flutterwave.');
  }

  const paidMajor = Number(flwJson.data.charged_amount ?? flwJson.data.amount ?? 0);
  const paidKobo = Number.isFinite(paidMajor) ? Math.round(paidMajor * 100) : 0;
  const txStatus = String(flwJson.data.status || '').toLowerCase();

  if (txStatus === 'successful') {
    const result = await recordVerifiedPaymentOutcome({
      provider: 'FLUTTERWAVE',
      eventId: `verify:FLUTTERWAVE:${order.payment_reference}:${flwJson.data.id ?? 'ok'}`,
      reference: order.payment_reference,
      amountKobo: paidKobo,
      gatewayTransactionId: String(flwJson.data.id || order.payment_reference),
      status: 'successful',
      verificationSource: 'GATEWAY_VERIFY',
      requestId,
    });
    return {
      idempotentDuplicate: result.idempotentDuplicate,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      provider: 'FLUTTERWAVE',
      reference: order.payment_reference,
      orderStatus: result.orderStatus,
      paymentStatus: result.paymentStatus,
    };
  }

  if (txStatus === 'failed') {
    const result = await recordVerifiedPaymentOutcome({
      provider: 'FLUTTERWAVE',
      eventId: `verify:FLUTTERWAVE:${order.payment_reference}:failed:${flwJson.data.id ?? '0'}`,
      reference: order.payment_reference,
      amountKobo: paidKobo,
      gatewayTransactionId: String(flwJson.data.id || order.payment_reference),
      status: 'failed',
      verificationSource: 'GATEWAY_VERIFY',
      requestId,
    });
    return {
      idempotentDuplicate: result.idempotentDuplicate,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      provider: 'FLUTTERWAVE',
      reference: order.payment_reference,
      orderStatus: result.orderStatus,
      paymentStatus: result.paymentStatus,
      message: 'Flutterwave reported that this payment attempt failed.',
    };
  }

  return {
    idempotentDuplicate: false,
    orderId: order.id,
    orderNumber: order.order_number,
    provider: 'FLUTTERWAVE',
    reference: order.payment_reference,
    orderStatus: order.status,
    paymentStatus: order.payment_status,
    message: 'Payment has not been completed at Flutterwave yet. You can complete or retry payment anytime.',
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
