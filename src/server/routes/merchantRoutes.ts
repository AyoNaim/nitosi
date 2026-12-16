import express, { Router } from 'express';
import { z } from 'zod';
import { requireMerchantTenant } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import {
  createMenuItemSchema,
  createPharmacyProductSchema,
  pushSubscriptionSchema,
  requestMerchantWithdrawalSchema,
  respondEnquirySchema,
  saveMerchantBankAccountSchema,
  submitBusinessVerificationSchema,
  updateBusinessHoursSchema,
  updateBusinessProfileSchema,
  updateOrderStatusSchema,
  validateMerchantBankAccountSchema,
} from '../../shared/validation';
import { getDb } from '../db/client';
import { ForbiddenError, NotFoundError } from '../middleware/errorHandler';
import { acknowledgeBusinessOrderAlert, listBusinessOrderAlerts } from '../services/businessAlertService';
import {
  getPublicVapidStatus,
  removePushSubscription,
  savePushSubscription,
} from '../services/pushNotificationService';
import { issueRealtimeChannelToken } from '../services/realtimeService';
import { retryOrderDispatch } from '../services/dispatchService';
import {
  createMerchantMenuItem,
  getMerchantBusiness,
  toggleMenuItemAvailability,
  updateMerchantBusinessHours,
  updateMerchantBusinessProfile,
  updatePharmacyProductConfidence,
  upsertMerchantPharmacyProduct,
} from '../services/merchantService';
import { listMerchantEnquiries, respondToEnquiry } from '../services/pharmacyService';
import { listMerchantOrders, transitionMerchantOrderStatus } from '../services/orderService';
import { updateDeliveryProgress } from '../services/deliveryService';
import {
  getMerchantVerificationWorkspace,
  removeBusinessVerificationPhoto,
  submitBusinessVerification,
  uploadBusinessVerificationPhoto,
} from '../services/verificationService';
import { MAX_VERIFICATION_IMAGE_BYTES } from '../services/storageService';
import { validatePayVesselBankAccount } from '../services/payvesselClient';
import {
  getMerchantWalletOverview,
  getSupportedNigerianBanks,
  refreshMerchantWithdrawalStatus,
  removeMerchantBankAccount,
  requestMerchantWithdrawal,
  setDefaultMerchantBankAccount,
  validateAndSaveMerchantBankAccount,
} from '../services/merchantPayoutService';
import type { BusinessHour } from '../../shared/types';

export const merchantRouter = Router();

const verificationWriteLimiter = rateLimit({
  keyPrefix: 'merchant-verify',
  windowMs: 60_000,
  maxRequests: 25,
});

merchantRouter.get(
  '/workspace',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const [workspace, enquiries, orders] = await Promise.all([
      getMerchantBusiness(organisationId),
      listMerchantEnquiries(organisationId),
      listMerchantOrders(organisationId),
    ]);
    res.json({ ...workspace, enquiries, orders });
  }),
);

merchantRouter.get(
  '/verification',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    res.json(await getMerchantVerificationWorkspace(organisationId));
  }),
);

merchantRouter.post(
  '/verification/photos',
  verificationWriteLimiter,
  express.raw({
    type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
    limit: MAX_VERIFICATION_IMAGE_BYTES + 1024,
  }),
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new AppError(
        400,
        'INVALID_IMAGE_UPLOAD',
        'Upload a valid JPEG, PNG, or WebP photograph (up to 5 MB).',
      );
    }
    const rawName = req.headers['x-filename'];
    const filename =
      typeof rawName === 'string' && rawName.trim()
        ? decodeURIComponent(rawName.trim())
        : 'premises.jpg';

    const photo = await uploadBusinessVerificationPhoto({
      organisationId,
      userId: user.id,
      buffer: req.body,
      declaredMimeType: typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined,
      originalFilename: filename,
    });
    res.status(201).json({ photo });
  }),
);

merchantRouter.delete(
  '/verification/photos/:id',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    await removeBusinessVerificationPhoto(organisationId, String(req.params.id));
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/verification',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = submitBusinessVerificationSchema.parse(req.body);
    const verification = await submitBusinessVerification({
      organisationId,
      userId: user.id,
      userEmail: user.email,
      userRole: user.role,
      requestId: req.requestId,
      input,
    });
    const workspace = await getMerchantBusiness(organisationId);
    res.status(200).json({ verification, business: workspace.business });
  }),
);

merchantRouter.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessProfileSchema.parse(req.body);
    const business = await updateMerchantBusinessProfile(organisationId, {
      tagline: input.tagline,
      description: input.description,
      phone: input.phone,
      address: input.address,
      landmark: input.landmark,
      area: input.area,
    });
    res.json({ business });
  }),
);

merchantRouter.put(
  '/hours',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessHoursSchema.parse(req.body);
    const business = await updateMerchantBusinessHours(organisationId, input.hours as BusinessHour[]);
    res.json({ business });
  }),
);

merchantRouter.post(
  '/pharmacy-products',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = createPharmacyProductSchema.parse(req.body);
    const product = await upsertMerchantPharmacyProduct(
      organisationId,
      {
        name: input.name,
        brand: input.brand,
        genericName: input.genericName,
        description: input.description,
        strengthOrPack: input.strengthOrPack,
        category: input.category,
        requiresPharmacistReview: input.requiresPharmacistReview,
        availabilityConfidence: input.availabilityConfidence,
        indicativePriceNaira: input.indicativePriceNaira,
        stockQuantity: input.stockQuantity,
        notes: input.notes,
      },
      user,
      req.requestId,
    );
    res.status(201).json({ product });
  }),
);

const confidenceSchema = z.object({
  availabilityConfidence: z.enum([
    'PROVIDER_CONFIRMED',
    'AWAITING_CONFIRMATION',
    'UNVERIFIED',
    'UNAVAILABLE',
  ]),
  stockQuantity: z.number().int().min(0).max(5000).optional(),
});

merchantRouter.patch(
  '/pharmacy-products/:id/confidence',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const parsed = confidenceSchema.parse(req.body);
    await updatePharmacyProductConfidence(
      organisationId,
      String(req.params.id),
      parsed.availabilityConfidence,
      parsed.stockQuantity,
      user,
      req.requestId,
    );
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/menu-items',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = createMenuItemSchema.parse(req.body);
    const item = await createMerchantMenuItem(
      organisationId,
      {
        menuCategory: input.menuCategory,
        name: input.name,
        description: input.description,
        priceNaira: input.priceNaira,
        prepTimeMinutes: input.prepTimeMinutes,
        isAvailable: input.isAvailable,
        dietaryNote: input.dietaryNote,
      },
      user,
      req.requestId,
    );
    res.status(201).json({ item });
  }),
);

merchantRouter.patch(
  '/menu-items/:id/availability',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const { isAvailable } = z.object({ isAvailable: z.boolean() }).parse(req.body);
    await toggleMenuItemAvailability(organisationId, String(req.params.id), isAvailable, user, req.requestId);
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/enquiries/:id/respond',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = respondEnquirySchema.parse(req.body);
    const enquiry = await respondToEnquiry(user, organisationId, String(req.params.id), {
      status: input.status,
      quotedPriceNaira: input.quotedPriceNaira,
      collectionReadyText: input.collectionReadyText,
      eligibleForLocalDelivery: input.eligibleForLocalDelivery,
      pharmacistNote: input.pharmacistNote,
    });
    res.json({ enquiry });
  }),
);

merchantRouter.post(
  '/orders/:id/status',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = updateOrderStatusSchema.parse(req.body);
    const order = await transitionMerchantOrderStatus(
      user,
      organisationId,
      String(req.params.id),
      input.nextStatus,
      input.note,
      { verifyPrescription: input.verifyPrescription, requestId: req.requestId },
    );
    res.json({ order });
  }),
);

const deliveryUpdateSchema = z.object({
  status: z.enum(['REQUESTED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'ISSUE_REPORTED']),
  isApproachingDestination: z.boolean().optional(),
  proofNote: z.string().trim().max(240).optional(),
  issueReport: z.string().trim().max(240).optional(),
});

merchantRouter.post(
  '/orders/:id/delivery',
  asyncHandler(async (req, res) => {
    const { user } = requireMerchantTenant(req);
    const input = deliveryUpdateSchema.parse(req.body);
    await updateDeliveryProgress(user, String(req.params.id), input);
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/orders/:id/retry-dispatch',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const orderId = String(req.params.id);
    const row = await getDb().queryOne<{ id: string; organisation_id: string }>(
      `SELECT o.id, b.organisation_id
       FROM orders o
       JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 LIMIT 1`,
      [orderId],
    );
    if (!row) throw new NotFoundError('Order not found.');
    if (row.organisation_id !== organisationId) {
      throw new ForbiddenError('Cannot retry dispatch for another business’s order.');
    }
    const result = await retryOrderDispatch(orderId, req.requestId);
    res.json(result);
  }),
);

merchantRouter.get(
  '/alerts',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const unacknowledgedOnly = req.query.unacknowledged === 'true';
    const since = typeof req.query.since === 'string' && req.query.since.trim() ? req.query.since.trim() : undefined;
    const alerts = await listBusinessOrderAlerts(organisationId, { unacknowledgedOnly, since });
    res.json({ alerts });
  }),
);

merchantRouter.post(
  '/alerts/:id/ack',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await acknowledgeBusinessOrderAlert(organisationId, String(req.params.id), user.id);
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/realtime-token',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const tokenInfo = await issueRealtimeChannelToken(user, `org:${organisationId}`);
    res.json(tokenInfo);
  }),
);

merchantRouter.get(
  '/push/vapid-key',
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    res.json(getPublicVapidStatus());
  }),
);

merchantRouter.post(
  '/push/subscribe',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = pushSubscriptionSchema.parse(req.body);
    await savePushSubscription({
      userId: user.id,
      organisationId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
    });
    res.status(201).json({ ok: true });
  }),
);

merchantRouter.post(
  '/push/unsubscribe',
  asyncHandler(async (req, res) => {
    const { user } = requireMerchantTenant(req);
    const { endpoint } = z.object({ endpoint: z.string().url().max(2000) }).parse(req.body);
    await removePushSubscription(user.id, endpoint);
    res.json({ ok: true });
  }),
);

merchantRouter.get(
  '/wallet',
  asyncHandler(async (req, res) => {
    const { organisationId } = requireMerchantTenant(req);
    const overview = await getMerchantWalletOverview(organisationId);
    res.json(overview);
  }),
);

merchantRouter.get(
  '/banks',
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    const banks = await getSupportedNigerianBanks({ requestId: req.requestId });
    res.json({ banks });
  }),
);

merchantRouter.post(
  '/bank-accounts/validate',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    requireMerchantTenant(req);
    const input = validateMerchantBankAccountSchema.parse(req.body);
    const validated = await validatePayVesselBankAccount(input, { requestId: req.requestId });
    res.json({ validated });
  }),
);

merchantRouter.post(
  '/bank-accounts',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = saveMerchantBankAccountSchema.parse(req.body);
    const bankAccount = await validateAndSaveMerchantBankAccount(user, organisationId, input, {
      requestId: req.requestId,
    });
    res.status(201).json({ bankAccount });
  }),
);

merchantRouter.patch(
  '/bank-accounts/:id/default',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await setDefaultMerchantBankAccount(user, organisationId, String(req.params.id), req.requestId);
    res.json({ ok: true });
  }),
);

merchantRouter.delete(
  '/bank-accounts/:id',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    await removeMerchantBankAccount(user, organisationId, String(req.params.id), req.requestId);
    res.json({ ok: true });
  }),
);

merchantRouter.post(
  '/withdrawals',
  verificationWriteLimiter,
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = requestMerchantWithdrawalSchema.parse(req.body);
    const withdrawal = await requestMerchantWithdrawal(user, organisationId, input, {
      requestId: req.requestId,
    });
    res.status(201).json({ withdrawal });
  }),
);

merchantRouter.get(
  '/withdrawals/:id/status',
  asyncHandler(async (req, res) => {
    const { user, organisationId } = requireMerchantTenant(req);
    const withdrawal = await refreshMerchantWithdrawalStatus(
      user,
      String(req.params.id),
      organisationId,
      { requestId: req.requestId },
    );
    res.json({ withdrawal });
  }),
);

