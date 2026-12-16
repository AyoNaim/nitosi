import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import type { RealtimeChannelTokenResponse } from '../../shared/types';
import { apiFetch } from './api';

export type RealtimeConnectionState =
  | 'CONNECTING'
  | 'LIVE'
  | 'RECONNECTING'
  | 'POLLING'
  | 'DISCONNECTED';

export interface RealtimeSubscriptionHandlers {
  fetchToken: () => Promise<RealtimeChannelTokenResponse>;
  onEvent: (eventName: string, payload: Record<string, unknown>) => void;
  onStateChange?: (state: RealtimeConnectionState) => void;
  onReconnectNeeded?: () => void;
}

const supabaseClientCache = new Map<string, SupabaseClient>();

function getSharedSupabaseClient(url: string, anonKey: string): SupabaseClient {
  const key = `${url}::${anonKey}`;
  let client = supabaseClientCache.get(key);
  if (!client) {
    client = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
    supabaseClientCache.set(key, client);
  }
  return client;
}

export function subscribeToPrivateRealtimeChannel(handlers: RealtimeSubscriptionHandlers): () => void {
  let disposed = false;
  let reconnectTimer: number | null = null;
  let refreshTokenTimer: number | null = null;
  let activeWs: WebSocket | null = null;
  let activeSupaChannel: RealtimeChannel | null = null;
  let activeSupaClient: SupabaseClient | null = null;
  let retryAttempt = 0;

  const setState = (state: RealtimeConnectionState) => {
    if (!disposed) {
      handlers.onStateChange?.(state);
    }
  };

  const cleanupTransport = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (refreshTokenTimer !== null) {
      window.clearTimeout(refreshTokenTimer);
      refreshTokenTimer = null;
    }
    if (activeWs) {
      try {
        activeWs.onclose = null;
        activeWs.onerror = null;
        activeWs.onmessage = null;
        activeWs.close();
      } catch {
        // Ignore close errors
      }
      activeWs = null;
    }
    if (activeSupaChannel && activeSupaClient) {
      try {
        void activeSupaClient.removeChannel(activeSupaChannel);
      } catch {
        // Ignore removeChannel errors
      }
      activeSupaChannel = null;
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    if (reconnectTimer !== null) return;
    retryAttempt += 1;
    const delayMs = Math.min(25_000, 1500 * Math.pow(1.6, Math.min(retryAttempt - 1, 5)));
    setState('RECONNECTING');
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      if (!disposed) {
        handlers.onReconnectNeeded?.();
        void connect();
      }
    }, delayMs);
  };

  const connect = async () => {
    if (disposed) return;
    cleanupTransport();
    setState(retryAttempt > 0 ? 'RECONNECTING' : 'CONNECTING');

    let tokenInfo: RealtimeChannelTokenResponse;
    try {
      tokenInfo = await handlers.fetchToken();
    } catch {
      if (!disposed) {
        setState('POLLING');
        scheduleReconnect();
      }
      return;
    }

    if (disposed) return;

    // Schedule silent token refresh 60s before expiry
    const refreshDelayMs = Math.max(60_000, (tokenInfo.expiresInSeconds - 60) * 1000);
    refreshTokenTimer = window.setTimeout(() => {
      if (!disposed) {
        void connect();
      }
    }, refreshDelayMs);

    if (tokenInfo.mode === 'supabase' && tokenInfo.supabaseUrl && tokenInfo.supabaseAnonKey && tokenInfo.accessToken) {
      try {
        const supa = getSharedSupabaseClient(tokenInfo.supabaseUrl, tokenInfo.supabaseAnonKey);
        activeSupaClient = supa;
        await supa.realtime.setAuth(tokenInfo.accessToken);
        const channel = supa
          .channel(tokenInfo.channel, { config: { private: true } })
          .on('broadcast', { event: '*' }, (msg) => {
            if (disposed) return;
            const eventName = typeof msg.event === 'string' ? msg.event : 'broadcast';
            const payload =
              msg.payload && typeof msg.payload === 'object'
                ? (msg.payload as Record<string, unknown>)
                : {};
            handlers.onEvent(eventName, payload);
          });

        activeSupaChannel = channel;
        channel.subscribe((status) => {
          if (disposed) return;
          if (status === 'SUBSCRIBED') {
            retryAttempt = 0;
            setState('LIVE');
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            scheduleReconnect();
          }
        });
        return;
      } catch {
        setState('POLLING');
        scheduleReconnect();
        return;
      }
    }

    if (tokenInfo.mode === 'ws' && tokenInfo.wsPath && tokenInfo.accessToken && typeof WebSocket !== 'undefined') {
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${window.location.host}${tokenInfo.wsPath}?channel=${encodeURIComponent(
          tokenInfo.channel,
        )}&token=${encodeURIComponent(tokenInfo.accessToken)}`;
        const ws = new WebSocket(url);
        activeWs = ws;

        ws.onopen = () => {
          if (disposed) return;
          retryAttempt = 0;
          setState('LIVE');
        };

        ws.onmessage = (evt) => {
          if (disposed || typeof evt.data !== 'string') return;
          try {
            const parsed = JSON.parse(evt.data) as {
              event?: string;
              payload?: Record<string, unknown>;
            };
            if (parsed.event && parsed.event !== 'system:connected') {
              handlers.onEvent(parsed.event, parsed.payload ?? {});
            }
          } catch {
            // Ignore malformed message frames
          }
        };

        ws.onerror = () => {
          if (!disposed) {
            scheduleReconnect();
          }
        };

        ws.onclose = () => {
          if (!disposed) {
            scheduleReconnect();
          }
        };
        return;
      } catch {
        setState('POLLING');
        return;
      }
    }

    // Mode === 'polling' (e.g. serverless production without Supabase Realtime credentials)
    retryAttempt = 0;
    setState('POLLING');
  };

  const handleOnline = () => {
    if (!disposed) {
      handlers.onReconnectNeeded?.();
      void connect();
    }
  };

  const handleVisibilityChange = () => {
    if (!disposed && document.visibilityState === 'visible') {
      handlers.onReconnectNeeded?.();
    }
  };

  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  void connect();

  return () => {
    disposed = true;
    window.removeEventListener('online', handleOnline);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    cleanupTransport();
    setState('DISCONNECTED');
  };
}

export async function fetchOrderRealtimeToken(orderId: string): Promise<RealtimeChannelTokenResponse> {
  return apiFetch<RealtimeChannelTokenResponse>(`/api/orders/${encodeURIComponent(orderId)}/realtime-token`, {
    method: 'POST',
  });
}

export async function fetchMerchantRealtimeToken(): Promise<RealtimeChannelTokenResponse> {
  return apiFetch<RealtimeChannelTokenResponse>('/api/merchant/realtime-token', {
    method: 'POST',
  });
}

export async function fetchUserWalletRealtimeToken(): Promise<RealtimeChannelTokenResponse> {
  return apiFetch<RealtimeChannelTokenResponse>('/api/wallet/realtime-token', {
    method: 'POST',
  });
}

