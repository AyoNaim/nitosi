import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../lib/api';
import {
  fetchOrderRealtimeToken,
  subscribeToPrivateRealtimeChannel,
  type RealtimeConnectionState,
} from '../lib/realtimeClient';
import type { LiveOrderTrackingData, LocationFreshness } from '../../shared/types';

export function computeClientLocationFreshness(
  recordedAtIso: string | null | undefined,
  hasLocation: boolean,
  nowMs = Date.now(),
): {
  freshness: LocationFreshness;
  staleSeconds: number | null;
  isStale: boolean;
} {
  if (!hasLocation || !recordedAtIso) {
    return { freshness: 'UNAVAILABLE', staleSeconds: null, isStale: false };
  }
  const parsedMs = Date.parse(recordedAtIso);
  if (Number.isNaN(parsedMs)) {
    return { freshness: 'UNAVAILABLE', staleSeconds: null, isStale: false };
  }
  const staleSeconds = Math.max(0, Math.floor((nowMs - parsedMs) / 1000));
  const freshness: LocationFreshness =
    staleSeconds <= 20 ? 'LIVE' : staleSeconds <= 90 ? 'DELAYED' : 'STALE';
  return {
    freshness,
    staleSeconds,
    isStale: freshness === 'STALE',
  };
}

interface RealtimeRiderLocationPayload {
  orderId?: string;
  riderId?: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number | null;
  headingDegrees?: number | null;
  speedMps?: number | null;
  recordedAt?: string | null;
}

export function useOrderLiveTracking(options: {
  orderId: string;
  enabled: boolean;
}) {
  const { orderId, enabled } = options;
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('DISCONNECTED');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const query = useQuery({
    queryKey: ['order-tracking', orderId],
    enabled: Boolean(enabled && orderId),
    queryFn: async () => {
      const res = await apiFetch<{ tracking: LiveOrderTrackingData }>(
        `/api/orders/${encodeURIComponent(orderId)}/tracking`,
      );
      return res.tracking;
    },
    refetchInterval: (q) => {
      const stage = q.state.data?.operationalStage;
      if (!enabled || stage === 'COMPLETED' || stage === 'CANCELLED') {
        return false;
      }
      // Poll every 10s when realtime channel is in polling/reconnecting fallback; every 25s safety sync when LIVE
      return connectionState === 'LIVE' ? 25_000 : 10_000;
    },
  });

  const stage = query.data?.operationalStage;
  const isTerminalStage = stage === 'COMPLETED' || stage === 'CANCELLED';

  useEffect(() => {
    if (!enabled || !orderId || isTerminalStage) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [enabled, isTerminalStage, orderId]);

  const refresh = useCallback(async () => {
    setNowMs(Date.now());
    await queryClient.invalidateQueries({ queryKey: ['order-tracking', orderId] });
    await queryClient.invalidateQueries({ queryKey: ['my-orders'] });
  }, [orderId, queryClient]);

  useEffect(() => {
    if (!enabled || !orderId || isTerminalStage) {
      setConnectionState('DISCONNECTED');
      return;
    }

    const unsubscribe = subscribeToPrivateRealtimeChannel({
      fetchToken: () => fetchOrderRealtimeToken(orderId),
      onEvent: (eventName, payload) => {
        if (eventName === 'delivery:rider_location' && payload && typeof payload === 'object') {
          const loc = payload as RealtimeRiderLocationPayload;
          if (
            typeof loc.latitude === 'number' &&
            typeof loc.longitude === 'number' &&
            Number.isFinite(loc.latitude) &&
            Number.isFinite(loc.longitude)
          ) {
            let needsFullFetch = false;
            const incomingRecordedAt = loc.recordedAt || new Date().toISOString();
            const incomingMs = Date.parse(incomingRecordedAt);

            queryClient.setQueryData<LiveOrderTrackingData>(['order-tracking', orderId], (prev) => {
              if (!prev || !prev.assignedRider) {
                needsFullFetch = true;
                return prev;
              }
              if (prev.operationalStage === 'COMPLETED' || prev.operationalStage === 'CANCELLED') {
                return prev;
              }
              const prevRecordedAt = prev.assignedRider.location?.recordedAt;
              if (prevRecordedAt && !Number.isNaN(incomingMs)) {
                const prevMs = Date.parse(prevRecordedAt);
                if (!Number.isNaN(prevMs) && incomingMs < prevMs) {
                  // Monotonic guard: ignore out-of-order older telemetry packet
                  return prev;
                }
              }

              setNowMs(Date.now());
              return {
                ...prev,
                lastUpdatedAt: incomingRecordedAt,
                locationFreshness: 'LIVE',
                riderLocationIsStale: false,
                riderLocationStaleSeconds: 0,
                assignedRider: {
                  ...prev.assignedRider,
                  location: {
                    latitude: loc.latitude!,
                    longitude: loc.longitude!,
                    accuracyMeters:
                      typeof loc.accuracyMeters === 'number' ? loc.accuracyMeters : prev.assignedRider.location?.accuracyMeters ?? null,
                    headingDegrees:
                      typeof loc.headingDegrees === 'number' ? loc.headingDegrees : prev.assignedRider.location?.headingDegrees ?? null,
                    speedMps:
                      typeof loc.speedMps === 'number' ? loc.speedMps : prev.assignedRider.location?.speedMps ?? null,
                    recordedAt: incomingRecordedAt,
                  },
                },
              };
            });

            if (needsFullFetch) {
              void queryClient.invalidateQueries({ queryKey: ['order-tracking', orderId] });
            }
            return;
          }
        }

        void queryClient.invalidateQueries({ queryKey: ['order-tracking', orderId] });
        void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      },
      onStateChange: (nextState) => {
        setConnectionState(nextState);
      },
      onReconnectNeeded: () => {
        void queryClient.invalidateQueries({ queryKey: ['order-tracking', orderId] });
      },
    });

    return () => {
      unsubscribe();
    };
  }, [enabled, isTerminalStage, orderId, queryClient]);

  const tracking = useMemo<LiveOrderTrackingData | null>(() => {
    const raw = query.data;
    if (!raw) return null;
    if (raw.operationalStage === 'COMPLETED' || raw.operationalStage === 'CANCELLED') {
      return {
        ...raw,
        locationFreshness: 'UNAVAILABLE',
        riderLocationIsStale: false,
        riderLocationStaleSeconds: null,
      };
    }
    const loc = raw.assignedRider?.location;
    if (!loc) {
      return {
        ...raw,
        locationFreshness: 'UNAVAILABLE',
        riderLocationIsStale: false,
        riderLocationStaleSeconds: null,
      };
    }
    const computed = computeClientLocationFreshness(loc.recordedAt, true, nowMs);
    return {
      ...raw,
      locationFreshness: computed.freshness,
      riderLocationIsStale: computed.isStale,
      riderLocationStaleSeconds: computed.staleSeconds,
    };
  }, [nowMs, query.data]);

  return {
    tracking,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    connectionState,
    refresh,
  };
}
