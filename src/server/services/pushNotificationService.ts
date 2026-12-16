import crypto from 'node:crypto';
import * as webpushNamespace from 'web-push';
import { getVapidConfig } from '../config/env';
import { getDb } from '../db/client';
import { emitStructuredLog } from '../middleware/requestLogger';

const webpush =
  (webpushNamespace as unknown as { default?: typeof webpushNamespace }).default ?? webpushNamespace;

let vapidInitialized = false;

function ensureVapidConfigured(): boolean {
  const cfg = getVapidConfig();
  if (!cfg.configured || !cfg.publicKey || !cfg.privateKey) {
    return false;
  }
  if (!vapidInitialized) {
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
    vapidInitialized = true;
  }
  return true;
}

export function getPublicVapidStatus(): { enabled: boolean; publicKey: string | null } {
  const cfg = getVapidConfig();
  return {
    enabled: cfg.configured,
    publicKey: cfg.publicKey,
  };
}

export async function savePushSubscription(params: {
  userId: string;
  organisationId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}): Promise<void> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  await db.execute(
    `INSERT INTO push_subscriptions (
      id, user_id, organisation_id, endpoint, p256dh, auth, user_agent, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
    ON CONFLICT (endpoint) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        organisation_id = EXCLUDED.organisation_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        updated_at = EXCLUDED.updated_at`,
    [
      crypto.randomUUID(),
      params.userId,
      params.organisationId,
      params.endpoint,
      params.p256dh,
      params.auth,
      (params.userAgent || '').slice(0, 240),
      nowIso,
    ],
  );
}

export async function removePushSubscription(userId: string, endpoint: string): Promise<void> {
  const db = getDb();
  await db.execute('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, endpoint]);
}

export async function sendWebPushToOrganisation(
  organisationId: string,
  payload: {
    title: string;
    body: string;
    orderId: string;
    orderNumber: string;
    url: string;
    tag: string;
  },
): Promise<{ sent: number; removed: number }> {
  if (!ensureVapidConfigured()) {
    return { sent: 0, removed: 0 };
  }

  const db = getDb();
  const subsRes = await db.query<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }>(
    'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE organisation_id = $1',
    [organisationId],
  );

  if (subsRes.rows.length === 0) {
    return { sent: 0, removed: 0 };
  }

  let sent = 0;
  let removed = 0;
  const serializedPayload = JSON.stringify(payload);

  for (const sub of subsRes.rows) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        serializedPayload,
        { TTL: 300 },
      );
      sent += 1;
      await db.execute('UPDATE push_subscriptions SET last_success_at = NOW(), updated_at = NOW() WHERE id = $1', [
        sub.id,
      ]);
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await db.execute('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]);
        removed += 1;
      } else {
        emitStructuredLog('warn', 'web_push_delivery_failed', {
          organisationId,
          subscriptionId: sub.id,
          statusCode: statusCode ?? null,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return { sent, removed };
}
