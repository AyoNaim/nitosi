import type {
  AuthUser,
  DeliveryStatus,
  FulfilmentMethod,
  LiveOrderTrackingData,
  LocationFreshness,
  OrderCategory,
  OrderStatus,
  PaymentStatus,
} from '../../shared/types';
import { getDb, toIso, toIsoOrNull, toNum, toInt } from '../db/client';
import { ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { estimateMotorcycleRoute, resolveAuthoritativeDropoffCoordinates } from './routingService';

const LIVE_LOCATION_THRESHOLD_SECONDS = 20;
const STALE_LOCATION_THRESHOLD_SECONDS = 90;

export function computeLocationFreshness(
  hasLocation: boolean,
  staleSeconds: number | null,
): LocationFreshness {
  if (!hasLocation || staleSeconds === null || !Number.isFinite(staleSeconds)) {
    return 'UNAVAILABLE';
  }
  if (staleSeconds <= LIVE_LOCATION_THRESHOLD_SECONDS) {
    return 'LIVE';
  }
  if (staleSeconds <= STALE_LOCATION_THRESHOLD_SECONDS) {
    return 'DELAYED';
  }
  return 'STALE';
}

export async function getAuthorizedOrderTracking(
  actor: AuthUser,
  orderId: string,
): Promise<LiveOrderTrackingData> {
  const db = getDb();

  const row = await db.queryOne<{
    id: string;
    order_number: string;
    order_category: OrderCategory;
    customer_id: string;
    business_id: string;
    organisation_id: string;
    business_name: string;
    business_phone: string | null;
    business_address: string;
    business_area: string;
    business_lat: number | null;
    business_lng: number | null;
    fulfilment_method: FulfilmentMethod;
    delivery_area: string;
    delivery_address: string;
    delivery_latitude: number | null;
    delivery_longitude: number | null;
    status: OrderStatus;
    payment_status: PaymentStatus;
    updated_at: string;
    delivery_status: DeliveryStatus | null;
    delivery_updated_at: string | null;
    estimated_minutes: number | null;
    is_approaching_destination: boolean | number | null;
    rider_id: string | null;
    arrived_pickup_at: string | null;
    picked_up_at: string | null;
    arrived_dropoff_at: string | null;
    completed_at: string | null;
    rider_full_name: string | null;
    rider_phone: string | null;
    rider_vehicle_type: string | null;
    rider_vehicle_model: string | null;
    rider_plate_number: string | null;
    partner_name: string | null;
    partner_phone: string | null;
    rider_lat: number | null;
    rider_lng: number | null;
    rider_accuracy_meters: number | null;
    rider_heading: number | null;
    rider_speed_mps: number | null;
    rider_recorded_at: string | null;
    dispatch_cycle_status: string | null;
  }>(
    `SELECT o.id, o.order_number, o.order_category, o.customer_id, o.business_id,
            b.organisation_id, b.name AS business_name, b.phone AS business_phone,
            b.address AS business_address, b.area AS business_area,
            b.latitude AS business_lat, b.longitude AS business_lng,
            o.fulfilment_method, o.delivery_area, o.delivery_address,
            o.delivery_latitude, o.delivery_longitude,
            o.status, o.payment_status, o.updated_at,
            d.status AS delivery_status, d.updated_at AS delivery_updated_at,
            d.estimated_minutes, d.is_approaching_destination, d.rider_id,
            d.arrived_pickup_at, d.picked_up_at, d.arrived_dropoff_at, d.completed_at,
            rp.full_name AS rider_full_name, rp.phone AS rider_phone,
            rp.vehicle_type AS rider_vehicle_type, rp.vehicle_model AS rider_vehicle_model,
            rp.plate_number AS rider_plate_number,
            p.name AS partner_name, p.phone AS partner_phone,
            rll.latitude AS rider_lat, rll.longitude AS rider_lng,
            rll.accuracy_meters AS rider_accuracy_meters,
            rll.heading_degrees AS rider_heading, rll.speed_mps AS rider_speed_mps,
            rll.recorded_at AS rider_recorded_at,
            dc.status AS dispatch_cycle_status
     FROM orders o
     JOIN businesses b ON b.id = o.business_id
     LEFT JOIN delivery_requests d ON d.order_id = o.id
     LEFT JOIN rider_profiles rp ON rp.id = d.rider_id
     LEFT JOIN delivery_partners p ON p.id = d.partner_id
     LEFT JOIN rider_latest_location rll ON rll.rider_id = d.rider_id
     LEFT JOIN dispatch_cycles dc ON dc.order_id = o.id
     WHERE o.id = $1
     LIMIT 1`,
    [orderId],
  );

  if (!row) {
    throw new NotFoundError('Order not found.');
  }

  // Strict server-side authorization enforcement
  if (actor.role !== 'ADMIN') {
    if (actor.role === 'CUSTOMER' && row.customer_id !== actor.id) {
      throw new ForbiddenError('You can only track your own orders.');
    }
    if (
      (actor.role === 'MERCHANT_OWNER' || actor.role === 'MERCHANT_STAFF') &&
      row.organisation_id !== actor.organisationId
    ) {
      throw new ForbiddenError('You can only track orders belonging to your business.');
    }
  }

  const pickupLat = row.business_lat != null ? toNum(row.business_lat) : 7.771;
  const pickupLng = row.business_lng != null ? toNum(row.business_lng) : 4.556;
  const dropoffPoint = resolveAuthoritativeDropoffCoordinates({
    deliveryLatitude: row.delivery_latitude != null ? toNum(row.delivery_latitude) : null,
    deliveryLongitude: row.delivery_longitude != null ? toNum(row.delivery_longitude) : null,
    area: row.delivery_area,
    address: row.delivery_address,
  });

  const isCompletedOrTerminal =
    row.status === 'DELIVERED' ||
    row.delivery_status === 'DELIVERED' ||
    Boolean(row.completed_at);

  const isCancelled = ['CANCELLED', 'REJECTED', 'REFUND_PENDING', 'REFUNDED'].includes(row.status);

  let operationalStage: LiveOrderTrackingData['operationalStage'];
  let operationalLabel: string;
  let operationalSubtitle: string;

  if (isCancelled) {
    operationalStage = 'CANCELLED';
    operationalLabel = row.status === 'REJECTED' ? 'Order declined' : 'Order cancelled';
    operationalSubtitle = 'Delivery tracking is closed for this order.';
  } else if (isCompletedOrTerminal) {
    operationalStage = 'COMPLETED';
    operationalLabel = 'Delivery completed';
    operationalSubtitle = `Order handed over at ${row.delivery_area}. Live rider GPS sharing has ended.`;
  } else if (row.delivery_status === 'ISSUE_REPORTED') {
    operationalStage = 'ISSUE_REPORTED';
    operationalLabel = 'Delivery issue reported';
    operationalSubtitle = 'Operations team and dispatch are reviewing this trip.';
  } else if (row.payment_status !== 'PAID') {
    operationalStage = 'AWAITING_PAYMENT';
    operationalLabel = row.payment_status === 'FAILED' ? 'Payment failed' : 'Awaiting payment verification';
    operationalSubtitle = 'Rider dispatch starts automatically once payment clears.';
  } else if (
    row.status === 'AWAITING_PHARMACY_CONFIRMATION' ||
    row.status === 'AWAITING_PRESCRIPTION_VERIFICATION'
  ) {
    operationalStage = 'AWAITING_VERIFICATION';
    operationalLabel =
      row.status === 'AWAITING_PRESCRIPTION_VERIFICATION'
        ? 'Awaiting prescription verification'
        : 'Awaiting pharmacist confirmation';
    operationalSubtitle = `${row.business_name} pharmacist must approve before rider dispatch.`;
  } else if (row.arrived_dropoff_at) {
    operationalStage = 'ARRIVED_AT_DROPOFF';
    operationalLabel = 'Rider has arrived at destination';
    operationalSubtitle = `${row.rider_full_name || row.partner_name || 'Your rider'} is outside your drop-off point.`;
  } else if (
    row.delivery_status === 'IN_TRANSIT' ||
    row.status === 'OUT_FOR_DELIVERY'
  ) {
    operationalStage = 'HEADING_TO_DROPOFF';
    operationalLabel = 'Rider heading to destination';
    operationalSubtitle = `En route from ${row.business_name} toward ${row.delivery_area}.`;
  } else if (row.picked_up_at || row.delivery_status === 'PICKED_UP') {
    operationalStage = 'PICKED_UP';
    operationalLabel = 'Order picked up';
    operationalSubtitle = 'Rider has collected your package and is setting off.';
  } else if (row.arrived_pickup_at) {
    operationalStage = 'RIDER_AT_PICKUP';
    operationalLabel = 'Rider has arrived at pickup';
    operationalSubtitle = `Waiting at ${row.business_name} for handoff.`;
  } else if (row.rider_id || (row.delivery_status === 'ASSIGNED' && row.partner_name)) {
    operationalStage = 'RIDER_ASSIGNED';
    operationalLabel = 'Rider heading to pickup';
    operationalSubtitle = `${row.rider_full_name || row.partner_name || 'Assigned rider'} is heading to ${row.business_name}.`;
  } else {
    operationalStage = 'WAITING_FOR_RIDER';
    operationalLabel = 'Waiting for a rider';
    operationalSubtitle =
      row.dispatch_cycle_status === 'NO_RIDERS_AVAILABLE'
        ? 'Searching for an available Nítòsí rider near pickup.'
        : 'Broadcasting delivery offer to nearby Osogbo riders.';
  }

  // Only expose live rider identity & coordinates when active & not closed
  const canShareRiderCoords =
    !isCompletedOrTerminal &&
    !isCancelled &&
    Boolean(row.rider_id) &&
    row.rider_lat != null &&
    row.rider_lng != null;

  const recordedAtIso = toIsoOrNull(row.rider_recorded_at);
  const staleSeconds = recordedAtIso
    ? Math.max(0, Math.floor((Date.now() - new Date(recordedAtIso).getTime()) / 1000))
    : null;
  const locationFreshness = computeLocationFreshness(
    canShareRiderCoords,
    canShareRiderCoords ? staleSeconds : null,
  );
  const riderLocationIsStale = locationFreshness === 'STALE';

  const hasRiderIdentity = Boolean(row.rider_id || (row.delivery_status && row.partner_name));
  const assignedRider: LiveOrderTrackingData['assignedRider'] = hasRiderIdentity
    ? {
        riderId: row.rider_id || 'partner-dispatch',
        fullName: row.rider_full_name || row.partner_name || 'Nítòsí Dispatch Rider',
        phone: row.rider_phone || row.partner_phone || row.business_phone || '',
        vehicleType: row.rider_vehicle_type || 'MOTORCYCLE',
        vehicleModel: row.rider_vehicle_model || 'Dispatch Motorcycle',
        plateNumber: row.rider_plate_number || 'OSG-DISPATCH',
        avatarUrl: null,
        location: canShareRiderCoords
          ? {
              latitude: toNum(row.rider_lat),
              longitude: toNum(row.rider_lng),
              accuracyMeters: row.rider_accuracy_meters != null ? toNum(row.rider_accuracy_meters) : null,
              headingDegrees: row.rider_heading != null ? toNum(row.rider_heading) : null,
              speedMps: row.rider_speed_mps != null ? toNum(row.rider_speed_mps) : null,
              recordedAt: recordedAtIso,
            }
          : null,
      }
    : null;

  // Compute road route when active DELIVERY has either rider -> pickup/dropoff or pickup -> dropoff
  let route: LiveOrderTrackingData['route'] = null;
  let estimatedMinutes: number | null =
    isCompletedOrTerminal || isCancelled
      ? null
      : row.estimated_minutes != null
        ? toInt(row.estimated_minutes)
        : null;

  if (row.fulfilment_method === 'DELIVERY' && !isCancelled && !isCompletedOrTerminal) {
    const headingToPickup =
      (operationalStage === 'RIDER_ASSIGNED' || operationalStage === 'RIDER_AT_PICKUP') &&
      assignedRider?.location;

    if (headingToPickup && assignedRider?.location) {
      route = await estimateMotorcycleRoute({
        fromLat: assignedRider.location.latitude,
        fromLng: assignedRider.location.longitude,
        toLat: pickupLat,
        toLng: pickupLng,
      });
      estimatedMinutes = Math.max(2, Math.round(route.durationSeconds / 60) + 5);
    } else if (
      (operationalStage === 'PICKED_UP' ||
        operationalStage === 'HEADING_TO_DROPOFF' ||
        operationalStage === 'ARRIVED_AT_DROPOFF') &&
      assignedRider?.location
    ) {
      route = await estimateMotorcycleRoute({
        fromLat: assignedRider.location.latitude,
        fromLng: assignedRider.location.longitude,
        toLat: dropoffPoint.latitude,
        toLng: dropoffPoint.longitude,
      });
      estimatedMinutes = Math.max(1, Math.round(route.durationSeconds / 60));
    } else {
      route = await estimateMotorcycleRoute({
        fromLat: pickupLat,
        fromLng: pickupLng,
        toLat: dropoffPoint.latitude,
        toLng: dropoffPoint.longitude,
      });
      if (estimatedMinutes === null) {
        estimatedMinutes = Math.max(8, Math.round(route.durationSeconds / 60) + 8);
      }
    }
  }

  const latestTimestamps = [toIso(row.updated_at), toIsoOrNull(row.delivery_updated_at), recordedAtIso]
    .filter((v): v is string => Boolean(v))
    .sort();

  return {
    orderId: row.id,
    orderNumber: row.order_number,
    orderCategory: row.order_category,
    fulfilmentMethod: row.fulfilment_method,
    orderStatus: row.status,
    paymentStatus: row.payment_status,
    deliveryStatus: row.delivery_status,
    dispatchCycleStatus: row.dispatch_cycle_status,
    operationalStage,
    operationalLabel,
    operationalSubtitle,
    estimatedMinutes,
    lastUpdatedAt: latestTimestamps[latestTimestamps.length - 1] || toIso(row.updated_at),
    locationFreshness,
    riderLocationIsStale,
    riderLocationStaleSeconds: canShareRiderCoords ? staleSeconds : null,
    pickup: {
      businessName: row.business_name,
      businessPhone: row.business_phone || '',
      address: row.business_address,
      area: row.business_area,
      latitude: pickupLat,
      longitude: pickupLng,
    },
    dropoff: {
      area: row.delivery_area,
      address: row.delivery_address,
      latitude: dropoffPoint.latitude,
      longitude: dropoffPoint.longitude,
      precision: dropoffPoint.precision,
    },
    assignedRider,
    route,
  };
}
