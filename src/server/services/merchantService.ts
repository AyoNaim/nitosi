import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import type {
  AvailabilityConfidence,
  BusinessHour,
  BusinessSummary,
  BusinessVerificationRecord,
  MenuItemRecord,
  PharmacyProductItem,
  VerificationPhotoRecord,
  VerificationStatus,
} from '../../shared/types';
import { ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { getBusinessBySlugOrId, mapPharmacyProductRow } from './searchService';
import { rebuildSearchIndex } from '../db/seed';
import { getMerchantVerificationWorkspace } from './verificationService';

export function getMerchantBusiness(organisationId: string): {
  business: BusinessSummary;
  pharmacyProducts: PharmacyProductItem[];
  menuItems: MenuItemRecord[];
  verification: {
    verificationStatus: VerificationStatus;
    latestVerification: BusinessVerificationRecord | null;
    draftPhotos: VerificationPhotoRecord[];
  };
  analytics: {
    totalEnquiries: number;
    confirmedEnquiries: number;
    pendingEnquiries: number;
    totalOrders: number;
    revenueKobo: number;
  };
} {
  const db = getDb();
  const row = db
    .prepare('SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1')
    .get(organisationId) as { id: string } | undefined;

  if (!row) throw new NotFoundError('No business profile found for your organisation.');
  const details = getBusinessBySlugOrId(row.id, { includeUnverified: true });
  if (!details) throw new NotFoundError('Business profile unavailable.');

  const enqStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              SUM(CASE WHEN status = 'CONFIRMED_AVAILABLE' THEN 1 ELSE 0 END) as confirmed,
              SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) as pending
       FROM availability_enquiries WHERE business_id = ?`,
    )
    .get(row.id) as { total: number; confirmed: number | null; pending: number | null };

  const ordStats = db
    .prepare(
      `SELECT COUNT(*) as total,
              COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN subtotal_kobo ELSE 0 END), 0) as revenue
       FROM orders WHERE business_id = ?`,
    )
    .get(row.id) as { total: number; revenue: number };

  const verification = getMerchantVerificationWorkspace(organisationId);

  return {
    business: details.business,
    pharmacyProducts: details.pharmacyProducts,
    menuItems: details.menuItems,
    verification,
    analytics: {
      totalEnquiries: enqStats.total,
      confirmedEnquiries: enqStats.confirmed ?? 0,
      pendingEnquiries: enqStats.pending ?? 0,
      totalOrders: ordStats.total,
      revenueKobo: ordStats.revenue,
    },
  };
}

export function updateMerchantBusinessProfile(
  organisationId: string,
  input: {
    tagline: string;
    description: string;
    phone: string;
    address: string;
    landmark: string;
    area: string;
  },
): BusinessSummary {
  const nowIso = new Date().toISOString();
  const bizId = withTransaction((db) => {
    const biz = db
      .prepare('SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1')
      .get(organisationId) as { id: string } | undefined;
    if (!biz) throw new NotFoundError('Business not found.');

    db.prepare(
      `UPDATE businesses
       SET tagline = ?, description = ?, phone = ?, address = ?, landmark = ?, area = ?, updated_at = ?
       WHERE id = ?`,
    ).run(input.tagline, input.description, input.phone, input.address, input.landmark, input.area, nowIso, biz.id);

    rebuildSearchIndex(db);
    return biz.id;
  });

  return getBusinessBySlugOrId(bizId, { includeUnverified: true })!.business;
}

export function updateMerchantBusinessHours(organisationId: string, hours: BusinessHour[]): BusinessSummary {
  const bizId = withTransaction((db) => {
    const biz = db
      .prepare('SELECT id FROM businesses WHERE organisation_id = ? LIMIT 1')
      .get(organisationId) as { id: string } | undefined;
    if (!biz) throw new NotFoundError('Business not found.');

    const upsert = db.prepare(
      `INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(business_id, day_of_week) DO UPDATE SET
         open_time = excluded.open_time,
         close_time = excluded.close_time,
         is_closed = excluded.is_closed`,
    );
    for (const h of hours) {
      upsert.run(crypto.randomUUID(), biz.id, h.dayOfWeek, h.openTime, h.closeTime, h.isClosed ? 1 : 0);
    }
    db.prepare('UPDATE businesses SET hours_verified = 1, updated_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      biz.id,
    );
    return biz.id;
  });
  return getBusinessBySlugOrId(bizId, { includeUnverified: true })!.business;
}

export function upsertMerchantPharmacyProduct(
  organisationId: string,
  input: {
    name: string;
    brand?: string;
    genericName: string;
    description?: string;
    strengthOrPack: string;
    category: string;
    requiresPharmacistReview: boolean;
    availabilityConfidence: AvailabilityConfidence;
    indicativePriceNaira?: number | null;
    stockQuantity?: number;
    notes: string;
  },
): PharmacyProductItem {
  const nowIso = new Date().toISOString();
  return withTransaction((db) => {
    const biz = db
      .prepare('SELECT id, name, slug, area, type, verification_status FROM businesses WHERE organisation_id = ? LIMIT 1')
      .get(organisationId) as
      | { id: string; name: string; slug: string; area: string; type: string; verification_status: string }
      | undefined;

    if (!biz) throw new NotFoundError('Business not found.');
    if (biz.type !== 'PHARMACY') {
      throw new ForbiddenError('Only pharmacy accounts may manage pharmaceutical catalogue entries.');
    }

    const id = crypto.randomUUID();
    const priceKobo =
      typeof input.indicativePriceNaira === 'number' ? Math.round(input.indicativePriceNaira * 100) : null;
    const confirmedAt =
      input.availabilityConfidence === 'PROVIDER_CONFIRMED' || input.availabilityConfidence === 'UNAVAILABLE'
        ? nowIso
        : null;
    const stockQty = typeof input.stockQuantity === 'number' ? Math.max(0, input.stockQuantity) : 10;

    // Non-negotiable security & compliance rule: Merchants CANNOT self-classify or self-approve
    // product regulatory status. Every merchant-submitted product enters as NOT_APPROVED and
    // PENDING_ADMIN_APPROVAL until governed by Admin Operations.
    db.prepare(
      `INSERT INTO pharmacy_products (
        id, business_id, name, brand, generic_name, description, image_url,
        strength_or_pack, category, requires_pharmacist_review, requires_prescription,
        regulatory_classification, listing_status, availability_confidence,
        indicative_price_kobo, stock_quantity, last_confirmed_at, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'NOT_APPROVED', 'PENDING_ADMIN_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      biz.id,
      input.name,
      input.brand || '',
      input.genericName,
      input.description || input.notes || '',
      '/images/pharm_alafia_counter.jpg',
      input.strengthOrPack,
      input.category,
      input.requiresPharmacistReview ? 1 : 0,
      input.availabilityConfidence,
      priceKobo,
      stockQty,
      confirmedAt,
      input.notes,
      nowIso,
      nowIso,
    );

    rebuildSearchIndex(db);

    const row = db.prepare('SELECT * FROM pharmacy_products WHERE id = ?').get(id) as Record<string, unknown>;
    return mapPharmacyProductRow(row, {
      id: biz.id,
      name: biz.name,
      slug: biz.slug,
      area: biz.area,
      verificationStatus: biz.verification_status as BusinessSummary['verificationStatus'],
    });
  });
}

export function updatePharmacyProductConfidence(
  organisationId: string,
  productId: string,
  confidence: AvailabilityConfidence,
  stockQuantity?: number,
): void {
  const nowIso = new Date().toISOString();
  withTransaction((db) => {
    const row = db
      .prepare(
        `SELECT p.id, b.organisation_id
         FROM pharmacy_products p
         JOIN businesses b ON b.id = p.business_id
         WHERE p.id = ? LIMIT 1`,
      )
      .get(productId) as { id: string; organisation_id: string } | undefined;
    if (!row) throw new NotFoundError('Product not found.');
    if (row.organisation_id !== organisationId) throw new ForbiddenError('Tenant access denied.');

    const confirmedAt = confidence === 'PROVIDER_CONFIRMED' || confidence === 'UNAVAILABLE' ? nowIso : null;
    db.prepare(
      `UPDATE pharmacy_products
       SET availability_confidence = ?,
           stock_quantity = COALESCE(?, stock_quantity),
           last_confirmed_at = COALESCE(?, last_confirmed_at),
           updated_at = ?
       WHERE id = ?`,
    ).run(confidence, stockQuantity ?? null, confirmedAt, nowIso, productId);
    rebuildSearchIndex(db);
  });
}

export function createMerchantMenuItem(
  organisationId: string,
  input: {
    menuCategory: string;
    name: string;
    description: string;
    priceNaira: number;
    prepTimeMinutes: number;
    isAvailable: boolean;
    dietaryNote: string;
  },
): MenuItemRecord {
  const nowIso = new Date().toISOString();
  return withTransaction((db) => {
    const biz = db
      .prepare('SELECT id, type FROM businesses WHERE organisation_id = ? LIMIT 1')
      .get(organisationId) as { id: string; type: string } | undefined;
    if (!biz) throw new NotFoundError('Business not found.');
    if (biz.type === 'PHARMACY') {
      throw new ForbiddenError('Pharmacies manage items through the pharmaceutical catalogue rather than food menus.');
    }

    const id = crypto.randomUUID();
    const priceKobo = Math.round(input.priceNaira * 100);
    db.prepare(
      `INSERT INTO menu_items (
        id, business_id, menu_category, name, description, price_kobo, prep_time_minutes,
        is_available, dietary_note, image_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      biz.id,
      input.menuCategory,
      input.name,
      input.description,
      priceKobo,
      input.prepTimeMinutes,
      input.isAvailable ? 1 : 0,
      input.dietaryNote || null,
      '/images/menu_jollof_goat.jpg',
      nowIso,
      nowIso,
    );

    rebuildSearchIndex(db);
    return {
      id,
      businessId: biz.id,
      menuCategory: input.menuCategory,
      name: input.name,
      description: input.description,
      priceKobo,
      prepTimeMinutes: input.prepTimeMinutes,
      isAvailable: input.isAvailable,
      dietaryNote: input.dietaryNote || null,
      imageUrl: '/images/menu_jollof_goat.jpg',
    };
  });
}

export function toggleMenuItemAvailability(organisationId: string, menuItemId: string, isAvailable: boolean): void {
  withTransaction((db) => {
    const row = db
      .prepare(
        `SELECT m.id, b.organisation_id
         FROM menu_items m
         JOIN businesses b ON b.id = m.business_id
         WHERE m.id = ? LIMIT 1`,
      )
      .get(menuItemId) as { id: string; organisation_id: string } | undefined;
    if (!row) throw new NotFoundError('Menu item not found.');
    if (row.organisation_id !== organisationId) throw new ForbiddenError('Tenant access denied.');

    db.prepare('UPDATE menu_items SET is_available = ?, updated_at = ? WHERE id = ?').run(
      isAvailable ? 1 : 0,
      new Date().toISOString(),
      menuItemId,
    );
    rebuildSearchIndex(db);
  });
}
