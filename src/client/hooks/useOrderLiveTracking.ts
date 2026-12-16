import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../lib/api';
import {
  fetchOrderRealtimeToken,
  subscribeToPrivateRealtimeChannel,
  type RealtimeConnectionState,
} from '../lib/realtimeClient';
import type { LiveOrderTrackingData } from '../../shared/types';

export function useOrderLiveTracking(options: {
  orderId: string;
  enabled: boolean;
}) {
  const { orderId, enabled } = options;
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('DISCONNECTED');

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

  const refresh = useCallback(async () => {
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
      onEvent: (_eventName, _payload) => {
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

  return {
    tracking: query.data ?? null,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    connectionState,
    refresh,
  };
}
