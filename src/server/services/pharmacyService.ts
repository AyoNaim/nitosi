import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import type {
  AuthUser,
  AvailabilityConfidence,
  AvailabilityEnquiryRecord,
  EnquiryResponseRecord,
  EnquiryStatus,
  FulfilmentMethod,
} from '../../shared/types';
import { canTransitionEnquiry } from '../../shared/stateMachines';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { createNotificationSafe, expireOverdueEnquiries } from './jobScheduler';
import { trackAnalyticsEvent } from './analyticsService';

function getConfiguredExpiryMinutes(): number {
  const db = getDb();
  const row = db
    .prepare("SELECT value FROM system_configurations WHERE key = 'enquiry_expiry_minutes' LIMIT 1")
    .get() as { value: string } | undefined;
  const parsed = row ? Number(row.value) : 120;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120;
}

function hydrateEnquiries(rows: Record<string, unknown>[]): AvailabilityEnquiryRecord[] {
  const db = getDb();
  const respStmt = db.prepare('SELECT * FROM enquiry_responses WHERE enquiry_id = ? LIMIT 1');

  return rows.map((r) => {
    const respRow = respStmt.get(String(r.id)) as Record<string, unknown> | undefined;
    const response: EnquiryResponseRecord | null = respRow
      ? {
          id: String(respRow.id),
          enquiryId: String(respRow.enquiry_id),
          responderName: String(respRow.responder_name),
          statusSet: respRow.status_set as EnquiryStatus,
          availabilityConfidence: respRow.availability_confidence as AvailabilityConfidence,
          quotedPriceKobo: respRow.quoted_price_kobo !== null ? Number(respRow.quoted_price_kobo) : null,
          collectionReadyText: respRow.collection_ready_text ? String(respRow.collection_ready_text) : null,
          eligibleForLocalDelivery: Number(respRow.eligible_for_local_delivery) === 1,
          pharmacistNote: String(respRow.pharmacist_note),
          createdAt: String(respRow.created_at),
        }
      : null;

    return {
      id: String(r.id),
      referenceCode: String(r.reference_code),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      customerPhone: String(r.customer_phone),
      businessId: String(r.business_id),
      businessName: String(r.business_name),
      businessSlug: String(r.business_slug),
      businessPhone: String(r.business_phone),
      businessArea: String(r.business_area),
      pharmacyProductId: r.pharmacy_product_id ? String(r.pharmacy_product_id) : null,
      requestedQuery: String(r.requested_query),
      quantityRequested: Number(r.quantity_requested),
      customerNote: String(r.customer_note || ''),
      fulfilmentPreference: r.fulfilment_preference as FulfilmentMethod,
      status: r.status as EnquiryStatus,
      expiresAt: String(r.expires_at),
      respondedAt: r.responded_at ? String(r.responded_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      response,
    };
  });
}

export function createAvailabilityEnquiry(
  customer: AuthUser,
  input: {
    businessId: string;
    pharmacyProductId?: string | null;
    requestedQuery: string;
    quantityRequested: number;
    customerNote: string;
    fulfilmentPreference: FulfilmentMethod;
  },
): AvailabilityEnquiryRecord {
  const expiryMins = getConfiguredExpiryMinutes();
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + expiryMins * 60 * 1000).toISOString();
  const id = crypto.randomUUID();
  const referenceCode = `ENQ-OSG-${crypto.randomInt(1000, 9999)}`;

  const created = withTransaction((db) => {
    const biz = db
      .prepare("SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = ? AND type = 'PHARMACY' LIMIT 1")
      .get(input.businessId) as
      | { id: string; name: string; organisation_id: string; type: string; verification_status: string }
      | undefined;

    if (!biz) {
      throw new NotFoundError('Participating pharmacy not found.');
    }
    if (biz.verification_status === 'SUSPENDED') {
      throw new ConflictError('This pharmacy listing is currently suspended.');
    }

    if (input.pharmacyProductId) {
      const prod = db
        .prepare('SELECT id FROM pharmacy_products WHERE id = ? AND business_id = ? LIMIT 1')
        .get(input.pharmacyProductId, biz.id);
      if (!prod) {
        throw new NotFoundError('Referenced pharmacy product does not belong to this pharmacy.');
      }
    }

    db.prepare(
      `INSERT INTO availability_enquiries (
        id, reference_code, customer_id, business_id, pharmacy_product_id,
        requested_query, quantity_requested, customer_note, fulfilment_preference,
        status, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
    ).run(
      id,
      referenceCode,
      customer.id,
      biz.id,
      input.pharmacyProductId ?? null,
      input.requestedQuery,
      input.quantityRequested,
      input.customerNote,
      input.fulfilmentPreference,
      expiresAtIso,
      nowIso,
      nowIso,
    );

    const row = db
      .prepare(
        `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`,
      )
      .get(id) as Record<string, unknown>;

    const staff = db
      .prepare('SELECT user_id FROM organisation_memberships WHERE organisation_id = ?')
      .all(biz.organisation_id) as { user_id: string }[];

    for (const member of staff) {
      createNotificationSafe({
        userId: member.user_id,
        title: `New enquiry ${referenceCode}`,
        message: `A customer submitted an availability enquiry (${input.fulfilmentPreference.toLowerCase()}).`,
        category: 'ENQUIRY',
      });
    }

    return hydrateEnquiries([row])[0];
  });

  trackAnalyticsEvent('enquiry_submitted', customer.role, {
    fulfilmentPreference: input.fulfilmentPreference,
    businessId: input.businessId,
  });

  return created;
}

export function listCustomerEnquiries(customerId: string): AvailabilityEnquiryRecord[] {
  expireOverdueEnquiries();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE e.customer_id = ?
       ORDER BY e.created_at DESC`,
    )
    .all(customerId) as Record<string, unknown>[];
  return hydrateEnquiries(rows);
}

export function listMerchantEnquiries(organisationId: string): AvailabilityEnquiryRecord[] {
  expireOverdueEnquiries();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM availability_enquiries e
       JOIN users u ON u.id = e.customer_id
       JOIN businesses b ON b.id = e.business_id
       WHERE b.organisation_id = ?
       ORDER BY CASE WHEN e.status = 'PENDING' THEN 0 ELSE 1 END, e.created_at DESC`,
    )
    .all(organisationId) as Record<string, unknown>[];
  return hydrateEnquiries(rows);
}

export function respondToEnquiry(
  merchantUser: AuthUser,
  organisationId: string,
  enquiryId: string,
  input: {
    status: 'CONFIRMED_AVAILABLE' | 'UNAVAILABLE' | 'RESPONDED';
    quotedPriceNaira?: number | null;
    collectionReadyText: string;
    eligibleForLocalDelivery: boolean;
    pharmacistNote: string;
  },
): AvailabilityEnquiryRecord {
  expireOverdueEnquiries();
  const nowIso = new Date().toISOString();

  const updated = withTransaction((db) => {
    const row = db
      .prepare(
        `SELECT e.*, b.organisation_id, b.name as business_name
         FROM availability_enquiries e
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ? LIMIT 1`,
      )
      .get(enquiryId) as { id: string; status: EnquiryStatus; customer_id: string; reference_code: string; organisation_id: string; business_name: string; pharmacy_product_id: string | null } | undefined;

    if (!row) {
      throw new NotFoundError('Availability enquiry not found.');
    }
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError('Cannot respond to another pharmacy organisation’s enquiry.');
    }
    if (!canTransitionEnquiry(row.status, input.status)) {
      throw new ConflictError(`Cannot transition enquiry from ${row.status} to ${input.status}.`);
    }

    const confidence: AvailabilityConfidence =
      input.status === 'CONFIRMED_AVAILABLE'
        ? 'PROVIDER_CONFIRMED'
        : input.status === 'UNAVAILABLE'
          ? 'UNAVAILABLE'
          : 'AWAITING_CONFIRMATION';

    const quotedPriceKobo =
      typeof input.quotedPriceNaira === 'number' ? Math.round(input.quotedPriceNaira * 100) : null;

    db.prepare(
      `UPDATE availability_enquiries
       SET status = ?, responded_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(input.status, nowIso, nowIso, enquiryId);

    db.prepare(
      `INSERT INTO enquiry_responses (
        id, enquiry_id, responder_user_id, responder_name, status_set,
        availability_confidence, quoted_price_kobo, collection_ready_text,
        eligible_for_local_delivery, pharmacist_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(enquiry_id) DO UPDATE SET
        responder_user_id = excluded.responder_user_id,
        responder_name = excluded.responder_name,
        status_set = excluded.status_set,
        availability_confidence = excluded.availability_confidence,
        quoted_price_kobo = excluded.quoted_price_kobo,
        collection_ready_text = excluded.collection_ready_text,
        eligible_for_local_delivery = excluded.eligible_for_local_delivery,
        pharmacist_note = excluded.pharmacist_note,
        created_at = excluded.created_at`,
    ).run(
      crypto.randomUUID(),
      enquiryId,
      merchantUser.id,
      merchantUser.fullName,
      input.status,
      confidence,
      quotedPriceKobo,
      input.collectionReadyText,
      input.eligibleForLocalDelivery ? 1 : 0,
      input.pharmacistNote,
      nowIso,
    );

    if (row.pharmacy_product_id && (input.status === 'CONFIRMED_AVAILABLE' || input.status === 'UNAVAILABLE')) {
      db.prepare(
        `UPDATE pharmacy_products
         SET availability_confidence = ?, last_confirmed_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(confidence, nowIso, nowIso, row.pharmacy_product_id);
    }

    createNotificationSafe({
      userId: row.customer_id,
      title: `Pharmacy update on ${row.reference_code}`,
      message: `${row.business_name} marked your enquiry as ${input.status.replace('_', ' ').toLowerCase()}.`,
      category: 'ENQUIRY',
    });

    const fullRow = db
      .prepare(
        `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`,
      )
      .get(enquiryId) as Record<string, unknown>;

    return hydrateEnquiries([fullRow])[0];
  });

  trackAnalyticsEvent('enquiry_responded', merchantUser.role, {
    status: input.status,
  });

  return updated;
}

export function cancelCustomerEnquiry(customerId: string, enquiryId: string): AvailabilityEnquiryRecord {
  const nowIso = new Date().toISOString();
  return withTransaction((db) => {
    const existing = db
      .prepare('SELECT id, customer_id, status FROM availability_enquiries WHERE id = ? LIMIT 1')
      .get(enquiryId) as { id: string; customer_id: string; status: EnquiryStatus } | undefined;
    if (!existing) throw new NotFoundError('Enquiry not found.');
    if (existing.customer_id !== customerId) throw new ForbiddenError('Not authorised to cancel this enquiry.');
    if (!canTransitionEnquiry(existing.status, 'CANCELLED')) {
      throw new ConflictError(`Cannot cancel enquiry in ${existing.status} state.`);
    }
    db.prepare("UPDATE availability_enquiries SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(nowIso, enquiryId);
    const fullRow = db
      .prepare(
        `SELECT e.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM availability_enquiries e
         JOIN users u ON u.id = e.customer_id
         JOIN businesses b ON b.id = e.business_id
         WHERE e.id = ?`,
      )
      .get(enquiryId) as Record<string, unknown>;
    return hydrateEnquiries([fullRow])[0];
  });
}
