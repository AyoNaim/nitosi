import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api';
import { formatNairaFromKobo } from '../lib/format';
import {
  installAudioUnlockListeners,
  playMerchantOrderChime,
} from '../lib/alertSound';
import {
  fetchMerchantRealtimeToken,
  subscribeToPrivateRealtimeChannel,
  type RealtimeConnectionState,
} from '../lib/realtimeClient';
import type { BusinessOrderAlertRecord } from '../../shared/types';

export function useMerchantOrderAlerts(options: {
  enabled: boolean;
  organisationId: string | null | undefined;
  onNavigateOrder: (orderId: string) => void;
}) {
  const { enabled, organisationId, onNavigateOrder } = options;
  const queryClient = useQueryClient();
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const initialBackfillDoneRef = useRef(false);
  const [connectionState, setConnectionState] = useState<RealtimeConnectionState>('DISCONNECTED');

  useEffect(() => {
    installAudioUnlockListeners();
  }, []);

  const announceAlert = useCallback(
    (alert: BusinessOrderAlertRecord, shouldPlaySound: boolean) => {
      if (seenEventIdsRef.current.has(alert.eventId)) {
        return;
      }
      seenEventIdsRef.current.add(alert.eventId);

      if (shouldPlaySound) {
        void playMerchantOrderChime();
      }

      toast.custom(
        (t) => (
          <div className="w-full max-w-[380px] border-2 border-[#B86B49] bg-[#22221F] text-[#EDE9DF] p-4 shadow-2xl space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#B86B49]">
                  New Paid Order · {alert.fulfilmentMethod}
                </div>
                <div className="text-sm font-semibold text-[#EDE9DF] mt-0.5">
                  {alert.orderNumber} · {formatNairaFromKobo(alert.totalKobo)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => toast.dismiss(t)}
                className="text-[11px] text-[#EDE9DF]/70 hover:text-[#EDE9DF] cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <p className="text-xs text-[#EDE9DF]/85 leading-snug">{alert.summaryText}</p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  toast.dismiss(t);
                  onNavigateOrder(alert.orderId);
                  void apiFetch(`/api/merchant/alerts/${encodeURIComponent(alert.id)}/ack`, {
                    method: 'POST',
                  }).then(() => {
                    void queryClient.invalidateQueries({ queryKey: ['merchant-alerts', organisationId] });
                  });
                }}
                className="flex-1 bg-[#B86B49] px-3 py-2 text-xs font-semibold text-[#EDE9DF] hover:bg-[#c87b59] cursor-pointer"
              >
                View Order
              </button>
            </div>
          </div>
        ),
        {
          id: alert.eventId,
          duration: 12_000,
        },
      );
    },
    [onNavigateOrder, organisationId, queryClient],
  );

  const alertsQuery = useQuery({
    queryKey: ['merchant-alerts', organisationId],
    enabled: Boolean(enabled && organisationId),
    queryFn: async () => {
      const res = await apiFetch<{ alerts: BusinessOrderAlertRecord[] }>(
        '/api/merchant/alerts?unacknowledged=true',
      );
      return res.alerts;
    },
    refetchInterval: () => {
      if (!enabled || !organisationId) return false;
      return connectionState === 'LIVE' ? 30_000 : 12_000;
    },
  });

  // Backfill reconciliation on connect / reconnect without double-firing already seen alerts
  useEffect(() => {
    const list = alertsQuery.data;
    if (!enabled || !list) return;

    if (!initialBackfillDoneRef.current) {
      initialBackfillDoneRef.current = true;
      for (const a of list) {
        seenEventIdsRef.current.add(a.eventId);
      }
      return;
    }

    let triggeredAny = false;
    for (const a of list) {
      if (!seenEventIdsRef.current.has(a.eventId)) {
        announceAlert(a, !triggeredAny);
        triggeredAny = true;
      }
    }
    if (triggeredAny) {
      void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
    }
  }, [alertsQuery.data, announceAlert, enabled, queryClient]);

  useEffect(() => {
    if (!enabled || !organisationId) {
      setConnectionState('DISCONNECTED');
      return;
    }

    const unsubscribe = subscribeToPrivateRealtimeChannel({
      fetchToken: fetchMerchantRealtimeToken,
      onEvent: (eventName, payload) => {
        if (eventName === 'business:new_order') {
          const maybeAlert = payload.alert as BusinessOrderAlertRecord | undefined;
          if (maybeAlert && maybeAlert.orderId) {
            announceAlert(maybeAlert, true);
          }
          void queryClient.invalidateQueries({ queryKey: ['merchant-alerts', organisationId] });
          void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
        } else if (eventName === 'order:updated' || eventName === 'order:status_changed') {
          void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
        }
      },
      onStateChange: setConnectionState,
      onReconnectNeeded: () => {
        void queryClient.invalidateQueries({ queryKey: ['merchant-alerts', organisationId] });
        void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
      },
    });

    return () => {
      unsubscribe();
    };
  }, [announceAlert, enabled, organisationId, queryClient]);

  const acknowledgeAlert = useCallback(
    async (alertId: string) => {
      await apiFetch(`/api/merchant/alerts/${encodeURIComponent(alertId)}/ack`, {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: ['merchant-alerts', organisationId] });
    },
    [organisationId, queryClient],
  );

  const refreshAlerts = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ['merchant-alerts', organisationId] });
  }, [organisationId, queryClient]);

  return {
    alerts: alertsQuery.data ?? [],
    unacknowledgedCount: (alertsQuery.data ?? []).length,
    connectionState,
    acknowledgeAlert,
    refreshAlerts,
  };
}
