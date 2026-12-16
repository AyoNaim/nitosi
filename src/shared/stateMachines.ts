import type { EnquiryStatus, FulfilmentMethod, OrderStatus } from './types';

export const ENQUIRY_TRANSITIONS: Record<EnquiryStatus, EnquiryStatus[]> = {
  PENDING: ['RESPONDED', 'CONFIRMED_AVAILABLE', 'UNAVAILABLE', 'EXPIRED', 'CANCELLED'],
  RESPONDED: ['CONFIRMED_AVAILABLE', 'UNAVAILABLE', 'EXPIRED', 'CANCELLED'],
  CONFIRMED_AVAILABLE: ['CANCELLED'],
  UNAVAILABLE: [],
  EXPIRED: [],
  CANCELLED: [],
};

export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: [
    'AWAITING_PHARMACY_CONFIRMATION',
    'AWAITING_PRESCRIPTION_VERIFICATION',
    'ACCEPTED',
    'READY_FOR_DISPATCH',
    'REJECTED',
    'CANCELLED',
    'PAYMENT_FAILED',
  ],
  AWAITING_PHARMACY_CONFIRMATION: [
    'AWAITING_PRESCRIPTION_VERIFICATION',
    'ACCEPTED',
    'REJECTED',
    'CANCELLED',
    'REFUND_PENDING',
  ],
  AWAITING_PRESCRIPTION_VERIFICATION: [
    'ACCEPTED',
    'REJECTED',
    'CANCELLED',
    'REFUND_PENDING',
  ],
  PAYMENT_FAILED: [
    'PENDING',
    'AWAITING_PHARMACY_CONFIRMATION',
    'AWAITING_PRESCRIPTION_VERIFICATION',
    'ACCEPTED',
    'READY_FOR_DISPATCH',
    'CANCELLED',
  ],
  ACCEPTED: ['PREPARING', 'READY', 'READY_FOR_COLLECTION', 'READY_FOR_DISPATCH', 'CANCELLED', 'REFUND_PENDING'],
  PREPARING: ['READY', 'READY_FOR_COLLECTION', 'READY_FOR_DISPATCH', 'CANCELLED', 'REFUND_PENDING'],
  READY: ['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'REFUND_PENDING'],
  READY_FOR_COLLECTION: ['DELIVERED', 'CANCELLED', 'REFUND_PENDING'],
  READY_FOR_DISPATCH: ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'REFUND_PENDING'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'REFUND_PENDING'],
  DELIVERED: ['REFUND_PENDING'],
  REJECTED: ['REFUND_PENDING', 'REFUNDED'],
  CANCELLED: ['REFUND_PENDING', 'REFUNDED'],
  REFUND_PENDING: ['REFUNDED'],
  REFUNDED: [],
};

export function canTransitionEnquiry(from: EnquiryStatus, to: EnquiryStatus): boolean {
  return ENQUIRY_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

export const AREA_DELIVERY_FEE_KOBO: Record<string, number> = {
  'Oke-Fia': 70000,
  Olaiya: 70000,
  'Oja Oba': 80000,
  Alekuwodo: 75000,
  'Dada Estate': 85000,
  'Ring Road / Lameco': 95000,
  Osunjela: 110000,
};

export function calculateOrderTotalsKobo(params: {
  lineItems: { unitPriceKobo: number; quantity: number }[];
  fulfilmentMethod: FulfilmentMethod;
  deliveryArea: string;
}): {
  subtotalKobo: number;
  deliveryFeeKobo: number;
  serviceFeeKobo: number;
  totalKobo: number;
} {
  const subtotalKobo = params.lineItems.reduce(
    (sum, item) => sum + item.unitPriceKobo * item.quantity,
    0,
  );
  const deliveryFeeKobo =
    params.fulfilmentMethod === 'DELIVERY'
      ? (AREA_DELIVERY_FEE_KOBO[params.deliveryArea] ?? 90000)
      : 0;
  // Transparent 2.5% platform coordination fee capped at ₦450 (45,000 kobo)
  const serviceFeeKobo = Math.min(45000, Math.round(subtotalKobo * 0.025));
  const totalKobo = subtotalKobo + deliveryFeeKobo + serviceFeeKobo;
  return {
    subtotalKobo,
    deliveryFeeKobo,
    serviceFeeKobo,
    totalKobo,
  };
}
