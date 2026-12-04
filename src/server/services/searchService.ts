import { getDb } from '../db/client';
import type {
  AvailabilityConfidence,
  BusinessHour,
  BusinessSummary,
  BusinessType,
  MenuItemRecord,
  PharmacyProductItem,
  ProductListingStatus,
  ProductRegulatoryClassification,
  UniversalSearchResults,
  VerificationStatus,
} from '../../shared/types';
import { trackAnalyticsEvent } from './analyticsService';

function computeIsOpenNow(hours: BusinessHour[], hoursVerified: boolean): boolean {
  if (!hoursVerified || hours.length === 0) return false;
  // Africa/Lagos (WAT = UTC+1)
  const lagosNow = new Date(Date.now() + 60 * 60 * 1000);
  const day = lagosNow.getUTCDay();
  const hh = String(lagosNow.getUTCHours()).padStart(2, '0');
  const mm = String(lagosNow.getUTCMinutes()).padStart(2, '0');
  const currentHHMM = `${hh}:${mm}`;
  const today = hours.find((h) => h.dayOfWeek === day);
  if (!today || today.isClosed) return false;
  return currentHHMM >= today.openTime && currentHHMM <= today.closeTime;
}

function loadHoursForBusiness(businessId: string): BusinessHour[] {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT day_of_week, open_time, close_time, is_closed FROM business_hours WHERE business_id = ? ORDER BY day_of_week ASC',
    )
    .all(businessId) as { day_of_week: number; open_time: string; close_time: string; is_closed: number }[];
  return rows.map((r) => ({
    dayOfWeek: r.day_of_week,
    openTime: r.open_time,
    closeTime: r.close_time,
    isClosed: r.is_closed === 1,
  }));
}

function mapBusinessRow(row: Record<string, unknown>): BusinessSummary {
  const id = String(row.id);
  const hoursVerified = Number(row.hours_verified) === 1;
  const hours = loadHoursForBusiness(id);
  return {
    id,
    organisationId: String(row.organisation_id),
    slug: String(row.slug),
    name: String(row.name),
    type: row.type as BusinessType,
    categoryLabel: String(row.category_label),
    tagline: String(row.tagline),
    description: String(row.description),
    verificationStatus: row.verification_status as VerificationStatus,
    pcnLicenseRef: row.pcn_license_ref ? String(row.pcn_license_ref) : null,
    superintendentPharmacist: row.superintendent_pharmacist ? String(row.superintendent_pharmacist) : null,
    area: String(row.area),
    address: String(row.address),
    landmark: String(row.landmark || ''),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    phone: String(row.phone),
    email: String(row.email),
    heroImageUrl: String(row.hero_image_url),
    isFeatured: Number(row.is_featured) === 1,
    isDemo: Number(row.is_demo ?? 0) === 1,
    hoursVerified,
    isOpenNow: computeIsOpenNow(hours, hoursVerified),
    hours,
    averageResponseMinutes: row.average_response_minutes !== null ? Number(row.average_response_minutes) : null,
  };
}

export function isDemoDiscoveryVisible(): boolean {
  const showFlag = process.env.NITOSI_SHOW_DEMO?.trim().toLowerCase();
  if (showFlag === 'true') return true;
  if (showFlag === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

export function mapPharmacyProductRow(
  p: Record<string, unknown>,
  biz: {
    id: string;
    name: string;
    slug: string;
    area: string;
    verificationStatus: VerificationStatus;
  },
): PharmacyProductItem {
  return {
    id: String(p.id),
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessArea: biz.area,
    businessVerificationStatus: biz.verificationStatus,
    name: String(p.name),
    brand: String(p.brand || ''),
    genericName: String(p.generic_name || ''),
    description: String(p.description || ''),
    imageUrl: p.image_url ? String(p.image_url) : null,
    strengthOrPack: String(p.strength_or_pack),
    category: String(p.category),
    requiresPharmacistReview: Number(p.requires_pharmacist_review) === 1,
    requiresPrescription: Number(p.requires_prescription) === 1,
    regulatoryClassification: (p.regulatory_classification || 'NOT_APPROVED') as ProductRegulatoryClassification,
    listingStatus: (p.listing_status || 'PENDING_ADMIN_APPROVAL') as ProductListingStatus,
    availabilityConfidence: p.availability_confidence as AvailabilityConfidence,
    indicativePriceKobo: p.indicative_price_kobo !== null ? Number(p.indicative_price_kobo) : null,
    stockQuantity: Number(p.stock_quantity ?? 0),
    lastConfirmedAt: p.last_confirmed_at ? String(p.last_confirmed_at) : null,
    notes: p.notes ? String(p.notes) : null,
  };
}

export function isPharmacyCheckoutEnabled(): boolean {
  const db = getDb();
  const row = db
    .prepare("SELECT value FROM system_configurations WHERE key = 'pharmacy_online_checkout_enabled' LIMIT 1")
    .get() as { value: string } | undefined;
  return row?.value === 'true';
}

export function listBusinesses(filters?: {
  type?: BusinessType;
  area?: string;
  verifiedOnly?: boolean;
  openNowOnly?: boolean;
  includeSuspended?: boolean;
  includeUnverified?: boolean;
  includeDemo?: boolean;
}): BusinessSummary[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (!filters?.includeUnverified) {
    clauses.push("verification_status = 'VERIFIED'");
  } else if (!filters?.includeSuspended) {
    clauses.push("verification_status != 'SUSPENDED'");
  }
  if (!filters?.includeDemo && !isDemoDiscoveryVisible()) {
    clauses.push('is_demo = 0');
  }
  if (filters?.type) {
    clauses.push('type = ?');
    params.push(filters.type);
  }
  if (filters?.area && filters.area !== 'All Osogbo') {
    clauses.push('area = ?');
    params.push(filters.area);
  }
  if (filters?.verifiedOnly) {
    clauses.push("verification_status = 'VERIFIED'");
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT * FROM businesses ${whereSql}
       ORDER BY is_demo ASC,
                CASE WHEN verification_status = 'VERIFIED' THEN 0 ELSE 1 END,
                hours_verified DESC,
                name ASC`,
    )
    .all(...params) as Record<string, unknown>[];

  const mapped = rows.map(mapBusinessRow).sort((a, b) => {
    if (a.isDemo !== b.isDemo) return a.isDemo ? 1 : -1;
    if (a.isOpenNow !== b.isOpenNow) return a.isOpenNow ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  if (filters?.openNowOnly) {
    return mapped.filter((b) => b.hoursVerified && b.isOpenNow);
  }
  return mapped;
}

export function getBusinessBySlugOrId(
  slugOrId: string,
  options?: { includeUnverified?: boolean },
): {
  business: BusinessSummary;
  pharmacyProducts: PharmacyProductItem[];
  menuItems: MenuItemRecord[];
  pharmacyCheckoutEnabled: boolean;
} | null {
  const db = getDb();
  const extraClauses: string[] = [];
  if (!options?.includeUnverified) {
    extraClauses.push("verification_status = 'VERIFIED'");
    if (!isDemoDiscoveryVisible()) {
      extraClauses.push('is_demo = 0');
    }
  }
  const extraSql = extraClauses.length > 0 ? `AND ${extraClauses.join(' AND ')}` : '';
  const row = db
    .prepare(`SELECT * FROM businesses WHERE (slug = ? OR id = ?) ${extraSql} LIMIT 1`)
    .get(slugOrId, slugOrId) as Record<string, unknown> | undefined;

  if (!row) return null;
  const business = mapBusinessRow(row);

  const productRows = db
    .prepare('SELECT * FROM pharmacy_products WHERE business_id = ? ORDER BY availability_confidence ASC, name ASC')
    .all(business.id) as Record<string, unknown>[];

  const pharmacyProducts: PharmacyProductItem[] = productRows.map((p) =>
    mapPharmacyProductRow(p, business),
  );

  const menuRows = db
    .prepare('SELECT * FROM menu_items WHERE business_id = ? ORDER BY menu_category ASC, name ASC')
    .all(business.id) as Record<string, unknown>[];

  const menuItems: MenuItemRecord[] = menuRows.map((m) => ({
    id: String(m.id),
    businessId: business.id,
    menuCategory: String(m.menu_category),
    name: String(m.name),
    description: String(m.description),
    priceKobo: Number(m.price_kobo),
    prepTimeMinutes: Number(m.prep_time_minutes),
    isAvailable: Number(m.is_available) === 1,
    dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
    imageUrl: m.image_url ? String(m.image_url) : null,
  }));

  return {
    business,
    pharmacyProducts,
    menuItems,
    pharmacyCheckoutEnabled: isPharmacyCheckoutEnabled(),
  };
}

function trigramSimilarity(a: string, b: string): number {
  const clean = (s: string) => `  ${s.toLowerCase().replace(/[^a-z0-9 ]/g, '')}  `;
  const sa = clean(a);
  const sb = clean(b);
  const trigrams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i <= s.length - 3; i++) {
      set.add(s.slice(i, i + 3));
    }
    return set;
  };
  const ta = trigrams(sa);
  const tb = trigrams(sb);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) {
    if (tb.has(t)) intersection += 1;
  }
  return (2 * intersection) / (ta.size + tb.size);
}

export function universalSearch(params: {
  query: string;
  area?: string;
  category?: BusinessType | 'ALL';
  verifiedOnly?: boolean;
  openNowOnly?: boolean;
  actorRole?: string | null;
}): UniversalSearchResults {
  const db = getDb();
  const q = params.query.trim();
  trackAnalyticsEvent('universal_search', params.actorRole ?? null, {
    hasQuery: q.length > 0,
    area: params.area || 'All Osogbo',
    category: params.category || 'ALL',
  });

  const allBusinesses = listBusinesses({
    area: params.area,
    verifiedOnly: true,
    openNowOnly: params.openNowOnly,
  });

  const allowedBizIds = new Set(allBusinesses.map((b) => b.id));
  const bizById = new Map(allBusinesses.map((b) => [b.id, b]));

  let matchedBizIds = new Set<string>();
  let matchedProductIds = new Set<string>();
  let matchedMenuIds = new Set<string>();

  if (!q) {
    for (const b of allBusinesses) matchedBizIds.add(b.id);
  } else {
    const ftsQuery = q
      .split(/\s+/)
      .map((term) => term.replace(/[^a-zA-Z0-9]/g, ''))
      .filter(Boolean)
      .map((term) => `${term}*`)
      .join(' ');

    if (ftsQuery) {
      try {
        const ftsRows = db
          .prepare('SELECT entity_id, entity_type, business_id FROM search_index WHERE search_index MATCH ? LIMIT 60')
          .all(ftsQuery) as { entity_id: string; entity_type: string; business_id: string }[];
        for (const r of ftsRows) {
          if (!allowedBizIds.has(r.business_id)) continue;
          if (r.entity_type === 'PHARMACY_PRODUCT') matchedProductIds.add(r.entity_id);
          else if (r.entity_type === 'MENU_ITEM') matchedMenuIds.add(r.entity_id);
          else matchedBizIds.add(r.entity_id);
        }
      } catch {
        // Fallback smoothly
      }
    }

    const qLower = q.toLowerCase();
    for (const b of allBusinesses) {
      const hay = `${b.name} ${b.categoryLabel} ${b.tagline} ${b.area}`;
      if (hay.toLowerCase().includes(qLower) || trigramSimilarity(q, b.name) >= 0.28) {
        matchedBizIds.add(b.id);
      }
    }

    const allProds = db.prepare('SELECT id, business_id, name, brand, generic_name, category FROM pharmacy_products').all() as {
      id: string;
      business_id: string;
      name: string;
      brand: string;
      generic_name: string;
      category: string;
    }[];
    for (const p of allProds) {
      if (!allowedBizIds.has(p.business_id)) continue;
      const hay = `${p.name} ${p.brand} ${p.generic_name} ${p.category}`;
      if (
        hay.toLowerCase().includes(qLower) ||
        trigramSimilarity(q, p.name) >= 0.28 ||
        trigramSimilarity(q, p.generic_name) >= 0.28
      ) {
        matchedProductIds.add(p.id);
      }
    }

    const allMenus = db.prepare('SELECT id, business_id, name, menu_category, description FROM menu_items').all() as {
      id: string;
      business_id: string;
      name: string;
      menu_category: string;
      description: string;
    }[];
    for (const m of allMenus) {
      if (!allowedBizIds.has(m.business_id)) continue;
      const hay = `${m.name} ${m.menu_category} ${m.description}`;
      if (hay.toLowerCase().includes(qLower) || trigramSimilarity(q, m.name) >= 0.28) {
        matchedMenuIds.add(m.id);
      }
    }
  }

  const pharmacies =
    params.category && params.category !== 'ALL' && params.category !== 'PHARMACY'
      ? []
      : allBusinesses.filter((b) => b.type === 'PHARMACY' && matchedBizIds.has(b.id));

  const restaurants =
    params.category && params.category !== 'ALL' && params.category !== 'RESTAURANT'
      ? []
      : allBusinesses.filter((b) => b.type === 'RESTAURANT' && matchedBizIds.has(b.id));

  const localBusinesses =
    params.category && params.category !== 'ALL' && params.category !== 'LOCAL_BUSINESS'
      ? []
      : allBusinesses.filter((b) => b.type === 'LOCAL_BUSINESS' && matchedBizIds.has(b.id));

  let pharmacyProducts: PharmacyProductItem[] = [];
  if (!params.category || params.category === 'ALL' || params.category === 'PHARMACY') {
    const prodSql = q
      ? `SELECT * FROM pharmacy_products WHERE id IN (${Array.from(matchedProductIds).map(() => '?').join(',') || "''"})`
      : 'SELECT * FROM pharmacy_products';
    const prodRows = (
      q && matchedProductIds.size === 0
        ? []
        : q
          ? db.prepare(prodSql).all(...Array.from(matchedProductIds))
          : db.prepare(prodSql).all()
    ) as Record<string, unknown>[];

    pharmacyProducts = prodRows
      .filter((p) => allowedBizIds.has(String(p.business_id)))
      .map((p) => {
        const b = bizById.get(String(p.business_id))!;
        return mapPharmacyProductRow(p, b);
      })
      .sort((a, b) => {
        const bizA = bizById.get(a.businessId);
        const bizB = bizById.get(b.businessId);
        if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
  }

  let menuItems: (MenuItemRecord & {
    businessName: string;
    businessSlug: string;
    businessArea: string;
    businessVerificationStatus?: VerificationStatus;
  })[] = [];
  if (!params.category || params.category === 'ALL' || params.category === 'RESTAURANT') {
    const menuSql = q
      ? `SELECT * FROM menu_items WHERE id IN (${Array.from(matchedMenuIds).map(() => '?').join(',') || "''"})`
      : 'SELECT * FROM menu_items';
    const menuRows = (
      q && matchedMenuIds.size === 0
        ? []
        : q
          ? db.prepare(menuSql).all(...Array.from(matchedMenuIds))
          : db.prepare(menuSql).all()
    ) as Record<string, unknown>[];

    menuItems = menuRows
      .filter((m) => allowedBizIds.has(String(m.business_id)))
      .map((m) => {
        const b = bizById.get(String(m.business_id))!;
        return {
          id: String(m.id),
          businessId: b.id,
          businessName: b.name,
          businessSlug: b.slug,
          businessArea: b.area,
          businessVerificationStatus: b.verificationStatus,
          menuCategory: String(m.menu_category),
          name: String(m.name),
          description: String(m.description),
          priceKobo: Number(m.price_kobo),
          prepTimeMinutes: Number(m.prep_time_minutes),
          isAvailable: Number(m.is_available) === 1,
          dietaryNote: m.dietary_note ? String(m.dietary_note) : null,
          imageUrl: m.image_url ? String(m.image_url) : null,
        };
      })
      .sort((a, b) => {
        const bizA = bizById.get(a.businessId);
        const bizB = bizById.get(b.businessId);
        if (bizA && bizB && bizA.isDemo !== bizB.isDemo) return bizA.isDemo ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
  }

  return {
    query: q,
    pharmacyCheckoutEnabled: isPharmacyCheckoutEnabled(),
    pharmacies,
    pharmacyProducts,
    restaurants,
    menuItems,
    localBusinesses,
  };
}
