import { z } from 'zod';

export const OSOGBO_AREAS = [
  'All Osogbo',
  'Oke-Fia',
  'Olaiya',
  'Oja Oba',
  'Alekuwodo',
  'Dada Estate',
  'Ring Road / Lameco',
  'Osunjela',
] as const;

const ENTITY_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

export const entityIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier is required')
  .max(128, 'Identifier is too long')
  .regex(ENTITY_ID_REGEX, 'Invalid identifier format');

export const optionalEntityIdSchema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  entityIdSchema.optional(),
) as unknown as z.ZodOptional<z.ZodString>;

export const nullableEntityIdSchema = z.preprocess(
  (val) => (val === null || (typeof val === 'string' && val.trim() === '') ? null : val),
  entityIdSchema.nullable().optional(),
) as unknown as z.ZodOptional<z.ZodNullable<z.ZodString>>;

export const registerCustomerSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name').max(100),
  email: z.string().trim().email('Enter a valid email address'),
  phone: z.string().trim().min(10, 'Enter a valid Nigerian phone number').max(20),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  defaultArea: z.string().trim().min(2).max(60).default('Oke-Fia'),
  savedAddress: z.string().trim().max(240).optional().default(''),
});

export const registerMerchantSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().min(10).max(20),
  password: z.string().min(8).max(128),
  businessName: z.string().trim().min(2, 'Enter business name').max(120),
  businessType: z.enum(['PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS']).default('RESTAURANT'),
  area: z.string().trim().min(2).max(60).optional().default('Oke-Fia'),
  address: z.string().trim().min(3).max(240).optional().default('Osogbo'),
  landmark: z.string().trim().max(160).optional().default(''),
  pcnLicenseRef: z.string().trim().max(80).optional().default(''),
  superintendentPharmacist: z.string().trim().max(100).optional().default(''),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z.union([z.literal(''), z.string().trim().min(10, 'Enter a valid Nigerian phone number').max(20)]),
  defaultArea: z.string().trim().min(2).max(60),
  savedAddress: z.string().trim().max(240),
  notifySms: z.boolean(),
  notifyEmail: z.boolean(),
});

export const createEnquirySchema = z.object({
  businessId: entityIdSchema,
  pharmacyProductId: nullableEntityIdSchema,
  requestedQuery: z.string().trim().min(2, 'Specify the product name or formulation').max(160),
  quantityRequested: z.number().int().min(1).max(20),
  customerNote: z.string().trim().max(320).optional().default(''),
  fulfilmentPreference: z.enum(['COLLECTION', 'DELIVERY']),
});

export const respondEnquirySchema = z.object({
  status: z.enum(['CONFIRMED_AVAILABLE', 'UNAVAILABLE', 'RESPONDED']),
  quotedPriceNaira: z.number().min(0).max(2000000).nullable().optional(),
  collectionReadyText: z.string().trim().max(120).optional().default('Ready within 15 minutes at counter'),
  eligibleForLocalDelivery: z.boolean().default(false),
  pharmacistNote: z.string().trim().min(2, 'Add a short confirmation note').max(400),
});

export const createOrderSchema = z
  .object({
    businessId: entityIdSchema,
    orderCategory: z.enum(['PHARMACY', 'RESTAURANT']).optional(),
    fulfilmentMethod: z.enum(['DELIVERY', 'COLLECTION']),
    deliveryArea: z.string().trim().min(2).max(60),
    deliveryAddress: z.string().trim().min(4, 'Enter your delivery address or collection note').max(240),
    deliveryLatitude: z.number().finite().min(-90).max(90).nullable().optional(),
    deliveryLongitude: z.number().finite().min(-180).max(180).nullable().optional(),
    deliveryInstructions: z.string().trim().max(240).optional().default(''),
    prescriptionReference: z.string().trim().max(160).optional().default(''),
    customerPhone: z.string().trim().min(10, 'Enter a valid Nigerian phone number').max(20).optional(),
    idempotencyKey: z.string().trim().min(8).max(100).optional(),
    intentId: optionalEntityIdSchema,
    paymentProvider: z.enum(['FLUTTERWAVE', 'PAYSTACK', 'WALLET']).default('FLUTTERWAVE'),
    items: z
      .array(
        z
          .object({
            menuItemId: optionalEntityIdSchema,
            pharmacyProductId: optionalEntityIdSchema,
            quantity: z.number().int().min(1).max(25),
          })
          .refine((item) => Boolean(item.menuItemId || item.pharmacyProductId), {
            message: 'Each order item must reference a menu item or pharmacy product',
          }),
      )
      .min(1, 'Add at least one item to your order'),
  })
  .superRefine((val, ctx) => {
    const hasLat = typeof val.deliveryLatitude === 'number';
    const hasLng = typeof val.deliveryLongitude === 'number';
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: hasLat ? ['deliveryLongitude'] : ['deliveryLatitude'],
        message: 'Both deliveryLatitude and deliveryLongitude must be provided together',
      });
      return;
    }
    if (hasLat && hasLng) {
      const lat = val.deliveryLatitude as number;
      const lng = val.deliveryLongitude as number;
      if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['deliveryLatitude'],
          message: 'Delivery coordinates cannot be Null Island (0, 0)',
        });
      }
    }
  });

export const updateOrderStatusSchema = z.object({
  nextStatus: z.enum([
    'AWAITING_PHARMACY_CONFIRMATION',
    'AWAITING_PRESCRIPTION_VERIFICATION',
    'ACCEPTED',
    'PREPARING',
    'READY',
    'READY_FOR_COLLECTION',
    'READY_FOR_DISPATCH',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'REJECTED',
    'CANCELLED',
    'REFUND_PENDING',
    'REFUNDED',
  ]),
  note: z.string().trim().max(240).optional().default(''),
  verifyPrescription: z.boolean().optional(),
});

export const createPharmacyProductSchema = z.object({
  name: z.string().trim().min(2).max(140),
  brand: z.string().trim().max(100).optional().default(''),
  genericName: z.string().trim().max(140).optional().default(''),
  description: z.string().trim().max(400).optional().default(''),
  strengthOrPack: z.string().trim().min(1).max(80),
  category: z.string().trim().min(2).max(80),
  requiresPharmacistReview: z.boolean().default(false),
  availabilityConfidence: z.enum([
    'PROVIDER_CONFIRMED',
    'AWAITING_CONFIRMATION',
    'UNVERIFIED',
    'UNAVAILABLE',
  ]),
  indicativePriceNaira: z.number().min(50).max(2000000).nullable().optional(),
  stockQuantity: z.number().int().min(0).max(5000).default(10),
  notes: z.string().trim().max(240).optional().default(''),
});

export const adminClassifyProductSchema = z.object({
  regulatoryClassification: z.enum([
    'ELIGIBLE_ORDINARY',
    'REQUIRES_PHARMACIST_REVIEW',
    'REQUIRES_PRESCRIPTION',
    'PROHIBITED_CONTROLLED',
    'NOT_APPROVED',
  ]),
  listingStatus: z.enum(['ACTIVE', 'PAUSED', 'PENDING_ADMIN_APPROVAL']),
  reason: z.string().trim().min(3).max(240),
});

export const createMenuItemSchema = z.object({
  menuCategory: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(4).max(280),
  priceNaira: z.number().min(100).max(500000),
  prepTimeMinutes: z.number().int().min(5).max(180).default(20),
  isAvailable: z.boolean().default(true),
  dietaryNote: z.string().trim().max(80).optional().default(''),
});

export const updateBusinessProfileSchema = z.object({
  tagline: z.string().trim().min(4).max(160),
  description: z.string().trim().min(10).max(600),
  phone: z.string().trim().min(10).max(20),
  address: z.string().trim().min(5).max(240),
  landmark: z.string().trim().max(160),
  area: z.string().trim().min(2).max(60),
});

export const updateBusinessHoursSchema = z.object({
  hours: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(0).max(6),
        openTime: z.string().regex(/^\d{2}:\d{2}$/),
        closeTime: z.string().regex(/^\d{2}:\d{2}$/),
        isClosed: z.boolean(),
      }),
    )
    .length(7),
});

export const createSupportTicketSchema = z.object({
  subject: z.string().trim().min(4).max(140),
  category: z.enum(['ENQUIRY_ISSUE', 'ORDER_DELIVERY', 'VERIFICATION', 'PAYMENT', 'GENERAL']),
  description: z.string().trim().min(10).max(800),
});

export const submitBusinessVerificationSchema = z.object({
  businessName: z.string().trim().min(2, 'Enter your business name').max(120),
  businessCategory: z.enum(['PHARMACY', 'RESTAURANT', 'RETAIL', 'OTHER_LOCAL_BUSINESS']),
  address: z.string().trim().min(5, 'Enter your street address or operating location').max(240),
  area: z.string().trim().min(2, 'Select your Osogbo operating area').max(60).default('Oke-Fia'),
  phone: z.string().trim().min(10, 'Enter a valid business phone number').max(20),
  photoIds: z
    .array(entityIdSchema)
    .min(1, 'Upload at least one photograph of your physical business premises')
    .max(5, 'Attach up to 5 photographs'),
  pcnLicenseRef: z.string().trim().max(80).optional().default(''),
  superintendentPharmacist: z.string().trim().max(100).optional().default(''),
});

export const adminVerifyBusinessSchema = z.object({
  verificationStatus: z.enum([
    'VERIFIED',
    'PENDING',
    'PENDING_REVIEW',
    'UNVERIFIED',
    'REJECTED',
    'RESUBMISSION_REQUIRED',
    'SUSPENDED',
  ]),
  hoursVerified: z.boolean().default(true),
  reviewNote: z.string().trim().min(3, 'Enter a review note for audit history').max(300),
});

export const createPurchaseIntentSchema = z.object({
  intentType: z.enum(['DIRECT_CHECKOUT', 'CART_CHECKOUT', 'PHARMACY_ENQUIRY']),
  returnRoute: z
    .enum(['home', 'search', 'pharmacies', 'restaurants', 'business-detail', 'account', 'wallet'])
    .default('business-detail'),
  businessId: entityIdSchema,
  businessSlug: z.string().trim().min(2).max(160),
  fulfilmentMethod: z.enum(['DELIVERY', 'COLLECTION']).default('DELIVERY'),
  deliveryArea: z.string().trim().max(60).optional(),
  deliveryAddress: z.string().trim().max(240).optional(),
  deliveryInstructions: z.string().trim().max(240).optional(),
  prescriptionReference: z.string().trim().max(160).optional(),
  paymentProvider: z.enum(['FLUTTERWAVE', 'PAYSTACK', 'WALLET']).optional(),
  items: z
    .array(
      z.object({
        kind: z.enum(['MENU_ITEM', 'PHARMACY_PRODUCT']),
        id: entityIdSchema,
        name: z.string().trim().min(1).max(160),
        subtitle: z.string().trim().max(160).optional(),
        unitPriceKobo: z.number().int().min(0),
        quantity: z.number().int().min(1).max(25),
        imageUrl: z.string().trim().max(400).nullable().optional(),
      }),
    )
    .optional(),
  enquiry: z
    .object({
      pharmacyProductId: nullableEntityIdSchema,
      requestedQuery: z.string().trim().min(2).max(160),
      quantityRequested: z.number().int().min(1).max(20),
      customerNote: z.string().trim().max(320).default(''),
      fulfilmentPreference: z.enum(['COLLECTION', 'DELIVERY']),
    })
    .optional(),
});

export const otpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit verification code sent to your email');

export const verifyEmailOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  code: otpCodeSchema,
});

export const resendVerificationOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export const forgotPasswordRequestSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
});

export const forgotPasswordVerifySchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  code: otpCodeSchema,
});

export const forgotPasswordResetSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  code: otpCodeSchema,
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url('Invalid Web Push endpoint URL').max(2000),
  keys: z.object({
    p256dh: z.string().trim().min(10).max(500),
    auth: z.string().trim().min(8).max(500),
  }),
});

export const EDITORIAL_ARTICLE_CATEGORIES = [
  'Food delivery',
  'Local restaurants',
  'Pharmacy and medicine delivery',
  'Customer guides',
  'Local guides',
] as const;

export const editorialArticleSectionSchema = z.object({
  heading: z.string().trim().min(3).max(160),
  paragraphs: z.array(z.string().trim().min(10).max(2000)).min(1).max(12),
  bullets: z.array(z.string().trim().min(3).max(400)).max(15).optional(),
});

export const seoFaqItemSchema = z.object({
  question: z.string().trim().min(8).max(220),
  answer: z.string().trim().min(10).max(1000),
});

export const upsertEditorialArticleSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(4)
    .max(140)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  title: z.string().trim().min(10).max(160),
  metaDescription: z.string().trim().min(50).max(180),
  excerpt: z.string().trim().min(20).max(320),
  category: z.enum(EDITORIAL_ARTICLE_CATEGORIES),
  tags: z.array(z.string().trim().min(2).max(50)).max(10).default([]),
  keywords: z.array(z.string().trim().min(2).max(80)).max(12).default([]),
  sections: z.array(editorialArticleSectionSchema).min(2).max(12),
  faqs: z.array(seoFaqItemSchema).max(8).default([]),
  relatedSlugs: z.array(z.string().trim().min(4).max(140)).max(6).default([]),
  featuredImageUrl: z.string().trim().min(1).max(300),
  featuredImageAlt: z.string().trim().min(8).max(220),
  authorName: z.string().trim().min(2).max(80),
  authorRole: z.string().trim().min(2).max(100),
  readingTimeMinutes: z.number().int().min(1).max(45).default(4),
  status: z.enum(['DRAFT', 'PUBLISHED']).default('DRAFT'),
});

export const verifyKycSchema = z.object({
  verificationType: z.enum(['BVN', 'NIN']),
  identifier: z
    .string()
    .trim()
    .regex(/^\d{11}$/, 'Enter a valid 11-digit BVN or NIN'),
  firstName: z.string().trim().min(2, 'Enter your legal first name').max(80),
  middleName: z.string().trim().max(80).optional().default(''),
  lastName: z.string().trim().min(2, 'Enter your legal last name').max(80),
  gender: z.enum(['MALE', 'FEMALE']),
  birthday: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date of birth format'),
  phoneNumber: z.string().trim().min(10, 'Enter a valid Nigerian phone number').max(20),
  consentAccepted: z
    .boolean()
    .refine((val) => val === true, {
      message: 'Confirm your consent to verify your identity with Nítòsí and PayVessel',
    }),
});

export const createPermanentVirtualAccountSchema = z.object({
  bankCode: z.enum(['120001', '999991']).default('120001'),
});

export const createDisposableFundingIntentSchema = z.object({
  amountNaira: z
    .number()
    .min(100, 'Minimum wallet funding amount is ₦100')
    .max(500000, 'Maximum single transfer funding amount is ₦500,000'),
  bankCode: z.enum(['120001', '999991']).optional().default('120001'),
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
});

export const validateMerchantBankAccountSchema = z.object({
  bankCode: z.string().trim().min(3).max(20),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Enter a valid 10-digit Nigerian NUBAN account number'),
});

export const saveMerchantBankAccountSchema = z.object({
  bankCode: z.string().trim().min(3).max(20),
  bankName: z.string().trim().min(2).max(120),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Enter a valid 10-digit Nigerian NUBAN account number'),
  setAsDefault: z.boolean().optional().default(true),
});

export const requestMerchantWithdrawalSchema = z.object({
  bankAccountId: entityIdSchema,
  amountNaira: z
    .number()
    .min(500, 'Minimum payout withdrawal is ₦500')
    .max(5000000, 'Maximum single withdrawal is ₦5,000,000'),
  password: z.string().min(1, 'Enter your account password to confirm payout'),
  narration: z.string().trim().max(120).optional().default(''),
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
});

export const walletOrderRefundSchema = z.object({
  reason: z.string().trim().min(4, 'Provide a refund reason').max(240),
  amountNaira: z.number().min(1).max(5000000).optional(),
  refundDestination: z.enum(['ORIGINAL', 'WALLET']).optional(),
});

export const adminWalletFreezeSchema = z.object({
  frozen: z.boolean(),
  reason: z.string().trim().min(4, 'Provide a clear reason').max(240),
});

export const adminCreateWalletAdjustmentSchema = z.object({
  walletId: entityIdSchema,
  direction: z.enum(['CREDIT', 'DEBIT']),
  amountNaira: z.number().min(1).max(5000000),
  reason: z.string().trim().min(6, 'Provide a detailed audit justification').max(300),
});

export const adminResolveWalletAdjustmentSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().min(4).max(240),
});

export const adminResolveUnmatchedWebhookSchema = z.object({
  targetUserId: entityIdSchema,
  note: z.string().trim().min(4).max(240),
});

