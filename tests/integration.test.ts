import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { setTestDb, closeDb, getDb } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { expireOverdueEnquiries } from '../src/server/services/jobScheduler';
import { getSandboxWebhookSecret } from '../src/server/services/paymentService';
import { setTestEmailTransport } from '../src/server/services/emailService';

let server: http.Server;
let baseUrl: string;
const capturedOtpsByEmail = new Map<string, string>();

async function reqJson<T>(
  path: string,
  options: { method?: string; token?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

beforeAll(async () => {
  setTestEmailTransport(async (msg) => {
    if (msg.otpCodeForTestOnly) {
      capturedOtpsByEmail.set(msg.to.toLowerCase(), msg.otpCodeForTestOnly);
    }
    return { id: `int-email-${Date.now()}` };
  });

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
  setTestEmailTransport(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

describe('Nítòsí End-to-End API Integration, Safety Gates & Multi-Tenant Security', () => {
  let customerToken = '';
  let pharm1Token = '';
  let pharm2Token = '';
  let rest1Token = '';
  let adminToken = '';

  it('authenticates seeded customer and merchants without exposing passwords', async () => {
    const cust = await reqJson<{ token: string; user: { role: string } }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    expect(cust.status).toBe(200);
    expect(cust.data.user.role).toBe('CUSTOMER');
    customerToken = cust.data.token;

    const p1 = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'pharmacist@oluyolecare.ng', password: 'MerchantDemo2026!' },
    });
    expect(p1.status).toBe(200);
    pharm1Token = p1.data.token;

    const p2 = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'desk@alafiacommunal.ng', password: 'MerchantDemo2026!' },
    });
    expect(p2.status).toBe(200);
    pharm2Token = p2.data.token;

    const r1 = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'kitchen@oriolokun.ng', password: 'MerchantDemo2026!' },
    });
    expect(r1.status).toBe(200);
    rest1Token = r1.data.token;
  });

  it('returns grouped universal search results including trigram typo matches', async () => {
    const res = await reqJson<{
      pharmacyProducts: { name: string }[];
      restaurants: { name: string }[];
    }>('/api/search?q=Paracetmol');
    expect(res.status).toBe(200);
    expect(res.data.pharmacyProducts.some((p) => p.name.includes('Paracetamol'))).toBe(true);
  });

  it('enforces availability enquiry lifecycle and strict pharmacy tenant isolation', async () => {
    const bizRes = await reqJson<{ business: { id: string } }>(
      '/api/businesses/oluyole-care-pharmacy-oke-fia',
    );
    const oluyoleId = bizRes.data.business.id;

    const enqRes = await reqJson<{ enquiry: { id: string; status: string } }>('/api/enquiries', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: oluyoleId,
        requestedQuery: 'Coartem 80/480mg',
        quantityRequested: 2,
        customerNote: 'Checking shelf availability',
        fulfilmentPreference: 'COLLECTION',
      },
    });
    expect(enqRes.status).toBe(201);
    expect(enqRes.data.enquiry.status).toBe('PENDING');

    // Pharmacy 2 (Alafia) MUST be blocked from responding to Oluyole's enquiry
    const crossTenant = await reqJson('/api/merchant/enquiries/' + enqRes.data.enquiry.id + '/respond', {
      method: 'POST',
      token: pharm2Token,
      body: {
        status: 'CONFIRMED_AVAILABLE',
        quotedPriceNaira: 3800,
        pharmacistNote: 'Cross-tenant attempt',
      },
    });
    expect(crossTenant.status).toBe(403);

    // Pharmacy 1 (Oluyole) succeeds
    const validResp = await reqJson<{ enquiry: { status: string } }>(
      '/api/merchant/enquiries/' + enqRes.data.enquiry.id + '/respond',
      {
        method: 'POST',
        token: pharm1Token,
        body: {
          status: 'CONFIRMED_AVAILABLE',
          quotedPriceNaira: 3800,
          eligibleForLocalDelivery: false,
          pharmacistNote: 'Confirmed on shelf at Oke-Fia.',
        },
      },
    );
    expect(validResp.status).toBe(200);
    expect(validResp.data.enquiry.status).toBe('CONFIRMED_AVAILABLE');
  });

  it('expires overdue unanswered enquiries via background job processor', async () => {
    const bizRes = await reqJson<{ business: { id: string } }>('/api/businesses/oluyole-care-pharmacy-oke-fia');
    const enqRes = await reqJson<{ enquiry: { id: string } }>('/api/enquiries', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: bizRes.data.business.id,
        requestedQuery: 'Vitamin D3 1000IU',
        quantityRequested: 1,
        fulfilmentPreference: 'COLLECTION',
      },
    });
    const db = getDb();
    await db.execute('UPDATE availability_enquiries SET expires_at = $1 WHERE id = $2', [
      new Date(Date.now() - 60_000).toISOString(),
      enqRes.data.enquiry.id,
    ]);

    const expired = await expireOverdueEnquiries();
    expect(expired).toBeGreaterThanOrEqual(1);

    const row = await db.queryOne<{ status: string }>(
      'SELECT status FROM availability_enquiries WHERE id = $1',
      [enqRes.data.enquiry.id],
    );
    expect(row?.status).toBe('EXPIRED');
  });

  it('enforces PCN regulatory safety rules for pharmacy ordering and stock management', async () => {
    const pharmRes = await reqJson<{
      business: { id: string };
      pharmacyProducts: {
        id: string;
        name: string;
        regulatoryClassification: string;
        stockQuantity: number;
      }[];
      pharmacyCheckoutEnabled: boolean;
    }>('/api/businesses/oluyole-care-pharmacy-oke-fia');

    expect(pharmRes.data.pharmacyCheckoutEnabled).toBe(true);
    const otc = pharmRes.data.pharmacyProducts.find((p) => p.regulatoryClassification === 'ELIGIBLE_ORDINARY')!;
    const rx = pharmRes.data.pharmacyProducts.find((p) => p.regulatoryClassification === 'REQUIRES_PRESCRIPTION')!;
    const controlled = pharmRes.data.pharmacyProducts.find(
      (p) => p.regulatoryClassification === 'PROHIBITED_CONTROLLED',
    )!;

    // 1. Controlled substances MUST always be blocked with 403
    const controlledAttempt = await reqJson('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '10 Test Street',
        prescriptionReference: 'RX-FAKE-999',
        items: [{ pharmacyProductId: controlled.id, quantity: 1 }],
      },
    });
    expect(controlledAttempt.status).toBe(403);

    // 2. Prescription-only item without prescription reference MUST fail
    const missingRx = await reqJson('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '10 Test Street',
        items: [{ pharmacyProductId: rx.id, quantity: 1 }],
      },
    });
    expect(missingRx.status).toBe(409);

    // 3. Prescription-only item WITH reference succeeds, decrements stock, enters AWAITING_PRESCRIPTION_VERIFICATION after webhook
    const initialStock = rx.stockQuantity;
    const rxOrderRes = await reqJson<{
      order: { id: string; orderCategory: string; totalKobo: number; paymentReference: string };
    }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '14 Gbongan Road, Oke-Fia',
        prescriptionReference: 'UNIOSUN-RX-2026-88',
        paymentProvider: 'FLUTTERWAVE',
        items: [{ pharmacyProductId: rx.id, quantity: 1 }],
      },
    });
    expect(rxOrderRes.status).toBe(201);
    expect(rxOrderRes.data.order.orderCategory).toBe('PHARMACY');

    // Confirm atomic stock decrement
    const afterStock = (
      await getDb().queryOne<{ stock_quantity: number }>(
        'SELECT stock_quantity FROM pharmacy_products WHERE id = $1',
        [rx.id],
      )
    )!.stock_quantity;
    expect(afterStock).toBe(initialStock - 1);

    // Pay via signed sandbox endpoint
    const sig = crypto
      .createHmac('sha256', getSandboxWebhookSecret())
      .update(`${rxOrderRes.data.order.paymentReference}:${rxOrderRes.data.order.totalKobo}`)
      .digest('hex');

    const paid = await reqJson<{ orderStatus: string }>('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': sig },
      body: {
        provider: 'FLUTTERWAVE',
        eventId: `evt-rx-${rxOrderRes.data.order.id}`,
        reference: rxOrderRes.data.order.paymentReference,
        amountKobo: rxOrderRes.data.order.totalKobo,
        gatewayTransactionId: 'TXN-RX-1',
        status: 'successful',
      },
    });
    expect(paid.status).toBe(200);
    expect(paid.data.orderStatus).toBe('AWAITING_PRESCRIPTION_VERIFICATION');

    // Accepting WITHOUT verifyPrescription MUST fail
    const acceptWithoutVerify = await reqJson(`/api/merchant/orders/${rxOrderRes.data.order.id}/status`, {
      method: 'POST',
      token: pharm1Token,
      body: { nextStatus: 'ACCEPTED', note: 'Attempt without Rx verify' },
    });
    expect(acceptWithoutVerify.status).toBe(409);

    // Accepting WITH verifyPrescription succeeds, then advance to OUT_FOR_DELIVERY and mark rider approaching
    const acceptVerified = await reqJson<{ order: { status: string; prescriptionVerified: boolean } }>(
      `/api/merchant/orders/${rxOrderRes.data.order.id}/status`,
      {
        method: 'POST',
        token: pharm1Token,
        body: { nextStatus: 'ACCEPTED', verifyPrescription: true, note: 'Pharmacist verified Rx' },
      },
    );
    expect(acceptVerified.status).toBe(200);
    expect(acceptVerified.data.order.prescriptionVerified).toBe(true);

    await reqJson(`/api/merchant/orders/${rxOrderRes.data.order.id}/status`, {
      method: 'POST',
      token: pharm1Token,
      body: { nextStatus: 'PREPARING' },
    });
    await reqJson(`/api/merchant/orders/${rxOrderRes.data.order.id}/status`, {
      method: 'POST',
      token: pharm1Token,
      body: { nextStatus: 'READY_FOR_DISPATCH' },
    });

    // Cannot mark rider approaching BEFORE IN_TRANSIT
    const prematureApproach = await reqJson(`/api/merchant/orders/${rxOrderRes.data.order.id}/delivery`, {
      method: 'POST',
      token: pharm1Token,
      body: { status: 'ASSIGNED', isApproachingDestination: true },
    });
    expect(prematureApproach.status).toBe(409);

    const dispatched = await reqJson(`/api/merchant/orders/${rxOrderRes.data.order.id}/delivery`, {
      method: 'POST',
      token: pharm1Token,
      body: { status: 'IN_TRANSIT', isApproachingDestination: true, proofNote: 'Near gate' },
    });
    expect(dispatched.status).toBe(200);

    // 4. Eligible OTC item respects central feature gate when disabled
    await getDb().execute("UPDATE system_configurations SET value = 'false' WHERE key = 'pharmacy_online_checkout_enabled'");
    const gatedAttempt = await reqJson('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Counter pickup',
        items: [{ pharmacyProductId: otc.id, quantity: 1 }],
      },
    });
    expect(gatedAttempt.status).toBe(403);
    await getDb().execute("UPDATE system_configurations SET value = 'true' WHERE key = 'pharmacy_online_checkout_enabled'");
  });

  it('verifies restaurant pricing and idempotent webhook verification', async () => {
    const restRes = await reqJson<{ business: { id: string }; menuItems: { id: string }[] }>(
      '/api/businesses/ori-olokun-heritage-kitchen-dada-estate',
    );
    const menuId = restRes.data.menuItems[0].id;

    const orderRes = await reqJson<{
      order: { id: string; totalKobo: number; paymentReference: string; paymentStatus: string };
    }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: restRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Plot 14 Gbongan Road',
        paymentProvider: 'FLUTTERWAVE',
        items: [{ menuItemId: menuId, quantity: 1 }],
      },
    });
    expect(orderRes.status).toBe(201);
    expect(orderRes.data.order.paymentStatus).toBe('PENDING');

    const initRes = await reqJson<{ sandboxVerificationToken: string }>('/api/payments/initialize', {
      method: 'POST',
      token: customerToken,
      body: { orderId: orderRes.data.order.id },
    });
    expect(initRes.status).toBe(200);

    // Forged sandbox signature MUST fail
    const forged = await reqJson('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': 'forged-signature' },
      body: {
        provider: 'FLUTTERWAVE',
        eventId: 'evt-forged-1',
        reference: orderRes.data.order.paymentReference,
        amountKobo: orderRes.data.order.totalKobo,
        gatewayTransactionId: 'TXN-1',
        status: 'successful',
      },
    });
    expect(forged.status).toBe(401);

    // Legitimate server-signed sandbox confirmation succeeds
    const validSig = crypto
      .createHmac('sha256', getSandboxWebhookSecret())
      .update(`${orderRes.data.order.paymentReference}:${orderRes.data.order.totalKobo}`)
      .digest('hex');

    const firstWebhook = await reqJson<{ idempotentDuplicate: boolean; paymentStatus: string }>(
      '/api/payments/sandbox/complete',
      {
        method: 'POST',
        headers: { 'x-nitosi-sandbox-sig': validSig },
        body: {
          provider: 'FLUTTERWAVE',
          eventId: 'evt-valid-1',
          reference: orderRes.data.order.paymentReference,
          amountKobo: orderRes.data.order.totalKobo,
          gatewayTransactionId: 'TXN-VALID-1',
          status: 'successful',
        },
      },
    );
    expect(firstWebhook.status).toBe(200);
    expect(firstWebhook.data.paymentStatus).toBe('PAID');
    expect(firstWebhook.data.idempotentDuplicate).toBe(false);

    // Replay of same eventId is idempotent
    const replay = await reqJson<{ idempotentDuplicate: boolean }>('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': validSig },
      body: {
        provider: 'FLUTTERWAVE',
        eventId: 'evt-valid-1',
        reference: orderRes.data.order.paymentReference,
        amountKobo: orderRes.data.order.totalKobo,
        gatewayTransactionId: 'TXN-VALID-1',
        status: 'successful',
      },
    });
    expect(replay.status).toBe(200);
    expect(replay.data.idempotentDuplicate).toBe(true);

    // Restaurant accepts paid order
    const acceptRes = await reqJson<{ order: { status: string } }>(
      `/api/merchant/orders/${orderRes.data.order.id}/status`,
      {
        method: 'POST',
        token: rest1Token,
        body: { nextStatus: 'ACCEPTED', note: 'Accepted' },
      },
    );
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.data.order.status).toBe('ACCEPTED');
  });

  it('prevents merchant product self-classification and audits admin safety classification', async () => {
    const claim = await reqJson<{ token: string; user: { role: string } }>('/api/auth/admin/claim', {
      method: 'POST',
      body: {
        email: 'ops@nitosi.ng',
        fullName: 'Nítòsí Ops Lead',
        password: 'OpsSecurePassword2026!',
      },
    });
    expect(claim.status).toBe(200);
    expect(claim.data.user.role).toBe('ADMIN');
    adminToken = claim.data.token;

    // Second different email claim MUST fail
    const secondClaim = await reqJson('/api/auth/admin/claim', {
      method: 'POST',
      body: {
        email: 'attacker@example.com',
        password: 'AnotherPassword123!',
      },
    });
    expect(secondClaim.status).toBe(401);

    // Merchant submits a product; server forces NOT_APPROVED / PENDING_ADMIN_APPROVAL
    const createdProd = await reqJson<{
      product: { id: string; regulatoryClassification: string; listingStatus: string };
    }>('/api/merchant/pharmacy-products', {
      method: 'POST',
      token: pharm1Token,
      body: {
        name: 'Zinc Tablets 20mg',
        brand: 'Emzor',
        genericName: 'Zinc Sulfate',
        description: 'Paediatric & adult wellness supplement',
        strengthOrPack: 'Pack of 10 Tablets',
        category: 'Vitamins & Supplements',
        requiresPharmacistReview: false,
        availabilityConfidence: 'PROVIDER_CONFIRMED',
        indicativePriceNaira: 1200,
        stockQuantity: 25,
      },
    });
    expect(createdProd.status).toBe(201);
    expect(createdProd.data.product.regulatoryClassification).toBe('NOT_APPROVED');
    expect(createdProd.data.product.listingStatus).toBe('PENDING_ADMIN_APPROVAL');

    // Admin classifies product as ELIGIBLE_ORDINARY
    const classifyRes = await reqJson(`/api/admin/pharmacy-products/${createdProd.data.product.id}/classify`, {
      method: 'POST',
      token: adminToken,
      body: {
        regulatoryClassification: 'ELIGIBLE_ORDINARY',
        listingStatus: 'ACTIVE',
        reason: 'Approved OTC supplement',
      },
    });
    expect(classifyRes.status).toBe(200);
  });

  it('persists, revalidates, refreshes, and idempotently consumes purchase intents across price/stock changes', async () => {
    const pharmRes = await reqJson<{
      business: { id: string; slug: string };
      pharmacyProducts: {
        id: string;
        name: string;
        regulatoryClassification: string;
        indicativePriceKobo: number;
        stockQuantity: number;
      }[];
    }>('/api/businesses/oluyole-care-pharmacy-oke-fia');

    const otc = pharmRes.data.pharmacyProducts.find((p) => p.regulatoryClassification === 'ELIGIBLE_ORDINARY')!;

    // 1. Open redirect attempt in returnRoute is rejected by strict validation, valid safe returnRoute succeeds
    const unsafeIntentRes = await reqJson('/api/purchase-intents', {
      method: 'POST',
      body: {
        intentType: 'DIRECT_CHECKOUT',
        returnRoute: 'https://attacker.example/redirect',
        businessId: pharmRes.data.business.id,
        businessSlug: pharmRes.data.business.slug,
        fulfilmentMethod: 'DELIVERY',
        items: [
          {
            kind: 'PHARMACY_PRODUCT',
            id: otc.id,
            name: otc.name,
            unitPriceKobo: otc.indicativePriceKobo,
            quantity: 3,
          },
        ],
      },
    });
    expect(unsafeIntentRes.status).toBe(400);

    // Unauthenticated user creates DIRECT_CHECKOUT intent before sign-in
    const intentRes = await reqJson<{ intent: { id: string; returnRoute: string } }>('/api/purchase-intents', {
      method: 'POST',
      body: {
        intentType: 'DIRECT_CHECKOUT',
        returnRoute: 'business-detail',
        businessId: pharmRes.data.business.id,
        businessSlug: pharmRes.data.business.slug,
        fulfilmentMethod: 'DELIVERY',
        items: [
          {
            kind: 'PHARMACY_PRODUCT',
            id: otc.id,
            name: otc.name,
            unitPriceKobo: otc.indicativePriceKobo,
            quantity: 3,
          },
        ],
      },
    });
    expect(intentRes.status).toBe(201);
    expect(intentRes.data.intent.returnRoute).toBe('business-detail');

    const db = getDb();
    const originalPrice = otc.indicativePriceKobo;
    const originalStock = otc.stockQuantity;

    // Simulate live merchant stock drop to 2 and price change while customer signs in
    await db.execute('UPDATE pharmacy_products SET stock_quantity = 2, indicative_price_kobo = $1 WHERE id = $2', [
      originalPrice + 20000,
      otc.id,
    ]);

    const revalRes = await reqJson<{
      validForCheckout: boolean;
      expired: boolean;
      warnings: string[];
      revalidatedItems: { validatedQuantity: number; liveUnitPriceKobo: number; available: boolean }[];
    }>(`/api/purchase-intents/${intentRes.data.intent.id}/revalidate`, {
      token: customerToken,
    });
    expect(revalRes.status).toBe(200);
    expect(revalRes.data.validForCheckout).toBe(true);
    expect(revalRes.data.warnings.length).toBeGreaterThanOrEqual(1);
    expect(revalRes.data.revalidatedItems[0].validatedQuantity).toBe(2);
    expect(revalRes.data.revalidatedItems[0].liveUnitPriceKobo).toBe(originalPrice + 20000);

    // Simulate expired intent -> expired=true, then refresh restores validity
    await db.execute('UPDATE purchase_intents SET expires_at = $1 WHERE id = $2', [
      new Date(Date.now() - 5 * 60_000).toISOString(),
      intentRes.data.intent.id,
    ]);
    const expiredRes = await reqJson<{ expired: boolean; validForCheckout: boolean }>(
      `/api/purchase-intents/${intentRes.data.intent.id}/revalidate`,
      { token: customerToken },
    );
    expect(expiredRes.data.expired).toBe(true);
    expect(expiredRes.data.validForCheckout).toBe(false);

    const refreshedRes = await reqJson<{ expired: boolean; validForCheckout: boolean }>(
      `/api/purchase-intents/${intentRes.data.intent.id}/refresh`,
      { method: 'POST', token: customerToken },
    );
    expect(refreshedRes.data.expired).toBe(false);
    expect(refreshedRes.data.validForCheckout).toBe(true);

    // Double-submit with same idempotencyKey MUST return identical order without double stock decrement
    const idempKey = `idemp-test-${Date.now()}`;
    const ord1 = await reqJson<{ order: { id: string; orderNumber: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Pickup desk',
        idempotencyKey: idempKey,
        intentId: intentRes.data.intent.id,
        items: [{ pharmacyProductId: otc.id, quantity: 1 }],
      },
    });
    expect(ord1.status).toBe(201);

    const ord2 = await reqJson<{ order: { id: string; orderNumber: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmRes.data.business.id,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Pickup desk',
        idempotencyKey: idempKey,
        intentId: intentRes.data.intent.id,
        items: [{ pharmacyProductId: otc.id, quantity: 1 }],
      },
    });
    expect(ord2.status).toBe(201);
    expect(ord2.data.order.id).toBe(ord1.data.order.id);

    const afterDoubleStock = (
      await db.queryOne<{ stock_quantity: number }>(
        'SELECT stock_quantity FROM pharmacy_products WHERE id = $1',
        [otc.id],
      )
    )!.stock_quantity;
    expect(afterDoubleStock).toBe(1);

    // Revalidating consumed intent identifies alreadyCompletedOrder
    const consumedRes = await reqJson<{ alreadyCompletedOrder: { id: string } | null }>(
      `/api/purchase-intents/${intentRes.data.intent.id}/revalidate`,
      { token: customerToken },
    );
    expect(consumedRes.data.alreadyCompletedOrder?.id).toBe(ord1.data.order.id);

    // Restore original seed stock & price for clean DB state
    await db.execute('UPDATE pharmacy_products SET stock_quantity = $1, indicative_price_kobo = $2 WHERE id = $3', [
      originalStock,
      originalPrice,
      otc.id,
    ]);
  });

  it('recovers cleanly from failed payment on the same order and switches gateway', async () => {
    const restRes = await reqJson<{ business: { id: string }; menuItems: { id: string }[] }>(
      '/api/businesses/ori-olokun-heritage-kitchen-dada-estate',
    );
    const dishId = restRes.data.menuItems[0].id;

    const orderRes = await reqJson<{
      order: { id: string; totalKobo: number; paymentReference: string; paymentProvider: string };
    }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: restRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '18 Osogbo Ring Road',
        paymentProvider: 'FLUTTERWAVE',
        items: [{ menuItemId: dishId, quantity: 1 }],
      },
    });
    expect(orderRes.status).toBe(201);

    const flwSig = crypto
      .createHmac('sha256', getSandboxWebhookSecret())
      .update(`${orderRes.data.order.paymentReference}:${orderRes.data.order.totalKobo}`)
      .digest('hex');

    const failRes = await reqJson<{ orderStatus: string; paymentStatus: string }>('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': flwSig },
      body: {
        provider: 'FLUTTERWAVE',
        eventId: `evt-fail-${Date.now()}`,
        reference: orderRes.data.order.paymentReference,
        amountKobo: orderRes.data.order.totalKobo,
        gatewayTransactionId: 'TXN-FAIL-1',
        status: 'failed',
      },
    });
    expect(failRes.status).toBe(200);
    expect(failRes.data.orderStatus).toBe('PAYMENT_FAILED');
    expect(failRes.data.paymentStatus).toBe('FAILED');

    // Retry on the SAME order switching to PAYSTACK
    const retryInit = await reqJson<{
      provider: string;
      reference: string;
      amountKobo: number;
      sandboxVerificationToken: string;
    }>('/api/payments/initialize', {
      method: 'POST',
      token: customerToken,
      body: { orderId: orderRes.data.order.id, paymentProvider: 'PAYSTACK' },
    });
    expect(retryInit.status).toBe(200);
    expect(retryInit.data.provider).toBe('PAYSTACK');
    expect(retryInit.data.reference).not.toBe(orderRes.data.order.paymentReference);

    const retryPaid = await reqJson<{ orderStatus: string; paymentStatus: string }>('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': retryInit.data.sandboxVerificationToken },
      body: {
        provider: 'PAYSTACK',
        eventId: `evt-retry-ok-${Date.now()}`,
        reference: retryInit.data.reference,
        amountKobo: retryInit.data.amountKobo,
        gatewayTransactionId: 'TXN-RETRY-OK',
        status: 'successful',
      },
    });
    expect(retryPaid.status).toBe(200);
    expect(retryPaid.data.paymentStatus).toBe('PAID');
    expect(retryPaid.data.orderStatus).toBe('READY_FOR_DISPATCH');
  });

  it('handles Google OAuth PKCE state, cancellation, verified-email role preservation, and single-use exchange', async () => {
    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;

    const unconfigured = await reqJson<{ configured: boolean }>('/api/auth/google/status');
    expect(unconfigured.data.configured).toBe(false);

    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';

    try {
      const { handleGoogleCallback } = await import('../src/server/services/googleAuthService');
      const configured = await reqJson<{ configured: boolean }>('/api/auth/google/status');
      expect(configured.data.configured).toBe(true);

      const restRes = await reqJson<{ business: { id: string; slug: string }; menuItems: { id: string; name: string; priceKobo: number }[] }>(
        '/api/businesses/ori-olokun-heritage-kitchen-dada-estate',
      );
      const intentRes = await reqJson<{ intent: { id: string } }>('/api/purchase-intents', {
        method: 'POST',
        body: {
          intentType: 'DIRECT_CHECKOUT',
          returnRoute: 'business-detail',
          businessId: restRes.data.business.id,
          businessSlug: restRes.data.business.slug,
          fulfilmentMethod: 'DELIVERY',
          items: [
            {
              kind: 'MENU_ITEM',
              id: restRes.data.menuItems[0].id,
              name: restRes.data.menuItems[0].name,
              unitPriceKobo: restRes.data.menuItems[0].priceKobo,
              quantity: 1,
            },
          ],
        },
      });

      // 1. Cancellation preserves intentId and prevents state replay
      const cancelUrlRes = await reqJson<{ url: string; state: string }>(
        `/api/auth/google/url?returnRoute=business-detail&intentId=${intentRes.data.intent.id}`,
      );
      expect(cancelUrlRes.status).toBe(200);
      expect(cancelUrlRes.data.url).toContain('code_challenge_method=S256');

      const cancelOutcome = await handleGoogleCallback({
        error: 'access_denied',
        state: cancelUrlRes.data.state,
      });
      expect(cancelOutcome.status).toBe('CANCELLED');
      expect(cancelOutcome.intentId).toBe(intentRes.data.intent.id);

      const replayState = await handleGoogleCallback({
        code: 'fake-code',
        state: cancelUrlRes.data.state,
      });
      expect(replayState.status).toBe('ERROR');

      // 2. Unverified Google email is rejected
      const unverifiedUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
      const unverifiedOutcome = await handleGoogleCallback(
        { code: 'auth-code-unverified', state: unverifiedUrl.data.state },
        {
          fetchFn: async () =>
            new Response(JSON.stringify({ id_token: 'mock.jwt.token' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          verifyIdTokenFn: async () => ({
            sub: 'google-sub-unverified',
            email: 'unverified@example.com',
            emailVerified: false,
            name: 'Unverified User',
          }),
        },
      );
      expect(unverifiedOutcome.status).toBe('ERROR');

      // 3. Verified email matching existing MERCHANT_OWNER links & preserves MERCHANT_OWNER role without duplicate users
      const linkUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=account');
      const linkOutcome = await handleGoogleCallback(
        { code: 'auth-code-merchant', state: linkUrl.data.state },
        {
          fetchFn: async () =>
            new Response(JSON.stringify({ id_token: 'mock.jwt.token' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          verifyIdTokenFn: async () => ({
            sub: 'google-sub-pharm1',
            email: 'pharmacist@oluyolecare.ng',
            emailVerified: true,
            name: 'Pharm. Adebisi',
          }),
        },
      );
      expect(linkOutcome.status).toBe('SUCCESS');
      if (linkOutcome.status !== 'SUCCESS') throw new Error('Expected link success');

      const linkExchange = await reqJson<{
        token: string;
        user: { email: string; role: string };
        linkedExistingAccount: boolean;
      }>('/api/auth/google/exchange', {
        method: 'POST',
        body: { code: linkOutcome.handoffCode },
      });
      expect(linkExchange.status).toBe(200);
      expect(linkExchange.data.linkedExistingAccount).toBe(true);
      expect(linkExchange.data.user.role).toBe('MERCHANT_OWNER');

      // Reusing same handoff code MUST fail
      const reuseExchange = await reqJson('/api/auth/google/exchange', {
        method: 'POST',
        body: { code: linkOutcome.handoffCode },
      });
      expect(reuseExchange.status).toBe(401);

      const dupCount = (
        await getDb().queryOne<{ c: number }>(
          "SELECT COUNT(*)::int AS c FROM users WHERE LOWER(email) = 'pharmacist@oluyolecare.ng'",
        )
      )!.c;
      expect(dupCount).toBe(1);

      // 4. Brand-new Google user strictly receives CUSTOMER role and resumes saved intent
      const newUrl = await reqJson<{ state: string }>(
        `/api/auth/google/url?returnRoute=business-detail&intentId=${intentRes.data.intent.id}`,
      );
      const newOutcome = await handleGoogleCallback(
        { code: 'auth-code-new', state: newUrl.data.state },
        {
          fetchFn: async () =>
            new Response(JSON.stringify({ id_token: 'mock.jwt.token' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          verifyIdTokenFn: async () => ({
            sub: 'google-sub-new-buyer-999',
            email: 'osogbo.new.buyer@gmail.com',
            emailVerified: true,
            name: 'Tunde Bakare',
          }),
        },
      );
      expect(newOutcome.status).toBe('SUCCESS');
      if (newOutcome.status !== 'SUCCESS') throw new Error('Expected new user success');

      const newExchange = await reqJson<{
        token: string;
        user: { role: string; phone: string };
        intentId: string | null;
        isNewAccount: boolean;
      }>('/api/auth/google/exchange', {
        method: 'POST',
        body: { code: newOutcome.handoffCode },
      });
      expect(newExchange.status).toBe(200);
      expect(newExchange.data.isNewAccount).toBe(true);
      expect(newExchange.data.user.role).toBe('CUSTOMER');
      expect(newExchange.data.intentId).toBe(intentRes.data.intent.id);

      // Placing order supplies missing phone and updates user record cleanly
      const oauthOrder = await reqJson<{ order: { customerPhone: string } }>('/api/orders', {
        method: 'POST',
        token: newExchange.data.token,
        body: {
          businessId: restRes.data.business.id,
          fulfilmentMethod: 'DELIVERY',
          deliveryArea: 'Oke-Fia',
          deliveryAddress: 'No 5 Balogun Street',
          customerPhone: '+234 803 555 0199',
          intentId: intentRes.data.intent.id,
          items: [{ menuItemId: restRes.data.menuItems[0].id, quantity: 1 }],
        },
      });
      expect(oauthOrder.status).toBe(201);
      expect(oauthOrder.data.order.customerPhone).toBe('+234 803 555 0199');

      // 5. Existing Google-linked account rejects hijacking from a different Google sub
      const conflictUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=account');
      const conflictOutcome = await handleGoogleCallback(
        { code: 'auth-code-conflict', state: conflictUrl.data.state },
        {
          fetchFn: async () =>
            new Response(JSON.stringify({ id_token: 'mock.jwt.token' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          verifyIdTokenFn: async () => ({
            sub: 'google-sub-attacker-9999',
            email: 'pharmacist@oluyolecare.ng',
            emailVerified: true,
            name: 'Attacker',
          }),
        },
      );
      expect(conflictOutcome.status).toBe('ERROR');
    } finally {
      if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
    }
  });

  it('enforces real merchant discoverability on verification approval, non-demo prominence, and production demo filtering', async () => {
    // 1. Register a brand-new real merchant kitchen in Osogbo & verify OTP
    const regSignupRes = await reqJson<{ requiresEmailVerification: boolean }>('/api/auth/register-merchant', {
      method: 'POST',
      body: {
        fullName: 'Chief Mrs. Abosede Adebayo',
        email: 'abosede@osunheritagekitchen.ng',
        password: 'RealKitchen2026!',
        phone: '+234 803 777 1212',
        businessName: 'Osun Heritage Kitchen',
        businessType: 'RESTAURANT',
        area: 'Oke-Fia',
        address: '22 Fagbewesa Street, Osogbo',
        landmark: 'Opposite Oke-Fia Roundabout',
        tagline: 'Freshly pounded iyan and amala in central Osogbo',
      },
    });
    expect(regSignupRes.status).toBe(201);
    expect(regSignupRes.data.requiresEmailVerification).toBe(true);

    const otpCode = capturedOtpsByEmail.get('abosede@osunheritagekitchen.ng');
    expect(otpCode).toMatch(/^\d{6}$/);
    const regRes = await reqJson<{
      token: string;
      user: { role: string; organisationId: string };
    }>('/api/auth/verify-email-otp', {
      method: 'POST',
      body: { email: 'abosede@osunheritagekitchen.ng', code: otpCode },
    });
    expect(regRes.status).toBe(200);
    const realMerchantToken = regRes.data.token;
    const workspaceRes = await reqJson<{ business: { id: string } }>('/api/merchant/workspace', {
      token: realMerchantToken,
    });
    expect(workspaceRes.status).toBe(200);
    const realBusinessId = workspaceRes.data.business.id;

    // 2. While PENDING_REVIEW, it MUST NOT appear in public directory or search, even by exact name
    const prePubList = await reqJson<{ businesses: { id: string }[] }>('/api/businesses');
    expect(prePubList.data.businesses.some((b) => b.id === realBusinessId)).toBe(false);

    const prePubSearch = await reqJson<{ restaurants: { id: string }[] }>(
      '/api/search?q=Osun%20Heritage%20Kitchen',
    );
    expect(prePubSearch.data.restaurants.some((b) => b.id === realBusinessId)).toBe(false);

    // Merchant edits business profile + adds signature dish while awaiting approval
    const menuAdd = await reqJson<{ item: { id: string } }>('/api/merchant/menu-items', {
      method: 'POST',
      token: realMerchantToken,
      body: {
        menuCategory: 'Local Swallows',
        name: 'Amala & Ewedu Gbegiri Special',
        description: 'Authentic Osogbo abula served hot',
        priceNaira: 3800,
        prepTimeMinutes: 20,
        isAvailable: true,
      },
    });
    expect(menuAdd.status).toBe(201);

    // 3. Admin approves -> VERIFIED; merchant immediately appears publicly & search indexes item
    const adminLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ops.admin@nitosi.ng', password: 'AdminDemo2026!' },
    });
    if (adminLogin.status === 200) {
      adminToken = adminLogin.data.token;
    }

    const approveRes = await reqJson('/api/admin/businesses/' + realBusinessId + '/verify', {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'VERIFIED',
        hoursVerified: true,
        reviewNote: 'Verified physical kitchen inspection in Oke-Fia',
      },
    });
    expect(approveRes.status).toBe(200);

    const pubListAfter = await reqJson<{ businesses: { id: string; isDemo: boolean }[] }>('/api/businesses');
    const foundIdx = pubListAfter.data.businesses.findIndex((b) => b.id === realBusinessId);
    expect(foundIdx).toBeGreaterThanOrEqual(0);
    // Real merchant (isDemo: false) MUST rank ahead of demo businesses even with zero prior orders
    expect(pubListAfter.data.businesses[foundIdx].isDemo).toBe(false);
    const firstDemoIdx = pubListAfter.data.businesses.findIndex((b) => b.isDemo);
    if (firstDemoIdx !== -1) {
      expect(foundIdx).toBeLessThan(firstDemoIdx);
    }

    // 4. Universal search finds both the verified business and its newly created menu item
    const itemSearch = await reqJson<{
      restaurants: { id: string }[];
      menuItems: { name: string; businessId: string }[];
    }>('/api/search?q=Ewedu');
    expect(itemSearch.data.menuItems.some((m) => m.businessId === realBusinessId)).toBe(true);

    const bizSearch = await reqJson<{ restaurants: { id: string }[] }>('/api/search?q=Osun%20Heritage');
    expect(bizSearch.data.restaurants.some((b) => b.id === realBusinessId)).toBe(true);

    // 5. Production mode hides demo businesses while continuing to showcase real verified merchants
    const prevEnv = process.env.NODE_ENV;
    const prevShowDemo = process.env.NITOSI_SHOW_DEMO;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.NITOSI_SHOW_DEMO;

      const prodList = await reqJson<{ businesses: { id: string; isDemo: boolean }[] }>('/api/businesses');
      expect(prodList.data.businesses.some((b) => b.id === realBusinessId)).toBe(true);
      expect(prodList.data.businesses.some((b) => b.isDemo)).toBe(false);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevShowDemo === undefined) delete process.env.NITOSI_SHOW_DEMO;
      else process.env.NITOSI_SHOW_DEMO = prevShowDemo;
    }

    // 6. Rejecting or suspending immediately hides business from public discovery again
    const rejectRes = await reqJson('/api/admin/businesses/' + realBusinessId + '/verify', {
      method: 'POST',
      token: adminToken,
      body: {
        verificationStatus: 'REJECTED',
        hoursVerified: false,
        reviewNote: 'Needs updated hygiene certificate',
      },
    });
    expect(rejectRes.status).toBe(200);

    const hiddenAfterReject = await reqJson<{ businesses: { id: string }[] }>('/api/businesses');
    expect(hiddenAfterReject.data.businesses.some((b) => b.id === realBusinessId)).toBe(false);
  });

  it('accepts non-RFC UUID and text entity IDs across checkout/payment while rejecting unsafe identifiers', async () => {
    const db = getDb();
    const restRes = await reqJson<{ business: { id: string } }>(
      '/api/businesses/ori-olokun-heritage-kitchen-dada-estate',
    );
    const bizId = restRes.data.business.id;

    // Insert prepopulated-style menu items with non-RFC-v4 UUID and readable text slug ID
    const legacyTextMenuId = 'menu-ori-prepop-001';
    const zeroedUuidMenuId = '00000000-0000-0000-0000-000000000099';
    const nowIso = new Date().toISOString();

    await db.execute(
      `INSERT INTO menu_items (id, business_id, menu_category, name, description, price_kobo, prep_time_minutes, is_available, dietary_note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 20, TRUE, '', $7)
       ON CONFLICT (id) DO NOTHING`,
      [legacyTextMenuId, bizId, 'Prepopulated Specials', 'Special Ofada Tray', 'Legacy text-ID menu item', 420000, nowIso],
    );
    await db.execute(
      `INSERT INTO menu_items (id, business_id, menu_category, name, description, price_kobo, prep_time_minutes, is_available, dietary_note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 20, TRUE, '', $7)
       ON CONFLICT (id) DO NOTHING`,
      [zeroedUuidMenuId, bizId, 'Prepopulated Specials', 'Zero-UUID Pepper Soup', 'Non-v4 UUID item', 355000, nowIso],
    );

    // Malformed / injection-style menuItemId MUST still return 400 VALIDATION_ERROR
    const invalidIdOrder = await reqJson<{ error: { code: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: bizId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Counter pickup',
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId: "menu-1'; DROP TABLE orders;--", quantity: 1 }],
      },
    });
    expect(invalidIdOrder.status).toBe(400);
    expect(invalidIdOrder.data.error.code).toBe('VALIDATION_ERROR');

    // Legacy text ID and non-v4 UUID MUST succeed end-to-end
    const validTextOrder = await reqJson<{
      order: { id: string; items: { menuItemId: string | null }[] };
    }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: bizId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Pickup desk',
        paymentProvider: 'PAYSTACK',
        items: [
          { menuItemId: legacyTextMenuId, quantity: 1 },
          { menuItemId: zeroedUuidMenuId, quantity: 1 },
        ],
      },
    });
    expect(validTextOrder.status).toBe(201);
    expect(validTextOrder.data.order.items.some((i) => i.menuItemId === legacyTextMenuId)).toBe(true);
    expect(validTextOrder.data.order.items.some((i) => i.menuItemId === zeroedUuidMenuId)).toBe(true);

    const initRes = await reqJson<{ mode: string; provider: string }>('/api/payments/initialize', {
      method: 'POST',
      token: customerToken,
      body: { orderId: validTextOrder.data.order.id, paymentProvider: 'PAYSTACK' },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.data.provider).toBe('PAYSTACK');
  });

  it('never falls back to simulated SANDBOX when live gateway keys are set or in production, rotates references on retry, and verifies payments server-side', async () => {
    const {
      initializeOrderPayment,
      verifyOrderPaymentWithGateway,
    } = await import('../src/server/services/paymentService');
    const db = getDb();

    const customer = (await db.queryOne<{
      id: string;
      email: string;
      full_name: string;
      phone: string;
      role: 'CUSTOMER';
      default_area: string;
      saved_address: string;
      notify_sms: boolean;
      notify_email: boolean;
    }>(
      "SELECT id, email, full_name, phone, role, default_area, saved_address, notify_sms, notify_email FROM users WHERE LOWER(email) = 'ada.customer@nitosi.ng' LIMIT 1",
    ))!;

    const authCustomer = {
      id: customer.id,
      email: customer.email,
      fullName: customer.full_name,
      phone: customer.phone,
      role: 'CUSTOMER' as const,
      organisationId: null,
      organisationName: null,
      businessType: null,
      defaultArea: customer.default_area,
      savedAddress: customer.saved_address,
      notifySms: Boolean(customer.notify_sms),
      notifyEmail: Boolean(customer.notify_email),
    };

    const restRes = await reqJson<{ business: { id: string }; menuItems: { id: string }[] }>(
      '/api/businesses/ori-olokun-heritage-kitchen-dada-estate',
    );
    const orderRes = await reqJson<{
      order: { id: string; totalKobo: number; paymentReference: string };
    }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: restRes.data.business.id,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Plot 21 Ring Road',
        paymentProvider: 'FLUTTERWAVE',
        items: [{ menuItemId: restRes.data.menuItems[0].id, quantity: 1 }],
      },
    });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.data.order.id;

    const prevFlwKey = process.env.FLW_SECRET_KEY;
    const prevFlwHash = process.env.FLW_WEBHOOK_HASH;
    const prevPaystackKey = process.env.PAYSTACK_SECRET_KEY;
    const prevVitest = process.env.VITEST;
    const prevNodeEnv = process.env.NODE_ENV;

    try {
      // 1. Live Flutterwave succeeds with exact decimal NGN amount and callback URL
      process.env.FLW_SECRET_KEY = 'FLWSECK_TEST-live-check';
      let capturedFlwBody: Record<string, unknown> | null = null;
      const flwLive = await initializeOrderPayment(authCustomer, orderId, 'FLUTTERWAVE', 'req-1', {
        requestOrigin: 'https://nitosi.vercel.app',
        fetchFn: async (_url, init) => {
          capturedFlwBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              status: 'success',
              data: { link: 'https://checkout.flutterwave.com/v3/hosted/pay/test-session-1' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });
      expect(flwLive.mode).toBe('LIVE');
      expect(flwLive.checkoutUrl).toBe('https://checkout.flutterwave.com/v3/hosted/pay/test-session-1');
      expect(capturedFlwBody?.['amount']).toBe(Number((orderRes.data.order.totalKobo / 100).toFixed(2)));
      expect(String(capturedFlwBody?.['redirect_url'])).toContain('https://nitosi.vercel.app/?payment_provider=FLUTTERWAVE');

      // 2. Live Flutterwave HTTP 401 error MUST throw 502 PAYMENT_GATEWAY_AUTH_ERROR (NEVER fall back to SANDBOX)
      await expect(
        initializeOrderPayment(authCustomer, orderId, 'FLUTTERWAVE', 'req-2', {
          requestOrigin: 'https://nitosi.vercel.app',
          fetchFn: async () =>
            new Response(JSON.stringify({ status: 'error', message: 'Invalid authorization key' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      ).rejects.toMatchObject({ statusCode: 502, code: 'PAYMENT_GATEWAY_AUTH_ERROR' });

      // 3. Switching to Paystack rotates reference (no Duplicate Transaction Reference) & uses callback_url
      process.env.PAYSTACK_SECRET_KEY = 'sk_test_live_check';
      let capturedPskBody: Record<string, unknown> | null = null;
      const pskLive1 = await initializeOrderPayment(authCustomer, orderId, 'PAYSTACK', 'req-3', {
        requestOrigin: 'https://nitosi.vercel.app',
        fetchFn: async (_url, init) => {
          capturedPskBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              status: true,
              data: { authorization_url: 'https://checkout.paystack.com/access_code_1' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });
      expect(pskLive1.mode).toBe('LIVE');
      expect(pskLive1.checkoutUrl).toBe('https://checkout.paystack.com/access_code_1');
      expect(String(capturedPskBody?.['callback_url'])).toContain('https://nitosi.vercel.app/?payment_provider=PAYSTACK');

      // Second Paystack init while INITIALIZED must rotate reference cleanly
      const pskLive2 = await initializeOrderPayment(authCustomer, orderId, 'PAYSTACK', 'req-4', {
        requestOrigin: 'https://nitosi.vercel.app',
        fetchFn: async () =>
          new Response(
            JSON.stringify({
              status: true,
              data: { authorization_url: 'https://checkout.paystack.com/access_code_2' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      });
      expect(pskLive2.reference).not.toBe(pskLive1.reference);

      // 4. Outside test env when keys are missing, MUST throw 503 PAYMENT_GATEWAY_NOT_CONFIGURED (never SANDBOX)
      delete process.env.PAYSTACK_SECRET_KEY;
      delete process.env.FLW_SECRET_KEY;
      try {
        delete process.env.VITEST;
        process.env.NODE_ENV = 'production';
        await expect(
          initializeOrderPayment(authCustomer, orderId, 'PAYSTACK', 'req-5'),
        ).rejects.toMatchObject({ statusCode: 503, code: 'PAYMENT_GATEWAY_NOT_CONFIGURED' });
      } finally {
        if (prevVitest === undefined) delete process.env.VITEST;
        else process.env.VITEST = prevVitest;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
      }

      // 5. Server-side Paystack gateway verification marks order PAID idempotently and rejects underpaid amount
      process.env.PAYSTACK_SECRET_KEY = 'sk_test_live_check';
      await expect(
        verifyOrderPaymentWithGateway(
          authCustomer,
          { reference: pskLive2.reference, orderId, provider: 'PAYSTACK' },
          'req-verify-underpaid',
          {
            fetchFn: async () =>
              new Response(
                JSON.stringify({
                  status: true,
                  data: {
                    id: 991122,
                    status: 'success',
                    reference: pskLive2.reference,
                    amount: orderRes.data.order.totalKobo - 500,
                    currency: 'NGN',
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
          },
        ),
      ).rejects.toMatchObject({ statusCode: 409 });

      const verified = await verifyOrderPaymentWithGateway(
        authCustomer,
        { reference: pskLive2.reference, orderId, provider: 'PAYSTACK' },
        'req-verify-ok',
        {
          fetchFn: async () =>
            new Response(
              JSON.stringify({
                status: true,
                data: {
                  id: 991123,
                  status: 'success',
                  reference: pskLive2.reference,
                  amount: orderRes.data.order.totalKobo,
                  currency: 'NGN',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        },
      );
      expect(verified.paymentStatus).toBe('PAID');

      // 6. Native Paystack webhook with valid HMAC-SHA512 on a separate order is accepted cleanly
      const order2 = await reqJson<{ order: { id: string; totalKobo: number; paymentReference: string } }>('/api/orders', {
        method: 'POST',
        token: customerToken,
        body: {
          businessId: restRes.data.business.id,
          fulfilmentMethod: 'COLLECTION',
          deliveryArea: 'Oke-Fia',
          deliveryAddress: 'Pickup counter',
          paymentProvider: 'PAYSTACK',
          items: [{ menuItemId: restRes.data.menuItems[0].id, quantity: 1 }],
        },
      });
      const nativePayload = JSON.stringify({
        event: 'charge.success',
        data: {
          id: 88776655,
          reference: order2.data.order.paymentReference,
          amount: order2.data.order.totalKobo,
          currency: 'NGN',
          status: 'success',
        },
      });
      const paystackHmac = crypto
        .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
        .update(nativePayload)
        .digest('hex');

      const nativeHookRes = await fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': paystackHmac,
        },
        body: nativePayload,
      });
      expect(nativeHookRes.status).toBe(200);
      const nativeHookJson = (await nativeHookRes.json()) as { paymentStatus: string };
      expect(nativeHookJson.paymentStatus).toBe('PAID');
    } finally {
      if (prevFlwKey === undefined) delete process.env.FLW_SECRET_KEY;
      else process.env.FLW_SECRET_KEY = prevFlwKey;
      if (prevFlwHash === undefined) delete process.env.FLW_WEBHOOK_HASH;
      else process.env.FLW_WEBHOOK_HASH = prevFlwHash;
      if (prevPaystackKey === undefined) delete process.env.PAYSTACK_SECRET_KEY;
      else process.env.PAYSTACK_SECRET_KEY = prevPaystackKey;
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
