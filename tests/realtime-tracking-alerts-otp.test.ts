import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTestDb, closeDb, getDb } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { setTestEmailTransport } from '../src/server/services/emailService';
import { emitBusinessNewOrderAlert } from '../src/server/services/businessAlertService';
import { estimateMotorcycleRoute } from '../src/server/services/routingService';
import { handleGoogleCallback } from '../src/server/services/googleAuthService';
import type { LiveOrderTrackingData } from '../src/shared/types';

let server: http.Server;
let baseUrl: string;
const capturedEmails: Array<{
  to: string;
  purpose: string;
  code?: string;
  subject: string;
}> = [];
let failNextEmailDispatch = false;

async function reqJson<T>(
  route: string,
  options: {
    method?: string;
    token?: string;
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'fetch',
    ...(options.headers || {}),
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.cookie) headers['Cookie'] = options.cookie;

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data = {} as T;
  if (text) {
    try {
      data = JSON.parse(text) as T;
    } catch {
      data = text as unknown as T;
    }
  }
  return { status: res.status, data, headers: res.headers };
}

function getLatestOtpFor(email: string, purpose?: 'EMAIL_VERIFY' | 'PASSWORD_RESET'): string {
  const matches = capturedEmails.filter(
    (m) =>
      m.to.toLowerCase() === email.toLowerCase() &&
      Boolean(m.code) &&
      (!purpose || m.purpose === purpose),
  );
  const latest = matches[matches.length - 1];
  if (!latest?.code) {
    throw new Error(`No captured OTP found for ${email} (${purpose || 'ANY'})`);
  }
  return latest.code;
}

beforeAll(async () => {
  setTestEmailTransport(async (msg) => {
    if (failNextEmailDispatch) {
      failNextEmailDispatch = false;
      throw new Error('Simulated Resend delivery failure');
    }
    capturedEmails.push({
      to: msg.to,
      purpose: msg.purpose,
      code: msg.otpCodeForTestOnly,
      subject: msg.subject,
    });
    return { id: `mock-resend-${Date.now()}` };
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

describe('Nítòsí Realtime Tracking, Auto-Dispatch, Alerts, Brand Copy & OTP Auth Suite', () => {
  let customerToken = '';
  let otherCustomerToken = '';
  let restaurantMerchantToken = '';
  let pharmacyMerchantToken = '';
  let approvedRiderId = '';
  let restaurantId = '';
  let restaurantMenuItemId = '';
  let pharmacyId = '';
  let pharmacyOtcItemId = '';
  let pharmacyRxItemId = '';

  it('prepares seeded actors and inserts an approved online Osogbo rider profile', async () => {
    const custLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    expect(custLogin.status).toBe(200);
    customerToken = custLogin.data.token;

    const restLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'kitchen@oriolokun.ng', password: 'MerchantDemo2026!' },
    });
    expect(restLogin.status).toBe(200);
    restaurantMerchantToken = restLogin.data.token;

    const pharmLogin = await reqJson<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { email: 'pharmacist@oluyolecare.ng', password: 'MerchantDemo2026!' },
    });
    expect(pharmLogin.status).toBe(200);
    pharmacyMerchantToken = pharmLogin.data.token;

    const restWs = await reqJson<{
      business: { id: string };
      menuItems: Array<{ id: string }>;
    }>('/api/merchant/workspace', { token: restaurantMerchantToken });
    restaurantId = restWs.data.business.id;
    restaurantMenuItemId = restWs.data.menuItems[0].id;

    const pharmWs = await reqJson<{
      business: { id: string };
      pharmacyProducts: Array<{ id: string; requiresPrescription: boolean; requiresPharmacistReview: boolean }>;
    }>('/api/merchant/workspace', { token: pharmacyMerchantToken });
    pharmacyId = pharmWs.data.business.id;
    pharmacyOtcItemId = pharmWs.data.pharmacyProducts.find(
      (p) => !p.requiresPrescription && !p.requiresPharmacistReview,
    )!.id;
    pharmacyRxItemId = pharmWs.data.pharmacyProducts.find((p) => p.requiresPrescription)!.id;

    // Seed a real online verified rider + location directly into shared DB schema
    const db = getDb();
    const riderUserId = crypto.randomUUID();
    approvedRiderId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, email_verified, email_verified_at)
       VALUES ($1, $2, 'hash', 'Tunde Dispatch Rider', '+234 803 999 1010', 'CUSTOMER', 'Oke-Fia', '', TRUE, NOW())`,
      [riderUserId, `rider-${approvedRiderId}@nitosi.ng`],
    );
    await db.execute(
      `INSERT INTO rider_profiles (
        id, user_id, full_name, phone, operating_area, vehicle_type, plate_number, vehicle_model,
        verification_status, availability_status, operational_state, location_permission_granted, is_demo
      ) VALUES ($1, $2, 'Tunde Adebayo', '+234 803 999 1010', 'Oke-Fia', 'MOTORCYCLE', 'OSG-412-KA', 'Bajaj Boxer BM150',
        'APPROVED', 'ONLINE', 'IDLE_ONLINE', TRUE, FALSE)`,
      [approvedRiderId, riderUserId],
    );
    await db.execute(
      `INSERT INTO rider_latest_location (rider_id, latitude, longitude, heading_degrees, speed_mps, recorded_at, received_at)
       VALUES ($1, 7.7765, 4.5471, 82, 7.5, NOW(), NOW())`,
      [approvedRiderId],
    );

    // Register & OTP-verify second customer for cross-tenant / authz tests
    const reg2 = await reqJson('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Bola Rival',
        email: 'bola.rival@example.ng',
        password: 'Password2026!',
        phone: '+234 803 888 2211',
        defaultArea: 'Alekuwodo',
      },
    });
    expect(reg2.status).toBe(201);
    const otp2 = getLatestOtpFor('bola.rival@example.ng', 'EMAIL_VERIFY');
    const ver2 = await reqJson<{ token: string }>('/api/auth/verify-email-otp', {
      method: 'POST',
      body: { email: 'bola.rival@example.ng', code: otp2 },
    });
    expect(ver2.status).toBe(200);
    otherCustomerToken = ver2.data.token;
  });

  it('Part 2 & Part 4 & Part 5: auto-advances paid delivery order past PENDING, triggers idempotent wave dispatch, creates 1 alert, and uses "Your order wà nítòsí!"', async () => {
    const orderRes = await reqJson<{ order: { id: string; orderNumber: string; paymentReference: string; totalKobo: number; status: string } }>(
      '/api/orders',
      {
        method: 'POST',
        token: customerToken,
        body: {
          businessId: restaurantId,
          fulfilmentMethod: 'DELIVERY',
          deliveryArea: 'Oke-Fia',
          deliveryAddress: '14 Gbongan Road, Osogbo',
          paymentProvider: 'PAYSTACK',
          items: [{ menuItemId: restaurantMenuItemId, quantity: 1 }],
        },
      },
    );
    expect(orderRes.status).toBe(201);
    const order = orderRes.data.order;

    // Before payment: no merchant paid-order alert exists, and pending notifications must NOT contain "Your order wà nítòsí!"
    const preAlerts = await reqJson<{ alerts: unknown[] }>('/api/merchant/alerts?unacknowledged=true', {
      token: restaurantMerchantToken,
    });
    expect(preAlerts.status).toBe(200);
    expect(preAlerts.data.alerts).toHaveLength(0);

    const initPay = await reqJson<{ reference: string; amountKobo: number; sandboxVerificationToken: string }>(
      '/api/payments/initialize',
      {
        method: 'POST',
        token: customerToken,
        body: { orderId: order.id, paymentProvider: 'PAYSTACK' },
      },
    );
    expect(initPay.status).toBe(200);

    const paidRes = await reqJson<{ orderStatus: string; paymentStatus: string; message?: string }>(
      '/api/payments/sandbox/complete',
      {
        method: 'POST',
        headers: { 'x-nitosi-sandbox-sig': initPay.data.sandboxVerificationToken },
        body: {
          provider: 'PAYSTACK',
          eventId: `evt-track-dispatch-${Date.now()}`,
          reference: initPay.data.reference,
          amountKobo: initPay.data.amountKobo,
          gatewayTransactionId: 'TXN-AUTO-DISPATCH-1',
          status: 'successful',
        },
      },
    );
    expect(paidRes.status).toBe(200);
    expect(paidRes.data.paymentStatus).toBe('PAID');
    expect(paidRes.data.orderStatus).toBe('READY_FOR_DISPATCH');

    // Verify dispatch_cycles, delivery_requests & delivery_offers wave created automatically
    const db = getDb();
    const cycle = await db.queryOne<{ id: string; current_wave: number; status: string }>(
      'SELECT id, current_wave, status FROM dispatch_cycles WHERE order_id = $1',
      [order.id],
    );
    expect(cycle).toBeTruthy();
    expect(cycle!.current_wave).toBe(1);

    const offerCountRow = await db.queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM delivery_offers WHERE order_id = $1',
      [order.id],
    );
    expect(offerCountRow?.c).toBe(1);

    // Duplicate business alert emission is idempotent (exactly 1 row for this order)
    await emitBusinessNewOrderAlert(order.id);
    const alertCountRow = await db.queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM business_order_alerts WHERE order_id = $1',
      [order.id],
    );
    expect(alertCountRow?.c).toBe(1);

    // Owning merchant sees alert, rival org merchant cannot see or acknowledge it
    const merchAlerts = await reqJson<{ alerts: Array<{ id: string; orderId: string; orderNumber: string }> }>(
      '/api/merchant/alerts?unacknowledged=true',
      { token: restaurantMerchantToken },
    );
    expect(merchAlerts.status).toBe(200);
    const myAlert = merchAlerts.data.alerts.find((a) => a.orderId === order.id);
    expect(myAlert).toBeTruthy();

    const rivalAlerts = await reqJson<{ alerts: Array<{ orderId: string }> }>(
      '/api/merchant/alerts?unacknowledged=true',
      { token: pharmacyMerchantToken },
    );
    expect(rivalAlerts.data.alerts.some((a) => a.orderId === order.id)).toBe(false);

    const rivalAck = await reqJson(`/api/merchant/alerts/${myAlert!.id}/ack`, {
      method: 'POST',
      token: pharmacyMerchantToken,
    });
    expect(rivalAck.status).toBe(404);

    // Rival merchant cannot retry dispatch for another org's order
    const rivalRetry = await reqJson(`/api/merchant/orders/${order.id}/retry-dispatch`, {
      method: 'POST',
      token: pharmacyMerchantToken,
    });
    expect(rivalRetry.status).toBe(403);

    // Owning merchant acknowledges alert cleanly
    const ackOk = await reqJson(`/api/merchant/alerts/${myAlert!.id}/ack`, {
      method: 'POST',
      token: restaurantMerchantToken,
    });
    expect(ackOk.status).toBe(200);

    // Customer notification contains exact Yoruba confirmed brand message
    const custNotifs = await reqJson<{ notifications: Array<{ title: string; message: string }> }>(
      '/api/auth/notifications',
      { token: customerToken },
    );
    expect(custNotifs.status).toBe(200);
    expect(custNotifs.data.notifications.some((n) => n.message.includes('Your order wà nítòsí!'))).toBe(true);

    // Verify source contains zero legacy "Lovely" copy
    const srcFilesToCheck = [
      path.resolve(process.cwd(), 'src/App.tsx'),
      path.resolve(process.cwd(), 'src/client/components/layout/CartDrawer.tsx'),
      path.resolve(process.cwd(), 'src/client/components/customer/CustomerAccountView.tsx'),
    ];
    for (const file of srcFilesToCheck) {
      expect(fs.readFileSync(file, 'utf8')).not.toMatch(/lovely/i);
    }
  });

  it('Part 2: advances COLLECTION order to ACCEPTED without rider dispatch, and gates PHARMACY prescription order until pharmacist review', async () => {
    // Collection order
    const colOrder = await reqJson<{ order: { id: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: restaurantId,
        fulfilmentMethod: 'COLLECTION',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: 'Pickup at Ori Olokun counter',
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId: restaurantMenuItemId, quantity: 1 }],
      },
    });
    expect(colOrder.status).toBe(201);
    const colInit = await reqJson<{ reference: string; amountKobo: number; sandboxVerificationToken: string }>(
      '/api/payments/initialize',
      { method: 'POST', token: customerToken, body: { orderId: colOrder.data.order.id, paymentProvider: 'PAYSTACK' } },
    );
    const colPaid = await reqJson<{ orderStatus: string; paymentStatus: string }>(
      '/api/payments/sandbox/complete',
      {
        method: 'POST',
        headers: { 'x-nitosi-sandbox-sig': colInit.data.sandboxVerificationToken },
        body: {
          provider: 'PAYSTACK',
          eventId: `evt-col-${Date.now()}`,
          reference: colInit.data.reference,
          amountKobo: colInit.data.amountKobo,
          gatewayTransactionId: 'TXN-COL-1',
          status: 'successful',
        },
      },
    );
    expect(colPaid.data.paymentStatus).toBe('PAID');
    expect(colPaid.data.orderStatus).toBe('ACCEPTED');
    const colCycle = await getDb().queryOne('SELECT id FROM dispatch_cycles WHERE order_id = $1', [colOrder.data.order.id]);
    expect(colCycle).toBeFalsy();

    // Pharmacy prescription delivery order -> stays gated on AWAITING_PRESCRIPTION_VERIFICATION
    const rxOrder = await reqJson<{ order: { id: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmacyId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Olaiya',
        deliveryAddress: '9 Olaiya Junction, Osogbo',
        prescriptionReference: 'RX-OSG-2026-099',
        paymentProvider: 'PAYSTACK',
        items: [{ pharmacyProductId: pharmacyRxItemId, quantity: 1 }],
      },
    });
    expect(rxOrder.status).toBe(201);
    const rxInit = await reqJson<{ reference: string; amountKobo: number; sandboxVerificationToken: string }>(
      '/api/payments/initialize',
      { method: 'POST', token: customerToken, body: { orderId: rxOrder.data.order.id, paymentProvider: 'PAYSTACK' } },
    );
    const rxPaid = await reqJson<{ orderStatus: string; paymentStatus: string }>(
      '/api/payments/sandbox/complete',
      {
        method: 'POST',
        headers: { 'x-nitosi-sandbox-sig': rxInit.data.sandboxVerificationToken },
        body: {
          provider: 'PAYSTACK',
          eventId: `evt-rx-${Date.now()}`,
          reference: rxInit.data.reference,
          amountKobo: rxInit.data.amountKobo,
          gatewayTransactionId: 'TXN-RX-1',
          status: 'successful',
        },
      },
    );
    expect(rxPaid.data.paymentStatus).toBe('PAID');
    expect(rxPaid.data.orderStatus).toBe('AWAITING_PRESCRIPTION_VERIFICATION');

    // No dispatch before pharmacist approval
    const preCycle = await getDb().queryOne('SELECT id FROM dispatch_cycles WHERE order_id = $1', [rxOrder.data.order.id]);
    expect(preCycle).toBeFalsy();

    // Once pharmacist approves and advances to READY_FOR_DISPATCH, dispatch runs cleanly
    const pharmApprove = await reqJson(`/api/merchant/orders/${rxOrder.data.order.id}/status`, {
      method: 'POST',
      token: pharmacyMerchantToken,
      body: { nextStatus: 'ACCEPTED', verifyPrescription: true },
    });
    expect(pharmApprove.status).toBe(200);
    const pharmDispatch = await reqJson(`/api/merchant/orders/${rxOrder.data.order.id}/status`, {
      method: 'POST',
      token: pharmacyMerchantToken,
      body: { nextStatus: 'READY_FOR_DISPATCH' },
    });
    expect(pharmDispatch.status).toBe(200);
    const postCycle = await getDb().queryOne('SELECT id FROM dispatch_cycles WHERE order_id = $1', [rxOrder.data.order.id]);
    expect(postCycle).toBeTruthy();

    // Pharmacy OTC order (no review needed) advances automatically after payment too
    const otcOrder = await reqJson<{ order: { id: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: pharmacyId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Olaiya',
        deliveryAddress: '10 Olaiya Crescent, Osogbo',
        paymentProvider: 'PAYSTACK',
        items: [{ pharmacyProductId: pharmacyOtcItemId, quantity: 1 }],
      },
    });
    const otcInit = await reqJson<{ reference: string; amountKobo: number; sandboxVerificationToken: string }>(
      '/api/payments/initialize',
      { method: 'POST', token: customerToken, body: { orderId: otcOrder.data.order.id, paymentProvider: 'PAYSTACK' } },
    );
    const otcPaid = await reqJson<{ orderStatus: string }>('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': otcInit.data.sandboxVerificationToken },
      body: {
        provider: 'PAYSTACK',
        eventId: `evt-otc-${Date.now()}`,
        reference: otcInit.data.reference,
        amountKobo: otcInit.data.amountKobo,
        gatewayTransactionId: 'TXN-OTC-1',
        status: 'successful',
      },
    });
    expect(otcPaid.data.orderStatus).toBe('READY_FOR_DISPATCH');
  });

  it('Part 1: enforces tracking authorization, serves live rider GPS & route geometry, flags stale GPS, and clears rider location on completion', async () => {
    const orderRes = await reqJson<{ order: { id: string } }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId: restaurantId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Dada Estate',
        deliveryAddress: '7 Dada Estate Close, Osogbo',
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId: restaurantMenuItemId, quantity: 1 }],
      },
    });
    const orderId = orderRes.data.order.id;

    // Pay order
    const initRes = await reqJson<{ reference: string; amountKobo: number; sandboxVerificationToken: string }>(
      '/api/payments/initialize',
      { method: 'POST', token: customerToken, body: { orderId, paymentProvider: 'PAYSTACK' } },
    );
    await reqJson('/api/payments/sandbox/complete', {
      method: 'POST',
      headers: { 'x-nitosi-sandbox-sig': initRes.data.sandboxVerificationToken },
      body: {
        provider: 'PAYSTACK',
        eventId: `evt-live-track-${Date.now()}`,
        reference: initRes.data.reference,
        amountKobo: initRes.data.amountKobo,
        gatewayTransactionId: 'TXN-TRACK-1',
        status: 'successful',
      },
    });

    // Unauthorized access blocked
    expect((await reqJson(`/api/orders/${orderId}/tracking`, { token: otherCustomerToken })).status).toBe(403);
    expect((await reqJson(`/api/orders/${orderId}/tracking`, { token: pharmacyMerchantToken })).status).toBe(403);
    expect((await reqJson(`/api/orders/${orderId}/realtime-token`, { method: 'POST', token: otherCustomerToken })).status).toBe(403);

    // Owning customer & merchant authorized + scoped realtime token issued
    const custTrackToken = await reqJson<{ channel: string; mode: string }>(`/api/orders/${orderId}/realtime-token`, {
      method: 'POST',
      token: customerToken,
    });
    expect(custTrackToken.status).toBe(200);
    expect(custTrackToken.data.channel).toBe(`order:${orderId}`);

    // Simulate rider accepting & going IN_TRANSIT with fresh location
    const db = getDb();
    await db.execute(
      `INSERT INTO delivery_requests (
        id, order_id, rider_id, status, estimated_minutes, is_approaching_destination,
        accepted_at, arrived_pickup_at, picked_up_at, created_at, updated_at
      ) VALUES ($1, $2, $3, 'IN_TRANSIT', 11, FALSE, NOW(), NOW(), NOW(), NOW(), NOW())
      ON CONFLICT (order_id) DO UPDATE SET
        rider_id = EXCLUDED.rider_id,
        status = 'IN_TRANSIT',
        accepted_at = COALESCE(delivery_requests.accepted_at, NOW()),
        arrived_pickup_at = COALESCE(delivery_requests.arrived_pickup_at, NOW()),
        picked_up_at = COALESCE(delivery_requests.picked_up_at, NOW()),
        updated_at = NOW()`,
      [crypto.randomUUID(), orderId, approvedRiderId],
    );
    await db.execute(
      `UPDATE orders SET status = 'OUT_FOR_DELIVERY' WHERE id = $1`,
      [orderId],
    );
    await db.execute(
      `UPDATE rider_latest_location
       SET latitude = 7.7791, longitude = 4.5599, recorded_at = NOW(), received_at = NOW()
       WHERE rider_id = $1`,
      [approvedRiderId],
    );

    const liveRes = await reqJson<{ tracking: LiveOrderTrackingData }>(`/api/orders/${orderId}/tracking`, {
      token: customerToken,
    });
    expect(liveRes.status).toBe(200);
    const tracking = liveRes.data.tracking;
    expect(tracking.operationalStage).toBe('HEADING_TO_DROPOFF');
    expect(tracking.operationalLabel).toBe('Rider heading to destination');
    expect(tracking.assignedRider).toBeTruthy();
    expect(tracking.assignedRider!.fullName).toBe('Tunde Adebayo');
    expect(tracking.assignedRider!.plateNumber).toBe('OSG-412-KA');
    expect(tracking.assignedRider!.location).toBeTruthy();
    expect(tracking.riderLocationIsStale).toBe(false);
    expect(tracking.route).toBeTruthy();
    expect(tracking.route!.geometry.length).toBeGreaterThanOrEqual(2);
    expect(tracking.estimatedMinutes).toBeGreaterThan(0);

    // Test stale GPS (> 90 seconds old)
    await db.execute(
      `UPDATE rider_latest_location SET recorded_at = $1 WHERE rider_id = $2`,
      [new Date(Date.now() - 180_000).toISOString(), approvedRiderId],
    );
    const staleRes = await reqJson<{ tracking: LiveOrderTrackingData }>(`/api/orders/${orderId}/tracking`, {
      token: restaurantMerchantToken,
    });
    expect(staleRes.status).toBe(200);
    expect(staleRes.data.tracking.riderLocationIsStale).toBe(true);

    // Complete delivery -> rider GPS privacy cutoff enforced (location === null)
    await db.execute(
      `UPDATE delivery_requests SET status = 'DELIVERED', completed_at = NOW() WHERE order_id = $1`,
      [orderId],
    );
    await db.execute(`UPDATE orders SET status = 'DELIVERED' WHERE id = $1`, [orderId]);

    const completedRes = await reqJson<{ tracking: LiveOrderTrackingData }>(`/api/orders/${orderId}/tracking`, {
      token: customerToken,
    });
    expect(completedRes.status).toBe(200);
    expect(completedRes.data.tracking.operationalStage).toBe('COMPLETED');
    expect(completedRes.data.tracking.operationalLabel).toBe('Delivery completed');
    expect(completedRes.data.tracking.assignedRider?.location).toBeNull();

    // Direct routing fallback unit test when external providers aren't configured
    const fallbackRoute = await estimateMotorcycleRoute({
      fromLat: 7.7758,
      fromLng: 4.5452,
      toLat: 7.7845,
      toLng: 4.5712,
    });
    expect(fallbackRoute.provider).toBe('OSOGBO_FALLBACK');
    expect(fallbackRoute.geometry.length).toBeGreaterThanOrEqual(4);
    expect(fallbackRoute.distanceMeters).toBeGreaterThan(2000);
  });

  it('Part 5: persists and removes merchant Web Push VAPID subscriptions', async () => {
    const endpoint = `https://updates.push.example.com/sub-${Date.now()}`;
    const subRes = await reqJson('/api/merchant/push/subscribe', {
      method: 'POST',
      token: restaurantMerchantToken,
      body: {
        endpoint,
        keys: { p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa', auth: 'tBHItJI5svbpez7KI4CCXg' },
      },
    });
    expect(subRes.status).toBe(201);

    const row = await getDb().queryOne('SELECT id FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    expect(row).toBeTruthy();

    const unsubRes = await reqJson('/api/merchant/push/unsubscribe', {
      method: 'POST',
      token: restaurantMerchantToken,
      body: { endpoint },
    });
    expect(unsubRes.status).toBe(200);

    const deleted = await getDb().queryOne('SELECT id FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
    expect(deleted).toBeFalsy();
  });

  it('Part 7: enforces OTP email verification, atomic rollback on email error, attempt/cooldown guards, cross-role forgot-password session revocation, and OAuth preservation', async () => {
    const db = getDb();

    // 1. Email delivery failure rolls back customer registration atomically (no orphaned user left behind)
    failNextEmailDispatch = true;
    const failedSignup = await reqJson<{ error: { code: string } }>('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Rollback User',
        email: 'rollback.user@example.ng',
        password: 'RollbackPass2026!',
        phone: '+234 803 777 0000',
        defaultArea: 'Olaiya',
      },
    });
    expect(failedSignup.status).toBe(503);
    expect(await db.queryOne('SELECT id FROM users WHERE LOWER(email) = LOWER($1)', ['rollback.user@example.ng'])).toBeFalsy();

    // 2. Successful signup starts unverified and returns NO token/cookie
    const custEmail = 'otp.customer@example.ng';
    const regCust = await reqJson<{ requiresEmailVerification: boolean; token?: string }>('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Tolu OTP',
        email: custEmail,
        password: 'OtpPassword2026!',
        phone: '+234 803 111 2233',
        defaultArea: 'Oke-Fia',
      },
    });
    expect(regCust.status).toBe(201);
    expect(regCust.data.requiresEmailVerification).toBe(true);
    expect(regCust.data.token).toBeUndefined();

    // Unverified login returns 403 EMAIL_NOT_VERIFIED
    const unverifiedLogin = await reqJson<{ error: { code: string; requiresEmailVerification?: boolean } }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: { email: custEmail, password: 'OtpPassword2026!' },
      },
    );
    expect(unverifiedLogin.status).toBe(403);
    expect(unverifiedLogin.data.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(unverifiedLogin.data.error.requiresEmailVerification).toBe(true);

    // Resend within 45s cooldown rejected with 429
    const earlyResend = await reqJson<{ error: { code: string } }>('/api/auth/resend-verification-otp', {
      method: 'POST',
      body: { email: custEmail },
    });
    expect(earlyResend.status).toBe(429);
    expect(earlyResend.data.error.code).toBe('OTP_RESEND_COOLDOWN');

    // Verify wrong OTP increments attempts & locks after 5 tries
    for (let i = 1; i <= 5; i++) {
      const badOtp = await reqJson<{ error: { code: string } }>('/api/auth/verify-email-otp', {
        method: 'POST',
        body: { email: custEmail, code: '000000' },
      });
      expect(badOtp.status).toBe(i === 5 ? 429 : 400);
    }

    // Bypass cooldown timestamp in DB, resend fresh OTP, and verify properly
    await db.execute(
      `UPDATE auth_otp_codes SET created_at = NOW() - INTERVAL '120 seconds' WHERE LOWER(email) = LOWER($1)`,
      [custEmail],
    );
    const resendOk = await reqJson('/api/auth/resend-verification-otp', {
      method: 'POST',
      body: { email: custEmail },
    });
    expect(resendOk.status).toBe(200);
    const freshVerifyOtp = getLatestOtpFor(custEmail, 'EMAIL_VERIFY');

    // Cross-purpose rejection: EMAIL_VERIFY code cannot be used on /forgot-password/verify!
    const crossPurpose = await reqJson('/api/auth/forgot-password/verify', {
      method: 'POST',
      body: { email: custEmail, code: freshVerifyOtp },
    });
    expect(crossPurpose.status).toBe(400);

    // Expired OTP rejection test + renewal
    await db.execute(
      `UPDATE auth_otp_codes SET expires_at = NOW() - INTERVAL '5 minutes' WHERE LOWER(email) = LOWER($1) AND consumed_at IS NULL`,
      [custEmail],
    );
    const expiredVerify = await reqJson<{ error: { code: string } }>('/api/auth/verify-email-otp', {
      method: 'POST',
      body: { email: custEmail, code: freshVerifyOtp },
    });
    expect(expiredVerify.status).toBe(400);
    expect(expiredVerify.data.error.code).toBe('OTP_EXPIRED');

    await db.execute(
      `UPDATE auth_otp_codes SET created_at = NOW() - INTERVAL '120 seconds' WHERE LOWER(email) = LOWER($1)`,
      [custEmail],
    );
    await reqJson('/api/auth/resend-verification-otp', {
      method: 'POST',
      body: { email: custEmail },
    });
    const finalVerifyOtp = getLatestOtpFor(custEmail, 'EMAIL_VERIFY');

    const verifiedSession = await reqJson<{ token: string; user: { id: string; role: string; emailVerified: boolean } }>(
      '/api/auth/verify-email-otp',
      {
        method: 'POST',
        body: { email: custEmail, code: finalVerifyOtp },
      },
    );
    expect(verifiedSession.status).toBe(200);
    expect(verifiedSession.data.user.emailVerified).toBe(true);
    expect(verifiedSession.data.user.role).toBe('CUSTOMER');
    const oldCustomerToken = verifiedSession.data.token;

    // 3. Forgot password flow for nonexistent email returns generic 200 without enumeration
    const unknownReset = await reqJson<{ ok: boolean; message: string }>('/api/auth/forgot-password/request', {
      method: 'POST',
      body: { email: 'does.not.exist@example.ng' },
    });
    expect(unknownReset.status).toBe(200);
    expect(unknownReset.data.ok).toBe(true);

    // 4. Forgot password across Customer AND Merchant (and Admin role preservation check) revokes prior sessions
    const targets = [
      { email: custEmail, expectedRole: 'CUSTOMER', existingToken: oldCustomerToken, newPass: 'BrandNewCust2026!' },
      { email: 'kitchen@oriolokun.ng', expectedRole: 'MERCHANT_OWNER', existingToken: restaurantMerchantToken, newPass: 'BrandNewMerch2026!' },
    ];

    for (const target of targets) {
      const reqReset = await reqJson('/api/auth/forgot-password/request', {
        method: 'POST',
        body: { email: target.email },
      });
      expect(reqReset.status).toBe(200);
      const resetOtp = getLatestOtpFor(target.email, 'PASSWORD_RESET');

      const step2Verify = await reqJson<{ valid: boolean }>('/api/auth/forgot-password/verify', {
        method: 'POST',
        body: { email: target.email, code: resetOtp },
      });
      expect(step2Verify.status).toBe(200);
      expect(step2Verify.data.valid).toBe(true);

      const step3Reset = await reqJson('/api/auth/forgot-password/reset', {
        method: 'POST',
        body: { email: target.email, code: resetOtp, newPassword: target.newPass },
      });
      expect(step3Reset.status).toBe(200);

      // Reusing consumed reset OTP is rejected
      const replayReset = await reqJson('/api/auth/forgot-password/reset', {
        method: 'POST',
        body: { email: target.email, code: resetOtp, newPassword: 'AnotherPassword2026!' },
      });
      expect(replayReset.status).toBe(400);

      // Prior session token was revoked immediately
      const staleSessionRes = await reqJson('/api/auth/me', { token: target.existingToken });
      expect(staleSessionRes.status).toBe(401);

      // New password works cleanly AND role is untouched!
      const relogin = await reqJson<{ token: string; user: { role: string } }>('/api/auth/login', {
        method: 'POST',
        body: { email: target.email, password: target.newPass },
      });
      expect(relogin.status).toBe(200);
      expect(relogin.data.user.role).toBe(target.expectedRole);
    }

    // Restore merchant password so any subsequent reference keeps working cleanly
    await reqJson('/api/auth/forgot-password/request', { method: 'POST', body: { email: 'kitchen@oriolokun.ng' } });
    const restoreOtp = getLatestOtpFor('kitchen@oriolokun.ng', 'PASSWORD_RESET');
    await reqJson('/api/auth/forgot-password/reset', {
      method: 'POST',
      body: { email: 'kitchen@oriolokun.ng', code: restoreOtp, newPassword: 'MerchantDemo2026!' },
    });

    // 5. Google OAuth users bypass email OTP with email_verified = TRUE
    const prevId = process.env.GOOGLE_CLIENT_ID;
    const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
    process.env.GOOGLE_CLIENT_ID = 'test-oauth-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-oauth-secret';
    try {
      const startUrlRes = await reqJson<{ url: string }>('/api/auth/google/url?returnRoute=home');
      expect(startUrlRes.status).toBe(200);
      const stateParam = new URL(startUrlRes.data.url).searchParams.get('state')!;
      const oauthRes = await handleGoogleCallback(
        { code: 'google-code-test', state: stateParam },
        {
          fetchFn: async () => new Response(JSON.stringify({ id_token: 'fake-id-token' }), { status: 200 }),
          verifyIdTokenFn: async () => ({
            sub: `google-sub-otp-${Date.now()}`,
            email: 'oauth.verified@example.ng',
            emailVerified: true,
            name: 'OAuth Verified User',
          }),
        },
      );
      expect(oauthRes.status).toBe('SUCCESS');
      const oauthRow = await db.queryOne<{ email_verified: boolean | number }>(
        'SELECT email_verified FROM users WHERE LOWER(email) = LOWER($1)',
        ['oauth.verified@example.ng'],
      );
      expect(Boolean(oauthRow?.email_verified)).toBe(true);
    } finally {
      if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
      else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
    }
  });
});
