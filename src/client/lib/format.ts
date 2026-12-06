import type {
  AvailabilityConfidence,
  EnquiryStatus,
  OrderRecord,
  OrderStatus,
  ProductListingStatus,
  ProductRegulatoryClassification,
  VerificationStatus,
} from '../../shared/types';

export function formatNairaFromKobo(kobo: number | null | undefined): string {
  if (kobo === null || kobo === undefined) return 'Confirm with pharmacy';
  const naira = kobo / 100;
  return `₦${naira.toLocaleString('en-NG', {
    minimumFractionDigits: naira % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatWatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getDayLabel(dayOfWeek: number): string {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dayOfWeek] || 'Day';
}

export function describeConfidence(c: AvailabilityConfidence): {
  label: string;
  helper: string;
  toneClass: string;
} {
  switch (c) {
    case 'PROVIDER_CONFIRMED':
      return {
        label: 'Provider-confirmed',
        helper: 'Directly verified by dispensing team',
        toneClass: 'text-[#2C4A2B]',
      };
    case 'AWAITING_CONFIRMATION':
      return {
        label: 'Awaiting confirmation',
        helper: 'Submit an enquiry for live shelf check',
        toneClass: 'text-[#8C4D30]',
      };
    case 'UNAVAILABLE':
      return {
        label: 'Currently unavailable',
        helper: 'Out of stock at last check',
        toneClass: 'text-[#7A2E2E]',
      };
    default:
      return {
        label: 'Unverified availability',
        helper: 'Never assumed in stock — confirm first',
        toneClass: 'text-[#45443F]',
      };
  }
}

export function describeRegulatoryClassification(
  classification: ProductRegulatoryClassification,
  listingStatus?: ProductListingStatus,
): {
  label: string;
  helper: string;
  toneClass: string;
  orderable: boolean;
} {
  if (classification === 'PROHIBITED_CONTROLLED') {
    return {
      label: 'Restricted / Controlled',
      helper: 'Controlled substance — blocked from online checkout by safety policy.',
      toneClass: 'text-[#7A2E2E]',
      orderable: false,
    };
  }
  if (classification === 'NOT_APPROVED' || listingStatus === 'PENDING_ADMIN_APPROVAL') {
    return {
      label: 'Awaiting Safety Review',
      helper: 'Not yet approved for online checkout. Submit an availability enquiry instead.',
      toneClass: 'text-[#45443F]',
      orderable: false,
    };
  }
  if (listingStatus === 'PAUSED') {
    return {
      label: 'Paused Listing',
      helper: 'Temporarily paused from online checkout.',
      toneClass: 'text-[#45443F]',
      orderable: false,
    };
  }
  if (classification === 'REQUIRES_PRESCRIPTION') {
    return {
      label: 'Prescription Required',
      helper: 'Requires prescription reference & superintendent pharmacist verification before dispatch.',
      toneClass: 'text-[#8C4D30]',
      orderable: true,
    };
  }
  if (classification === 'REQUIRES_PHARMACIST_REVIEW') {
    return {
      label: 'Pharmacist Confirmation',
      helper: 'Licensed pharmacy staff confirm suitability and shelf stock before packing.',
      toneClass: 'text-[#8C4D30]',
      orderable: true,
    };
  }
  return {
    label: 'OTC Eligible',
    helper: 'Approved for direct online ordering from verified Osogbo pharmacies.',
    toneClass: 'text-[#2C4A2B]',
    orderable: true,
  };
}

export function describeVerification(v: VerificationStatus): {
  label: string;
  toneClass: string;
} {
  switch (v) {
    case 'VERIFIED':
      return { label: 'Verified Osogbo provider', toneClass: 'text-[#2C4A2B]' };
    case 'PENDING':
    case 'PENDING_REVIEW':
      return { label: 'Verification under review', toneClass: 'text-[#8C4D30]' };
    case 'RESUBMISSION_REQUIRED':
      return { label: 'Resubmission required', toneClass: 'text-[#8C4D30]' };
    case 'REJECTED':
      return { label: 'Verification declined', toneClass: 'text-[#7A2E2E]' };
    case 'SUSPENDED':
      return { label: 'Suspended listing', toneClass: 'text-[#7A2E2E]' };
    case 'UNVERIFIED':
    default:
      return { label: 'Not verified yet', toneClass: 'text-[#45443F]' };
  }
}

export function describeEnquiryStatus(status: EnquiryStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Awaiting pharmacy response';
    case 'RESPONDED':
      return 'Pharmacy responded';
    case 'CONFIRMED_AVAILABLE':
      return 'Confirmed available';
    case 'UNAVAILABLE':
      return 'Unavailable at branch';
    case 'EXPIRED':
      return 'Response window expired';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

export function describeOrderStatus(status: OrderStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Order placed';
    case 'AWAITING_PHARMACY_CONFIRMATION':
      return 'Awaiting pharmacy confirmation';
    case 'AWAITING_PRESCRIPTION_VERIFICATION':
      return 'Prescription check in progress';
    case 'ACCEPTED':
      return 'Accepted';
    case 'PREPARING':
      return 'Preparing & packing';
    case 'READY':
      return 'Ready for handoff';
    case 'READY_FOR_COLLECTION':
      return 'Ready for pickup';
    case 'READY_FOR_DISPATCH':
      return 'Ready for rider pickup';
    case 'OUT_FOR_DELIVERY':
      return 'Out for delivery';
    case 'DELIVERED':
      return 'Delivered';
    case 'REJECTED':
      return 'Declined by provider';
    case 'CANCELLED':
      return 'Cancelled';
    case 'PAYMENT_FAILED':
      return 'Payment failed';
    case 'REFUND_PENDING':
      return 'Refund pending';
    case 'REFUNDED':
      return 'Refunded';
  }
}

export function isSafeHttpsCheckoutUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    return new URL(rawUrl.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isOrderNearDestination(order: OrderRecord): boolean {
  return order.status === 'OUT_FOR_DELIVERY' && order.delivery?.isApproachingDestination === true;
}

export function getConsumerDeliveryHeadline(order: OrderRecord): {
  headline: string;
  subtitle: string;
  isNear: boolean;
} {
  if (isOrderNearDestination(order)) {
    return {
      headline: 'Your order wà nítòsí!',
      subtitle: `${order.delivery?.partnerName || 'Your rider'} is just around the corner in ${order.deliveryArea}. Keep your phone handy.`,
      isNear: true,
    };
  }

  if (order.paymentStatus === 'FAILED' || order.status === 'PAYMENT_FAILED') {
    return {
      headline: 'Payment was not completed',
      subtitle: 'No funds were captured. Your order stays saved so you can retry payment anytime.',
      isNear: false,
    };
  }

  if (
    (order.paymentStatus === 'PENDING' || order.paymentStatus === 'INITIALIZED') &&
    order.status !== 'CANCELLED' &&
    order.status !== 'REJECTED' &&
    order.status !== 'REFUNDED' &&
    order.status !== 'REFUND_PENDING'
  ) {
    const providerLabel = order.paymentProvider === 'PAYSTACK' ? 'Paystack' : 'Flutterwave';
    return {
      headline:
        order.paymentStatus === 'INITIALIZED'
          ? 'Payment session started — complete checkout'
          : 'Order saved — awaiting payment',
      subtitle:
        order.paymentStatus === 'INITIALIZED'
          ? `Finish paying with ${providerLabel} or verify payment below so ${order.businessName} can receive your order.`
          : `Complete payment so ${order.businessName} can receive and prepare your order.`,
      isNear: false,
    };
  }

  switch (order.status) {
    case 'PENDING':
      return {
        headline: 'Order placed — payment confirmed',
        subtitle: `${order.businessName} has received your order and is reviewing it now.`,
        isNear: false,
      };
    case 'AWAITING_PRESCRIPTION_VERIFICATION':
      return {
        headline: 'Pharmacist reviewing your prescription',
        subtitle: `Licensed dispensing staff at ${order.businessName} are checking Rx ref ${order.prescriptionReference || 'submitted'} before packing.`,
        isNear: false,
      };
    case 'AWAITING_PHARMACY_CONFIRMATION':
      return {
        headline: 'Sent to the pharmacy counter',
        subtitle: `${order.businessName} is confirming live shelf availability and suitability.`,
        isNear: false,
      };
    case 'ACCEPTED':
      return {
        headline: `Confirmed by ${order.businessName}`,
        subtitle:
          order.orderCategory === 'PHARMACY'
            ? 'Pharmacist approved your items and queued your pack.'
            : 'Kitchen accepted your order and is warming up the grill.',
        isNear: false,
      };
    case 'PREPARING':
      return {
        headline: order.orderCategory === 'PHARMACY' ? 'Carefully packing your items' : 'Preparing your meal fresh',
        subtitle: `Being prepared at ${order.businessName} (${order.businessArea}).`,
        isNear: false,
      };
    case 'READY':
    case 'READY_FOR_COLLECTION':
      return {
        headline: order.fulfilmentMethod === 'COLLECTION' ? 'Ready for your pickup' : 'Packed & waiting for rider',
        subtitle:
          order.fulfilmentMethod === 'COLLECTION'
            ? `Head over to ${order.businessName} (${order.businessArea}) to collect.`
            : 'Awaiting rider collection at the counter.',
        isNear: false,
      };
    case 'READY_FOR_DISPATCH':
      return {
        headline: 'Ready for rider pickup',
        subtitle: `${order.delivery?.partnerName || 'Local dispatch'} has been assigned to collect your order.`,
        isNear: false,
      };
    case 'OUT_FOR_DELIVERY':
      return {
        headline: 'Your order is on its way!',
        subtitle: `${order.delivery?.partnerName || 'Partner dispatch'} picked up your order and is heading toward ${order.deliveryArea}.`,
        isNear: false,
      };
    case 'DELIVERED':
      return {
        headline: 'Delivered! Stay well.',
        subtitle: 'Handed over safely. Reach out anytime if you need help.',
        isNear: false,
      };
    case 'REJECTED':
      return {
        headline: 'Order declined by provider',
        subtitle: 'Stock was restored and Nítòsí Operations can process any refund promptly.',
        isNear: false,
      };
    case 'CANCELLED':
      return {
        headline: 'Order cancelled',
        subtitle: 'This order is no longer active.',
        isNear: false,
      };
    case 'REFUND_PENDING':
    case 'REFUNDED':
      return {
        headline: order.status === 'REFUNDED' ? 'Refund completed' : 'Refund in progress',
        subtitle: 'Checked and logged by Nítòsí Operations.',
        isNear: false,
      };
  }
}
