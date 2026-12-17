import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AttributionControl,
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
  Maximize2,
  Phone,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { LiveOrderTrackingData, LocationFreshness, OrderRecord } from '../../../shared/types';
import { useOrderLiveTracking } from '../../hooks/useOrderLiveTracking';
import { formatWatTime } from '../../lib/format';
import { buildClientMapStyle, getClientMapConfig, isFatalMapError } from '../../lib/mapStyle';

const baseUrl = import.meta.env.BASE_URL || '/';
setWorkerUrl(`${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}maplibre-gl-worker.mjs`);

interface LiveOrderTrackingPanelProps {
  order: OrderRecord;
  variant?: 'inline' | 'fullscreen';
  onOpenFullMap?: () => void;
}

function formatStaleDuration(seconds: number | null): string {
  if (!seconds || seconds < 60) return 'a moment ago';
  const mins = Math.round(seconds / 60);
  return `${mins} min${mins === 1 ? '' : 's'} ago`;
}

function getFreshnessMeta(freshness: LocationFreshness): {
  label: string;
  badgeClass: string;
} {
  switch (freshness) {
    case 'LIVE':
      return {
        label: 'Live GPS',
        badgeClass: 'border-[#2C4A2B]/35 bg-[#2C4A2B]/12 text-[#2C4A2B]',
      };
    case 'DELAYED':
      return {
        label: 'GPS Delayed',
        badgeClass: 'border-[#B86B49]/45 bg-[#B86B49]/12 text-[#8C4D30]',
      };
    case 'STALE':
      return {
        label: 'Signal Stale',
        badgeClass: 'border-[#7A2E2E]/40 bg-[#7A2E2E]/10 text-[#7A2E2E]',
      };
    default:
      return {
        label: 'Awaiting GPS',
        badgeClass: 'border-[#22221F]/20 bg-[#EDE9DF] text-[#45443F]',
      };
  }
}

function buildMarkerElement(
  label: string,
  variant: 'pickup' | 'dropoff' | 'rider',
  headingDegrees?: number | null,
): HTMLDivElement {
  const el = document.createElement('div');
  if (variant === 'rider') {
    el.className = 'flex flex-col items-center gap-0.5 pointer-events-auto';

    const arrowWrap = document.createElement('div');
    arrowWrap.setAttribute('data-rider-heading', 'true');
    arrowWrap.className =
      'h-8 w-8 rounded-full bg-[#B86B49] border-2 border-[#22221F] shadow-md flex items-center justify-center transition-transform duration-300';
    const rotation = typeof headingDegrees === 'number' && Number.isFinite(headingDegrees) ? headingDegrees : 0;
    arrowWrap.style.transform = `rotate(${Math.round(rotation)}deg)`;
    arrowWrap.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#EDE9DF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg>';

    const tag = document.createElement('span');
    tag.className =
      'px-2 py-0.5 bg-[#22221F] text-[#EDE9DF] border border-[#EDE9DF]/70 shadow-sm text-[10px] font-semibold whitespace-nowrap';
    tag.textContent = label;

    el.appendChild(arrowWrap);
    el.appendChild(tag);
    return el;
  }

  el.className =
    variant === 'pickup'
      ? 'px-2 py-1 bg-[#22221F] text-[#EDE9DF] border border-[#EDE9DF]/80 shadow-sm text-[10px] font-medium whitespace-nowrap'
      : 'px-2 py-1 bg-[#2C4A2B] text-[#EDE9DF] border border-[#EDE9DF]/80 shadow-sm text-[10px] font-medium whitespace-nowrap';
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

export function LiveOrderTrackingPanel({
  order,
  variant = 'inline',
  onOpenFullMap,
}: LiveOrderTrackingPanelProps) {
  const isDelivery = order.fulfilmentMethod === 'DELIVERY';
  const [expanded, setExpanded] = useState(
    () => variant === 'fullscreen' || (order.status !== 'DELIVERED' && order.status !== 'CANCELLED'),
  );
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
  const userInteractedRef = useRef(false);
  const [mapFailed, setMapFailed] = useState(false);

  const mapConfig = getClientMapConfig();

  const fitBoundsToPoints = useCallback((resetInteraction = true) => {
    const map = mapRef.current;
    if (!map || !tracking) return;
    if (resetInteraction) {
      userInteractedRef.current = false;
    }
    const bounds = new LngLatBounds();
    bounds.extend([tracking.pickup.longitude, tracking.pickup.latitude]);
    bounds.extend([tracking.dropoff.longitude, tracking.dropoff.latitude]);
    if (tracking.assignedRider?.location) {
      bounds.extend([
        tracking.assignedRider.location.longitude,
        tracking.assignedRider.location.latitude,
      ]);
    }
    try {
      map.fitBounds(bounds, {
        padding: variant === 'fullscreen' ? 64 : 48,
        maxZoom: 15.8,
        duration: 500,
      });
    } catch {
      // Ignore fitBounds if bounds degenerate
    }
  }, [tracking, variant]);

  const isClosedStage =
    tracking?.operationalStage === 'COMPLETED' || tracking?.operationalStage === 'CANCELLED';

  // Initialize MapLibre instance once when expanded, tracking loaded, and order is still active
  useEffect(() => {
    if (!expanded || !isDelivery || mapFailed || !tracking || isClosedStage || !mapContainerRef.current) {
      return;
    }
    if (mapRef.current) return;

    let map: MapLibreMap | null = null;
    try {
      map = new MapLibreMap({
        container: mapContainerRef.current,
        style: buildClientMapStyle(),
        attributionControl: false,
        center: [tracking.pickup.longitude, tracking.pickup.latitude],
        zoom: 13.8,
      });

      map.addControl(new NavigationControl({ showCompass: true }), 'top-right');
      map.addControl(
        new AttributionControl({ compact: true, customAttribution: mapConfig.attribution }),
        'bottom-right',
      );

      const markUserInteracted = () => {
        userInteractedRef.current = true;
      };
      map.on('dragstart', markUserInteracted);
      map.on('zoomstart', markUserInteracted);

      map.on('error', (evt) => {
        if (isFatalMapError(evt)) {
          setMapFailed(true);
        }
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
        fitBoundsToPoints(false);
      });

      pickupMarkerRef.current = new Marker({
        element: buildMarkerElement(
          tracking.pickup.businessName.split(' ').slice(0, 2).join(' '),
          'pickup',
        ),
      })
        .setLngLat([tracking.pickup.longitude, tracking.pickup.latitude])
        .addTo(map);

      dropoffMarkerRef.current = new Marker({
        element: buildMarkerElement(
          tracking.dropoff.precision === 'EXACT'
            ? `Exact Drop-off · ${tracking.dropoff.area}`
            : `Drop-off Area · ${tracking.dropoff.area}`,
          'dropoff',
        ),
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
  }, [expanded, isDelivery, isClosedStage, mapFailed, Boolean(tracking)]);

  // Update markers, GeoJSON route polyline, directional bearing rotation, and smooth interpolation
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
    if (
      !riderLoc ||
      tracking.operationalStage === 'COMPLETED' ||
      tracking.operationalStage === 'CANCELLED'
    ) {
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
        riderLoc.headingDegrees,
      );
      riderMarkerRef.current = new Marker({ element: markerEl }).setLngLat(target).addTo(map);
      lastRiderLngLatRef.current = target;
      if (!userInteractedRef.current) {
        fitBoundsToPoints(false);
      }
      return;
    }

    // Rotate directional arrow to reflect current heading without tearing down DOM node
    const markerRoot = riderMarkerRef.current.getElement();
    const headingNode = markerRoot.querySelector<HTMLElement>('[data-rider-heading="true"]');
    if (headingNode && typeof riderLoc.headingDegrees === 'number' && Number.isFinite(riderLoc.headingDegrees)) {
      headingNode.style.transform = `rotate(${Math.round(riderLoc.headingDegrees)}deg)`;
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
        if (!userInteractedRef.current) {
          fitBoundsToPoints(false);
        }
      }
    };

    animFrameRef.current = requestAnimationFrame(animate);
  }, [fitBoundsToPoints, tracking]);

  if (!isDelivery) return null;

  if (!expanded) {
    return (
      <div className="border border-[#22221F]/12 bg-[#EDE9DF] px-4 py-2.5 flex items-center justify-between text-xs">
        <span className="text-[#45443F]">Delivery route &amp; timeline archived</span>
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="min-h-[44px] font-medium text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
        >
          View delivery details
        </button>
      </div>
    );
  }

  const activeStepIndex = tracking
    ? STAGE_STEPS.findIndex((step) => step.id.includes(tracking.operationalStage))
    : -1;
  const freshnessMeta = getFreshnessMeta(tracking?.locationFreshness ?? 'UNAVAILABLE');
  const mapHeightClass =
    variant === 'fullscreen' ? 'h-[360px] sm:h-[440px] lg:h-[500px]' : 'h-[260px] sm:h-[300px]';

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

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {tracking?.estimatedMinutes !== null &&
            tracking?.estimatedMinutes !== undefined &&
            !isClosedStage && (
              <span className="inline-flex items-center gap-1 border border-[#22221F]/20 bg-[#EDE9DF] px-2 py-1 font-mono text-[11px] font-semibold text-[#22221F] tabular-nums">
                <Clock className="h-3 w-3 text-[#B86B49]" aria-hidden="true" />
                <span>~{tracking.estimatedMinutes} min</span>
              </span>
            )}

          {tracking && !isClosedStage && tracking.assignedRider && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold border ${freshnessMeta.badgeClass}`}
            >
              <span>{freshnessMeta.label}</span>
            </span>
          )}

          {!isClosedStage && (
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
                  ? 'Live sync'
                  : connectionState === 'RECONNECTING'
                    ? 'Reconnecting...'
                    : 'Auto sync'}
              </span>
            </span>
          )}

          {variant !== 'fullscreen' && onOpenFullMap && (
            <button
              type="button"
              onClick={onOpenFullMap}
              className="min-h-[44px] inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-1.5 text-[11px] font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Full Live Map</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void refresh()}
            disabled={isFetching}
            aria-label="Refresh live tracking"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center border border-[#22221F]/20 text-[#45443F] hover:text-[#22221F] cursor-pointer"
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

      {/* Drop-off Precision & Stale GPS Signal Banners */}
      {tracking && !isClosedStage && (
        <div className="border-b border-[#22221F]/10 bg-[#F5F2EA]/75 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#45443F]">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`px-1.5 py-0.5 text-[10px] font-semibold border ${
                tracking.dropoff.precision === 'EXACT'
                  ? 'border-[#2C4A2B]/35 bg-[#2C4A2B]/10 text-[#2C4A2B]'
                  : 'border-[#22221F]/20 bg-[#EDE9DF] text-[#45443F]'
              }`}
            >
              {tracking.dropoff.precision === 'EXACT' ? 'Exact Pin' : 'Area Estimate'}
            </span>
            <span className="truncate">
              Drop-off: {tracking.dropoff.address} ({tracking.dropoff.area})
            </span>
          </div>
          {tracking.assignedRider?.location?.recordedAt && (
            <span className="font-mono text-[10px] tabular-nums shrink-0">
              GPS fix {formatWatTime(tracking.assignedRider.location.recordedAt)}
            </span>
          )}
        </div>
      )}

      {tracking?.riderLocationIsStale && (
        <div className="border-b border-[#B86B49]/35 bg-[#B86B49]/10 px-4 py-2 flex items-center gap-2 text-[11px] text-[#8C4D30]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Rider GPS signal delayed (last update {formatStaleDuration(tracking.riderLocationStaleSeconds)}).
            Showing last verified position.
          </span>
        </div>
      )}

      {/* Map Viewport or Closed/Fallback Experience */}
      {tracking?.operationalStage === 'COMPLETED' ? (
        <div className="p-4 flex flex-wrap items-center justify-between gap-3 bg-[#F5F2EA] text-xs">
          <div className="flex items-center gap-2 text-[#2C4A2B]">
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Delivery completed cleanly. Live rider GPS sharing ended at{' '}
              {formatWatTime(tracking.lastUpdatedAt)}.
            </span>
          </div>
        </div>
      ) : tracking?.operationalStage === 'CANCELLED' ? (
        <div className="p-4 flex flex-wrap items-center justify-between gap-3 bg-[#F5F2EA] text-xs text-[#7A2E2E]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>This delivery was cancelled. Live GPS tracking is closed.</span>
          </div>
        </div>
      ) : (
        <div className="relative">
          {mapFailed ? (
            <div className={`${mapHeightClass} bg-[#E5E0D4] p-4 flex flex-col justify-between text-xs`}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[#45443F]">
                <span>Osogbo Live Dispatch Corridor ({mapConfig.attribution})</span>
                <div className="flex items-center gap-2">
                  {tracking?.route && (
                    <span className="font-mono tabular-nums">
                      {(tracking.route.distanceMeters / 1000).toFixed(1)} km · {tracking.route.provider}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setMapFailed(false)}
                    className="min-h-[44px] inline-flex items-center gap-1 border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-1.5 text-[11px] font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry Interactive Map</span>
                  </button>
                </div>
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
                      : 'Awaiting live rider telemetry'}
                  </div>
                </div>
                <div className="border border-[#2C4A2B]/30 bg-[#F5F2EA] p-2.5">
                  <div className="text-[10px] uppercase tracking-wider text-[#2C4A2B]">
                    Drop-off ({tracking?.dropoff.precision === 'EXACT' ? 'Exact Pin' : 'Area Estimate'})
                  </div>
                  <div className="font-semibold text-[#22221F] truncate">{tracking?.dropoff.area}</div>
                  <div className="font-mono text-[10px] text-[#45443F] mt-0.5">
                    {tracking?.dropoff.latitude.toFixed(4)}° N, {tracking?.dropoff.longitude.toFixed(4)}° E
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative">
              <div ref={mapContainerRef} className={`w-full ${mapHeightClass} bg-[#E5E0D4]`} />
              <button
                type="button"
                onClick={() => fitBoundsToPoints(true)}
                title="Recenter map to route"
                className="min-h-[44px] absolute bottom-3 left-3 z-10 inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA]/95 px-3 py-2 text-[11px] font-medium text-[#22221F] shadow-xs hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
              >
                <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Recenter</span>
              </button>
              {tracking?.route && (
                <div className="absolute top-3 left-3 z-10 border border-[#22221F]/20 bg-[#F5F2EA]/95 px-2.5 py-1 font-mono text-[10px] text-[#22221F] tabular-nums">
                  {(tracking.route.distanceMeters / 1000).toFixed(1)} km route · {tracking.route.provider}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Pre-dispatch honest notice or Assigned Rider Public Identity Card */}
      {tracking?.assignedRider ? (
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
              className="min-h-[44px] inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#EDE9DF] px-3.5 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF]"
            >
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Call Rider</span>
            </a>
          )}
        </div>
      ) : tracking && !isClosedStage ? (
        <div className="border-t border-[#22221F]/12 bg-[#F5F2EA] px-4 py-3 text-[11px] text-[#45443F]">
          Pickup and drop-off points are shown on the map. Your rider&apos;s live GPS marker will appear
          automatically once a courier accepts the dispatch offer.
        </div>
      ) : null}
    </div>
  );
}
