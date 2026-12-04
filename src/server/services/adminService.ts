import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import type {
  AuditLogRecord,
  AuthUser,
  PharmacyProductItem,
  ProductListingStatus,
  ProductRegulatoryClassification,
  SupportTicketRecord,
  VerificationStatus,
} from '../../shared/types';
import { NotFoundError } from '../middleware/errorHandler';
import { listBusinesses, mapPharmacyProductRow } from './searchService';
import { hydrateOrders } from './orderService';
import { getAnalyticsSummary } from './analyticsService';
import { expireOverdueEnquiries } from './jobScheduler';
import { rebuildSearchIndex } from '../db/seed';

export function recordAuditLog(params: {
  actor: AuthUser;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    params.actor.id,
    params.actor.email,
    params.actor.role,
    params.action,
    params.entityType,
    params.entityId,
    params.details,
    new Date().toISOString(),
  );
}

export function getAdminDashboardOverview() {
  expireOverdueEnquiries();
  const db = getDb();

  const users = db
    .prepare(
      `SELECT id, email, full_name, phone, role, default_area, is_suspended, created_at
       FROM users ORDER BY created_at DESC LIMIT 100`,
    )
    .all();

  const businesses = listBusinesses({ includeSuspended: true, includeUnverified: true, includeDemo: true });
  const bizMap = new Map(businesses.map((b) => [b.id, b]));

  const productRows = db
    .prepare('SELECT * FROM pharmacy_products ORDER BY listing_status = \'PENDING_ADMIN_APPROVAL\' DESC, created_at DESC')
    .all() as Record<string, unknown>[];

  const pharmacyProducts: PharmacyProductItem[] = productRows
    .filter((p) => bizMap.has(String(p.business_id)))
    .map((p) => {
      const b = bizMap.get(String(p.business_id))!;
      return mapPharmacyProductRow(p, b);
    });

  const enquiries = db
    .prepare(
      `SELECT e.id, e.reference_code, e.requested_query, e.status, e.fulfilment_preference,
              e.created_at, e.expires_at, b.name as business_name, u.full_name as customer_name
       FROM availability_enquiries e
       JOIN businesses b ON b.id = e.business_id
       JOIN users u ON u.id = e.customer_id
       ORDER BY e.created_at DESC LIMIT 60`,
    )
    .all();

  const orderRows = db
    .prepare(
      `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       ORDER BY o.created_at DESC LIMIT 60`,
    )
    .all() as Record<string, unknown>[];
  const orders = hydrateOrders(orderRows);

  const tickets = db
    .prepare(
      `SELECT t.*, u.full_name as user_name
       FROM support_tickets t
       JOIN users u ON u.id = t.user_id
       ORDER BY CASE WHEN t.status = 'OPEN' THEN 0 ELSE 1 END, t.created_at DESC`,
    )
    .all() as Record<string, unknown>[];

  const mappedTickets: SupportTicketRecord[] = tickets.map((t) => ({
    id: String(t.id),
    referenceCode: String(t.reference_code),
    userId: String(t.user_id),
    userName: String(t.user_name),
    subject: String(t.subject),
    category: t.category as SupportTicketRecord['category'],
    description: String(t.description),
    status: t.status as SupportTicketRecord['status'],
    resolutionNote: t.resolution_note ? String(t.resolution_note) : null,
    createdAt: String(t.created_at),
    updatedAt: String(t.updated_at),
  }));

  const auditRows = db
    .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100')
    .all() as Record<string, unknown>[];

  const auditLogs: AuditLogRecord[] = auditRows.map((a) => ({
    id: String(a.id),
    actorId: String(a.actor_id),
    actorEmail: String(a.actor_email),
    actorRole: String(a.actor_role),
    action: String(a.action),
    entityType: String(a.entity_type),
    entityId: String(a.entity_id),
    details: String(a.details),
    createdAt: String(a.created_at),
  }));

  const configurations = db.prepare('SELECT * FROM system_configurations ORDER BY key ASC').all();

  return {
    users,
    businesses,
    pharmacyProducts,
    enquiries,
    orders,
    tickets: mappedTickets,
    auditLogs,
    configurations,
    analytics: getAnalyticsSummary(),
  };
}

export function classifyPharmacyProduct(
  admin: AuthUser,
  productId: string,
  input: {
    regulatoryClassification: ProductRegulatoryClassification;
    listingStatus: ProductListingStatus;
    reason: string;
  },
): void {
  const nowIso = new Date().toISOString();
  withTransaction((db) => {
    const existing = db
      .prepare('SELECT id, name FROM pharmacy_products WHERE id = ? LIMIT 1')
      .get(productId) as { id: string; name: string } | undefined;
    if (!existing) throw new NotFoundError('Pharmacy product not found.');

    const requiresRx = input.regulatoryClassification === 'REQUIRES_PRESCRIPTION' ? 1 : 0;
    const requiresReview =
      input.regulatoryClassification === 'REQUIRES_PHARMACIST_REVIEW' ||
      input.regulatoryClassification === 'REQUIRES_PRESCRIPTION'
        ? 1
        : 0;
    const effectiveListingStatus: ProductListingStatus =
      input.regulatoryClassification === 'PROHIBITED_CONTROLLED' ? 'PAUSED' : input.listingStatus;

    db.prepare(
      `UPDATE pharmacy_products
       SET regulatory_classification = ?, listing_status = ?, requires_prescription = ?, requires_pharmacist_review = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.regulatoryClassification,
      effectiveListingStatus,
      requiresRx,
      requiresReview,
      nowIso,
      productId,
    );

    rebuildSearchIndex(db);
  });

  recordAuditLog({
    actor: admin,
    action: `PHARMACY_PRODUCT_${input.regulatoryClassification}`,
    entityType: 'PHARMACY_PRODUCT',
    entityId: productId,
    details: `${input.listingStatus} · ${input.reason}`,
  });
}

export function verifyOrSuspendBusiness(
  admin: AuthUser,
  businessId: string,
  input: {
    verificationStatus: VerificationStatus;
    hoursVerified: boolean;
    reviewNote: string;
  },
): void {
  const nowIso = new Date().toISOString();
  withTransaction((db) => {
    const biz = db
      .prepare('SELECT id, name, pcn_license_ref, superintendent_pharmacist FROM businesses WHERE id = ? LIMIT 1')
      .get(businessId) as
      | { id: string; name: string; pcn_license_ref: string | null; superintendent_pharmacist: string | null }
      | undefined;
    if (!biz) throw new NotFoundError('Business not found.');

    db.prepare(
      'UPDATE businesses SET verification_status = ?, hours_verified = ?, updated_at = ? WHERE id = ?',
    ).run(input.verificationStatus, input.hoursVerified ? 1 : 0, nowIso, businessId);

    db.prepare(
      `INSERT INTO business_verifications (
        id, business_id, submitted_license_ref, submitted_pharmacist_name,
        reviewer_id, decision_status, review_note, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      businessId,
      biz.pcn_license_ref || '',
      biz.superintendent_pharmacist || '',
      admin.id,
      input.verificationStatus,
      input.reviewNote,
      nowIso,
    );

    rebuildSearchIndex(db);
  });

  recordAuditLog({
    actor: admin,
    action: `BUSINESS_${input.verificationStatus}`,
    entityType: 'BUSINESS',
    entityId: businessId,
    details: input.reviewNote,
  });
}

export function toggleUserSuspension(admin: AuthUser, userId: string, suspended: boolean): void {
  const db = getDb();
  const res = db
    .prepare('UPDATE users SET is_suspended = ?, updated_at = ? WHERE id = ?')
    .run(suspended ? 1 : 0, new Date().toISOString(), userId);
  if (res.changes === 0) throw new NotFoundError('User not found.');
  recordAuditLog({
    actor: admin,
    action: suspended ? 'USER_SUSPENDED' : 'USER_RESTORED',
    entityType: 'USER',
    entityId: userId,
    details: suspended ? 'Account suspended by Nítòsí operations administrator' : 'Account restored',
  });
}

export function resolveSupportTicket(
  admin: AuthUser,
  ticketId: string,
  status: 'IN_PROGRESS' | 'RESOLVED',
  resolutionNote: string,
): void {
  const nowIso = new Date().toISOString();
  const db = getDb();
  const res = db
    .prepare('UPDATE support_tickets SET status = ?, resolution_note = ?, updated_at = ? WHERE id = ?')
    .run(status, resolutionNote, nowIso, ticketId);
  if (res.changes === 0) throw new NotFoundError('Support ticket not found.');

  recordAuditLog({
    actor: admin,
    action: `TICKET_${status}`,
    entityType: 'SUPPORT_TICKET',
    entityId: ticketId,
    details: resolutionNote,
  });
}

export function updateSystemConfiguration(admin: AuthUser, key: string, value: string): void {
  const nowIso = new Date().toISOString();
  const db = getDb();
  const res = db
    .prepare('UPDATE system_configurations SET value = ?, updated_at = ? WHERE key = ?')
    .run(value, nowIso, key);
  if (res.changes === 0) throw new NotFoundError('Configuration key not found.');

  recordAuditLog({
    actor: admin,
    action: 'SYSTEM_CONFIG_UPDATED',
    entityType: 'CONFIG',
    entityId: key,
    details: `Updated ${key} = ${value}`,
  });
}
