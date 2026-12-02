import crypto from 'node:crypto';
import { getDb } from '../db/client';

const FORBIDDEN_HEALTH_KEYS = new Set([
  'requestedQuery',
  'medicineName',
  'diagnosis',
  'prescription',
  'pharmacistNote',
  'customerNote',
  'productName',
]);

export function trackAnalyticsEvent(
  eventName: string,
  actorRole: string | null,
  metadata: Record<string, string | number | boolean | null> = {},
): void {
  try {
    // Strip any potential sensitive health identifiers before storing analytics
    const sanitized: Record<string, string | number | boolean | null> = {};
    for (const [key, val] of Object.entries(metadata)) {
      if (!FORBIDDEN_HEALTH_KEYS.has(key)) {
        sanitized[key] = val;
      }
    }
    const db = getDb();
    db.prepare(
      'INSERT INTO analytics_events (id, event_name, actor_role, metadata_json, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(crypto.randomUUID(), eventName, actorRole, JSON.stringify(sanitized), new Date().toISOString());
  } catch {
    // Analytics failure must never interrupt core commerce workflows
  }
}

export function getAnalyticsSummary(): {
  totalSearches: number;
  enquiriesSubmitted: number;
  enquiriesConfirmed: number;
  ordersPlaced: number;
  ordersPaid: number;
} {
  const db = getDb();
  const searches = db
    .prepare("SELECT COUNT(*) as c FROM analytics_events WHERE event_name = 'universal_search'")
    .get() as { c: number };
  const enquiries = db.prepare('SELECT COUNT(*) as c FROM availability_enquiries').get() as { c: number };
  const confirmed = db
    .prepare("SELECT COUNT(*) as c FROM availability_enquiries WHERE status = 'CONFIRMED_AVAILABLE'")
    .get() as { c: number };
  const orders = db.prepare('SELECT COUNT(*) as c FROM orders').get() as { c: number };
  const paid = db.prepare("SELECT COUNT(*) as c FROM orders WHERE payment_status = 'PAID'").get() as { c: number };

  return {
    totalSearches: searches.c,
    enquiriesSubmitted: enquiries.c,
    enquiriesConfirmed: confirmed.c,
    ordersPlaced: orders.c,
    ordersPaid: paid.c,
  };
}
