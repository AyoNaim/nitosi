import crypto from 'node:crypto';
import type { BusinessOrderAlertRecord, FulfilmentMethod } from '../../shared/types';
import { getDb, toInt, toIso, toIsoOrNull } from '../db/client';
import { NotFoundError } from '../middleware/errorHandler';
import { emitStructuredLog } from '../middleware/requestLogger';
import { sendWebPushToOrganisation } from './pushNotificationService';
import { publishRealtimeEvent } from './realtimeService';

export async function emitBusinessNewOrderAlert(
  orderId: string,
  options?: { requestId?: string; skipWebPush?: boolean },
): Promise<BusinessOrderAlertRecord | null> {
  try {
    const db = getDb();
    const orderRow = await db.queryOne<{
      id: string;
      order_number: string;
      business_id: string;
      organisation_id: string;
      total_kobo: number;
      fulfilment_method: FulfilmentMethod;
      delivery_area: string;
    }>(
      `SELECT o.id, o.order_number, o.business_id, b.organisation_id,
              o.total_kobo, o.fulfilment_method, o.delivery_area
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1
       LIMIT 1`,
      [orderId],
    );

    if (!orderRow) return null;

    const itemsRes = await db.query<{ item_name: string; quantity: number }>(
      'SELECT item_name, quantity FROM order_items WHERE order_id = $1 ORDER BY item_name ASC LIMIT 3',
      [orderId],
    );

    const itemSummary =
      itemsRes.rows.length > 0
        ? itemsRes.rows.map((i) => `${toInt(i.quantity, 1)}× ${i.item_name}`).join(', ')
        : 'New customer order';
    const summaryText = `${itemSummary} · ${orderRow.fulfilment_method === 'DELIVERY' ? orderRow.delivery_area : 'Collection'}`;

    const alertId = crypto.randomUUID();
    const eventId = `new-order:${orderRow.id}`;
    const nowIso = new Date().toISOString();

    // Idempotent insert: duplicate webhooks or retries never insert a second NEW_ORDER alert
    const inserted = await db.queryOne<{
      id: string;
      event_id: string;
      organisation_id: string;
      business_id: string;
      order_id: string;
      order_number: string;
      alert_type: 'NEW_ORDER' | 'STATUS_UPDATE';
      summary_text: string;
      total_kobo: number;
      fulfilment_method: FulfilmentMethod;
      acknowledged_at: string | null;
      created_at: string;
    }>(
      `INSERT INTO business_order_alerts (
        id, event_id, organisation_id, business_id, order_id, order_number,
        alert_type, summary_text, total_kobo, fulfilment_method, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'NEW_ORDER', $7, $8, $9, $10)
      ON CONFLICT (order_id, alert_type) DO NOTHING
      RETURNING *`,
      [
        alertId,
        eventId,
        orderRow.organisation_id,
        orderRow.business_id,
        orderRow.id,
        orderRow.order_number,
        summaryText.slice(0, 260),
        toInt(orderRow.total_kobo),
        orderRow.fulfilment_method,
        nowIso,
      ],
    );

    if (!inserted) {
      return null;
    }

    const record: BusinessOrderAlertRecord = {
      id: inserted.id,
      eventId: inserted.event_id,
      organisationId: inserted.organisation_id,
      businessId: inserted.business_id,
      orderId: inserted.order_id,
      orderNumber: inserted.order_number,
      alertType: inserted.alert_type,
      summaryText: inserted.summary_text,
      totalKobo: toInt(inserted.total_kobo),
      fulfilmentMethod: inserted.fulfilment_method,
      acknowledgedAt: toIsoOrNull(inserted.acknowledged_at),
      createdAt: toIso(inserted.created_at),
    };

    // Publish over private tenant channel without exposing unnecessary customer PII
    publishRealtimeEvent(`org:${record.organisationId}`, 'business:new_order', {
      alert: record,
    });

    if (!options?.skipWebPush) {
      const nairaFormatted = `₦${Math.round(record.totalKobo / 100).toLocaleString('en-NG')}`;
      await sendWebPushToOrganisation(record.organisationId, {
        title: `New order ${record.orderNumber}`,
        body: `${record.summaryText} · ${nairaFormatted}`,
        orderId: record.orderId,
        orderNumber: record.orderNumber,
        url: `/?view=merchant&orderId=${encodeURIComponent(record.orderId)}`,
        tag: `nitosi-order-${record.orderId}`,
      });
    }

    emitStructuredLog('info', 'business_order_alert_emitted', {
      requestId: options?.requestId,
      organisationId: record.organisationId,
      orderId: record.orderId,
      eventId: record.eventId,
    });

    return record;
  } catch (err) {
    emitStructuredLog('error', 'business_order_alert_failed', {
      requestId: options?.requestId,
      orderId,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function listBusinessOrderAlerts(
  organisationId: string,
  options?: { unacknowledgedOnly?: boolean; since?: string; limit?: number },
): Promise<BusinessOrderAlertRecord[]> {
  const db = getDb();
  const limit = Math.min(50, Math.max(1, options?.limit ?? 25));

  const conditions = ['organisation_id = $1'];
  const params: unknown[] = [organisationId];

  if (options?.unacknowledgedOnly) {
    conditions.push('acknowledged_at IS NULL');
  }
  if (options?.since) {
    params.push(options.since);
    conditions.push(`created_at > $${params.length}`);
  }
  params.push(limit);

  const res = await db.query<{
    id: string;
    event_id: string;
    organisation_id: string;
    business_id: string;
    order_id: string;
    order_number: string;
    alert_type: 'NEW_ORDER' | 'STATUS_UPDATE';
    summary_text: string;
    total_kobo: number;
    fulfilment_method: FulfilmentMethod;
    acknowledged_at: string | null;
    created_at: string;
  }>(
    `SELECT id, event_id, organisation_id, business_id, order_id, order_number,
            alert_type, summary_text, total_kobo, fulfilment_method, acknowledged_at, created_at
     FROM business_order_alerts
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT $${params.length}`,
    params,
  );

  return res.rows.map((r) => ({
    id: r.id,
    eventId: r.event_id,
    organisationId: r.organisation_id,
    businessId: r.business_id,
    orderId: r.order_id,
    orderNumber: r.order_number,
    alertType: r.alert_type,
    summaryText: r.summary_text,
    totalKobo: toInt(r.total_kobo),
    fulfilmentMethod: r.fulfilment_method,
    acknowledgedAt: toIsoOrNull(r.acknowledged_at),
    createdAt: toIso(r.created_at),
  }));
}

export async function acknowledgeBusinessOrderAlert(
  organisationId: string,
  alertId: string,
  userId: string,
): Promise<void> {
  const db = getDb();
  const res = await db.execute(
    `UPDATE business_order_alerts
     SET acknowledged_at = COALESCE(acknowledged_at, NOW()),
         acknowledged_by = COALESCE(acknowledged_by, $1)
     WHERE id = $2 AND organisation_id = $3`,
    [userId, alertId, organisationId],
  );
  if (res.rowCount === 0) {
    throw new NotFoundError('Order alert not found.');
  }
}
