import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, withTransaction } from '../db/client';
import type { AuthUser, DeliveryStatus } from '../../shared/types';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { createNotificationSafe } from './jobScheduler';

export function assignPartnerDeliveryForOrder(db: DatabaseSync, orderId: string, deliveryArea: string): void {
  const existing = db.prepare('SELECT id FROM delivery_requests WHERE order_id = ? LIMIT 1').get(orderId);
  if (existing) return;

  const partners = db.prepare('SELECT id, zone FROM delivery_partners WHERE is_active = 1').all() as {
    id: string;
    zone: string;
  }[];
  if (partners.length === 0) return;

  const matched = partners.find((p) => p.zone.toLowerCase().includes(deliveryArea.toLowerCase())) || partners[0];
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO delivery_requests (id, order_id, partner_id, status, estimated_minutes, is_approaching_destination, created_at, updated_at)
     VALUES (?, ?, ?, 'ASSIGNED', 25, 0, ?, ?)`,
  ).run(crypto.randomUUID(), orderId, matched.id, nowIso, nowIso);
}

export function updateDeliveryProgress(
  actor: AuthUser,
  orderId: string,
  input: {
    status: DeliveryStatus;
    isApproachingDestination?: boolean;
    proofNote?: string;
    issueReport?: string;
  },
): void {
  const nowIso = new Date().toISOString();
  withTransaction((db) => {
    const reqRow = db
      .prepare(
        `SELECT d.id, o.customer_id, o.order_number, o.status as order_status, b.organisation_id
         FROM delivery_requests d
         JOIN orders o ON o.id = d.order_id
         JOIN businesses b ON b.id = o.business_id
         WHERE d.order_id = ? LIMIT 1`,
      )
      .get(orderId) as
      | { id: string; customer_id: string; order_number: string; order_status: string; organisation_id: string }
      | undefined;

    if (!reqRow) throw new NotFoundError('Delivery request not found for this order.');
    if (actor.role !== 'ADMIN' && reqRow.organisation_id !== actor.organisationId) {
      throw new ForbiddenError('Not authorised to update this delivery.');
    }

    if (input.isApproachingDestination && input.status !== 'IN_TRANSIT') {
      throw new ConflictError('Approaching destination can only be marked while delivery is in transit.');
    }

    const approachingFlag = input.status === 'IN_TRANSIT' && input.isApproachingDestination ? 1 : 0;

    db.prepare(
      `UPDATE delivery_requests
       SET status = ?, is_approaching_destination = ?, estimated_minutes = CASE WHEN ? = 1 THEN 4 ELSE estimated_minutes END,
           proof_note = COALESCE(?, proof_note), issue_report = COALESCE(?, issue_report), updated_at = ?
       WHERE id = ?`,
    ).run(
      input.status,
      approachingFlag,
      approachingFlag,
      input.proofNote ?? null,
      input.issueReport ?? null,
      nowIso,
      reqRow.id,
    );

    if (input.status === 'IN_TRANSIT' && reqRow.order_status !== 'OUT_FOR_DELIVERY') {
      db.prepare("UPDATE orders SET status = 'OUT_FOR_DELIVERY', updated_at = ? WHERE id = ?").run(nowIso, orderId);
    }

    if (input.status === 'DELIVERED') {
      db.prepare("UPDATE orders SET status = 'DELIVERED', updated_at = ? WHERE id = ?").run(nowIso, orderId);
    }

    createNotificationSafe({
      userId: reqRow.customer_id,
      title: `Delivery update for ${reqRow.order_number}`,
      message: input.issueReport
        ? `Delivery issue noted: ${input.issueReport}`
        : approachingFlag === 1
          ? `Your order ${reqRow.order_number} wà nítòsí! Rider is nearly at your drop-off point.`
          : input.status === 'IN_TRANSIT'
            ? 'Your order is on its way!'
            : `Partner delivery status: ${input.status.replace(/_/g, ' ').toLowerCase()}.`,
      category: 'ORDER',
    });
  });
}

export function listDeliveryPartners() {
  return getDb().prepare('SELECT * FROM delivery_partners ORDER BY name ASC').all();
}
