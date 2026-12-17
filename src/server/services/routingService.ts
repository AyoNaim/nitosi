import type { LiveTrackingRoute } from '../../shared/types';
import { emitStructuredLog } from '../middleware/requestLogger';

export interface LatLngPoint {
  latitude: number;
  longitude: number;
}

const OSOGBO_AREA_COORDINATES: Record<string, LatLngPoint> = {
  'Oke-Fia': { latitude: 7.7758, longitude: 4.5452 },
  Olaiya: { latitude: 7.7689, longitude: 4.5571 },
  'Oja Oba': { latitude: 7.7621, longitude: 4.5635 },
  Alekuwodo: { latitude: 7.7724, longitude: 4.5498 },
  'Dada Estate': { latitude: 7.7845, longitude: 4.5712 },
  'Ring Road / Lameco': { latitude: 7.7892, longitude: 4.5398 },
  Osunjela: { latitude: 7.7512, longitude: 4.5815 },
};

const ADDRESS_KEYWORDS: Array<{ pattern: RegExp; offsetLat: number; offsetLng: number }> = [
  { pattern: /gbongan/i, offsetLat: 0.0022, offsetLng: -0.0031 },
  { pattern: /secretariat|government house/i, offsetLat: 0.0035, offsetLng: -0.0018 },
  { pattern: /station road/i, offsetLat: -0.0014, offsetLng: 0.0019 },
  { pattern: /flyover/i, offsetLat: 0.0009, offsetLng: 0.0012 },
  { pattern: /lameco/i, offsetLat: 0.0018, offsetLng: -0.0025 },
  { pattern: /ataoja|palace/i, offsetLat: -0.0016, offsetLng: 0.0021 },
  { pattern: /uniosun|teaching hospital/i, offsetLat: -0.0042, offsetLng: 0.0048 },
];

export function resolveOsogboDestinationCoordinates(area: string, address?: string | null): LatLngPoint {
  const base =
    OSOGBO_AREA_COORDINATES[area] ||
    Object.entries(OSOGBO_AREA_COORDINATES).find(([k]) => area.toLowerCase().includes(k.toLowerCase()))?.[1] ||
    { latitude: 7.771, longitude: 4.556 };

  let lat = base.latitude;
  let lng = base.longitude;

  if (address) {
    for (const rule of ADDRESS_KEYWORDS) {
      if (rule.pattern.test(address)) {
        lat += rule.offsetLat;
        lng += rule.offsetLng;
        break;
      }
    }
    // Slight deterministic micro-offset from address characters so pickup != dropoff inside same area
    let hash = 0;
    for (let i = 0; i < address.length; i++) {
      hash = (hash * 31 + address.charCodeAt(i)) % 997;
    }
    lat += ((hash % 17) - 8) * 0.00045;
    lng += ((Math.floor(hash / 17) % 17) - 8) * 0.00045;
  }

  return {
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6)),
  };
}

export function resolveAuthoritativeDropoffCoordinates(params: {
  deliveryLatitude?: number | null;
  deliveryLongitude?: number | null;
  area: string;
  address?: string | null;
}): LatLngPoint & { precision: 'EXACT' | 'ESTIMATED' } {
  const lat = params.deliveryLatitude;
  const lng = params.deliveryLongitude;
  if (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01)
  ) {
    return {
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      precision: 'EXACT',
    };
  }

  const estimated = resolveOsogboDestinationCoordinates(params.area, params.address);
  return {
    ...estimated,
    precision: 'ESTIMATED',
  };
}

export function haversineDistanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

interface RouteCacheEntry {
  route: LiveTrackingRoute;
  expiresAt: number;
}

const routeCache = new Map<string, RouteCacheEntry>();
const ROUTE_CACHE_TTL_MS = 45_000;

function decodePolyline(encoded: string, precision = 6): [number, number][] {
  const factor = 10 ** precision;
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && index < encoded.length);
    const dLng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    coords.push([lng / factor, lat / factor]);
  }
  return coords;
}

function buildOsogboArterialFallback(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
): LiveTrackingRoute {
  const straightMeters = haversineDistanceMeters(fromLat, fromLng, toLat, toLng);
  // Road factor 1.28x over Osogbo urban street network (~25 km/h motorcycle average)
  const distanceMeters = Math.max(120, Math.round(straightMeters * 1.28));
  const durationSeconds = Math.max(60, Math.round((distanceMeters / 1000 / 25) * 3600));

  // Build gentle 4-point arterial bend respecting urban block axes rather than bare straight line
  const midLat1 = fromLat + (toLat - fromLat) * 0.34;
  const midLng1 = fromLng + (toLng - fromLng) * 0.24;
  const midLat2 = fromLat + (toLat - fromLat) * 0.68;
  const midLng2 = fromLng + (toLng - fromLng) * 0.78;

  const geometry: [number, number][] =
    straightMeters < 150
      ? [
          [fromLng, fromLat],
          [toLng, toLat],
        ]
      : [
          [fromLng, fromLat],
          [Number(midLng1.toFixed(6)), Number(midLat1.toFixed(6))],
          [Number(midLng2.toFixed(6)), Number(midLat2.toFixed(6))],
          [toLng, toLat],
        ];

  return {
    provider: 'OSOGBO_FALLBACK',
    distanceMeters,
    durationSeconds,
    geometry,
  };
}

export async function estimateMotorcycleRoute(params: {
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
}): Promise<LiveTrackingRoute> {
  const key = `${params.fromLat.toFixed(4)},${params.fromLng.toFixed(4)}->${params.toLat.toFixed(4)},${params.toLng.toFixed(4)}`;
  const cached = routeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.route;
  }

  const valhallaUrl = process.env.VALHALLA_URL?.trim().replace(/\/+$/, '');
  if (valhallaUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(`${valhallaUrl}/route`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locations: [
            { lat: params.fromLat, lon: params.fromLng },
            { lat: params.toLat, lon: params.toLng },
          ],
          costing: 'motor_scooter',
          directions_options: { units: 'kilometers' },
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (resp.ok) {
        const json = (await resp.json()) as {
          trip?: {
            summary?: { length?: number; time?: number };
            legs?: Array<{ shape?: string }>;
          };
        };
        const shape = json.trip?.legs?.[0]?.shape;
        const summary = json.trip?.summary;
        if (shape && summary) {
          const geometry = decodePolyline(shape, 6);
          if (geometry.length >= 2) {
            const route: LiveTrackingRoute = {
              provider: 'VALHALLA',
              distanceMeters: Math.max(100, Math.round((summary.length ?? 1) * 1000)),
              durationSeconds: Math.max(60, Math.round(summary.time ?? 180)),
              geometry,
            };
            routeCache.set(key, { route, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
            return route;
          }
        }
      }
    } catch (err) {
      emitStructuredLog('warn', 'routing_valhalla_fallback', {
        message: err instanceof Error ? err.message : 'Valhalla routing failed',
      });
    }
  }

  const osrmUrl = process.env.OSRM_URL?.trim().replace(/\/+$/, '');
  if (osrmUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const resp = await fetch(
        `${osrmUrl}/route/v1/driving/${params.fromLng},${params.fromLat};${params.toLng},${params.toLat}?overview=full&geometries=geojson`,
        { signal: controller.signal },
      ).finally(() => clearTimeout(timer));

      if (resp.ok) {
        const json = (await resp.json()) as {
          code?: string;
          routes?: Array<{
            distance?: number;
            duration?: number;
            geometry?: { coordinates?: [number, number][] };
          }>;
        };
        const top = json.routes?.[0];
        if (json.code === 'Ok' && top?.geometry?.coordinates && top.geometry.coordinates.length >= 2) {
          const route: LiveTrackingRoute = {
            provider: 'OSRM',
            distanceMeters: Math.max(100, Math.round(top.distance ?? 1000)),
            durationSeconds: Math.max(60, Math.round(top.duration ?? 180)),
            geometry: top.geometry.coordinates,
          };
          routeCache.set(key, { route, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
          return route;
        }
      }
    } catch (err) {
      emitStructuredLog('warn', 'routing_osrm_fallback', {
        message: err instanceof Error ? err.message : 'OSRM routing failed',
      });
    }
  }

  if (routeCache.size > 250) {
    const oldest = routeCache.keys().next().value;
    if (oldest) routeCache.delete(oldest);
  }

  const fallback = buildOsogboArterialFallback(params.fromLat, params.fromLng, params.toLat, params.toLng);
  routeCache.set(key, { route: fallback, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
  return fallback;
}
