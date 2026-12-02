import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import { calculateOrderTotalsKobo } from '../../shared/stateMachines';
import type {
  AuthUser,
  BusinessType,
  FulfilmentMethod,
  PurchaseIntentPayload,
  PurchaseIntentRecord,
  PurchaseIntentRevalidationResult,
  PurchaseIntentType,
  RevalidatedIntentItem,
  SafeReturnRoute,
} from '../../shared/types';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { isPharmacyCheckoutEnabled } from './searchService';
import { hydrateOrders } from './orderService';
import { normalizeSafeReturnRoute } from './googleAuthService';

const INTENT_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function createPurchaseIntent(
  input: {
    intentType: PurchaseIntentType;
    returnRoute: SafeReturnRoute;
    businessId: string;
    businessSlug: string;
    fulfilmentMethod: FulfilmentMethod;
    deliveryArea?: string;
    deliveryAddress?: string;
    deliveryInstructions?: string;
    prescriptionReference?: string;
    paymentProvider?: 'FLUTTERWAVE' | 'PAYSTACK';
    items?: {
      kind: 'MENU_ITEM' | 'PHARMACY_PRODUCT';
      id: string;
      name: string;
      subtitle?: string;
      unitPriceKobo: number;
      quantity: number;
      imageUrl?: string | null;
    }[];
    enquiry?: {
      pharmacyProductId?: string | null;
      requestedQuery: string;
      quantityRequested: number;
      customerNote: string;
      fulfilmentPreference: FulfilmentMethod;
    };
  },
  authUser?: AuthUser | null,
): PurchaseIntentRecord {
  const db = getDb();
  const biz = db
    .prepare('SELECT id, name, slug, type, verification_status FROM businesses WHERE id = ? LIMIT 1')
    .get(input.businessId) as
    | { id: string; name: string; slug: string; type: BusinessType; verification_status: string }
    | undefined;

  if (!biz) {
    throw new NotFoundError('Referenced business not found.');
  }
  if (biz.verification_status === 'SUSPENDED') {
    throw new ConflictError('This business is currently suspended.');
  }

  const safeRoute = normalizeSafeReturnRoute(input.returnRoute);
  const payload: PurchaseIntentPayload = {
    businessId: biz.id,
    businessName: biz.name,
    businessSlug: biz.slug,
    businessType: biz.type,
    fulfilmentMethod: input.fulfilmentMethod,
    deliveryArea: input.deliveryArea,
    deliveryAddress: input.deliveryAddress,
    deliveryInstructions: input.deliveryInstructions,
    prescriptionReference: input.prescriptionReference,
    paymentProvider: input.paymentProvider,
    items: input.items,
    enquiry: input.enquiry,
  };

  const id = crypto.randomUUID();
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + INTENT_TTL_MS).toISOString();

  db.prepare(
    `INSERT INTO purchase_intents (
      id, intent_type, user_id, business_id, business_slug, return_route,
      payload_json, expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.intentType,
    authUser?.id ?? null,
    biz.id,
    biz.slug,
    safeRoute,
    JSON.stringify(payload),
    expiresAtIso,
    nowIso,
    nowIso,
  );

  return {
    id,
    intentType: input.intentType,
    businessId: biz.id,
    businessSlug: biz.slug,
    returnRoute: safeRoute,
    payload,
    expiresAt: expiresAtIso,
    consumedOrderId: null,
    createdAt: nowIso,
  };
}

export function revalidatePurchaseIntent(
  intentId: string,
  authUser?: AuthUser | null,
): PurchaseIntentRevalidationResult {
  const nowIso = new Date().toISOString();

  return withTransaction((db) => {
    const row = db.prepare('SELECT * FROM purchase_intents WHERE id = ? LIMIT 1').get(intentId) as
      | {
          id: string;
          intent_type: PurchaseIntentType;
          user_id: string | null;
          business_id: string;
          business_slug: string;
          return_route: string;
          payload_json: string;
          expires_at: string;
          consumed_order_id: string | null;
          created_at: string;
        }
      | undefined;

    if (!row) {
      throw new NotFoundError('Saved purchase selection not found.');
    }

    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError('This saved selection belongs to another account.');
    }

    if (!row.user_id && authUser) {
      db.prepare('UPDATE purchase_intents SET user_id = ?, updated_at = ? WHERE id = ?').run(
        authUser.id,
        nowIso,
        row.id,
      );
    }

    const payload = JSON.parse(row.payload_json) as PurchaseIntentPayload;
    const intent: PurchaseIntentRecord = {
      id: row.id,
      intentType: row.intent_type,
      businessId: row.business_id,
      businessSlug: row.business_slug,
      returnRoute: normalizeSafeReturnRoute(row.return_route),
      payload,
      expiresAt: row.expires_at,
      consumedOrderId: row.consumed_order_id,
      createdAt: row.created_at,
    };

    if (row.consumed_order_id) {
      const ordRow = db
        .prepare(
          `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                  b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
           FROM orders o
           JOIN users u ON u.id = o.customer_id
           JOIN businesses b ON b.id = o.business_id
           WHERE o.id = ? LIMIT 1`,
        )
        .get(row.consumed_order_id) as Record<string, unknown> | undefined;

      return {
        intent,
        validForCheckout: false,
        expired: false,
        alreadyCompletedOrder: ordRow ? hydrateOrders([ordRow])[0] : null,
        warnings: ['This saved order has already been submitted.'],
        revalidatedItems: [],
        totals: null,
      };
    }

    const expired = new Date(row.expires_at).getTime() <= Date.now();
    const warnings: string[] = [];
    if (expired) {
      warnings.push('Your saved selection expired after 30 minutes. Please review live prices and availability below.');
    }

    const biz = db
      .prepare('SELECT id, name, slug, type, area, verification_status FROM businesses WHERE id = ? LIMIT 1')
      .get(row.business_id) as
      | { id: string; name: string; slug: string; type: BusinessType; area: string; verification_status: string }
      | undefined;

    if (!biz || biz.verification_status === 'SUSPENDED') {
      warnings.push('This provider is no longer available for orders.');
      return {
        intent,
        validForCheckout: false,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null,
      };
    }

    if (row.intent_type === 'PHARMACY_ENQUIRY') {
      if (payload.enquiry?.pharmacyProductId) {
        const prod = db
          .prepare('SELECT name, regulatory_classification FROM pharmacy_products WHERE id = ? AND business_id = ? LIMIT 1')
          .get(payload.enquiry.pharmacyProductId, biz.id) as
          | { name: string; regulatory_classification: string }
          | undefined;
        if (prod && prod.regulatory_classification === 'PROHIBITED_CONTROLLED') {
          warnings.push(`${prod.name} is restricted under Nigerian regulations and cannot be requested online.`);
          return {
            intent,
            validForCheckout: false,
            expired,
            alreadyCompletedOrder: null,
            warnings,
            revalidatedItems: [],
            totals: null,
          };
        }
      }
      return {
        intent,
        validForCheckout: !expired,
        expired,
        alreadyCompletedOrder: null,
        warnings,
        revalidatedItems: [],
        totals: null,
      };
    }

    const pharmacyCheckoutOn = isPharmacyCheckoutEnabled();
    const revalidatedItems: RevalidatedIntentItem[] = [];
    const inputItems = payload.items ?? [];

    for (const item of inputItems) {
      if (item.kind === 'PHARMACY_PRODUCT') {
        const p = db
          .prepare(
            `SELECT id, name, brand, strength_or_pack, image_url, indicative_price_kobo,
                    stock_quantity, availability_confidence, requires_pharmacist_review,
                    requires_prescription, regulatory_classification, listing_status
             FROM pharmacy_products
             WHERE id = ? AND business_id = ? LIMIT 1`,
          )
          .get(item.id, biz.id) as
          | {
              id: string;
              name: string;
              brand: string;
              strength_or_pack: string;
              image_url: string | null;
              indicative_price_kobo: number | null;
              stock_quantity: number;
              availability_confidence: string;
              requires_pharmacist_review: number;
              requires_prescription: number;
              regulatory_classification: string;
              listing_status: string;
            }
          | undefined;

        if (!p) {
          warnings.push(`${item.name} is no longer listed at ${biz.name}.`);
          revalidatedItems.push({
            kind: 'PHARMACY_PRODUCT',
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || '',
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: 'Item removed from catalogue',
          });
          continue;
        }

        const isControlled = p.regulatory_classification === 'PROHIBITED_CONTROLLED';
        const isNotApproved =
          p.regulatory_classification === 'NOT_APPROVED' || p.listing_status !== 'ACTIVE';
        const isPharmacyAllowed = pharmacyCheckoutOn && biz.verification_status === 'VERIFIED';

        let itemWarning: string | null = null;
        let available = true;
        let validatedQty = item.quantity;
        const livePrice = p.indicative_price_kobo ?? 0;

        if (isControlled) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is a controlled substance and cannot be purchased online.`;
        } else if (!isPharmacyAllowed || isNotApproved || livePrice <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} is currently only eligible for a pharmacist availability enquiry.`;
        } else if (p.availability_confidence === 'UNAVAILABLE' || p.stock_quantity <= 0) {
          available = false;
          validatedQty = 0;
          itemWarning = `${p.name} just went out of stock at ${biz.name}.`;
        } else if (p.stock_quantity < item.quantity) {
          validatedQty = p.stock_quantity;
          itemWarning = `Stock adjusted for ${p.name}: only ${p.stock_quantity} remaining on shelf.`;
        }

        if (available && livePrice !== item.unitPriceKobo) {
          const priceNote = `Price updated for ${p.name} from ₦${(item.unitPriceKobo / 100).toLocaleString()} to ₦${(livePrice / 100).toLocaleString()}.`;
          itemWarning = itemWarning ? `${itemWarning} ${priceNote}` : priceNote;
        }

        if (itemWarning) warnings.push(itemWarning);

        revalidatedItems.push({
          kind: 'PHARMACY_PRODUCT',
          id: p.id,
          name: p.name,
          subtitle: `${p.strength_or_pack}${p.brand ? ` · ${p.brand}` : ''}`,
          imageUrl: p.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: livePrice,
          available,
          maxStock: Math.max(0, p.stock_quantity),
          requiresPharmacistReview:
            p.requires_pharmacist_review === 1 ||
            p.regulatory_classification === 'REQUIRES_PHARMACIST_REVIEW' ||
            p.regulatory_classification === 'REQUIRES_PRESCRIPTION',
          requiresPrescription:
            p.requires_prescription === 1 || p.regulatory_classification === 'REQUIRES_PRESCRIPTION',
          warning: itemWarning,
        });
      } else {
        const m = db
          .prepare('SELECT id, name, menu_category, price_kobo, is_available, image_url FROM menu_items WHERE id = ? AND business_id = ? LIMIT 1')
          .get(item.id, biz.id) as
          | { id: string; name: string; menu_category: string; price_kobo: number; is_available: number; image_url: string | null }
          | undefined;

        if (!m) {
          warnings.push(`${item.name} is no longer on the menu at ${biz.name}.`);
          revalidatedItems.push({
            kind: 'MENU_ITEM',
            id: item.id,
            name: item.name,
            subtitle: item.subtitle || '',
            imageUrl: item.imageUrl ?? null,
            requestedQuantity: item.quantity,
            validatedQuantity: 0,
            previousUnitPriceKobo: item.unitPriceKobo,
            liveUnitPriceKobo: item.unitPriceKobo,
            available: false,
            maxStock: 0,
            requiresPharmacistReview: false,
            requiresPrescription: false,
            warning: 'Dish removed from menu',
          });
          continue;
        }

        let itemWarning: string | null = null;
        const available = m.is_available === 1;
        const validatedQty = available ? item.quantity : 0;

        if (!available) {
          itemWarning = `${m.name} is currently sold out at ${biz.name}.`;
        } else if (m.price_kobo !== item.unitPriceKobo) {
          itemWarning = `Price updated for ${m.name} from ₦${(item.unitPriceKobo / 100).toLocaleString()} to ₦${(m.price_kobo / 100).toLocaleString()}.`;
        }

        if (itemWarning) warnings.push(itemWarning);

        revalidatedItems.push({
          kind: 'MENU_ITEM',
          id: m.id,
          name: m.name,
          subtitle: m.menu_category,
          imageUrl: m.image_url,
          requestedQuantity: item.quantity,
          validatedQuantity: validatedQty,
          previousUnitPriceKobo: item.unitPriceKobo,
          liveUnitPriceKobo: m.price_kobo,
          available,
          maxStock: available ? 25 : 0,
          requiresPharmacistReview: false,
          requiresPrescription: false,
          warning: itemWarning,
        });
      }
    }

    const availableItems = revalidatedItems.filter((i) => i.available && i.validatedQuantity > 0);
    const deliveryArea = payload.deliveryArea || authUser?.defaultArea || biz.area || 'Oke-Fia';
    const totals =
      availableItems.length > 0
        ? calculateOrderTotalsKobo({
            lineItems: availableItems.map((i) => ({
              unitPriceKobo: i.liveUnitPriceKobo,
              quantity: i.validatedQuantity,
            })),
            fulfilmentMethod: payload.fulfilmentMethod,
            deliveryArea,
          })
        : null;

    return {
      intent,
      validForCheckout: !expired && availableItems.length > 0,
      expired,
      alreadyCompletedOrder: null,
      warnings,
      revalidatedItems,
      totals,
    };
  });
}

export function refreshExpiredPurchaseIntent(
  intentId: string,
  authUser?: AuthUser | null,
): PurchaseIntentRevalidationResult {
  const nowIso = new Date().toISOString();
  const newExpires = new Date(Date.now() + INTENT_TTL_MS).toISOString();
  withTransaction((db) => {
    const row = db
      .prepare('SELECT id, user_id FROM purchase_intents WHERE id = ? LIMIT 1')
      .get(intentId) as { id: string; user_id: string | null } | undefined;
    if (!row) throw new NotFoundError('Saved purchase selection not found.');
    if (row.user_id && authUser && row.user_id !== authUser.id) {
      throw new ForbiddenError('This saved selection belongs to another account.');
    }
    db.prepare('UPDATE purchase_intents SET expires_at = ?, updated_at = ? WHERE id = ?').run(
      newExpires,
      nowIso,
      row.id,
    );
  });
  return revalidatePurchaseIntent(intentId, authUser);
}
