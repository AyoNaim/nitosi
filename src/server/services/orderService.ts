import crypto from 'node:crypto';
import { getDb, withTransaction } from '../db/client';
import type {
  AuthUser,
  DeliveryRecord,
  DeliveryStatus,
  FulfilmentMethod,
  OrderCategory,
  OrderItemRecord,
  OrderRecord,
  OrderStatus,
  OrderStatusHistoryRecord,
  PaymentStatus,
} from '../../shared/types';
import { calculateOrderTotalsKobo, canTransitionOrder } from '../../shared/stateMachines';
import { ConflictError, ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { createNotificationSafe } from './jobScheduler';
import { assignPartnerDeliveryForOrder } from './deliveryService';
import { trackAnalyticsEvent } from './analyticsService';
import { isPharmacyCheckoutEnabled } from './searchService';

export function hydrateOrders(orderRows: Record<string, unknown>[]): OrderRecord[] {
  const db = getDb();
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
  const historyStmt = db.prepare('SELECT * FROM order_status_history WHERE order_id = ? ORDER BY created_at ASC');
  const deliveryStmt = db.prepare(
    `SELECT d.*, p.name as partner_name, p.phone as partner_phone
     FROM delivery_requests d
     JOIN delivery_partners p ON p.id = d.partner_id
     WHERE d.order_id = ? LIMIT 1`,
  );

  return orderRows.map((o) => {
    const orderId = String(o.id);
    const items = (itemsStmt.all(orderId) as Record<string, unknown>[]).map<OrderItemRecord>((i) => ({
      id: String(i.id),
      menuItemId: i.menu_item_id ? String(i.menu_item_id) : null,
      pharmacyProductId: i.pharmacy_product_id ? String(i.pharmacy_product_id) : null,
      itemName: String(i.item_name),
      unitPriceKobo: Number(i.unit_price_kobo),
      quantity: Number(i.quantity),
      lineTotalKobo: Number(i.line_total_kobo),
    }));

    const history = (historyStmt.all(orderId) as Record<string, unknown>[]).map<OrderStatusHistoryRecord>((h) => ({
      id: String(h.id),
      status: h.status as OrderStatus,
      note: String(h.note || ''),
      actorName: String(h.actor_name),
      createdAt: String(h.created_at),
    }));

    const dRow = deliveryStmt.get(orderId) as Record<string, unknown> | undefined;
    const delivery: DeliveryRecord | null = dRow
      ? {
          id: String(dRow.id),
          partnerName: String(dRow.partner_name),
          partnerPhone: String(dRow.partner_phone),
          status: dRow.status as DeliveryStatus,
          estimatedMinutes: Number(dRow.estimated_minutes),
          isApproachingDestination: Number(dRow.is_approaching_destination ?? 0) === 1,
          proofNote: dRow.proof_note ? String(dRow.proof_note) : null,
          issueReport: dRow.issue_report ? String(dRow.issue_report) : null,
          updatedAt: String(dRow.updated_at),
        }
      : null;

    return {
      id: orderId,
      orderNumber: String(o.order_number),
      orderCategory: (o.order_category || 'RESTAURANT') as OrderCategory,
      orderChannel: (o.order_channel === 'USSD' ? 'USSD' : 'WEB'),
      customerId: String(o.customer_id),
      customerName: String(o.customer_name),
      customerPhone: String(o.customer_phone),
      businessId: String(o.business_id),
      businessName: String(o.business_name),
      businessSlug: String(o.business_slug),
      businessPhone: String(o.business_phone || ''),
      businessArea: String(o.business_area || o.delivery_area),
      fulfilmentMethod: o.fulfilment_method as FulfilmentMethod,
      deliveryArea: String(o.delivery_area),
      deliveryAddress: String(o.delivery_address),
      deliveryInstructions: String(o.delivery_instructions || ''),
      requiresPharmacistConfirmation: Number(o.requires_pharmacist_confirmation ?? 0) === 1,
      requiresPrescriptionValidation: Number(o.requires_prescription_validation ?? 0) === 1,
      prescriptionReference: o.prescription_reference ? String(o.prescription_reference) : null,
      prescriptionVerified: Number(o.prescription_verified ?? 0) === 1,
      subtotalKobo: Number(o.subtotal_kobo),
      deliveryFeeKobo: Number(o.delivery_fee_kobo),
      serviceFeeKobo: Number(o.service_fee_kobo),
      totalKobo: Number(o.total_kobo),
      status: o.status as OrderStatus,
      paymentStatus: o.payment_status as PaymentStatus,
      paymentProvider: o.payment_provider as 'FLUTTERWAVE' | 'PAYSTACK',
      paymentReference: String(o.payment_reference),
      createdAt: String(o.created_at),
      updatedAt: String(o.updated_at),
      items,
      history,
      delivery,
    };
  });
}

export function createOrder(
  customer: AuthUser,
  input: {
    businessId: string;
    fulfilmentMethod: FulfilmentMethod;
    deliveryArea: string;
    deliveryAddress: string;
    deliveryInstructions: string;
    prescriptionReference?: string;
    customerPhone?: string;
    idempotencyKey?: string;
    intentId?: string;
    orderChannel?: 'WEB' | 'USSD';
    ussdSessionId?: string | null;
    paymentProvider: 'FLUTTERWAVE' | 'PAYSTACK';
    items: { menuItemId?: string; pharmacyProductId?: string; quantity: number }[];
  },
): OrderRecord {
  const nowIso = new Date().toISOString();
  const orderId = crypto.randomUUID();
  const orderNumber = `ORD-OSG-${crypto.randomInt(1000, 9999)}`;
  const paymentReference = `${input.paymentProvider === 'FLUTTERWAVE' ? 'FLW' : 'PSK'}-NIT-${crypto.randomInt(100000, 999999)}`;
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const intentId = input.intentId?.trim() || null;
  const orderChannel = input.orderChannel === 'USSD' ? 'USSD' : 'WEB';
  const ussdSessionId = input.ussdSessionId?.trim() || null;

  const order = withTransaction((db) => {
    if (idempotencyKey) {
      const existingByKey = db
        .prepare(
          `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                  b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
           FROM orders o
           JOIN users u ON u.id = o.customer_id
           JOIN businesses b ON b.id = o.business_id
           WHERE o.customer_id = ? AND o.idempotency_key = ? LIMIT 1`,
        )
        .get(customer.id, idempotencyKey) as Record<string, unknown> | undefined;
      if (existingByKey) {
        return hydrateOrders([existingByKey])[0];
      }
    }

    if (intentId) {
      const intentRow = db
        .prepare('SELECT id, user_id, consumed_order_id FROM purchase_intents WHERE id = ? LIMIT 1')
        .get(intentId) as { id: string; user_id: string | null; consumed_order_id: string | null } | undefined;
      if (intentRow) {
        if (intentRow.user_id && intentRow.user_id !== customer.id) {
          throw new ForbiddenError('Cannot place order using another customer’s saved selection.');
        }
        if (intentRow.consumed_order_id) {
          const consumedOrder = db
            .prepare(
              `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                      b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
               FROM orders o
               JOIN users u ON u.id = o.customer_id
               JOIN businesses b ON b.id = o.business_id
               WHERE o.id = ? LIMIT 1`,
            )
            .get(intentRow.consumed_order_id) as Record<string, unknown> | undefined;
          if (consumedOrder) {
            return hydrateOrders([consumedOrder])[0];
          }
        }
      }
    }

    if (input.customerPhone && input.customerPhone.trim().length >= 10) {
      db.prepare('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?').run(
        input.customerPhone.trim(),
        nowIso,
        customer.id,
      );
    }

    const biz = db
      .prepare('SELECT id, name, organisation_id, type, verification_status FROM businesses WHERE id = ? LIMIT 1')
      .get(input.businessId) as
      | { id: string; name: string; organisation_id: string; type: string; verification_status: string }
      | undefined;

    if (!biz) throw new NotFoundError('Business not found.');
    if (biz.verification_status === 'SUSPENDED') {
      throw new ConflictError('This business is currently suspended.');
    }

    const isPharmacy = biz.type === 'PHARMACY';
    const orderCategory: OrderCategory = isPharmacy ? 'PHARMACY' : 'RESTAURANT';

    let requiresPharmacistConfirmation = false;
    let requiresPrescriptionValidation = false;
    let initialStatus: OrderStatus = 'PENDING';
    const prescriptionRef = input.prescriptionReference?.trim() || null;

    const resolvedItems: {
      menuItemId: string | null;
      pharmacyProductId: string | null;
      itemName: string;
      unitPriceKobo: number;
      quantity: number;
      lineTotalKobo: number;
    }[] = [];

    if (isPharmacy) {
      if (!isPharmacyCheckoutEnabled()) {
        throw new ForbiddenError(
          'Online pharmaceutical ordering is currently disabled under Nítòsí regulatory configuration. Please submit an availability enquiry to the pharmacy instead.',
        );
      }
      if (biz.verification_status !== 'VERIFIED') {
        throw new ForbiddenError(
          'Only verified licensed pharmacies may accept online pharmaceutical orders. Submit an availability enquiry instead.',
        );
      }

      const prodStmt = db.prepare(
        `SELECT id, name, strength_or_pack, indicative_price_kobo, stock_quantity,
                availability_confidence, requires_pharmacist_review, requires_prescription,
                regulatory_classification, listing_status
         FROM pharmacy_products
         WHERE id = ? AND business_id = ? LIMIT 1`,
      );
      const decrementStockStmt = db.prepare(
        'UPDATE pharmacy_products SET stock_quantity = stock_quantity - ?, updated_at = ? WHERE id = ? AND stock_quantity >= ?',
      );

      for (const reqItem of input.items) {
        if (!reqItem.pharmacyProductId) {
          throw new ConflictError('Pharmacy orders must reference valid pharmacy products.');
        }
        const p = prodStmt.get(reqItem.pharmacyProductId, biz.id) as
          | {
              id: string;
              name: string;
              strength_or_pack: string;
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
          throw new NotFoundError(`Pharmacy product ${reqItem.pharmacyProductId} does not belong to ${biz.name}.`);
        }
        if (p.regulatory_classification === 'PROHIBITED_CONTROLLED') {
          throw new ForbiddenError(
            `${p.name} is a controlled substance and is strictly prohibited from online sale or delivery.`,
          );
        }
        if (p.regulatory_classification === 'NOT_APPROVED' || p.listing_status !== 'ACTIVE') {
          throw new ForbiddenError(
            `${p.name} has not received administrative approval for online pharmaceutical ordering.`,
          );
        }
        if (p.availability_confidence === 'UNAVAILABLE' || p.stock_quantity < reqItem.quantity) {
          throw new ConflictError(
            `${p.name} does not have sufficient confirmed stock (${p.stock_quantity} available).`,
          );
        }
        if (p.indicative_price_kobo === null || p.indicative_price_kobo <= 0) {
          throw new ConflictError(`${p.name} requires an availability quote before ordering.`);
        }

        if (
          p.requires_prescription === 1 ||
          p.regulatory_classification === 'REQUIRES_PRESCRIPTION'
        ) {
          requiresPrescriptionValidation = true;
        }
        if (
          p.requires_pharmacist_review === 1 ||
          p.regulatory_classification === 'REQUIRES_PHARMACIST_REVIEW' ||
          p.availability_confidence === 'AWAITING_CONFIRMATION'
        ) {
          requiresPharmacistConfirmation = true;
        }

        const stockUpdate = decrementStockStmt.run(reqItem.quantity, nowIso, p.id, reqItem.quantity);
        if (stockUpdate.changes === 0) {
          throw new ConflictError(`${p.name} just ran out of available stock.`);
        }

        resolvedItems.push({
          menuItemId: null,
          pharmacyProductId: p.id,
          itemName: `${p.name} (${p.strength_or_pack})`,
          unitPriceKobo: p.indicative_price_kobo,
          quantity: reqItem.quantity,
          lineTotalKobo: p.indicative_price_kobo * reqItem.quantity,
        });
      }

      if (requiresPrescriptionValidation && (!prescriptionRef || prescriptionRef.length < 4)) {
        throw new ConflictError(
          'A prescription reference from your prescribing clinician is required to order prescription-only medicines.',
        );
      }

      if (requiresPrescriptionValidation) {
        initialStatus = 'AWAITING_PRESCRIPTION_VERIFICATION';
      } else if (requiresPharmacistConfirmation) {
        initialStatus = 'AWAITING_PHARMACY_CONFIRMATION';
      }
    } else {
      // Restaurant & local business ordering (strictly preserved)
      const menuStmt = db.prepare(
        'SELECT id, name, price_kobo, is_available FROM menu_items WHERE id = ? AND business_id = ? LIMIT 1',
      );
      for (const reqItem of input.items) {
        if (!reqItem.menuItemId) {
          throw new ConflictError('Menu orders must reference valid menu items.');
        }
        const m = menuStmt.get(reqItem.menuItemId, biz.id) as
          | { id: string; name: string; price_kobo: number; is_available: number }
          | undefined;
        if (!m) throw new NotFoundError(`Menu item ${reqItem.menuItemId} does not belong to ${biz.name}.`);
        if (m.is_available !== 1) throw new ConflictError(`${m.name} is currently marked unavailable.`);

        resolvedItems.push({
          menuItemId: m.id,
          pharmacyProductId: null,
          itemName: m.name,
          unitPriceKobo: m.price_kobo,
          quantity: reqItem.quantity,
          lineTotalKobo: m.price_kobo * reqItem.quantity,
        });
      }
    }

    const totals = calculateOrderTotalsKobo({
      lineItems: resolvedItems.map((i) => ({ unitPriceKobo: i.unitPriceKobo, quantity: i.quantity })),
      fulfilmentMethod: input.fulfilmentMethod,
      deliveryArea: input.deliveryArea,
    });

    db.prepare(
      `INSERT INTO orders (
        id, order_number, order_category, order_channel, ussd_session_id,
        customer_id, business_id, fulfilment_method,
        delivery_area, delivery_address, delivery_instructions,
        requires_pharmacist_confirmation, requires_prescription_validation,
        prescription_reference, prescription_verified,
        subtotal_kobo, delivery_fee_kobo, service_fee_kobo, total_kobo,
        status, payment_status, payment_provider, payment_reference, idempotency_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`,
    ).run(
      orderId,
      orderNumber,
      orderCategory,
      orderChannel,
      ussdSessionId,
      customer.id,
      biz.id,
      input.fulfilmentMethod,
      input.deliveryArea,
      input.deliveryAddress,
      input.deliveryInstructions,
      requiresPharmacistConfirmation ? 1 : 0,
      requiresPrescriptionValidation ? 1 : 0,
      prescriptionRef,
      totals.subtotalKobo,
      totals.deliveryFeeKobo,
      totals.serviceFeeKobo,
      totals.totalKobo,
      initialStatus,
      input.paymentProvider,
      paymentReference,
      idempotencyKey,
      nowIso,
      nowIso,
    );

    if (intentId) {
      db.prepare(
        'UPDATE purchase_intents SET user_id = ?, consumed_order_id = ?, consumed_at = ?, updated_at = ? WHERE id = ?',
      ).run(customer.id, orderId, nowIso, nowIso, intentId);
    }

    const itemInsert = db.prepare(
      'INSERT INTO order_items (id, order_id, menu_item_id, pharmacy_product_id, item_name, unit_price_kobo, quantity, line_total_kobo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const item of resolvedItems) {
      itemInsert.run(
        crypto.randomUUID(),
        orderId,
        item.menuItemId,
        item.pharmacyProductId,
        item.itemName,
        item.unitPriceKobo,
        item.quantity,
        item.lineTotalKobo,
      );
    }

    const initialNote = isPharmacy
      ? requiresPrescriptionValidation
        ? 'Lovely! Your pharmacy order is in and queued for pharmacist prescription verification.'
        : requiresPharmacistConfirmation
          ? 'Lovely! Your pharmacy order is in and awaiting pharmacist shelf confirmation.'
          : 'Lovely! Your pharmacy order is in and awaiting payment confirmation.'
      : 'Lovely! Your order is in and awaiting payment verification.';

    db.prepare(
      'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      orderId,
      initialStatus,
      initialNote,
      customer.fullName,
      nowIso,
    );

    db.prepare(
      `INSERT INTO payments (id, order_id, provider, reference, amount_kobo, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'NGN', 'PENDING', ?, ?)`,
    ).run(crypto.randomUUID(), orderId, input.paymentProvider, paymentReference, totals.totalKobo, nowIso, nowIso);

    const fullRow = db
      .prepare(
        `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ?`,
      )
      .get(orderId) as Record<string, unknown>;

    return hydrateOrders([fullRow])[0];
  });

  trackAnalyticsEvent('order_created', customer.role, {
    orderCategory: order.orderCategory,
    fulfilmentMethod: input.fulfilmentMethod,
    totalKobo: order.totalKobo,
  });

  return order;
}

export const createRestaurantOrder = createOrder;

export function listCustomerOrders(customerId: string): OrderRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE o.customer_id = ?
       ORDER BY o.created_at DESC`,
    )
    .all(customerId) as Record<string, unknown>[];
  return hydrateOrders(rows);
}

export function listMerchantOrders(organisationId: string): OrderRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
              b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
       FROM orders o
       JOIN users u ON u.id = o.customer_id
       JOIN businesses b ON b.id = o.business_id
       WHERE b.organisation_id = ?
       ORDER BY CASE WHEN o.status IN (
         'PENDING','AWAITING_PHARMACY_CONFIRMATION','AWAITING_PRESCRIPTION_VERIFICATION',
         'ACCEPTED','PREPARING','READY','READY_FOR_COLLECTION','READY_FOR_DISPATCH','OUT_FOR_DELIVERY'
       ) THEN 0 ELSE 1 END, o.created_at DESC`,
    )
    .all(organisationId) as Record<string, unknown>[];
  return hydrateOrders(rows);
}

export function transitionMerchantOrderStatus(
  merchantUser: AuthUser,
  organisationId: string,
  orderId: string,
  nextStatus: OrderStatus,
  note: string,
  options?: { verifyPrescription?: boolean },
): OrderRecord {
  const nowIso = new Date().toISOString();

  return withTransaction((db) => {
    const row = db
      .prepare(
        `SELECT o.id, o.order_number, o.order_category, o.customer_id, o.status, o.payment_status,
                o.fulfilment_method, o.delivery_area, o.requires_prescription_validation, o.prescription_verified,
                b.organisation_id, b.name as business_name
         FROM orders o
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ? LIMIT 1`,
      )
      .get(orderId) as
      | {
          id: string;
          order_number: string;
          order_category: OrderCategory;
          customer_id: string;
          status: OrderStatus;
          payment_status: PaymentStatus;
          fulfilment_method: FulfilmentMethod;
          delivery_area: string;
          requires_prescription_validation: number;
          prescription_verified: number;
          organisation_id: string;
          business_name: string;
        }
      | undefined;

    if (!row) throw new NotFoundError('Order not found.');
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError('Cannot update another business’s order.');
    }
    if (!canTransitionOrder(row.status, nextStatus)) {
      throw new ConflictError(`Order cannot transition from ${row.status} to ${nextStatus}.`);
    }
    if (nextStatus === 'ACCEPTED' && row.payment_status !== 'PAID') {
      throw new ConflictError('Cannot accept order before payment is verified server-side.');
    }
    if (
      row.status === 'AWAITING_PRESCRIPTION_VERIFICATION' &&
      nextStatus === 'ACCEPTED' &&
      !options?.verifyPrescription
    ) {
      throw new ConflictError(
        'A pharmacist must explicitly verify the customer’s prescription before accepting this order.',
      );
    }
    if (nextStatus === 'REJECTED' && (!note || note.trim().length < 3)) {
      throw new ConflictError('Provide a short reason when declining an order.');
    }

    const markPrescriptionVerified =
      options?.verifyPrescription || row.prescription_verified === 1 ? 1 : 0;

    db.prepare(
      'UPDATE orders SET status = ?, prescription_verified = ?, updated_at = ? WHERE id = ?',
    ).run(nextStatus, markPrescriptionVerified, nowIso, orderId);

    // Restore reserved pharmacy stock if declined or cancelled
    if (row.order_category === 'PHARMACY' && (nextStatus === 'REJECTED' || nextStatus === 'CANCELLED')) {
      const itemsToRestore = db
        .prepare('SELECT pharmacy_product_id, quantity FROM order_items WHERE order_id = ? AND pharmacy_product_id IS NOT NULL')
        .all(orderId) as { pharmacy_product_id: string; quantity: number }[];
      const restoreStmt = db.prepare(
        'UPDATE pharmacy_products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?',
      );
      for (const item of itemsToRestore) {
        restoreStmt.run(item.quantity, nowIso, item.pharmacy_product_id);
      }
    }

    db.prepare(
      'INSERT INTO order_status_history (id, order_id, status, note, actor_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      orderId,
      nextStatus,
      note || `Status updated to ${nextStatus.replace(/_/g, ' ').toLowerCase()}`,
      merchantUser.fullName,
      nowIso,
    );

    if (
      (nextStatus === 'READY' || nextStatus === 'READY_FOR_DISPATCH') &&
      row.fulfilment_method === 'DELIVERY'
    ) {
      assignPartnerDeliveryForOrder(db, orderId, row.delivery_area);
    }
    if (nextStatus === 'OUT_FOR_DELIVERY') {
      db.prepare("UPDATE delivery_requests SET status = 'IN_TRANSIT', updated_at = ? WHERE order_id = ?").run(
        nowIso,
        orderId,
      );
    }
    if (nextStatus === 'DELIVERED') {
      db.prepare(
        "UPDATE delivery_requests SET status = 'DELIVERED', is_approaching_destination = 0, proof_note = COALESCE(proof_note, 'Delivered! Handed to recipient.'), updated_at = ? WHERE order_id = ?",
      ).run(nowIso, orderId);
    }

    const friendlyMsg =
      nextStatus === 'ACCEPTED'
        ? `Good news! ${row.business_name} accepted your order.`
        : nextStatus === 'READY' || nextStatus === 'READY_FOR_COLLECTION' || nextStatus === 'READY_FOR_DISPATCH'
          ? `Almost there. Your order from ${row.business_name} is ready.`
          : nextStatus === 'OUT_FOR_DELIVERY'
            ? `Your order from ${row.business_name} is on its way!`
            : nextStatus === 'DELIVERED'
              ? `Delivered! Hope everything from ${row.business_name} helps you well.`
              : `${row.business_name} updated your order status to ${nextStatus.replace(/_/g, ' ').toLowerCase()}.`;

    createNotificationSafe({
      userId: row.customer_id,
      title: `Order ${row.order_number} update`,
      message: friendlyMsg,
      category: 'ORDER',
    });

    const fullRow = db
      .prepare(
        `SELECT o.*, u.full_name as customer_name, u.phone as customer_phone,
                b.name as business_name, b.slug as business_slug, b.phone as business_phone, b.area as business_area
         FROM orders o
         JOIN users u ON u.id = o.customer_id
         JOIN businesses b ON b.id = o.business_id
         WHERE o.id = ?`,
      )
      .get(orderId) as Record<string, unknown>;

    return hydrateOrders([fullRow])[0];
  });
}
