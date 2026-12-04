export type UserRole = 'CUSTOMER' | 'MERCHANT_OWNER' | 'MERCHANT_STAFF' | 'ADMIN';

export type BusinessType = 'PHARMACY' | 'RESTAURANT' | 'LOCAL_BUSINESS';

export type VerificationStatus =
  | 'UNVERIFIED'
  | 'PENDING'
  | 'PENDING_REVIEW'
  | 'VERIFIED'
  | 'REJECTED'
  | 'RESUBMISSION_REQUIRED'
  | 'SUSPENDED';

export type BusinessCategoryChoice =
  | 'PHARMACY'
  | 'RESTAURANT'
  | 'RETAIL'
  | 'OTHER_LOCAL_BUSINESS';

export type AvailabilityConfidence =
  | 'PROVIDER_CONFIRMED'
  | 'AWAITING_CONFIRMATION'
  | 'UNVERIFIED'
  | 'UNAVAILABLE';

export type ProductRegulatoryClassification =
  | 'ELIGIBLE_ORDINARY'
  | 'REQUIRES_PHARMACIST_REVIEW'
  | 'REQUIRES_PRESCRIPTION'
  | 'PROHIBITED_CONTROLLED'
  | 'NOT_APPROVED';

export type ProductListingStatus = 'ACTIVE' | 'PAUSED' | 'PENDING_ADMIN_APPROVAL';

export type EnquiryStatus =
  | 'PENDING'
  | 'RESPONDED'
  | 'CONFIRMED_AVAILABLE'
  | 'UNAVAILABLE'
  | 'EXPIRED'
  | 'CANCELLED';

export type OrderCategory = 'PHARMACY' | 'RESTAURANT';

export type OrderStatus =
  | 'PENDING'
  | 'AWAITING_PHARMACY_CONFIRMATION'
  | 'AWAITING_PRESCRIPTION_VERIFICATION'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'READY_FOR_COLLECTION'
  | 'READY_FOR_DISPATCH'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'PAYMENT_FAILED'
  | 'REFUND_PENDING'
  | 'REFUNDED';

export type PaymentStatus = 'PENDING' | 'INITIALIZED' | 'PAID' | 'FAILED' | 'REFUNDED';

export type DeliveryStatus =
  | 'REQUESTED'
  | 'ASSIGNED'
  | 'PICKED_UP'
  | 'IN_TRANSIT'
  | 'DELIVERED'
  | 'ISSUE_REPORTED';

export type FulfilmentMethod = 'DELIVERY' | 'COLLECTION';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  role: UserRole;
  organisationId: string | null;
  organisationName: string | null;
  defaultArea: string;
  savedAddress: string;
  notifySms: boolean;
  notifyEmail: boolean;
}

export interface BusinessHour {
  dayOfWeek: number; // 0 = Sun ... 6 = Sat
  openTime: string;  // HH:mm
  closeTime: string; // HH:mm
  isClosed: boolean;
}

export interface VerificationPhotoRecord {
  id: string;
  businessId: string;
  verificationId: string | null;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BusinessVerificationRecord {
  id: string;
  businessId: string;
  submittedBusinessName: string;
  submittedCategory: string;
  submittedAddress: string;
  submittedArea: string;
  submittedPhone: string;
  submittedLicenseRef: string;
  submittedPharmacistName: string;
  decisionStatus: VerificationStatus;
  reviewNote: string;
  reviewerId: string | null;
  reviewerEmail?: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  photos: VerificationPhotoRecord[];
}

export interface BusinessSummary {
  id: string;
  organisationId: string;
  slug: string;
  name: string;
  type: BusinessType;
  categoryLabel: string;
  tagline: string;
  description: string;
  verificationStatus: VerificationStatus;
  pcnLicenseRef: string | null;
  superintendentPharmacist: string | null;
  area: string;
  address: string;
  landmark: string;
  latitude: number;
  longitude: number;
  phone: string;
  email: string;
  heroImageUrl: string;
  isFeatured: boolean;
  isDemo: boolean;
  hoursVerified: boolean;
  isOpenNow: boolean;
  hours: BusinessHour[];
  averageResponseMinutes: number | null;
  createdAt?: string;
}

export interface PaginatedBusinessesResponse {
  businesses: BusinessSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface PharmacyProductItem {
  id: string;
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessArea: string;
  businessVerificationStatus: VerificationStatus;
  name: string;
  brand: string;
  genericName: string;
  description: string;
  imageUrl: string | null;
  strengthOrPack: string;
  category: string;
  requiresPharmacistReview: boolean;
  requiresPrescription: boolean;
  regulatoryClassification: ProductRegulatoryClassification;
  listingStatus: ProductListingStatus;
  availabilityConfidence: AvailabilityConfidence;
  indicativePriceKobo: number | null;
  stockQuantity: number;
  lastConfirmedAt: string | null;
  notes: string | null;
}

export interface EnquiryResponseRecord {
  id: string;
  enquiryId: string;
  responderName: string;
  statusSet: EnquiryStatus;
  availabilityConfidence: AvailabilityConfidence;
  quotedPriceKobo: number | null;
  collectionReadyText: string | null;
  eligibleForLocalDelivery: boolean;
  pharmacistNote: string;
  createdAt: string;
}

export interface AvailabilityEnquiryRecord {
  id: string;
  referenceCode: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessPhone: string;
  businessArea: string;
  pharmacyProductId: string | null;
  requestedQuery: string;
  quantityRequested: number;
  customerNote: string;
  fulfilmentPreference: FulfilmentMethod;
  status: EnquiryStatus;
  expiresAt: string;
  respondedAt: string | null;
  createdAt: string;
  updatedAt: string;
  response: EnquiryResponseRecord | null;
}

export interface MenuItemRecord {
  id: string;
  businessId: string;
  menuCategory: string;
  name: string;
  description: string;
  priceKobo: number;
  prepTimeMinutes: number;
  isAvailable: boolean;
  dietaryNote: string | null;
  imageUrl: string | null;
}

export interface OrderItemRecord {
  id: string;
  menuItemId: string | null;
  pharmacyProductId: string | null;
  itemName: string;
  unitPriceKobo: number;
  quantity: number;
  lineTotalKobo: number;
}

export interface OrderStatusHistoryRecord {
  id: string;
  status: OrderStatus;
  note: string;
  actorName: string;
  createdAt: string;
}

export interface DeliveryRecord {
  id: string;
  partnerName: string;
  partnerPhone: string;
  status: DeliveryStatus;
  estimatedMinutes: number;
  isApproachingDestination: boolean;
  proofNote: string | null;
  issueReport: string | null;
  updatedAt: string;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  orderCategory: OrderCategory;
  orderChannel?: 'WEB' | 'USSD';
  customerId: string;
  customerName: string;
  customerPhone: string;
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessPhone: string;
  businessArea: string;
  fulfilmentMethod: FulfilmentMethod;
  deliveryArea: string;
  deliveryAddress: string;
  deliveryInstructions: string;
  requiresPharmacistConfirmation: boolean;
  requiresPrescriptionValidation: boolean;
  prescriptionReference: string | null;
  prescriptionVerified: boolean;
  subtotalKobo: number;
  deliveryFeeKobo: number;
  serviceFeeKobo: number;
  totalKobo: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentProvider: 'FLUTTERWAVE' | 'PAYSTACK';
  paymentReference: string;
  createdAt: string;
  updatedAt: string;
  items: OrderItemRecord[];
  history: OrderStatusHistoryRecord[];
  delivery: DeliveryRecord | null;
}

export interface UniversalSearchResults {
  query: string;
  pharmacyCheckoutEnabled?: boolean;
  pharmacies: BusinessSummary[];
  pharmacyProducts: PharmacyProductItem[];
  restaurants: BusinessSummary[];
  menuItems: (MenuItemRecord & {
    businessName: string;
    businessSlug: string;
    businessArea: string;
    businessVerificationStatus?: VerificationStatus;
  })[];
  localBusinesses: BusinessSummary[];
}

export interface NotificationRecord {
  id: string;
  title: string;
  message: string;
  category: 'ENQUIRY' | 'ORDER' | 'SYSTEM';
  isRead: boolean;
  createdAt: string;
}

export interface SupportTicketRecord {
  id: string;
  referenceCode: string;
  userId: string;
  userName: string;
  subject: string;
  category: 'ENQUIRY_ISSUE' | 'ORDER_DELIVERY' | 'VERIFICATION' | 'PAYMENT' | 'GENERAL';
  description: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED';
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  createdAt: string;
}

export type PurchaseIntentType = 'DIRECT_CHECKOUT' | 'CART_CHECKOUT' | 'PHARMACY_ENQUIRY';

export type SafeReturnRoute =
  | 'home'
  | 'search'
  | 'pharmacies'
  | 'restaurants'
  | 'business-detail'
  | 'account';

export interface PurchaseIntentItemInput {
  kind: 'MENU_ITEM' | 'PHARMACY_PRODUCT';
  id: string;
  name: string;
  subtitle?: string;
  unitPriceKobo: number;
  quantity: number;
  imageUrl?: string | null;
}

export interface PurchaseIntentPayload {
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessType: BusinessType;
  fulfilmentMethod: FulfilmentMethod;
  deliveryArea?: string;
  deliveryAddress?: string;
  deliveryInstructions?: string;
  prescriptionReference?: string;
  paymentProvider?: 'FLUTTERWAVE' | 'PAYSTACK';
  items?: PurchaseIntentItemInput[];
  enquiry?: {
    pharmacyProductId?: string | null;
    requestedQuery: string;
    quantityRequested: number;
    customerNote: string;
    fulfilmentPreference: FulfilmentMethod;
  };
}

export interface RevalidatedIntentItem {
  kind: 'MENU_ITEM' | 'PHARMACY_PRODUCT';
  id: string;
  name: string;
  subtitle: string;
  imageUrl: string | null;
  requestedQuantity: number;
  validatedQuantity: number;
  previousUnitPriceKobo: number;
  liveUnitPriceKobo: number;
  available: boolean;
  maxStock: number;
  requiresPharmacistReview: boolean;
  requiresPrescription: boolean;
  warning: string | null;
}

export interface PurchaseIntentRecord {
  id: string;
  intentType: PurchaseIntentType;
  businessId: string;
  businessSlug: string;
  returnRoute: SafeReturnRoute;
  payload: PurchaseIntentPayload;
  expiresAt: string;
  consumedOrderId: string | null;
  createdAt: string;
}

export interface PurchaseIntentRevalidationResult {
  intent: PurchaseIntentRecord;
  validForCheckout: boolean;
  expired: boolean;
  alreadyCompletedOrder: OrderRecord | null;
  warnings: string[];
  revalidatedItems: RevalidatedIntentItem[];
  totals: {
    subtotalKobo: number;
    deliveryFeeKobo: number;
    serviceFeeKobo: number;
    totalKobo: number;
  } | null;
}

export interface GoogleOAuthStatus {
  configured: boolean;
  callbackPath?: string;
  redirectUri?: string;
  missing?: string[];
  warnings?: string[];
}

