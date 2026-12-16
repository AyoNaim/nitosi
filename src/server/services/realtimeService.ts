import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { AuthUser, RealtimeChannelTokenResponse } from '../../shared/types';
import { getRequiredSessionSecret, getSupabaseRealtimeConfig } from '../config/env';
import { getDb } from '../db/client';
import { ForbiddenError, UnauthorizedError } from '../middleware/errorHandler';
import { emitStructuredLog } from '../middleware/requestLogger';

export type RealtimeChannelTarget =
  | { kind: 'order'; orderId: string; topic: string }
  | { kind: 'org'; organisationId: string; topic: string }
  | { kind: 'rider'; riderId: string; topic: string }
  | { kind: 'user'; userId: string; topic: string };

const localWsSubscribers = new Map<string, Set<WebSocket>>();
let attachedWss: WebSocketServer | null = null;
const pendingBroadcasts = new Set<Promise<void>>();

export function parseRealtimeTopic(channel: string): RealtimeChannelTarget | null {
  const trimmed = channel.trim();
  if (trimmed.startsWith('order:') && trimmed.length > 6) {
    const orderId = trimmed.slice('order:'.length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(orderId)) {
      return { kind: 'order', orderId, topic: `order:${orderId}` };
    }
  }
  if (trimmed.startsWith('org:') && trimmed.length > 4) {
    const organisationId = trimmed.slice('org:'.length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(organisationId)) {
      return { kind: 'org', organisationId, topic: `org:${organisationId}` };
    }
  }
  if (trimmed.startsWith('rider:') && trimmed.length > 6) {
    const riderId = trimmed.slice('rider:'.length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(riderId)) {
      return { kind: 'rider', riderId, topic: `rider:${riderId}` };
    }
  }
  if (trimmed.startsWith('user:') && trimmed.length > 5) {
    const userId = trimmed.slice('user:'.length);
    if (/^[a-zA-Z0-9_-]{4,120}$/.test(userId)) {
      return { kind: 'user', userId, topic: `user:${userId}` };
    }
  }
  return null;
}

export async function canSubscribeToChannel(user: AuthUser, channel: string): Promise<boolean> {
  const parsed = parseRealtimeTopic(channel);
  if (!parsed) return false;

  const db = getDb();
  if (parsed.kind === 'order') {
    if (user.role === 'ADMIN') return true;
    const row = await db.queryOne<{ customer_id: string; organisation_id: string }>(
      `SELECT o.customer_id, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1`,
      [parsed.orderId],
    );
    if (!row) return false;
    if (user.role === 'CUSTOMER') {
      return row.customer_id === user.id;
    }
    if (user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF') {
      return Boolean(user.organisationId && row.organisation_id === user.organisationId);
    }
    return false;
  }

  if (parsed.kind === 'org') {
    if (user.role === 'ADMIN') return true;
    if (user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF') {
      return Boolean(user.organisationId && user.organisationId === parsed.organisationId);
    }
    return false;
  }

  if (parsed.kind === 'user') {
    return user.role === 'ADMIN' || user.id === parsed.userId;
  }

  return false;
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const claims = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url');
  return `${header}.${claims}.${sig}`;
}

function verifyRealtimeWsTicket(token: string, expectedChannel: string): { sub: string; channel: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, claimsB64, sigB64] = parts;
  if (!headerB64 || !claimsB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', getRequiredSessionSecret())
    .update(`${headerB64}.${claimsB64}`)
    .digest('base64url');

  const aBuf = Buffer.from(sigB64, 'utf8');
  const bBuf = Buffer.from(expectedSig, 'utf8');
  if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
    return null;
  }

  try {
    const claims = JSON.parse(Buffer.from(claimsB64, 'base64url').toString('utf8')) as {
      sub?: string;
      channel?: string;
      exp?: number;
      typ?: string;
    };
    if (
      claims.typ !== 'nitosi-ws-v1' ||
      typeof claims.sub !== 'string' ||
      claims.channel !== expectedChannel ||
      typeof claims.exp !== 'number' ||
      claims.exp * 1000 <= Date.now()
    ) {
      return null;
    }
    return { sub: claims.sub, channel: claims.channel };
  } catch {
    return null;
  }
}

export async function issueRealtimeChannelToken(
  user: AuthUser | null | undefined,
  channel: string,
): Promise<RealtimeChannelTokenResponse> {
  if (!user) {
    throw new UnauthorizedError('Sign in to connect to live updates.');
  }
  const parsed = parseRealtimeTopic(channel);
  if (!parsed) {
    throw new ForbiddenError('Invalid realtime channel target.');
  }

  const authorized = await canSubscribeToChannel(user, parsed.topic);
  if (!authorized) {
    throw new ForbiddenError('You are not authorized to subscribe to this realtime channel.');
  }

  const expiresInSeconds = 900; // 15 minutes
  const supa = getSupabaseRealtimeConfig();

  if (supa.clientTokenConfigured && supa.url && supa.anonKey && supa.jwtSecret) {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      aud: 'authenticated',
      role: 'authenticated',
      sub: user.id,
      nitosi_role: user.role,
      iat: nowSec,
      exp: nowSec + expiresInSeconds,
    };
    if (parsed.kind === 'order') {
      claims.order_id = parsed.orderId;
    } else if (parsed.kind === 'org') {
      claims.organisation_id = parsed.organisationId;
    } else if (parsed.kind === 'user') {
      claims.user_id = parsed.userId;
    }

    return {
      mode: 'supabase',
      channel: parsed.topic,
      supabaseUrl: supa.url,
      supabaseAnonKey: supa.anonKey,
      accessToken: signHs256Jwt(claims, supa.jwtSecret),
      expiresInSeconds,
    };
  }

  if (attachedWss) {
    const nowSec = Math.floor(Date.now() / 1000);
    const ticket = signHs256Jwt(
      {
        typ: 'nitosi-ws-v1',
        sub: user.id,
        channel: parsed.topic,
        iat: nowSec,
        exp: nowSec + expiresInSeconds,
      },
      getRequiredSessionSecret(),
    );
    return {
      mode: 'ws',
      channel: parsed.topic,
      wsPath: '/ws/realtime',
      accessToken: ticket,
      expiresInSeconds,
    };
  }

  return {
    mode: 'polling',
    channel: parsed.topic,
    expiresInSeconds,
  };
}

export function attachRealtimeWebSocketServer(server: HttpServer): WebSocketServer {
  if (attachedWss) return attachedWss;

  const wss = new WebSocketServer({ noServer: true });
  attachedWss = wss;

  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      if (reqUrl.pathname !== '/ws/realtime') {
        return;
      }

      const channel = reqUrl.searchParams.get('channel') || '';
      const token = reqUrl.searchParams.get('token') || '';
      const verified = verifyRealtimeWsTicket(token, channel);

      if (!verified) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, verified.channel);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, channel: string) => {
    let set = localWsSubscribers.get(channel);
    if (!set) {
      set = new Set<WebSocket>();
      localWsSubscribers.set(channel, set);
    }
    set.add(ws);

    ws.send(JSON.stringify({ event: 'system:connected', channel, payload: { ok: true } }));

    ws.on('close', () => {
      const current = localWsSubscribers.get(channel);
      if (current) {
        current.delete(ws);
        if (current.size === 0) {
          localWsSubscribers.delete(channel);
        }
      }
    });
  });

  return wss;
}

export function publishRealtimeEvent(
  channel: string,
  event: string,
  payload: Record<string, unknown>,
): void {
  const envelope = {
    channel,
    event,
    payload: {
      ...payload,
      publishedAt: new Date().toISOString(),
    },
  };

  // 1. Local WebSocket fan-out (development / persistent Node server)
  const localClients = localWsSubscribers.get(channel);
  if (localClients && localClients.size > 0) {
    const serialized = JSON.stringify(envelope);
    for (const client of localClients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(serialized);
        } catch {
          // Ignore dropped socket; close listener cleans up
        }
      }
    }
  }

  // 2. Supabase Realtime HTTP broadcast to private topic (shared with Vercel serverless & nitosi-rider)
  const supa = getSupabaseRealtimeConfig();
  const apiKey = supa.serviceRoleKey || supa.anonKey;
  if (!supa.url || !apiKey) {
    return;
  }

  const endpoint = `${supa.url.replace(/\/+$/, '')}/realtime/v1/api/broadcast`;
  const job = (async () => {
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          messages: [
            {
              topic: channel,
              event,
              payload: envelope.payload,
              private: true,
            },
          ],
        }),
      });
      if (!resp.ok) {
        emitStructuredLog('warn', 'realtime_broadcast_rejected', {
          channel,
          event,
          httpStatus: resp.status,
        });
      }
    } catch (err) {
      emitStructuredLog('warn', 'realtime_broadcast_failed', {
        channel,
        event,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  pendingBroadcasts.add(job);
  job.finally(() => {
    pendingBroadcasts.delete(job);
  });
}

export async function flushRealtimeBroadcasts(): Promise<void> {
  if (pendingBroadcasts.size === 0) return;
  await Promise.allSettled(Array.from(pendingBroadcasts));
}
