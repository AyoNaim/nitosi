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

export type PaymentProvider = 'FLUTTERWAVE' | 'PAYSTACK' | 'WALLET';

export type PaymentStatus =
  | 'PENDING'
  | 'INITIALIZED'
  | 'PAID'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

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
  emailVerified?: boolean;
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
  riderId?: string | null;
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
  deliveryLatitude?: number | null;
  deliveryLongitude?: number | null;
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
  paymentProvider: PaymentProvider;
  paymentReference: string;
  refundedKobo?: number;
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
  | 'account'
  | 'wallet';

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
  paymentProvider?: PaymentProvider;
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

export type LocationFreshness = 'LIVE' | 'DELAYED' | 'STALE' | 'UNAVAILABLE';

export interface TrackingCoordinate {
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  headingDegrees: number | null;
  speedMps?: number | null;
  recordedAt: string | null;
}

export interface LiveTrackingRoute {
  provider: 'VALHALLA' | 'OSRM' | 'OSOGBO_FALLBACK';
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][]; // [lng, lat] pairs for GeoJSON LineString
}

export interface LiveOrderTrackingData {
  orderId: string;
  orderNumber: string;
  orderCategory: OrderCategory;
  fulfilmentMethod: FulfilmentMethod;
  orderStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  deliveryStatus: DeliveryStatus | null;
  dispatchCycleStatus: string | null;
  operationalStage:
  | 'AWAITING_PAYMENT'
  | 'AWAITING_VERIFICATION'
  | 'WAITING_FOR_RIDER'
  | 'RIDER_ASSIGNED'
  | 'RIDER_AT_PICKUP'
  | 'PICKED_UP'
  | 'HEADING_TO_DROPOFF'
  | 'ARRIVED_AT_DROPOFF'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'ISSUE_REPORTED';
  operationalLabel: string;
  operationalSubtitle: string;
  estimatedMinutes: number | null;
  lastUpdatedAt: string;
  locationFreshness: LocationFreshness;
  riderLocationIsStale: boolean;
  riderLocationStaleSeconds: number | null;
  pickup: {
    businessName: string;
    businessPhone: string;
    address: string;
    area: string;
    latitude: number;
    longitude: number;
  };
  dropoff: {
    area: string;
    address: string;
    latitude: number;
    longitude: number;
    precision?: 'EXACT' | 'ESTIMATED';
  };
  assignedRider: {
    riderId: string;
    fullName: string;
    phone: string;
    vehicleType: string;
    vehicleModel: string;
    plateNumber: string;
    avatarUrl: string | null;
    location: TrackingCoordinate | null;
  } | null;
  route: LiveTrackingRoute | null;
}

export interface RealtimeChannelTokenResponse {
  mode: 'supabase' | 'ws' | 'polling';
  channel: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  accessToken?: string;
  wsPath?: string;
  expiresInSeconds: number;
}

export interface BusinessOrderAlertRecord {
  id: string;
  eventId: string;
  organisationId: string;
  businessId: string;
  orderId: string;
  orderNumber: string;
  alertType: 'NEW_ORDER' | 'STATUS_UPDATE';
  summaryText: string;
  totalKobo: number;
  fulfilmentMethod: FulfilmentMethod;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface SignupVerificationPendingResponse {
  requiresEmailVerification: true;
  email: string;
  role: UserRole;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  message: string;
}

export type EditorialArticleCategory =
  | 'Food delivery'
  | 'Local restaurants'
  | 'Pharmacy and medicine delivery'
  | 'Customer guides'
  | 'Local guides';

export type EditorialArticleStatus = 'DRAFT' | 'PUBLISHED';

export interface EditorialArticleSection {
  heading: string;
  paragraphs: string[];
  bullets?: string[];
}

export interface SeoFaqItem {
  question: string;
  answer: string;
}

export interface EditorialArticle {
  id: string;
  slug: string;
  title: string;
  metaDescription: string;
  excerpt: string;
  category: EditorialArticleCategory;
  tags: string[];
  keywords: string[];
  sections: EditorialArticleSection[];
  faqs: SeoFaqItem[];
  relatedSlugs: string[];
  featuredImageUrl: string;
  featuredImageAlt: string;
  authorName: string;
  authorRole: string;
  readingTimeMinutes: number;
  status: EditorialArticleStatus;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WalletOwnerType = 'CUSTOMER' | 'BUSINESS' | 'PLATFORM';
export type WalletStatus = 'ACTIVE' | 'FROZEN' | 'CLOSED';

export interface WalletRecord {
  id: string;
  ownerType: WalletOwnerType;
  ownerId: string;
  currency: 'NGN';
  availableBalanceKobo: number;
  pendingBalanceKobo: number;
  reservedBalanceKobo: number;
  status: WalletStatus;
  freezeReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export type VirtualAccountType = 'STATIC' | 'DYNAMIC';
export type VirtualAccountStatus = 'ACTIVE' | 'USED' | 'EXPIRED' | 'CLOSED';
export type KycTier = 'UNVERIFIED' | 'BASIC_9PSB' | 'VERIFIED_BVN' | 'VERIFIED_NIN' | 'VERIFIED_BOTH';

export interface VirtualAccountRecord {
  id: string;
  walletId: string;
  userId: string | null;
  provider: 'PAYVESSEL';
  accountType: VirtualAccountType;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  trackingReference: string;
  status: VirtualAccountStatus;
  kycLevel: string;
  dailyLimitKobo: number | null;
  expectedAmountKobo: number | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type KycVerificationType = 'BVN' | 'NIN';
export type KycVerificationStatus = 'VERIFIED' | 'FAILED' | 'PENDING_REVIEW';

export interface IdentityVerificationSummary {
  id: string;
  verificationType: KycVerificationType;
  maskedIdentifier: string;
  status: KycVerificationStatus;
  providerNameMatch: boolean | null;
  verifiedFirstName: string | null;
  verifiedLastName: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export type WalletFundingStatus =
  | 'PENDING'
  | 'SETTLED'
  | 'PARTIAL_PAID'
  | 'OVERPAID'
  | 'EXPIRED'
  | 'FAILED'
  | 'UNMATCHED';

export interface WalletFundingIntentRecord {
  id: string;
  walletId: string;
  userId: string;
  virtualAccountId: string | null;
  reference: string;
  expectedAmountKobo: number;
  receivedAmountKobo: number;
  settlementAmountKobo: number;
  feeKobo: number;
  status: WalletFundingStatus;
  paymentChannel: string;
  providerTrackingRef: string | null;
  bankCode: string | null;
  bankName: string | null;
  accountNumber: string | null;
  accountName: string | null;
  expiresAt: string | null;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WalletTransactionType =
  | 'FUNDING_CREDIT'
  | 'ORDER_DEBIT'
  | 'REFUND_CREDIT'
  | 'MERCHANT_EARNING_PENDING'
  | 'MERCHANT_SETTLEMENT_RELEASE'
  | 'MERCHANT_REFUND_REVERSAL'
  | 'WITHDRAWAL_RESERVE'
  | 'WITHDRAWAL_FINALIZE'
  | 'WITHDRAWAL_RELEASE'
  | 'ADMIN_ADJUSTMENT_CREDIT'
  | 'ADMIN_ADJUSTMENT_DEBIT';

export type WalletTransactionStatus = 'PENDING' | 'POSTED' | 'REVERSED' | 'FAILED';

export interface WalletTransactionRecord {
  id: string;
  walletId: string;
  transactionType: WalletTransactionType;
  status: WalletTransactionStatus;
  reference: string;
  externalReference: string | null;
  amountKobo: number;
  feeKobo: number;
  netAmountKobo: number;
  direction: 'CREDIT' | 'DEBIT' | 'INTERNAL';
  balanceAfterAvailableKobo: number;
  balanceAfterPendingKobo: number;
  balanceAfterReservedKobo: number;
  orderId: string | null;
  orderNumber?: string | null;
  withdrawalId: string | null;
  fundingIntentId: string | null;
  narration: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CustomerWalletOverview {
  wallet: WalletRecord;
  kyc: {
    tier: KycTier;
    bvnVerified: boolean;
    ninVerified: boolean;
    verifications: IdentityVerificationSummary[];
  };
  permanentAccount: VirtualAccountRecord | null;
  activeDynamicIntent: WalletFundingIntentRecord | null;
  payvesselConfigured: boolean;
  payvesselEnvironment: 'sandbox' | 'production';
  recentTransactions: WalletTransactionRecord[];
}

export interface BankDirectoryItem {
  bankCode: string;
  bankName: string;
  bankShortName: string;
  bankLogoUrl: string | null;
}

export interface MerchantBankAccountRecord {
  id: string;
  organisationId: string;
  businessId: string;
  bankCode: string;
  bankName: string;
  maskedAccountNumber: string;
  accountNumberLast4: string;
  accountName: string;
  verificationStatus: 'VERIFIED' | 'PENDING';
  verifiedAt: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantOrderEarningRecord {
  id: string;
  orderId: string;
  orderNumber: string;
  businessId: string;
  organisationId: string;
  grossSubtotalKobo: number;
  platformCommissionKobo: number;
  netMerchantKobo: number;
  refundedCommissionKobo: number;
  refundedMerchantKobo: number;
  settlementStatus: 'PENDING' | 'RELEASED' | 'REVERSED' | 'PARTIALLY_REVERSED';
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MerchantWithdrawalStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';

export interface MerchantWithdrawalRecord {
  id: string;
  organisationId: string;
  businessId: string;
  walletId: string;
  bankAccountId: string;
  bankName: string;
  bankCode: string;
  maskedAccountNumber: string;
  accountName: string;
  reference: string;
  providerSessionId: string | null;
  amountKobo: number;
  feeKobo: number;
  totalDebitedKobo: number;
  status: MerchantWithdrawalStatus;
  failureReason: string | null;
  narration: string;
  requestedBy: string;
  requestedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface MerchantWalletOverview {
  wallet: WalletRecord;
  settlementPolicy: {
    commissionBps: number;
    withdrawalFeeKobo: number;
    releaseTrigger: string;
  };
  bankAccounts: MerchantBankAccountRecord[];
  earnings: MerchantOrderEarningRecord[];
  withdrawals: MerchantWithdrawalRecord[];
  transactions: WalletTransactionRecord[];
  payvesselConfigured: boolean;
}

export interface WalletAdjustmentRequestRecord {
  id: string;
  walletId: string;
  ownerType: WalletOwnerType;
  ownerLabel: string;
  direction: 'CREDIT' | 'DEBIT';
  amountKobo: number;
  reason: string;
  reference: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  requestedBy: string;
  requestedByEmail: string;
  approvedBy: string | null;
  approvedByEmail: string | null;
  approvalNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AdminWalletFinancialOverview {
  payvesselStatus: {
    configured: boolean;
    webhookConfigured: boolean;
    environment: 'sandbox' | 'production';
    baseUrl: string;
    liveBalance?: {
      availableKobo: number | null;
      ledgerKobo: number | null;
      error: string | null;
    };
  };
  totals: {
    customerAvailableKobo: number;
    merchantAvailableKobo: number;
    merchantPendingKobo: number;
    merchantReservedKobo: number;
    platformLiabilityKobo: number;
    settledFundingVolumeKobo: number;
    completedWithdrawalsKobo: number;
    unbalancedTransactionsCount: number;
  };
  wallets: Array<
    WalletRecord & {
      ownerName: string;
      ownerEmail: string | null;
    }
  >;
  fundingIntents: Array<
    WalletFundingIntentRecord & {
      customerName: string;
      customerEmail: string | null;
    }
  >;
  withdrawals: Array<
    MerchantWithdrawalRecord & {
      businessName: string;
    }
  >;
  webhookEvents: Array<{
    id: string;
    eventId: string;
    eventType: string;
    reference: string;
    trackingReference: string | null;
    amountKobo: number;
    verified: boolean;
    processingStatus: string;
    processingNote: string | null;
    processedAt: string;
  }>;
  adjustments: WalletAdjustmentRequestRecord[];
}

export interface WalletReconciliationReport {
  checkedAt: string;
  healthy: boolean;
  unbalancedJournalTransactions: Array<{
    transactionId: string;
    reference: string;
    debitTotalKobo: number;
    creditTotalKobo: number;
  }>;
  walletLedgerDrifts: Array<{
    walletId: string;
    ownerType: string;
    ownerId: string;
    materializedTotalKobo: number;
    ledgerNetKobo: number;
    driftKobo: number;
  }>;
  unmatchedFundingEvents: Array<{
    id: string;
    reference: string;
    trackingReference: string | null;
    amountKobo: number;
    processingNote: string | null;
    processedAt: string;
  }>;
  stuckWithdrawals: Array<{
    id: string;
    reference: string;
    businessId: string;
    amountKobo: number;
    status: string;
    requestedAt: string;
  }>;
  payvesselBalanceComparison: {
    attempted: boolean;
    availableKobo: number | null;
    ledgerKobo: number | null;
    platformTotalLiabilityKobo: number;
    varianceKobo: number | null;
    error: string | null;
  };
}


