import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTestDb, closeDb, getDb, type DbExecutor } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { createOrder } from '../src/server/services/orderService';
import {
  findInconsistentPaymentRecords,
  getGatewayDiagnostics,
  getSandboxWebhookSecret,
  initializeOrderPayment,
  initializeUssdBankCharge,
  reconcilePendingPayments,
  verifyAndProcessPaymentWebhook,
  verifyOrderPaymentWithGateway,
} from '../src/server/services/paymentService';
import {
  inspectGatewayCredential,
  sanitizeGatewaySecret,
} from '../src/server/config/env';
import {
  getConsumerDeliveryHeadline,
  isSafeHttpsCheckoutUrl,
} from '../src/client/lib/format';
import type { AuthUser, OrderRecord } from '../src/shared/types';

let pgDb: DbExecutor;
let server: http.Server;
let baseUrl: string;
let customerUser: AuthUser;
let secondCustomerUser: AuthUser;
let adminUser: AuthUser;
let restaurantId: string;
let menuItemId: string;

const envBackup: Record<string, string | undefined> = {};
const TRACKED_ENV_KEYS = [
  'PAYSTACK_SECRET_KEY',
  'FLW_SECRET_KEY',
  'FLW_WEBHOOK_HASH',
  'VITEST',
  'NODE_ENV',
  'NITOSI_PAYMENT_MODE',
];

function snapshotEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    envBackup[key] = process.env[key];
  }
}

function restoreEnv() {
  for (const key of TRACKED_ENV_KEYS) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
}

async function createFreshOrder(
  provider: 'PAYSTACK' | 'FLUTTERWAVE' = 'PAYSTACK',
  customer: AuthUser = customerUser,
): Promise<OrderRecord> {
  return createOrder(customer, {
    businessId: restaurantId,
    fulfilmentMethod: 'DELIVERY',
    deliveryArea: 'Oke-Fia',
    deliveryAddress: '24 Alekuwodo Street, Osogbo',
    deliveryInstructions: 'Call on arrival',
    paymentProvider: provider,
    items: [{ menuItemId, quantity: 1 }],
  });
}

async function getAuditAndSideEffectCounts(orderId: string, customerId: string) {
  const db = getDb();
  const [notifRes, analyticsRes, auditRes] = await Promise.all([
    db.queryOne<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = $1 AND title LIKE 'Payment confirmed%'",
      [customerId],
    ),
    db.queryOne<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM analytics_events WHERE event_name = 'payment_verified'",
    ),
    db.queryOne<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM audit_logs WHERE entity_id = $1 AND action = 'PAYMENT_INITIALIZED'",
      [orderId],
    ),
  ]);

  return {
    paymentConfirmNotifications: notifRes?.c ?? 0,
    paymentVerifiedAnalytics: analyticsRes?.c ?? 0,
    paymentInitAudits: auditRes?.c ?? 0,
  };
}

async function assertFailedInitStateIntegrity(params: {
  orderId: string;
  customerId: string;
  expectedProvider: 'PAYSTACK' | 'FLUTTERWAVE';
  expectedReference: string;
  expectedOrderPaymentStatus?: string;
  beforeCounts: {
    paymentConfirmNotifications: number;
    paymentVerifiedAnalytics: number;
    paymentInitAudits: number;
  };
}) {
  const db = getDb();
  const orderRow = (await db.queryOne<{
    payment_status: string;
    payment_provider: string;
    payment_reference: string;
  }>('SELECT payment_status, payment_provider, payment_reference FROM orders WHERE id = $1', [
    params.orderId,
  ]))!;
  const paymentRow = (await db.queryOne<{
    status: string;
    provider: string;
    reference: string;
  }>('SELECT status, provider, reference FROM payments WHERE order_id = $1', [params.orderId]))!;

  expect(orderRow.payment_status).not.toBe('INITIALIZED');
  expect(paymentRow.status).not.toBe('INITIALIZED');
  expect(orderRow.payment_status).not.toBe('PAID');
  expect(paymentRow.status).not.toBe('PAID');
  expect(orderRow.payment_provider).toBe(params.expectedProvider);
  expect(paymentRow.provider).toBe(params.expectedProvider);
  expect(orderRow.payment_reference).toBe(params.expectedReference);
  expect(paymentRow.reference).toBe(params.expectedReference);
  if (params.expectedOrderPaymentStatus) {
    expect(orderRow.payment_status).toBe(params.expectedOrderPaymentStatus);
    expect(paymentRow.status).toBe(params.expectedOrderPaymentStatus);
  }

  const afterCounts = await getAuditAndSideEffectCounts(params.orderId, params.customerId);
  expect(afterCounts.paymentConfirmNotifications).toBe(params.beforeCounts.paymentConfirmNotifications);
  expect(afterCounts.paymentVerifiedAnalytics).toBe(params.beforeCounts.paymentVerifiedAnalytics);
  expect(afterCounts.paymentInitAudits).toBe(params.beforeCounts.paymentInitAudits);
}

beforeAll(async () => {
  pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const ada = (await pgDb.queryOne<Record<string, unknown>>(
    "SELECT * FROM users WHERE LOWER(email) = 'ada.customer@nitosi.ng' LIMIT 1",
  ))!;
  customerUser = {
    id: String(ada.id),
    email: String(ada.email),
    fullName: String(ada.full_name),
    phone: String(ada.phone || '+2348030000001'),
    role: 'CUSTOMER',
    organisationId: null,
    organisationName: null,
    defaultArea: String(ada.default_area || 'Oke-Fia'),
    savedAddress: String(ada.saved_address || 'Plot 12'),
    notifySms: true,
    notifyEmail: true,
  };

  secondCustomerUser = {
    id: crypto.randomUUID(),
    email: 'other.buyer@nitosi.ng',
    fullName: 'Tunde Second Buyer',
    phone: '+2348039990002',
    role: 'CUSTOMER',
    organisationId: null,
    organisationName: null,
    defaultArea: 'Oke-Fia',
    savedAddress: '8 Station Road',
    notifySms: true,
    notifyEmail: true,
  };
  await pgDb.execute(
    `INSERT INTO users (id, email, full_name, phone, role, default_area, saved_address, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 'CUSTOMER', 'Oke-Fia', '8 Station Road', NOW(), NOW())`,
    [secondCustomerUser.id, secondCustomerUser.email, secondCustomerUser.fullName, secondCustomerUser.phone],
  );

  adminUser = {
    id: crypto.randomUUID(),
    email: 'ops.admin@nitosi.ng',
    fullName: 'Nitosi Operations Admin',
    phone: '+2348030000099',
    role: 'ADMIN',
    organisationId: null,
    organisationName: null,
    defaultArea: 'Oke-Fia',
    savedAddress: 'Ops Desk',
    notifySms: false,
    notifyEmail: true,
  };

  const biz = (await pgDb.queryOne<{ id: string }>(
    "SELECT id FROM businesses WHERE slug = 'ori-olokun-heritage-kitchen-dada-estate' LIMIT 1",
  ))!;
  restaurantId = biz.id;
  const menu = (await pgDb.queryOne<{ id: string }>(
    'SELECT id FROM menu_items WHERE business_id = $1 LIMIT 1',
    [restaurantId],
  ))!;
  menuItemId = menu.id;

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  snapshotEnv();
});

afterEach(() => {
  setTestDb(pgDb);
  restoreEnv();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

describe('Nítòsí Payment Initialization, State Integrity, Webhooks, USSD & Reconciliation Suite', () => {
  it('sanitizes gateway credentials and classifies missing/placeholder/whitespace/public/wrong-provider/invalid-prefix keys without exposing secrets', () => {
    expect(sanitizeGatewaySecret('  "PAYSTACK_SECRET_KEY=sk_live_abc123" \n')).toBe('sk_live_abc123');
    expect(sanitizeGatewaySecret('Bearer sk_live_copied_with_bearer\\n')).toBe('sk_live_copied_with_bearer');
    expect(sanitizeGatewaySecret('export FLW_SECRET_KEY="FLWSECK-exported\\r\\n"')).toBe('FLWSECK-exported');
    expect(sanitizeGatewaySecret('sk_test_\u200Bzero\uFEFFwidth')).toBe('sk_test_zerowidth');
    expect(inspectGatewayCredential('PAYSTACK', '').issue).toBe('MISSING');
    expect(inspectGatewayCredential('PAYSTACK', 'pk_live_12345')).toMatchObject({
      configured: true,
      validFormat: false,
      issue: 'PUBLIC_KEY_USED',
      prefixClassification: 'pk_live_***',
      key: null,
    });
    expect(inspectGatewayCredential('PAYSTACK', 'FLWSECK-swapped-key')).toMatchObject({
      configured: true,
      validFormat: false,
      issue: 'WRONG_PROVIDER_KEY',
      key: null,
    });
    expect(inspectGatewayCredential('PAYSTACK', 'not_a_paystack_secret')).toMatchObject({
      configured: true,
      validFormat: false,
      issue: 'INVALID_PREFIX',
      key: null,
    });
    expect(inspectGatewayCredential('FLUTTERWAVE', 'sk_live_swapped_key')).toMatchObject({
      configured: true,
      validFormat: false,
      issue: 'WRONG_PROVIDER_KEY',
      key: null,
    });
    expect(inspectGatewayCredential('FLUTTERWAVE', 'webhook_hash_not_secret')).toMatchObject({
      configured: true,
      validFormat: false,
      issue: 'INVALID_PREFIX',
      key: null,
    });
    expect(inspectGatewayCredential('PAYSTACK', 'secret').issue).toBe('PLACEHOLDER');
    expect(inspectGatewayCredential('PAYSTACK', 'sk_live_bad key').issue).toBe('CONTAINS_WHITESPACE');
    expect(inspectGatewayCredential('FLUTTERWAVE', 'FLWPUBK-12345')).toMatchObject({
      validFormat: false,
      issue: 'PUBLIC_KEY_USED',
      prefixClassification: 'FLWPUBK***',
    });
    expect(inspectGatewayCredential('PAYSTACK', 'Bearer sk_test_validkey\\n')).toMatchObject({
      validFormat: true,
      issue: 'OK',
      prefixClassification: 'sk_test_***',
      key: 'sk_test_validkey',
    });
  });

  it('Online Init 1 & 2: succeeds with valid Paystack and Flutterwave credentials and persists atomic LIVE INITIALIZED state', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_paystack_valid';
    process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-valid';

    const pskOrder = await createFreshOrder('PAYSTACK');
    const pskRes = await initializeOrderPayment(customerUser, pskOrder.id, 'PAYSTACK', 'req-init-psk', {
      fetchFn: async () =>
        new Response(
          JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/psk_ok' } }),
          { status: 200 },
        ),
    });
    expect(pskRes).toMatchObject({
      provider: 'PAYSTACK',
      mode: 'LIVE',
      checkoutUrl: 'https://checkout.paystack.com/psk_ok',
    });

    const pskDbOrder = (await pgDb.queryOne<{ payment_status: string }>('SELECT payment_status FROM orders WHERE id = $1', [pskOrder.id]))!;
    const pskDbPayment = (await pgDb.queryOne<{ status: string; payment_mode: string }>('SELECT status, payment_mode FROM payments WHERE order_id = $1', [pskOrder.id]))!;
    expect(pskDbOrder.payment_status).toBe('INITIALIZED');
    expect(pskDbPayment.status).toBe('INITIALIZED');
    expect(pskDbPayment.payment_mode).toBe('LIVE');

    const flwOrder = await createFreshOrder('FLUTTERWAVE');
    const flwRes = await initializeOrderPayment(customerUser, flwOrder.id, 'FLUTTERWAVE', 'req-init-flw', {
      fetchFn: async () =>
        new Response(
          JSON.stringify({ status: 'success', data: { link: 'https://checkout.flutterwave.com/v3/pay/ok' } }),
          { status: 200 },
        ),
    });
    expect(flwRes).toMatchObject({
      provider: 'FLUTTERWAVE',
      mode: 'LIVE',
      checkoutUrl: 'https://checkout.flutterwave.com/v3/pay/ok',
    });
  });

  it('Online Init 3-10: invalid/missing keys, timeout, network, malformed JSON, and missing checkout URL preserve strict state integrity', async () => {
    // 3a. Invalid Paystack public key
    const o3a = await createFreshOrder('PAYSTACK');
    const c3a = await getAuditAndSideEffectCounts(o3a.id, customerUser.id);
    process.env.PAYSTACK_SECRET_KEY = 'pk_live_wrong_key';
    await expect(initializeOrderPayment(customerUser, o3a.id, 'PAYSTACK', 'req-3a')).rejects.toMatchObject({
      statusCode: 502,
      code: 'PAYMENT_GATEWAY_AUTH_ERROR',
    });
    await assertFailedInitStateIntegrity({
      orderId: o3a.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o3a.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c3a,
    });

    // 3b. Paystack gateway rejects with 401 Invalid key (exact production symptom!)
    const o3b = await createFreshOrder('PAYSTACK');
    const c3b = await getAuditAndSideEffectCounts(o3b.id, customerUser.id);
    process.env.PAYSTACK_SECRET_KEY = 'sk_live_revoked_key';
    await expect(
      initializeOrderPayment(customerUser, o3b.id, 'PAYSTACK', 'req-3b', {
        fetchFn: async () =>
          new Response(JSON.stringify({ status: false, message: 'Invalid key' }), { status: 401 }),
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: 'PAYMENT_GATEWAY_AUTH_ERROR',
    });
    await assertFailedInitStateIntegrity({
      orderId: o3b.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o3b.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c3b,
    });

    // 4. Invalid Flutterwave credentials (local public key & gateway 401)
    const o4 = await createFreshOrder('FLUTTERWAVE');
    const c4 = await getAuditAndSideEffectCounts(o4.id, customerUser.id);
    process.env.FLW_SECRET_KEY = 'FLWPUBK_TEST-not-secret';
    await expect(initializeOrderPayment(customerUser, o4.id, 'FLUTTERWAVE', 'req-4')).rejects.toMatchObject({
      statusCode: 502,
      code: 'PAYMENT_GATEWAY_AUTH_ERROR',
    });
    await assertFailedInitStateIntegrity({
      orderId: o4.id,
      customerId: customerUser.id,
      expectedProvider: 'FLUTTERWAVE',
      expectedReference: o4.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c4,
    });

    // 5 & 6. Missing Paystack / Flutterwave credentials in production runtime
    delete process.env.PAYSTACK_SECRET_KEY;
    delete process.env.FLW_SECRET_KEY;
    delete process.env.VITEST;
    process.env.NODE_ENV = 'production';

    const o5 = await createFreshOrder('PAYSTACK');
    const c5 = await getAuditAndSideEffectCounts(o5.id, customerUser.id);
    await expect(initializeOrderPayment(customerUser, o5.id, 'PAYSTACK', 'req-5')).rejects.toMatchObject({
      statusCode: 503,
      code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
    });
    await assertFailedInitStateIntegrity({
      orderId: o5.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o5.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c5,
    });

    const o6 = await createFreshOrder('FLUTTERWAVE');
    const c6 = await getAuditAndSideEffectCounts(o6.id, customerUser.id);
    await expect(initializeOrderPayment(customerUser, o6.id, 'FLUTTERWAVE', 'req-6')).rejects.toMatchObject({
      statusCode: 503,
      code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
    });
    await assertFailedInitStateIntegrity({
      orderId: o6.id,
      customerId: customerUser.id,
      expectedProvider: 'FLUTTERWAVE',
      expectedReference: o6.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c6,
    });

    process.env.VITEST = 'true';
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_timeout_check';

    // 7. Provider timeout -> 504 PAYMENT_GATEWAY_TIMEOUT + PENDING_RECONCILIATION without INITIALIZED
    const o7 = await createFreshOrder('PAYSTACK');
    const c7 = await getAuditAndSideEffectCounts(o7.id, customerUser.id);
    await expect(
      initializeOrderPayment(customerUser, o7.id, 'PAYSTACK', 'req-7', {
        timeoutMs: 25,
        fetchFn: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason || new Error('Aborted')));
          }),
      }),
    ).rejects.toMatchObject({ statusCode: 504, code: 'PAYMENT_GATEWAY_TIMEOUT' });
    await assertFailedInitStateIntegrity({
      orderId: o7.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o7.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c7,
    });
    const timedOutPay = (await pgDb.queryOne<{ reconciliation_status: string }>(
      'SELECT reconciliation_status FROM payments WHERE order_id = $1',
      [o7.id],
    ))!;
    expect(timedOutPay.reconciliation_status).toBe('PENDING_RECONCILIATION');

    // 8. Network failure -> 502 PAYMENT_GATEWAY_NETWORK_ERROR
    const o8 = await createFreshOrder('PAYSTACK');
    const c8 = await getAuditAndSideEffectCounts(o8.id, customerUser.id);
    await expect(
      initializeOrderPayment(customerUser, o8.id, 'PAYSTACK', 'req-8', {
        fetchFn: async () => {
          throw new Error('connect ECONNRESET');
        },
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_NETWORK_ERROR' });
    await assertFailedInitStateIntegrity({
      orderId: o8.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o8.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c8,
    });

    // 9. Malformed gateway response -> 502 PAYMENT_GATEWAY_INVALID_RESPONSE
    const o9 = await createFreshOrder('PAYSTACK');
    const c9 = await getAuditAndSideEffectCounts(o9.id, customerUser.id);
    await expect(
      initializeOrderPayment(customerUser, o9.id, 'PAYSTACK', 'req-9', {
        fetchFn: async () => new Response('<html>Gateway Error</html>', { status: 200 }),
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_INVALID_RESPONSE' });
    await assertFailedInitStateIntegrity({
      orderId: o9.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o9.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c9,
    });

    // 10. Successful HTTP response without valid HTTPS checkout URL -> 502 PAYMENT_GATEWAY_INVALID_RESPONSE
    const o10 = await createFreshOrder('PAYSTACK');
    const c10 = await getAuditAndSideEffectCounts(o10.id, customerUser.id);
    await expect(
      initializeOrderPayment(customerUser, o10.id, 'PAYSTACK', 'req-10', {
        fetchFn: async () =>
          new Response(JSON.stringify({ status: true, data: { authorization_url: 'http://insecure.example/pay' } }), {
            status: 200,
          }),
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_INVALID_RESPONSE' });
    await assertFailedInitStateIntegrity({
      orderId: o10.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o10.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c10,
    });
  });

  it('Online Init 11-17: DB persistence failure, ownership check, paid guard, retries, concurrency, and provider overrides', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_paystack_valid';
    process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-valid';

    // 11. Database update failure after gateway initialization -> 500 PAYMENT_STATE_PERSISTENCE_ERROR + reconciliation flag
    const o11 = await createFreshOrder('PAYSTACK');
    const c11 = await getAuditAndSideEffectCounts(o11.id, customerUser.id);
    const failingDbProxy: DbExecutor = {
      query: (sql, params) => pgDb.query(sql, params),
      queryOne: (sql, params) => pgDb.queryOne(sql, params),
      execute: (sql, params) => pgDb.execute(sql, params),
      exec: (sql) => pgDb.exec(sql),
      close: () => (pgDb.close ? pgDb.close() : Promise.resolve()),
      async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
        return pgDb.withTransaction(async (tx) => {
          const wrappedTx: DbExecutor = {
            ...tx,
            async execute(sql: string, params?: unknown[]) {
              if (sql.includes('UPDATE payments') && sql.includes("status = 'INITIALIZED'")) {
                throw new Error('Simulated DB write error on payments');
              }
              return tx.execute(sql, params);
            },
          };
          return fn(wrappedTx);
        });
      },
    };
    setTestDb(failingDbProxy);
    await expect(
      initializeOrderPayment(customerUser, o11.id, 'PAYSTACK', 'req-11', {
        fetchFn: async () =>
          new Response(
            JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/db_fail' } }),
            { status: 200 },
          ),
      }),
    ).rejects.toMatchObject({ statusCode: 500, code: 'PAYMENT_STATE_PERSISTENCE_ERROR' });
    setTestDb(pgDb);
    await assertFailedInitStateIntegrity({
      orderId: o11.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o11.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c11,
    });
    const flagged11 = (await pgDb.queryOne<{ reconciliation_status: string; last_error_code: string }>(
      'SELECT reconciliation_status, last_error_code FROM payments WHERE order_id = $1',
      [o11.id],
    ))!;
    expect(flagged11.reconciliation_status).toBe('PENDING_RECONCILIATION');
    expect(flagged11.last_error_code).toBe('PAYMENT_STATE_PERSISTENCE_ERROR');

    // 12. Customer attempting to initialize another customer's order
    const c12 = await getAuditAndSideEffectCounts(o11.id, customerUser.id);
    await expect(initializeOrderPayment(secondCustomerUser, o11.id, 'PAYSTACK', 'req-12')).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    await assertFailedInitStateIntegrity({
      orderId: o11.id,
      customerId: customerUser.id,
      expectedProvider: 'PAYSTACK',
      expectedReference: o11.paymentReference,
      beforeCounts: c12,
    });

    // 13. Already-paid order rejected cleanly
    const o13 = await createFreshOrder('PAYSTACK');
    await pgDb.execute("UPDATE orders SET payment_status = 'PAID' WHERE id = $1", [o13.id]);
    await pgDb.execute("UPDATE payments SET status = 'PAID', gateway_transaction_id = 'TXN-PAID-13' WHERE order_id = $1", [o13.id]);
    await expect(initializeOrderPayment(customerUser, o13.id, 'PAYSTACK', 'req-13')).rejects.toMatchObject({
      statusCode: 409,
    });

    // 14 & 16. Provider override + failed init keeps original provider, then successful override updates both consistently
    const o16 = await createFreshOrder('FLUTTERWAVE');
    const c16 = await getAuditAndSideEffectCounts(o16.id, customerUser.id);
    await expect(
      initializeOrderPayment(customerUser, o16.id, 'PAYSTACK', 'req-16-fail', {
        fetchFn: async () => new Response(JSON.stringify({ status: false, message: 'Temporary error' }), { status: 500 }),
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_ERROR' });
    await assertFailedInitStateIntegrity({
      orderId: o16.id,
      customerId: customerUser.id,
      expectedProvider: 'FLUTTERWAVE',
      expectedReference: o16.paymentReference,
      expectedOrderPaymentStatus: 'PENDING',
      beforeCounts: c16,
    });

    const o16Ok = await initializeOrderPayment(customerUser, o16.id, 'PAYSTACK', 'req-16-ok', {
      fetchFn: async () =>
        new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/override' } }), { status: 200 }),
    });
    expect(o16Ok.provider).toBe('PAYSTACK');
    expect(o16Ok.reference).not.toBe(o16.paymentReference);
    const o16Check = (await pgDb.queryOne<{ payment_provider: string; payment_reference: string }>(
      'SELECT payment_provider, payment_reference FROM orders WHERE id = $1',
      [o16.id],
    ))!;
    const p16Check = (await pgDb.queryOne<{ provider: string; reference: string }>(
      'SELECT provider, reference FROM payments WHERE order_id = $1',
      [o16.id],
    ))!;
    expect(o16Check.payment_provider).toBe('PAYSTACK');
    expect(p16Check.provider).toBe('PAYSTACK');
    expect(o16Check.payment_reference).toBe(p16Check.reference);

    // 15. Concurrent initialization attempts serialize cleanly and keep orders/payments synchronized
    const o15 = await createFreshOrder('PAYSTACK');
    const [res15a, res15b] = await Promise.all([
      initializeOrderPayment(customerUser, o15.id, 'PAYSTACK', 'req-15a', {
        fetchFn: async () =>
          new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/c1' } }), { status: 200 }),
      }),
      initializeOrderPayment(customerUser, o15.id, 'PAYSTACK', 'req-15b', {
        fetchFn: async () =>
          new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/c2' } }), { status: 200 }),
      }),
    ]);
    expect(res15a.reference).not.toBe(res15b.reference);
    const final15Order = (await pgDb.queryOne<{ payment_reference: string }>('SELECT payment_reference FROM orders WHERE id = $1', [o15.id]))!;
    const final15Pay = (await pgDb.queryOne<{ reference: string }>('SELECT reference FROM payments WHERE order_id = $1', [o15.id]))!;
    expect(final15Order.payment_reference).toBe(final15Pay.reference);
    expect(final15Order.payment_reference).toBe(res15b.reference);

    // 17. Retry after explicitly failed payment restores order status & rotates reference
    const o17 = await createFreshOrder('FLUTTERWAVE');
    await pgDb.execute("UPDATE orders SET payment_status = 'FAILED', status = 'PAYMENT_FAILED' WHERE id = $1", [o17.id]);
    await pgDb.execute("UPDATE payments SET status = 'FAILED' WHERE order_id = $1", [o17.id]);
    const retry17 = await initializeOrderPayment(customerUser, o17.id, 'PAYSTACK', 'req-17', {
      fetchFn: async () =>
        new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/r17' } }), { status: 200 }),
    });
    expect(retry17.provider).toBe('PAYSTACK');
    expect(retry17.reference).not.toBe(o17.paymentReference);
    const o17After = (await pgDb.queryOne<{ status: string; payment_status: string }>('SELECT status, payment_status FROM orders WHERE id = $1', [o17.id]))!;
    expect(o17After).toEqual({ status: 'PENDING', payment_status: 'INITIALIZED' });
  });

  it('Webhooks 1-16: validates live signatures, exact amounts, currency, provider, concurrency, late failures, stale refs, and rejects sandbox on live endpoint', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_webhook_secret';
    process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-webhook';
    process.env.FLW_WEBHOOK_HASH = 'flw-live-webhook-hash-secret';

    // 1. Valid Flutterwave signature (HTTP /api/payments/webhook)
    const flwOrder = await createFreshOrder('FLUTTERWAVE');
    const flwHook = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'verif-hash': 'flw-live-webhook-hash-secret',
      },
      body: JSON.stringify({
        event: 'charge.completed',
        data: {
          id: 'FLW-TX-1',
          tx_ref: flwOrder.paymentReference,
          amount: Number((flwOrder.totalKobo / 100).toFixed(2)),
          currency: 'NGN',
          status: 'successful',
        },
      }),
    });
    expect(flwHook.status).toBe(200);
    expect((await flwHook.json()) as { paymentStatus: string }).toMatchObject({ paymentStatus: 'PAID' });

    // 2. Invalid Flutterwave signature
    const flwOrder2 = await createFreshOrder('FLUTTERWAVE');
    const badFlwHook = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'verif-hash': 'wrong-hash' },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: 'evt-bad-flw',
        reference: flwOrder2.paymentReference,
        amountKobo: flwOrder2.totalKobo,
        gatewayTransactionId: 'TXN-BAD-FLW',
        status: 'successful',
      }),
    });
    expect(badFlwHook.status).toBe(401);

    // 3. Valid Paystack HMAC-SHA512 over exact raw HTTP body (preserving arbitrary whitespace!)
    const pskOrder = await createFreshOrder('PAYSTACK');
    const rawBodyPretty = JSON.stringify(
      {
        event: 'charge.success',
        data: {
          id: 445566,
          reference: pskOrder.paymentReference,
          amount: pskOrder.totalKobo,
          currency: 'NGN',
          status: 'success',
        },
      },
      null,
      2,
    );
    const validPskSig = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
      .update(rawBodyPretty)
      .digest('hex');

    const pskHook = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': validPskSig,
      },
      body: rawBodyPretty,
    });
    expect(pskHook.status).toBe(200);
    expect((await pskHook.json()) as { paymentStatus: string }).toMatchObject({ paymentStatus: 'PAID' });

    // 4. Invalid Paystack signature
    const badPskOrder = await createFreshOrder('PAYSTACK');
    const badPskHook = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': 'deadbeef' },
      body: JSON.stringify({
        event: 'charge.success',
        data: { id: 1, reference: badPskOrder.paymentReference, amount: badPskOrder.totalKobo, currency: 'NGN', status: 'success' },
      }),
    });
    expect(badPskHook.status).toBe(401);

    // 5. Missing webhook secret -> 503 PAYMENT_GATEWAY_NOT_CONFIGURED
    const prevHash = process.env.FLW_WEBHOOK_HASH;
    delete process.env.FLW_WEBHOOK_HASH;
    await expect(
      verifyAndProcessPaymentWebhook({
        provider: 'FLUTTERWAVE',
        eventId: 'evt-missing-secret',
        reference: flwOrder2.paymentReference,
        amountKobo: flwOrder2.totalKobo,
        gatewayTransactionId: 'TXN-M',
        status: 'successful',
        signatureHeader: 'anything',
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'PAYMENT_GATEWAY_NOT_CONFIGURED' });
    process.env.FLW_WEBHOOK_HASH = prevHash;

    // 6. Missing raw request body for Paystack -> 401
    await expect(
      verifyAndProcessPaymentWebhook({
        provider: 'PAYSTACK',
        eventId: 'evt-missing-raw',
        reference: badPskOrder.paymentReference,
        amountKobo: badPskOrder.totalKobo,
        gatewayTransactionId: 'TXN-RAW',
        status: 'successful',
        signatureHeader: validPskSig,
        rawBody: undefined,
      }),
    ).rejects.toMatchObject({ statusCode: 401 });

    // 7. Wrong provider (Paystack signature trying to settle Flutterwave order) -> 409
    const wrongProvRaw = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 777111,
        reference: flwOrder2.paymentReference,
        amount: flwOrder2.totalKobo,
        currency: 'NGN',
        status: 'success',
      },
    });
    const wrongProvSig = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
      .update(wrongProvRaw)
      .digest('hex');
    const wrongProvRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': wrongProvSig },
      body: wrongProvRaw,
    });
    expect(wrongProvRes.status).toBe(409);

    // 8. Unknown reference -> 404
    const unknownRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'verif-hash': 'flw-live-webhook-hash-secret' },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: 'evt-unknown-ref',
        reference: 'FLW-DOES-NOT-EXIST-999',
        amountKobo: 500000,
        gatewayTransactionId: 'TXN-UNK',
        status: 'successful',
      }),
    });
    expect(unknownRes.status).toBe(404);

    // 9. Incorrect amount: BOTH underpayment AND overpayment must reject (409)
    const amtOrder = await createFreshOrder('FLUTTERWAVE');
    for (const badAmount of [amtOrder.totalKobo - 100, amtOrder.totalKobo + 100]) {
      const badAmtRes = await fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'verif-hash': 'flw-live-webhook-hash-secret' },
        body: JSON.stringify({
          provider: 'FLUTTERWAVE',
          eventId: `evt-bad-amt-${badAmount}`,
          reference: amtOrder.paymentReference,
          amountKobo: badAmount,
          gatewayTransactionId: `TXN-AMT-${badAmount}`,
          status: 'successful',
        }),
      });
      expect(badAmtRes.status).toBe(409);
    }

    // 10. Incorrect currency -> 409
    const usdRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'verif-hash': 'flw-live-webhook-hash-secret' },
      body: JSON.stringify({
        event: 'charge.completed',
        data: {
          id: 'TXN-USD',
          tx_ref: amtOrder.paymentReference,
          amount: Number((amtOrder.totalKobo / 100).toFixed(2)),
          currency: 'USD',
          status: 'successful',
        },
      }),
    });
    expect(usdRes.status).toBe(409);

    // 11 & 12. Duplicate event + Concurrent duplicate success events -> strictly single settlement side effect
    const concOrder = await createFreshOrder('FLUTTERWAVE');
    const [hookA, hookB] = await Promise.all([
      verifyAndProcessPaymentWebhook({
        provider: 'FLUTTERWAVE',
        eventId: `evt-conc-a-${concOrder.id}`,
        reference: concOrder.paymentReference,
        amountKobo: concOrder.totalKobo,
        gatewayTransactionId: 'TXN-CONC-1',
        status: 'successful',
        signatureHeader: 'flw-live-webhook-hash-secret',
      }),
      verifyAndProcessPaymentWebhook({
        provider: 'FLUTTERWAVE',
        eventId: `evt-conc-b-${concOrder.id}`,
        reference: concOrder.paymentReference,
        amountKobo: concOrder.totalKobo,
        gatewayTransactionId: 'TXN-CONC-2',
        status: 'successful',
        signatureHeader: 'flw-live-webhook-hash-secret',
      }),
    ]);
    expect(hookA.paymentStatus).toBe('PAID');
    expect(hookB.paymentStatus).toBe('PAID');
    expect([hookA.idempotentDuplicate, hookB.idempotentDuplicate].sort()).toEqual([false, true]);

    const confAuditRes = (await pgDb.queryOne<{ c: number }>(
      "SELECT COUNT(*)::int AS c FROM audit_logs WHERE entity_id = $1 AND action = 'PAYMENT_CONFIRMED'",
      [concOrder.id],
    ))!;
    expect(confAuditRes.c).toBe(1);

    // Replay same eventId returns idempotentDuplicate: true
    const replayHook = await verifyAndProcessPaymentWebhook({
      provider: 'FLUTTERWAVE',
      eventId: `evt-conc-a-${concOrder.id}`,
      reference: concOrder.paymentReference,
      amountKobo: concOrder.totalKobo,
      gatewayTransactionId: 'TXN-CONC-1',
      status: 'successful',
      signatureHeader: 'flw-live-webhook-hash-secret',
    });
    expect(replayHook.idempotentDuplicate).toBe(true);

    // 13 & 16. Late failed webhook (or extra success event) after PAID NEVER downgrades PAID order!
    const lateFailed = await verifyAndProcessPaymentWebhook({
      provider: 'FLUTTERWAVE',
      eventId: `evt-late-fail-${concOrder.id}`,
      reference: concOrder.paymentReference,
      amountKobo: concOrder.totalKobo,
      gatewayTransactionId: 'TXN-LATE-FAIL',
      status: 'failed',
      signatureHeader: 'flw-live-webhook-hash-secret',
    });
    expect(lateFailed.idempotentDuplicate).toBe(true);
    expect(lateFailed.paymentStatus).toBe('PAID');
    const concOrderRow = (await pgDb.queryOne<{ payment_status: string; status: string }>(
      'SELECT payment_status, status FROM orders WHERE id = $1',
      [concOrder.id],
    ))!;
    expect(concOrderRow.payment_status).toBe('PAID');
    expect(concOrderRow.status).toBe('READY_FOR_DISPATCH');

    // 14. Old reference arriving after newer payment attempt -> rejected (404), cannot settle newer attempt
    const retriedOrder = await createFreshOrder('PAYSTACK');
    const oldRef = retriedOrder.paymentReference;
    const newInit = await initializeOrderPayment(customerUser, retriedOrder.id, 'PAYSTACK', 'req-rotate-14', {
      fetchFn: async () =>
        new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/new14' } }), { status: 200 }),
    });
    const newerInit = await initializeOrderPayment(customerUser, retriedOrder.id, 'PAYSTACK', 'req-rotate-14b', {
      fetchFn: async () =>
        new Response(JSON.stringify({ status: true, data: { authorization_url: 'https://checkout.paystack.com/newer14' } }), { status: 200 }),
    });
    expect(newerInit.reference).not.toBe(oldRef);
    const staleBody = JSON.stringify({
      event: 'charge.success',
      data: { id: 999111, reference: oldRef, amount: retriedOrder.totalKobo, currency: 'NGN', status: 'success' },
    });
    const staleSig = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(staleBody).digest('hex');
    const staleRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': staleSig },
      body: staleBody,
    });
    expect(staleRes.status).toBe(404);
    const stillNew = (await pgDb.queryOne<{ payment_status: string; payment_reference: string }>(
      'SELECT payment_status, payment_reference FROM orders WHERE id = $1',
      [retriedOrder.id],
    ))!;
    expect(stillNew.payment_status).toBe('INITIALIZED');
    expect(stillNew.payment_reference).toBe(newInit.reference === newerInit.reference ? newInit.reference : newerInit.reference);

    // 15. Sandbox signature submitted to LIVE webhook path is ALWAYS rejected (401), and sandbox route disabled in production (403)
    const sbSig = crypto
      .createHmac('sha256', getSandboxWebhookSecret())
      .update(`${flwOrder2.paymentReference}:${flwOrder2.totalKobo}`)
      .digest('hex');
    const sandboxOnLive = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nitosi-sandbox-sig': sbSig },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: 'evt-sb-on-live',
        reference: flwOrder2.paymentReference,
        amountKobo: flwOrder2.totalKobo,
        gatewayTransactionId: 'TXN-SB-LIVE',
        status: 'successful',
      }),
    });
    expect(sandboxOnLive.status).toBe(401);

    delete process.env.VITEST;
    process.env.NODE_ENV = 'production';
    const sbInProd = await fetch(`${baseUrl}/api/payments/sandbox/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nitosi-sandbox-sig': sbSig },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: 'evt-sb-prod',
        reference: flwOrder2.paymentReference,
        amountKobo: flwOrder2.totalKobo,
        gatewayTransactionId: 'TXN-SB-PROD',
        status: 'successful',
      }),
    });
    expect(sbInProd.status).toBe(403);
  });

  it('USSD 1-9: obeys strict initialization integrity, error parity, sandbox isolation, retries, and webhook settlement', async () => {
    process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-ussd';
    process.env.FLW_WEBHOOK_HASH = 'flw-ussd-webhook-secret';

    // 1. Live USSD success marks INITIALIZED only AFTER valid bank instruction
    const u1 = await createFreshOrder('FLUTTERWAVE');
    const res1 = await initializeUssdBankCharge({
      orderId: u1.id,
      customerId: customerUser.id,
      bankCode: '058',
      customerPhone: customerUser.phone,
      customerEmail: customerUser.email,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            meta: { authorization: { note: 'Dial *737*50*100#' } },
          }),
          { status: 200 },
        ),
    });
    expect(res1.failed).toBe(false);
    expect(res1.mode).toBe('LIVE');
    expect(res1.bankInstruction).toContain('*737*');

    // 2. Invalid Flutterwave credential rejects cleanly and NEVER falls back to SANDBOX
    const u2 = await createFreshOrder('FLUTTERWAVE');
    process.env.FLW_SECRET_KEY = 'FLWPUBK-wrong';
    await expect(
      initializeUssdBankCharge({
        orderId: u2.id,
        customerId: customerUser.id,
        bankCode: '058',
        customerPhone: customerUser.phone,
      }),
    ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_AUTH_ERROR' });
    const u2Row = (await pgDb.queryOne<{ payment_status: string }>('SELECT payment_status FROM orders WHERE id = $1', [u2.id]))!;
    expect(u2Row.payment_status).toBe('PENDING');

    // 3. Missing credentials outside test env throw 503 PAYMENT_GATEWAY_NOT_CONFIGURED (never SANDBOX)
    delete process.env.FLW_SECRET_KEY;
    delete process.env.VITEST;
    process.env.NODE_ENV = 'production';
    await expect(
      initializeUssdBankCharge({
        orderId: u2.id,
        customerId: customerUser.id,
        bankCode: '058',
        customerPhone: customerUser.phone,
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'PAYMENT_GATEWAY_NOT_CONFIGURED' });

    process.env.VITEST = 'true';
    process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-ussd';

    // 4 & 5 & 7. Network failure and malformed response mark FAILED consistently on both orders and payments
    const u4 = await createFreshOrder('PAYSTACK');
    const netFail = await initializeUssdBankCharge({
      orderId: u4.id,
      customerId: customerUser.id,
      bankCode: '044',
      customerPhone: customerUser.phone,
      fetchFn: async () => {
        throw new Error('Network unreachable');
      },
    });
    expect(netFail.failed).toBe(true);
    expect(netFail.errorCode).toBe('PAYMENT_GATEWAY_NETWORK_ERROR');
    const u4Order = (await pgDb.queryOne<{ payment_status: string; payment_provider: string; payment_reference: string }>(
      'SELECT payment_status, payment_provider, payment_reference FROM orders WHERE id = $1',
      [u4.id],
    ))!;
    const u4Pay = (await pgDb.queryOne<{ status: string; provider: string; reference: string }>(
      'SELECT status, provider, reference FROM payments WHERE order_id = $1',
      [u4.id],
    ))!;
    expect(u4Order.payment_status).toBe('FAILED');
    expect(u4Pay.status).toBe('FAILED');
    expect(u4Order.payment_provider).toBe('FLUTTERWAVE');
    expect(u4Pay.provider).toBe('FLUTTERWAVE');
    expect(u4Order.payment_reference).toBe(u4Pay.reference);

    const malformed = await initializeUssdBankCharge({
      orderId: u4.id,
      customerId: customerUser.id,
      bankCode: '044',
      customerPhone: customerUser.phone,
      fetchFn: async () => new Response('not-json', { status: 200 }),
    });
    expect(malformed.failed).toBe(true);
    expect(malformed.errorCode).toBe('PAYMENT_GATEWAY_INVALID_RESPONSE');

    // 8 & 9. Repeated request rotates reference and live webhook settles USSD order PAID
    const retryUssd = await initializeUssdBankCharge({
      orderId: u4.id,
      customerId: customerUser.id,
      bankCode: '058',
      customerPhone: customerUser.phone,
      fetchFn: async () =>
        new Response(JSON.stringify({ status: 'success', data: { payment_code: '*737*50*99#' } }), { status: 200 }),
    });
    expect(retryUssd.failed).toBe(false);
    expect(retryUssd.reference).not.toBe(u4.paymentReference);

    const ussdWebhook = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'verif-hash': 'flw-ussd-webhook-secret',
      },
      body: JSON.stringify({
        event: 'charge.completed',
        data: {
          id: 'FLW-USSD-LIVE-9',
          tx_ref: retryUssd.reference,
          amount: Number((u4.totalKobo / 100).toFixed(2)),
          currency: 'NGN',
          status: 'successful',
        },
      }),
    });
    expect(ussdWebhook.status).toBe(200);
    expect((await ussdWebhook.json()) as { paymentStatus: string }).toMatchObject({ paymentStatus: 'PAID' });

    // 6. Sandbox mode in test env works cleanly via /api/payments/sandbox/complete
    delete process.env.FLW_SECRET_KEY;
    const u6 = await createFreshOrder('FLUTTERWAVE');
    const sbUssd = await initializeUssdBankCharge({
      orderId: u6.id,
      customerId: customerUser.id,
      bankCode: '058',
      customerPhone: customerUser.phone,
    });
    expect(sbUssd.mode).toBe('SANDBOX');
    const sbDone = await fetch(`${baseUrl}/api/payments/sandbox/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-nitosi-sandbox-sig': sbUssd.sandboxVerificationToken!,
      },
      body: JSON.stringify({
        provider: 'FLUTTERWAVE',
        eventId: `evt-ussd-sb-${u6.id}`,
        reference: sbUssd.reference,
        amountKobo: u6.totalKobo,
        gatewayTransactionId: 'TXN-USSD-SB-6',
        status: 'successful',
      }),
    });
    expect(sbDone.status).toBe(200);
    expect((await sbDone.json()) as { paymentStatus: string }).toMatchObject({ paymentStatus: 'PAID' });
  });

  it('Reconciliation detects inconsistent states non-destructively and reconciles verified gateway outcomes without losing pending/unresolved records', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_reconcile_key';
    const recOrder = await createFreshOrder('PAYSTACK');

    // Simulate a timed-out order flagged for reconciliation
    await pgDb.execute(
      "UPDATE payments SET payment_mode = 'LIVE', reconciliation_status = 'PENDING_RECONCILIATION', last_error_code = 'PAYMENT_GATEWAY_TIMEOUT' WHERE order_id = $1",
      [recOrder.id],
    );

    const report = await findInconsistentPaymentRecords();
    expect(report.pendingReconciliationPayments.some((r) => r.orderId === recOrder.id)).toBe(true);

    // Run non-destructive reconciliation where Paystack confirms transaction succeeded
    const summary = await reconcilePendingPayments(adminUser, {
      limit: 50,
      fetchFn: async (url) => {
        if (String(url).includes(recOrder.paymentReference)) {
          return new Response(
            JSON.stringify({
              status: true,
              data: {
                id: 777999,
                status: 'success',
                reference: recOrder.paymentReference,
                amount: recOrder.totalKobo,
                currency: 'NGN',
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ status: true, data: { status: 'abandoned', amount: 0, currency: 'NGN' } }), { status: 200 });
      },
    });
    expect(summary.settledCount).toBeGreaterThanOrEqual(1);
    const settledRec = (await pgDb.queryOne<{ payment_status: string }>(
      'SELECT payment_status FROM orders WHERE id = $1',
      [recOrder.id],
    ))!;
    expect(settledRec.payment_status).toBe('PAID');
  });

  it('Frontend helpers accurately reflect pending, initialized, failed, and paid states and guard checkout redirect URLs', () => {
    const baseOrder: OrderRecord = {
      id: 'ord-1',
      orderNumber: 'ORD-OSG-7727',
      orderCategory: 'PHARMACY',
      orderChannel: 'WEB',
      customerId: 'cust-1',
      customerName: 'Adaeze',
      customerPhone: '+2348030000001',
      businessId: 'biz-1',
      businessName: 'Oluyole Care Pharmacy',
      businessSlug: 'oluyole-care-pharmacy',
      businessPhone: '+2348030000002',
      businessArea: 'Oke-Fia',
      fulfilmentMethod: 'DELIVERY',
      deliveryArea: 'Oke-Fia',
      deliveryAddress: '12 Ring Road',
      deliveryInstructions: '',
      requiresPharmacistConfirmation: true,
      requiresPrescriptionValidation: false,
      prescriptionReference: null,
      prescriptionVerified: false,
      subtotalKobo: 400000,
      deliveryFeeKobo: 50000,
      serviceFeeKobo: 9500,
      totalKobo: 459500,
      status: 'AWAITING_PHARMACY_CONFIRMATION',
      paymentStatus: 'PENDING',
      paymentProvider: 'PAYSTACK',
      paymentReference: 'PSK-NIT-752324',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [],
      history: [],
      delivery: null,
    };

    // Unpaid (PENDING or INITIALIZED) pharmacy order MUST NOT show "Sent to the pharmacy counter"
    const pendingHeadline = getConsumerDeliveryHeadline(baseOrder);
    expect(pendingHeadline.headline).not.toContain('Sent to the pharmacy counter');
    expect(pendingHeadline.headline).toContain('awaiting payment');

    const initHeadline = getConsumerDeliveryHeadline({ ...baseOrder, paymentStatus: 'INITIALIZED' });
    expect(initHeadline.headline).not.toContain('Sent to the pharmacy counter');
    expect(initHeadline.headline).toContain('complete checkout');

    const failedHeadline = getConsumerDeliveryHeadline({
      ...baseOrder,
      status: 'PAYMENT_FAILED',
      paymentStatus: 'FAILED',
    });
    expect(failedHeadline.headline).toBe('Payment was not completed');

    const paidHeadline = getConsumerDeliveryHeadline({ ...baseOrder, paymentStatus: 'PAID' });
    expect(paidHeadline.headline).toBe('Sent to the pharmacy counter');

    // URL redirect safety: null, http:, and javascript: never pass redirect validation
    expect(isSafeHttpsCheckoutUrl(null)).toBe(false);
    expect(isSafeHttpsCheckoutUrl('http://checkout.paystack.com/insecure')).toBe(false);
    expect(isSafeHttpsCheckoutUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpsCheckoutUrl('https://checkout.paystack.com/valid')).toBe(true);

    // Ensure frontend checkout UI never posts sandbox confirmations to the live /api/payments/webhook endpoint
    const cartDrawerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/client/components/layout/CartDrawer.tsx'),
      'utf8',
    );
    const accountViewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/client/components/customer/CustomerAccountView.tsx'),
      'utf8',
    );
    expect(cartDrawerSource).not.toContain("'/api/payments/webhook'");
    expect(accountViewSource).not.toContain("'/api/payments/webhook'");
    expect(cartDrawerSource).toContain("'/api/payments/sandbox/complete'");
    expect(cartDrawerSource).toContain('handleRetryPayment');
  });

  it('Gateway diagnostics reports safe key classification and live probe status without exposing raw secrets', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_live_secret_do_not_expose_1234';
    process.env.FLW_SECRET_KEY = 'FLWPUBK_TEST-wrong-public-key';

    const report = await getGatewayDiagnostics({
      probe: true,
      fetchFn: async (url) => {
        expect(String(url)).toContain('api.paystack.co');
        return new Response(JSON.stringify({ status: false, message: 'Invalid key' }), { status: 401 });
      },
    });

    expect(report.paystack).toMatchObject({
      envVar: 'PAYSTACK_SECRET_KEY',
      configured: true,
      validFormat: true,
      issue: 'OK',
      prefixClassification: 'sk_live_***',
      liveProbe: {
        attempted: true,
        ok: false,
        httpStatus: 401,
        gatewayMessage: 'Invalid key',
      },
    });
    expect(report.flutterwave).toMatchObject({
      envVar: 'FLW_SECRET_KEY',
      configured: true,
      validFormat: false,
      issue: 'PUBLIC_KEY_USED',
      liveProbe: {
        attempted: false,
        ok: false,
      },
    });
    expect(JSON.stringify(report)).not.toContain('sk_live_secret_do_not_expose_1234');
    expect(JSON.stringify(report)).not.toContain('FLWPUBK_TEST-wrong-public-key');

    // HTTP route strictly rejects unauthenticated/non-admin callers
    const unauthRes = await fetch(`${baseUrl}/api/admin/payments/gateway-diagnostics`);
    expect(unauthRes.status).toBe(401);
  });
});
