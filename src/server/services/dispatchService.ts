import crypto from 'node:crypto';
import { getDb, toBool, toInt, toNum, withTransaction, type DbExecutor } from '../db/client';
import { emitStructuredLog } from '../middleware/requestLogger';
import { publishRealtimeEvent } from './realtimeService';
import { haversineDistanceMeters, resolveOsogboDestinationCoordinates } from './routingService';

export type DispatchWaveOutcome =
  | 'WAVE_DISPATCHED'
  | 'NO_RIDERS_AVAILABLE'
  | 'DUPLICATE_SKIPPED_EXISTING_OFFER'
  | 'SKIPPED_ALREADY_ASSIGNED'
  | 'SKIPPED_UNPAID'
  | 'SKIPPED_COLLECTION'
  | 'SKIPPED_AWAITING_PHARMACY'
  | 'SKIPPED_INACTIVE_ORDER'
  | 'SKIPPED_NOT_READY'
  | 'ORDER_NOT_FOUND';

export interface DispatchWaveResult {
  dispatched: boolean;
  outcome: DispatchWaveOutcome;
  orderId: string;
  dispatchCycleId?: string;
  wave?: number;
  offeredRiderIds: string[];
}

export async function cancelOpenDispatchForOrder(
  tx: DbExecutor,
  orderId: string,
  reason: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await tx.execute(
    `UPDATE delivery_offers
     SET status = 'CANCELLED', responded_at = COALESCE(responded_at, $1)
     WHERE order_id = $2 AND status = 'PENDING'`,
    [nowIso, orderId],
  );
  await tx.execute(
    `UPDATE dispatch_cycles
     SET status = 'CANCELLED', escalation_reason = $1, updated_at = $2
     WHERE order_id = $3 AND status IN ('SEARCHING', 'NO_RIDERS_AVAILABLE', 'ESCALATED_TO_OPS')`,
    [reason, nowIso, orderId],
  );
  await tx.execute(
    `UPDATE orders
     SET dispatch_status = 'CANCELLED', updated_at = $1
     WHERE id = $2`,
    [nowIso, orderId],
  );
}

export async function dispatchOrderWave(
  orderId: string,
  options?: { requestId?: string; forceRetry?: boolean },
): Promise<DispatchWaveResult> {
  const nowIso = new Date().toISOString();
  const offerExpiresIso = new Date(Date.now() + 90_000).toISOString();
  const nextWaveIso = new Date(Date.now() + 95_000).toISOString();

  const txResult = await withTransaction(async (tx): Promise<
    DispatchWaveResult & { orderNumber?: string; deliveryFeeKobo?: number; deliveryArea?: string }
  > => {
    const order = await tx.queryOne<{
      id: string;
      order_number: string;
      status: string;
      payment_status: string;
      fulfilment_method: string;
      delivery_area: string;
      delivery_address: string;
      delivery_fee_kobo: number;
      requires_pharmacist_confirmation: boolean | number;
      requires_prescription_validation: boolean | number;
      is_demo: boolean | number;
      business_lat: number | null;
      business_lng: number | null;
    }>(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.fulfilment_method,
              o.delivery_area, o.delivery_address, o.delivery_fee_kobo,
              o.requires_pharmacist_confirmation, o.requires_prescription_validation,
              o.is_demo, b.latitude AS business_lat, b.longitude AS business_lng
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1
       FOR UPDATE OF o`,
      [orderId],
    );

    if (!order) {
      return { dispatched: false, outcome: 'ORDER_NOT_FOUND', orderId, offeredRiderIds: [] };
    }
    if (order.payment_status !== 'PAID') {
      return { dispatched: false, outcome: 'SKIPPED_UNPAID', orderId, offeredRiderIds: [] };
    }
    if (order.fulfilment_method !== 'DELIVERY') {
      return { dispatched: false, outcome: 'SKIPPED_COLLECTION', orderId, offeredRiderIds: [] };
    }
    if (
      order.status === 'AWAITING_PHARMACY_CONFIRMATION' ||
      order.status === 'AWAITING_PRESCRIPTION_VERIFICATION'
    ) {
      return { dispatched: false, outcome: 'SKIPPED_AWAITING_PHARMACY', orderId, offeredRiderIds: [] };
    }
    if (['CANCELLED', 'REJECTED', 'DELIVERED', 'REFUND_PENDING', 'REFUNDED'].includes(order.status)) {
      return { dispatched: false, outcome: 'SKIPPED_INACTIVE_ORDER', orderId, offeredRiderIds: [] };
    }
    if (!['READY', 'READY_FOR_DISPATCH', 'ACCEPTED', 'PREPARING'].includes(order.status)) {
      return { dispatched: false, outcome: 'SKIPPED_NOT_READY', orderId, offeredRiderIds: [] };
    }

    const existingDelivery = await tx.queryOne<{ id: string; rider_id: string | null; status: string }>(
      'SELECT id, rider_id, status FROM delivery_requests WHERE order_id = $1 LIMIT 1',
      [orderId],
    );
    if (
      existingDelivery &&
      (existingDelivery.rider_id !== null || ['PICKED_UP', 'IN_TRANSIT', 'DELIVERED'].includes(existingDelivery.status))
    ) {
      return { dispatched: false, outcome: 'SKIPPED_ALREADY_ASSIGNED', orderId, offeredRiderIds: [] };
    }

    // Expire any stale pending offers first
    await tx.execute(
      `UPDATE delivery_offers
       SET status = 'EXPIRED', responded_at = COALESCE(responded_at, $1)
       WHERE order_id = $2 AND status = 'PENDING' AND expires_at <= $1`,
      [nowIso, orderId],
    );

    const activeOffer = await tx.queryOne<{ id: string }>(
      `SELECT id FROM delivery_offers
       WHERE order_id = $1 AND status = 'PENDING' AND expires_at > $2
       LIMIT 1`,
      [orderId, nowIso],
    );
    if (activeOffer) {
      return { dispatched: false, outcome: 'DUPLICATE_SKIPPED_EXISTING_OFFER', orderId, offeredRiderIds: [] };
    }

    let cycle = await tx.queryOne<{
      id: string;
      current_wave: number;
      current_radius_meters: number;
      status: string;
    }>('SELECT id, current_wave, current_radius_meters, status FROM dispatch_cycles WHERE order_id = $1 LIMIT 1', [
      orderId,
    ]);

    if (cycle?.status === 'ASSIGNED') {
      return { dispatched: false, outcome: 'SKIPPED_ALREADY_ASSIGNED', orderId, offeredRiderIds: [] };
    }

    // Idempotent guard against duplicate wave triggers unless explicitly forced
    if (cycle && cycle.status === 'SEARCHING' && !options?.forceRetry) {
      return {
        dispatched: false,
        outcome: 'DUPLICATE_SKIPPED_EXISTING_OFFER',
        orderId,
        dispatchCycleId: cycle.id,
        wave: toInt(cycle.current_wave, 1),
        offeredRiderIds: [],
      };
    }

    const nextWave = cycle ? Math.min(3, toInt(cycle.current_wave, 0) + 1) : 1;
    const nextRadius = nextWave === 1 ? 2500 : nextWave === 2 ? 5000 : 10000;
    const cycleId = cycle?.id || crypto.randomUUID();
    const isDemo = toBool(order.is_demo);

    const pickupCoords =
      order.business_lat != null && order.business_lng != null
        ? { latitude: toNum(order.business_lat), longitude: toNum(order.business_lng) }
        : resolveOsogboDestinationCoordinates(order.delivery_area);

    // Query eligible online approved riders matching demo isolation boundary
    const ridersRes = await tx.query<{
      id: string;
      operating_area: string;
      declined_offers_count: number;
      expired_offers_count: number;
      latitude: number | null;
      longitude: number | null;
    }>(
      `SELECT rp.id, rp.operating_area, rp.declined_offers_count, rp.expired_offers_count,
              rll.latitude, rll.longitude
       FROM rider_profiles rp
       LEFT JOIN rider_latest_location rll ON rll.rider_id = rp.id
       WHERE rp.verification_status = 'APPROVED'
         AND rp.availability_status = 'ONLINE'
         AND rp.suspended_at IS NULL
         AND rp.is_demo = $1
         AND NOT EXISTS (
           SELECT 1 FROM delivery_requests dr
           WHERE dr.rider_id = rp.id
             AND dr.status IN ('ASSIGNED', 'PICKED_UP', 'IN_TRANSIT')
         )
         AND NOT EXISTS (
           SELECT 1 FROM delivery_offers dof
           WHERE dof.order_id = $2
             AND dof.rider_id = rp.id
             AND dof.status IN ('PENDING', 'DECLINED', 'ACCEPTED')
         )`,
      [isDemo, orderId],
    );

    const ranked = ridersRes.rows
      .map((r) => {
        const riderCoords =
          r.latitude != null && r.longitude != null
            ? { latitude: toNum(r.latitude), longitude: toNum(r.longitude) }
            : resolveOsogboDestinationCoordinates(r.operating_area || 'Oke-Fia');
        const distanceMeters = Math.round(
          haversineDistanceMeters(pickupCoords.latitude, pickupCoords.longitude, riderCoords.latitude, riderCoords.longitude),
        );
        const areaMatchBonus =
          r.operating_area && r.operating_area.toLowerCase() === order.delivery_area.toLowerCase() ? -400 : 0;
        const penalty = (toInt(r.declined_offers_count) + toInt(r.expired_offers_count)) * 250;
        return {
          riderId: r.id,
          distanceMeters: Math.max(150, distanceMeters),
          score: distanceMeters + areaMatchBonus + penalty,
        };
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 3);

    const snapshotJson = JSON.stringify(ranked);
    const hasCandidates = ranked.length > 0;
    const cycleStatus = hasCandidates ? 'SEARCHING' : 'NO_RIDERS_AVAILABLE';
    const orderDispatchStatus = hasCandidates ? 'WAVE_DISPATCHED' : 'NO_RIDERS_AVAILABLE';

    if (!cycle) {
      await tx.execute(
        `INSERT INTO dispatch_cycles (
          id, order_id, current_wave, current_radius_meters, status, is_demo,
          started_at, next_wave_at, candidates_snapshot_json, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
        [cycleId, orderId, nextWave, nextRadius, cycleStatus, isDemo, nowIso, nextWaveIso, snapshotJson, nowIso],
      );
    } else {
      await tx.execute(
        `UPDATE dispatch_cycles
         SET current_wave = $1, current_radius_meters = $2, status = $3,
             next_wave_at = $4, candidates_snapshot_json = $5::jsonb,
             escalation_reason = $6, updated_at = $7
         WHERE id = $8`,
        [
          nextWave,
          nextRadius,
          cycleStatus,
          nextWaveIso,
          snapshotJson,
          hasCandidates ? null : 'No approved online riders matched in current wave',
          nowIso,
          cycleId,
        ],
      );
    }

    const offeredRiderIds: string[] = [];
    const estimatedEarningsKobo = Math.max(50000, Math.round(toInt(order.delivery_fee_kobo, 70000) * 0.85));

    for (const cand of ranked) {
      const idempotencyKey = `wave:${cycleId}:${nextWave}:${cand.riderId}`;
      const estimatedSeconds = Math.max(120, Math.round((cand.distanceMeters / 1000 / 25) * 3600));
      await tx.execute(
        `INSERT INTO delivery_offers (
          id, dispatch_cycle_id, order_id, rider_id, dispatch_wave, dispatch_source,
          status, estimated_pickup_seconds, estimated_pickup_distance_meters,
          estimated_earnings_kobo, ranking_summary, idempotency_key,
          created_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, 'AUTO_WAVE', 'PENDING', $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          crypto.randomUUID(),
          cycleId,
          orderId,
          cand.riderId,
          nextWave,
          estimatedSeconds,
          cand.distanceMeters,
          estimatedEarningsKobo,
          `Score ${cand.score} (${cand.distanceMeters}m to pickup)`,
          idempotencyKey,
          nowIso,
          offerExpiresIso,
        ],
      );
      offeredRiderIds.push(cand.riderId);
    }

    await tx.execute(
      `UPDATE orders
       SET dispatch_status = $1,
           dispatched_at = COALESCE(dispatched_at, $2),
           updated_at = $2
       WHERE id = $3`,
      [orderDispatchStatus, nowIso, orderId],
    );

    await tx.execute(
      `INSERT INTO dispatch_audit_events (
        id, dispatch_cycle_id, order_id, event_type, dispatch_wave, details_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        crypto.randomUUID(),
        cycleId,
        orderId,
        hasCandidates ? 'WAVE_DISPATCHED' : 'NO_RIDERS_AVAILABLE',
        nextWave,
        JSON.stringify({
          offeredCount: offeredRiderIds.length,
          radiusMeters: nextRadius,
          orderNumber: order.order_number,
        }),
        nowIso,
      ],
    );

    return {
      dispatched: hasCandidates,
      outcome: hasCandidates ? 'WAVE_DISPATCHED' : 'NO_RIDERS_AVAILABLE',
      orderId,
      dispatchCycleId: cycleId,
      wave: nextWave,
      offeredRiderIds,
      orderNumber: order.order_number,
      deliveryArea: order.delivery_area,
    };
  });

  if (txResult.outcome === 'WAVE_DISPATCHED') {
    for (const riderId of txResult.offeredRiderIds) {
      publishRealtimeEvent(`rider:${riderId}`, 'offer:created', {
        orderId,
        orderNumber: txResult.orderNumber,
        dispatchCycleId: txResult.dispatchCycleId,
        wave: txResult.wave,
        deliveryArea: txResult.deliveryArea,
      });
    }
    publishRealtimeEvent(`order:${orderId}`, 'dispatch:wave_started', {
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      wave: txResult.wave,
      status: 'SEARCHING',
    });
  } else if (txResult.outcome === 'NO_RIDERS_AVAILABLE') {
    publishRealtimeEvent(`order:${orderId}`, 'dispatch:searching', {
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      status: 'NO_RIDERS_AVAILABLE',
    });
    emitStructuredLog('warn', 'dispatch_no_riders_available', {
      requestId: options?.requestId,
      orderId,
      dispatchCycleId: txResult.dispatchCycleId,
      wave: txResult.wave,
    });
  }

  return {
    dispatched: txResult.dispatched,
    outcome: txResult.outcome,
    orderId: txResult.orderId,
    dispatchCycleId: txResult.dispatchCycleId,
    wave: txResult.wave,
    offeredRiderIds: txResult.offeredRiderIds,
  };
}

export async function retryOrderDispatch(orderId: string, requestId?: string): Promise<DispatchWaveResult> {
  return dispatchOrderWave(orderId, { requestId, forceRetry: true });
}

export async function markOrderDispatchFailed(orderId: string, reason: string, requestId?: string): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const db = getDb();
    await db.execute(
      `UPDATE orders SET dispatch_status = 'DISPATCH_FAILED', updated_at = $1 WHERE id = $2`,
      [nowIso, orderId],
    );
    await db.execute(
      `INSERT INTO dispatch_audit_events (id, dispatch_cycle_id, order_id, event_type, details_json, created_at)
       VALUES ($1, NULL, $2, 'DISPATCH_FAILED', $3::jsonb, $4)`,
      [crypto.randomUUID(), orderId, JSON.stringify({ reason: reason.slice(0, 300) }), nowIso],
    );
  } catch (err) {
    emitStructuredLog('error', 'dispatch_failure_record_error', {
      requestId,
      orderId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
