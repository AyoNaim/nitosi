import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTestDb, closeDb, getDb } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { signAuthToken } from '../src/server/middleware/auth';
import { computeLocationFreshness } from '../src/server/services/orderTrackingService';
import { computeClientLocationFreshness } from '../src/client/hooks/useOrderLiveTracking';
import {
  buildClientMapStyle,
  DEFAULT_OSM_ATTRIBUTION,
  DEFAULT_VECTOR_STYLE_URL,
  getClientMapConfig,
  isFatalMapError,
} from '../src/client/lib/mapStyle';
import type { LiveOrderTrackingData, OrderRecord } from '../src/shared/types';

let server: http.Server;
let baseUrl = '';

async function reqJson<T>(
  route: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'fetch',
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  return {
    status: res.status,
    data: text ? (JSON.parse(text) as T) : ({} as T),
  };
}

describe('Real-Time Rider Tracking Overhaul & OSM Tile Config Suite', () => {
  let customerToken = '';
  let otherCustomerToken = '';
  let merchantToken = '';
  let businessId = '';
  let menuItemId = '';
  let riderId = '';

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

    const db = getDb();
    const cust = await db.queryOne<{ id: string }>(`SELECT id FROM users WHERE role = 'CUSTOMER' LIMIT 1`);
    const biz = await db.queryOne<{ id: string; organisation_id: string }>(
      `SELECT id, organisation_id FROM businesses WHERE type = 'RESTAURANT' LIMIT 1`,
    );
    const merch = await db.queryOne<{ id: string }>(
      `SELECT u.id
       FROM users u
       JOIN organisation_memberships om ON om.user_id = u.id
       WHERE om.organisation_id = $1 AND u.role = 'MERCHANT_OWNER'
       LIMIT 1`,
      [biz!.organisation_id],
    );
    const mi = await db.queryOne<{ id: string }>(`SELECT id FROM menu_items WHERE business_id = $1 LIMIT 1`, [
      biz!.id,
    ]);
    businessId = biz!.id;
    menuItemId = mi!.id;

    const riderUserId = crypto.randomUUID();
    riderId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, email_verified, email_verified_at)
       VALUES ($1, $2, 'hash', 'Tunde Dispatch Rider', '+234 803 999 1010', 'CUSTOMER', 'Oke-Fia', '', TRUE, NOW())`,
      [riderUserId, `rider-${riderId}@nitosi.ng`],
    );
    await db.execute(
      `INSERT INTO rider_profiles (
        id, user_id, full_name, phone, operating_area, vehicle_type, plate_number, vehicle_model,
        verification_status, availability_status, operational_state, location_permission_granted, is_demo
      ) VALUES ($1, $2, 'Tunde Adebayo', '+234 803 999 1010', 'Oke-Fia', 'MOTORCYCLE', 'OSG-412-KA', 'Bajaj Boxer BM150',
        'APPROVED', 'ONLINE', 'IDLE_ONLINE', TRUE, FALSE)`,
      [riderId, riderUserId],
    );

    const secondCustomerId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, full_name, phone, password_hash, role, default_area, saved_address, created_at)
       VALUES ($1, $2, 'Other Customer', '+2348099990001', 'hash', 'CUSTOMER', 'Olaiya', '44 Station Road', $3)`,
      [secondCustomerId, `other-${Date.now()}@nitosi.ng`, new Date().toISOString()],
    );

    customerToken = await signAuthToken(cust!.id, 'CUSTOMER');
    otherCustomerToken = await signAuthToken(secondCustomerId, 'CUSTOMER');
    merchantToken = await signAuthToken(merch!.id, 'MERCHANT_OWNER');
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDb();
  });

  it('validates MapLibre OpenStreetMap tile configuration, attribution, and fatal-error classifier', () => {
    const cfg = getClientMapConfig();
    expect(cfg.styleUrl).toBe(DEFAULT_VECTOR_STYLE_URL);
    expect(cfg.styleUrl).not.toContain('tile.openstreetmap.org');
    expect(cfg.attribution).toContain('OpenStreetMap');
    expect(DEFAULT_OSM_ATTRIBUTION).toContain('OpenStreetMap');

    const style = buildClientMapStyle();
    expect(typeof style).toBe('string');

    expect(isFatalMapError({ sourceId: 'openfreemap', error: new Error('Failed to fetch tile') })).toBe(false);
    expect(isFatalMapError({ error: new Error('WebGL context lost') })).toBe(true);

    // Ensure no legacy direct tile.openstreetmap.org tile URL remains in tracking UI
    const trackingPanelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/client/components/customer/LiveOrderTrackingPanel.tsx'),
      'utf8',
    );
    expect(trackingPanelSrc).not.toContain('tile.openstreetmap.org');
    expect(trackingPanelSrc).not.toContain('animate-pulse');
  });

  it('computes LIVE / DELAYED / STALE / UNAVAILABLE freshness accurately on server and client', () => {
    expect(computeLocationFreshness(false, 5)).toBe('UNAVAILABLE');
    expect(computeLocationFreshness(true, null)).toBe('UNAVAILABLE');
    expect(computeLocationFreshness(true, 0)).toBe('LIVE');
    expect(computeLocationFreshness(true, 20)).toBe('LIVE');
    expect(computeLocationFreshness(true, 21)).toBe('DELAYED');
    expect(computeLocationFreshness(true, 90)).toBe('DELAYED');
    expect(computeLocationFreshness(true, 91)).toBe('STALE');

    const now = Date.now();
    expect(computeClientLocationFreshness(new Date(now - 5_000).toISOString(), true, now).freshness).toBe('LIVE');
    expect(computeClientLocationFreshness(new Date(now - 45_000).toISOString(), true, now).freshness).toBe('DELAYED');
    expect(computeClientLocationFreshness(new Date(now - 120_000).toISOString(), true, now).freshness).toBe('STALE');
    expect(computeClientLocationFreshness(new Date(now - 5_000).toISOString(), false, now).freshness).toBe('UNAVAILABLE');
  });

  it('persists exact drop-off GPS coordinates, rejects Null Island, enforces authz, preserves lifecycle, and strips live GPS after completion', async () => {
    // Reject Null Island (0, 0)
    const badRes = await reqJson('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '12 Gbongan Road, Oke-Fia',
        deliveryLatitude: 0,
        deliveryLongitude: 0,
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId, quantity: 1 }],
      },
    });
    expect(badRes.status).toBe(400);

    // Reject single unpaired coordinate
    const unpairedRes = await reqJson('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '12 Gbongan Road, Oke-Fia',
        deliveryLatitude: 7.7745,
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId, quantity: 1 }],
      },
    });
    expect(unpairedRes.status).toBe(400);

    // Create order with exact drop-off GPS pin
    const exactOrderRes = await reqJson<{ order: OrderRecord }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Oke-Fia',
        deliveryAddress: '12 Gbongan Road, Oke-Fia',
        deliveryLatitude: 7.774421,
        deliveryLongitude: 4.548812,
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId, quantity: 1 }],
      },
    });
    expect(exactOrderRes.status).toBe(201);
    const exactOrder = exactOrderRes.data.order;
    expect(exactOrder.deliveryLatitude).toBeCloseTo(7.774421, 5);
    expect(exactOrder.deliveryLongitude).toBeCloseTo(4.548812, 5);

    // Create order without pin coordinates -> ESTIMATED fallback
    const estOrderRes = await reqJson<{ order: OrderRecord }>('/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        businessId,
        fulfilmentMethod: 'DELIVERY',
        deliveryArea: 'Olaiya',
        deliveryAddress: '8 Station Road, Olaiya',
        paymentProvider: 'PAYSTACK',
        items: [{ menuItemId, quantity: 1 }],
      },
    });
    expect(estOrderRes.status).toBe(201);

    const db = getDb();
    const nowIso = new Date().toISOString();

    // Mark both orders PAID + READY_FOR_DISPATCH (pre-pickup)
    await db.execute(
      `UPDATE orders SET payment_status = 'PAID', status = 'READY_FOR_DISPATCH', updated_at = $1 WHERE id IN ($2, $3)`,
      [nowIso, exactOrder.id, estOrderRes.data.order.id],
    );

    // Unrelated customer cannot track or request realtime token
    const forbiddenTrack = await reqJson(`/api/orders/${exactOrder.id}/tracking`, {
      token: otherCustomerToken,
    });
    expect(forbiddenTrack.status).toBe(403);
    const forbiddenRt = await reqJson(`/api/orders/${exactOrder.id}/realtime-token`, {
      method: 'POST',
      token: otherCustomerToken,
    });
    expect(forbiddenRt.status).toBe(403);

    // Before rider assignment -> WAITING_FOR_RIDER, exact pin reported, no assignedRider
    const preRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: customerToken },
    );
    expect(preRes.status).toBe(200);
    expect(preRes.data.tracking.operationalStage).toBe('WAITING_FOR_RIDER');
    expect(preRes.data.tracking.assignedRider).toBeNull();
    expect(preRes.data.tracking.dropoff.precision).toBe('EXACT');
    expect(preRes.data.tracking.dropoff.latitude).toBeCloseTo(7.774421, 5);

    const estRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${estOrderRes.data.order.id}/tracking`,
      { token: customerToken },
    );
    expect(estRes.status).toBe(200);
    expect(estRes.data.tracking.dropoff.precision).toBe('ESTIMATED');

    // Assign rider WITHOUT marking OUT_FOR_DELIVERY yet -> orderStatus stays READY_FOR_DISPATCH, stage becomes RIDER_ASSIGNED
    const deliveryId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO delivery_requests (
         id, order_id, rider_id, partner_id, status, estimated_minutes,
         is_approaching_destination, accepted_at, created_at, updated_at
       ) VALUES ($1, $2, $3, NULL, 'ASSIGNED', 12, FALSE, $4, $4, $4)`,
      [deliveryId, exactOrder.id, riderId, nowIso],
    );
    await db.execute(
      `INSERT INTO rider_latest_location (rider_id, latitude, longitude, accuracy_meters, heading_degrees, speed_mps, recorded_at, received_at, active_delivery_id)
       VALUES ($1, 7.7712, 4.5471, 10, 82, 6.2, $2, $2, $3)
       ON CONFLICT (rider_id) DO UPDATE SET
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude,
         accuracy_meters = EXCLUDED.accuracy_meters,
         heading_degrees = EXCLUDED.heading_degrees,
         speed_mps = EXCLUDED.speed_mps,
         recorded_at = EXCLUDED.recorded_at,
         received_at = EXCLUDED.received_at,
         active_delivery_id = EXCLUDED.active_delivery_id`,
      [riderId, nowIso, deliveryId],
    );

    const assignedRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: customerToken },
    );
    expect(assignedRes.status).toBe(200);
    expect(assignedRes.data.tracking.orderStatus).toBe('READY_FOR_DISPATCH');
    expect(assignedRes.data.tracking.operationalStage).toBe('RIDER_ASSIGNED');
    expect(assignedRes.data.tracking.assignedRider?.location?.headingDegrees).toBe(82);
    expect(assignedRes.data.tracking.locationFreshness).toBe('LIVE');

    // Simulate physical pickup -> IN_TRANSIT + OUT_FOR_DELIVERY
    await db.execute(
      `UPDATE delivery_requests SET status = 'IN_TRANSIT', picked_up_at = $1, updated_at = $1 WHERE id = $2`,
      [nowIso, deliveryId],
    );
    await db.execute(
      `UPDATE orders SET status = 'OUT_FOR_DELIVERY', updated_at = $1 WHERE id = $2`,
      [nowIso, exactOrder.id],
    );

    const inTransitRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: customerToken },
    );
    expect(inTransitRes.data.tracking.orderStatus).toBe('OUT_FOR_DELIVERY');
    expect(inTransitRes.data.tracking.operationalStage).toBe('HEADING_TO_DROPOFF');
    expect(inTransitRes.data.tracking.route?.geometry.length).toBeGreaterThanOrEqual(2);

    // Merchant owner of that business is allowed to inspect tracking
    const merchRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: merchantToken },
    );
    expect(merchRes.status).toBe(200);

    // Stale GPS fix (> 95 seconds old) surfaces STALE freshness cleanly
    const staleIso = new Date(Date.now() - 95_000).toISOString();
    await db.execute(`UPDATE rider_latest_location SET recorded_at = $1 WHERE rider_id = $2`, [
      staleIso,
      riderId,
    ]);
    const staleRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: customerToken },
    );
    expect(staleRes.data.tracking.locationFreshness).toBe('STALE');
    expect(staleRes.data.tracking.riderLocationIsStale).toBe(true);

    // Completion cuts off live rider GPS coordinates & clears active route
    await db.execute(
      `UPDATE delivery_requests SET status = 'DELIVERED', completed_at = $1, updated_at = $1 WHERE id = $2`,
      [nowIso, deliveryId],
    );
    await db.execute(`UPDATE orders SET status = 'DELIVERED', updated_at = $1 WHERE id = $2`, [
      nowIso,
      exactOrder.id,
    ]);

    const doneRes = await reqJson<{ tracking: LiveOrderTrackingData }>(
      `/api/orders/${exactOrder.id}/tracking`,
      { token: customerToken },
    );
    expect(doneRes.data.tracking.operationalStage).toBe('COMPLETED');
    expect(doneRes.data.tracking.assignedRider?.location).toBeNull();
    expect(doneRes.data.tracking.route).toBeNull();
    expect(doneRes.data.tracking.estimatedMinutes).toBeNull();
    expect(doneRes.data.tracking.locationFreshness).toBe('UNAVAILABLE');
  });
});
