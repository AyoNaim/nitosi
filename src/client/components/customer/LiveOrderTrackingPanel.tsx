import { useEffect, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  NavigationControl,
  Marker,
  LngLatBounds,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl';
import {
  AlertTriangle,
  Bike,
  Clock,
  LocateFixed,
  MapPin,
  Phone,
  RefreshCw,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { LiveOrderTrackingData, OrderRecord } from '../../../shared/types';
import { useOrderLiveTracking } from '../../hooks/useOrderLiveTracking';
import { formatWatTime } from '../../lib/format';

const baseUrl = import.meta.env.BASE_URL || '/';
setWorkerUrl(`${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}maplibre-gl-worker.mjs`);

interface LiveOrderTrackingPanelProps {
  order: OrderRecord;
}

function formatStaleDuration(seconds: number | null): string {
  if (!seconds || seconds < 60) return 'a moment ago';
  const mins = Math.round(seconds / 60);
  return `${mins} min${mins === 1 ? '' : 's'} ago`;
}

function buildMarkerElement(label: string, variant: 'pickup' | 'dropoff' | 'rider'): HTMLDivElement {
  const el = document.createElement('div');
  if (variant === 'rider') {
    el.className =
      'flex items-center gap-1 px-2.5 py-1 bg-[#B86B49] text-[#EDE9DF] border-2 border-[#22221F] shadow-md text-[11px] font-semibold';
    el.innerHTML = `<span style="display:inline-block;width:7px;height:7px;border-radius:9999px;background:#EDE9DF"></span><span>${label}</span>`;
    return el;
  }
  el.className =
    variant === 'pickup'
      ? 'px-2 py-1 bg-[#22221F] text-[#EDE9DF] border border-[#EDE9DF]/80 shadow-sm text-[10px] font-medium'
      : 'px-2 py-1 bg-[#2C4A2B] text-[#EDE9DF] border border-[#EDE9DF]/80 shadow-sm text-[10px] font-medium';
  el.textContent = label;
  return el;
}

const STAGE_STEPS: {
  id: LiveOrderTrackingData['operationalStage'][];
  label: string;
}[] = [
  { id: ['WAITING_FOR_RIDER'], label: 'Finding Rider' },
  { id: ['RIDER_ASSIGNED'], label: 'Rider to Pickup' },
  { id: ['RIDER_AT_PICKUP'], label: 'At Pickup' },
  { id: ['PICKED_UP'], label: 'Picked Up' },
  { id: ['HEADING_TO_DROPOFF', 'ARRIVED_AT_DROPOFF'], label: 'On the Way' },
  { id: ['COMPLETED'], label: 'Completed' },
];

export function LiveOrderTrackingPanel({ order }: LiveOrderTrackingPanelProps) {
  const isDelivery = order.fulfilmentMethod === 'DELIVERY';
  const [expanded, setExpanded] = useState(() => order.status !== 'DELIVERED');
  const { tracking, connectionState, isFetching, refresh } = useOrderLiveTracking({
    orderId: order.id,
    enabled: expanded && isDelivery,
  });

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const pickupMarkerRef = useRef<Marker | null>(null);
  const dropoffMarkerRef = useRef<Marker | null>(null);
  const riderMarkerRef = useRef<Marker | null>(null);
  const lastRiderLngLatRef = useRef<[number, number] | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const [mapFailed, setMapFailed] = useState(false);

  const fitBoundsToPoints = () => {
    const map = mapRef.current;
    if (!map || !tracking) return;
    const bounds = new LngLatBounds();
    bounds.extend([tracking.pickup.longitude, tracking.pickup.latitude]);
    bounds.extend([tracking.dropoff.longitude, tracking.dropoff.latitude]);
    if (tracking.assignedRider?.location) {
      bounds.extend([tracking.assignedRider.location.longitude, tracking.assignedRider.location.latitude]);
    }
    try {
      map.fitBounds(bounds, { padding: 48, maxZoom: 15.5, duration: 500 });
    } catch {
      // Ignore fitBounds if bounds degenerate
    }
  };

  // Initialize MapLibre instance once when expanded & tracking loaded
  useEffect(() => {
    if (!expanded || !isDelivery || mapFailed || !tracking || !mapContainerRef.current) return;
    if (mapRef.current) return;

    let map: MapLibreMap | null = null;
    try {
      map = new MapLibreMap({
        container: mapContainerRef.current,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
              tileSize: 256,
              attribution: '&copy; OpenStreetMap contributors',
            },
          },
          layers: [
            {
              id: 'osm-tiles',
              type: 'raster',
              source: 'osm',
              minzoom: 0,
              maxzoom: 19,
            },
          ],
        },
        center: [tracking.pickup.longitude, tracking.pickup.latitude],
        zoom: 13.8,
      });

      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      map.on('error', () => {
        setMapFailed(true);
      });

      map.on('load', () => {
        if (!map) return;
        if (!map.getSource('nitosi-route')) {
          map.addSource('nitosi-route', {
            type: 'geojson',
            data: {
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'LineString',
                coordinates: tracking.route?.geometry ?? [
                  [tracking.pickup.longitude, tracking.pickup.latitude],
                  [tracking.dropoff.longitude, tracking.dropoff.latitude],
                ],
              },
            },
          });
          map.addLayer({
            id: 'nitosi-route-line',
            type: 'line',
            source: 'nitosi-route',
            paint: {
              'line-color': '#B86B49',
              'line-width': 4,
              'line-opacity': 0.88,
            },
          });
        }
        fitBoundsToPoints();
      });

      pickupMarkerRef.current = new Marker({
        element: buildMarkerElement(tracking.pickup.businessName.split(' ').slice(0, 2).join(' '), 'pickup'),
      })
        .setLngLat([tracking.pickup.longitude, tracking.pickup.latitude])
        .addTo(map);

      dropoffMarkerRef.current = new Marker({
        element: buildMarkerElement(`Drop-off · ${tracking.dropoff.area}`, 'dropoff'),
      })
        .setLngLat([tracking.dropoff.longitude, tracking.dropoff.latitude])
        .addTo(map);

      mapRef.current = map;
    } catch {
      setMapFailed(true);
    }

    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      pickupMarkerRef.current?.remove();
      dropoffMarkerRef.current?.remove();
      riderMarkerRef.current?.remove();
      pickupMarkerRef.current = null;
      dropoffMarkerRef.current = null;
      riderMarkerRef.current = null;
      lastRiderLngLatRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, isDelivery, mapFailed, Boolean(tracking)]);

  // Update markers, GeoJSON route polyline, and smoothly interpolate rider location updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !tracking) return;

    const coords = tracking.route?.geometry ?? [
      [tracking.pickup.longitude, tracking.pickup.latitude],
      [tracking.dropoff.longitude, tracking.dropoff.latitude],
    ];
    const src = map.getSource('nitosi-route') as GeoJSONSource | undefined;
    if (src && typeof src.setData === 'function') {
      src.setData({
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      });
    }

    const riderLoc = tracking.assignedRider?.location;
    if (!riderLoc || tracking.operationalStage === 'COMPLETED' || tracking.operationalStage === 'CANCELLED') {
      if (riderMarkerRef.current) {
        riderMarkerRef.current.remove();
        riderMarkerRef.current = null;
        lastRiderLngLatRef.current = null;
      }
      return;
    }

    const target: [number, number] = [riderLoc.longitude, riderLoc.latitude];
    if (!riderMarkerRef.current) {
      const markerEl = buildMarkerElement(
        tracking.assignedRider?.fullName.split(' ')[0] || 'Rider',
        'rider',
      );
      riderMarkerRef.current = new Marker({ element: markerEl }).setLngLat(target).addTo(map);
      lastRiderLngLatRef.current = target;
      return;
    }

    const from = lastRiderLngLatRef.current ?? target;
    if (from[0] === target[0] && from[1] === target[1]) return;

    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
    }

    const durationMs = 850;
    const startTime = performance.now();

    const animate = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const lng = from[0] + (target[0] - from[0]) * eased;
      const lat = from[1] + (target[1] - from[1]) * eased;
      riderMarkerRef.current?.setLngLat([lng, lat]);
      if (t < 1) {
        animFrameRef.current = requestAnimationFrame(animate);
      } else {
        lastRiderLngLatRef.current = target;
        animFrameRef.current = null;
      }
    };

    animFrameRef.current = requestAnimationFrame(animate);
  }, [tracking]);

  if (!isDelivery) return null;

  if (!expanded) {
    return (
      <div className="border border-[#22221F]/12 bg-[#EDE9DF] px-4 py-2.5 flex items-center justify-between text-xs">
        <span className="text-[#45443F]">Delivery route &amp; timeline archived</span>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="font-medium text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
        >
          View delivery details
        </button>
      </div>
    );
  }

  const activeStepIndex = tracking
    ? STAGE_STEPS.findIndex((step) => step.id.includes(tracking.operationalStage))
    : -1;

  return (
    <div className="border border-[#22221F]/15 bg-[#EDE9DF] overflow-hidden">
      {/* Live Tracking Operational Header */}
      <div className="border-b border-[#22221F]/12 bg-[#F5F2EA] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin className="h-4 w-4 shrink-0 text-[#B86B49]" aria-hidden="true" />
          <div className="min-w-0">
            <div className="font-semibold text-[#22221F] truncate">
              {tracking?.operationalLabel || 'Loading live dispatch status...'}
            </div>
            {tracking?.operationalSubtitle && (
              <div className="text-[11px] text-[#45443F] truncate">{tracking.operationalSubtitle}</div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {tracking?.estimatedMinutes !== null &&
            tracking?.estimatedMinutes !== undefined &&
            tracking.operationalStage !== 'COMPLETED' &&
            tracking.operationalStage !== 'CANCELLED' && (
              <span className="inline-flex items-center gap-1 border border-[#22221F]/20 bg-[#EDE9DF] px-2 py-1 font-mono text-[11px] font-semibold text-[#22221F] tabular-nums">
                <Clock className="h-3 w-3 text-[#B86B49]" aria-hidden="true" />
                <span>~{tracking.estimatedMinutes} min</span>
              </span>
            )}

          {tracking?.operationalStage !== 'COMPLETED' &&
            tracking?.operationalStage !== 'CANCELLED' && (
              <span
                className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium border ${
                  connectionState === 'LIVE'
                    ? 'border-[#2C4A2B]/30 bg-[#2C4A2B]/10 text-[#2C4A2B]'
                    : connectionState === 'RECONNECTING'
                      ? 'border-[#B86B49]/40 bg-[#B86B49]/10 text-[#8C4D30]'
                      : 'border-[#22221F]/20 bg-[#EDE9DF] text-[#45443F]'
                }`}
              >
                {connectionState === 'LIVE' ? (
                  <Wifi className="h-3 w-3" aria-hidden="true" />
                ) : connectionState === 'RECONNECTING' ? (
                  <WifiOff className="h-3 w-3" aria-hidden="true" />
                ) : null}
                <span>
                  {connectionState === 'LIVE'
                    ? 'Live'
                    : connectionState === 'RECONNECTING'
                      ? 'Reconnecting...'
                      : 'Live sync'}
                </span>
              </span>
            )}

          <button
            type="button"
            onClick={() => void refresh()}
            disabled={isFetching}
            aria-label="Refresh live tracking"
            className="p-1.5 border border-[#22221F]/20 text-[#45443F] hover:text-[#22221F] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Operational Delivery Progress Bar */}
      {tracking && tracking.operationalStage !== 'CANCELLED' && tracking.operationalStage !== 'AWAITING_PAYMENT' && (
        <div className="border-b border-[#22221F]/10 bg-[#EDE9DF] px-4 py-2.5 overflow-x-auto">
          <div className="grid grid-cols-6 gap-1.5 min-w-[520px] text-[10px]">
            {STAGE_STEPS.map((s, idx) => {
              const completed =
                tracking.operationalStage === 'COMPLETED' ? true : activeStepIndex > idx;
              const current =
                tracking.operationalStage !== 'COMPLETED' && activeStepIndex === idx;
              return (
                <div key={s.label} className="space-y-1">
                  <div
                    className={`h-1.5 w-full ${
                      current
                        ? 'bg-[#B86B49]'
                        : completed
                          ? 'bg-[#2C4A2B]'
                          : 'bg-[#22221F]/15'
                    }`}
                  />
                  <div
                    className={`truncate ${
                      current
                        ? 'font-semibold text-[#B86B49]'
                        : completed
                          ? 'font-medium text-[#2C4A2B]'
                          : 'text-[#45443F]/75'
                    }`}
                  >
                    {s.label}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Stale GPS Signal Warning */}
      {tracking?.riderLocationIsStale && (
        <div className="border-b border-[#B86B49]/35 bg-[#B86B49]/10 px-4 py-2 flex items-center gap-2 text-[11px] text-[#8C4D30]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Rider GPS signal delayed (last update {formatStaleDuration(tracking.riderLocationStaleSeconds)}).
            Showing last verified position.
          </span>
        </div>
      )}

      {/* Map Viewport or Resilient Spatial Fallback */}
      {tracking?.operationalStage === 'COMPLETED' ? (
        <div className="p-4 flex flex-wrap items-center justify-between gap-3 bg-[#F5F2EA] text-xs">
          <div className="flex items-center gap-2 text-[#2C4A2B]">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Delivery completed cleanly. Live rider GPS sharing ended at {formatWatTime(tracking.lastUpdatedAt)}.
            </span>
          </div>
        </div>
      ) : (
        <div className="relative">
          {mapFailed ? (
            <div className="h-[240px] bg-[#E5E0D4] p-4 flex flex-col justify-between text-xs">
              <div className="flex items-center justify-between text-[#45443F]">
                <span>Osogbo Live Dispatch Corridor</span>
                {tracking?.route && (
                  <span className="font-mono tabular-nums">
                    {(tracking.route.distanceMeters / 1000).toFixed(1)} km · {tracking.route.provider}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 my-auto">
                <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-2.5">
                  <div className="text-[10px] uppercase tracking-wider text-[#45443F]">Pickup</div>
                  <div className="font-semibold text-[#22221F] truncate">{tracking?.pickup.businessName}</div>
                  <div className="font-mono text-[10px] text-[#45443F] mt-0.5">
                    {tracking?.pickup.latitude.toFixed(4)}° N, {tracking?.pickup.longitude.toFixed(4)}° E
                  </div>
                </div>
                <div className="border border-[#B86B49]/40 bg-[#F5F2EA] p-2.5">
                  <div className="text-[10px] uppercase tracking-wider text-[#B86B49]">Rider Position</div>
                  <div className="font-semibold text-[#22221F] truncate">
                    {tracking?.assignedRider?.location
                      ? tracking.assignedRider.fullName
                      : tracking?.operationalLabel || 'Awaiting GPS'}
                  </div>
                  <div className="font-mono text-[10px] text-[#45443F] mt-0.5">
                    {tracking?.assignedRider?.location
                      ? `${tracking.assignedRider.location.latitude.toFixed(4)}° N, ${tracking.assignedRider.location.longitude.toFixed(4)}° E`
                      : 'Searching nearby riders'}
                  </div>
                </div>
                <div className="border border-[#2C4A2B]/30 bg-[#F5F2EA] p-2.5">
                  <div className="text-[10px] uppercase tracking-wider text-[#2C4A2B]">Drop-off</div>
                  <div className="font-semibold text-[#22221F] truncate">{tracking?.dropoff.area}</div>
                  <div className="font-mono text-[10px] text-[#45443F] mt-0.5">
                    {tracking?.dropoff.latitude.toFixed(4)}° N, {tracking?.dropoff.longitude.toFixed(4)}° E
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative">
              <div ref={mapContainerRef} className="w-full h-[250px] sm:h-[280px] bg-[#E5E0D4]" />
              <button
                type="button"
                onClick={fitBoundsToPoints}
                title="Recenter map to route"
                className="absolute bottom-3 left-3 z-10 inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA]/95 px-2.5 py-1.5 text-[11px] font-medium text-[#22221F] shadow-xs hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
              >
                <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Recenter</span>
              </button>
              {tracking?.route && (
                <div className="absolute bottom-3 right-3 z-10 border border-[#22221F]/20 bg-[#F5F2EA]/95 px-2.5 py-1 font-mono text-[10px] text-[#22221F] tabular-nums">
                  {(tracking.route.distanceMeters / 1000).toFixed(1)} km road route
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Assigned Rider Public Identity Card */}
      {tracking?.assignedRider && (
        <div className="border-t border-[#22221F]/12 bg-[#F5F2EA] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 bg-[#22221F] text-[#EDE9DF] flex items-center justify-center shrink-0">
              <Bike className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-[#22221F] truncate">
                {tracking.assignedRider.fullName}
              </div>
              <div className="text-[11px] text-[#45443F] truncate">
                {tracking.assignedRider.vehicleModel} ·{' '}
                <span className="font-mono font-semibold text-[#22221F]">
                  {tracking.assignedRider.plateNumber}
                </span>
              </div>
            </div>
          </div>

          {tracking.assignedRider.phone && (
            <a
              href={`tel:${tracking.assignedRider.phone}`}
              className="inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-1.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF]"
            >
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Call Rider</span>
            </a>
          )}
        </div>
      )}
    </div>
  );
}
