import { Router } from 'express';
import { z } from 'zod';
import { requireMerchantTenant } from '../middleware/auth';
import {
  createMenuItemSchema,
  createPharmacyProductSchema,
  respondEnquirySchema,
  updateBusinessHoursSchema,
  updateBusinessProfileSchema,
  updateOrderStatusSchema,
} from '../../shared/validation';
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
import type { BusinessHour } from '../../shared/types';

export const merchantRouter = Router();

merchantRouter.get('/workspace', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const workspace = getMerchantBusiness(organisationId);
    const enquiries = listMerchantEnquiries(organisationId);
    const orders = listMerchantOrders(organisationId);
    res.json({ ...workspace, enquiries, orders });
  } catch (err) {
    next(err);
  }
});

merchantRouter.patch('/profile', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessProfileSchema.parse(req.body);
    const business = updateMerchantBusinessProfile(organisationId, {
      tagline: input.tagline,
      description: input.description,
      phone: input.phone,
      address: input.address,
      landmark: input.landmark,
      area: input.area,
    });
    res.json({ business });
  } catch (err) {
    next(err);
  }
});

merchantRouter.put('/hours', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = updateBusinessHoursSchema.parse(req.body);
    const business = updateMerchantBusinessHours(organisationId, input.hours as BusinessHour[]);
    res.json({ business });
  } catch (err) {
    next(err);
  }
});

merchantRouter.post('/pharmacy-products', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = createPharmacyProductSchema.parse(req.body);
    const product = upsertMerchantPharmacyProduct(organisationId, {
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
    });
    res.status(201).json({ product });
  } catch (err) {
    next(err);
  }
});

const confidenceSchema = z.object({
  availabilityConfidence: z.enum([
    'PROVIDER_CONFIRMED',
    'AWAITING_CONFIRMATION',
    'UNVERIFIED',
    'UNAVAILABLE',
  ]),
  stockQuantity: z.number().int().min(0).max(5000).optional(),
});

merchantRouter.patch('/pharmacy-products/:id/confidence', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const parsed = confidenceSchema.parse(req.body);
    updatePharmacyProductConfidence(
      organisationId,
      String(req.params.id),
      parsed.availabilityConfidence,
      parsed.stockQuantity,
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

merchantRouter.post('/menu-items', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const input = createMenuItemSchema.parse(req.body);
    const item = createMerchantMenuItem(organisationId, {
      menuCategory: input.menuCategory,
      name: input.name,
      description: input.description,
      priceNaira: input.priceNaira,
      prepTimeMinutes: input.prepTimeMinutes,
      isAvailable: input.isAvailable,
      dietaryNote: input.dietaryNote,
    });
    res.status(201).json({ item });
  } catch (err) {
    next(err);
  }
});

merchantRouter.patch('/menu-items/:id/availability', (req, res, next) => {
  try {
    const { organisationId } = requireMerchantTenant(req);
    const { isAvailable } = z.object({ isAvailable: z.boolean() }).parse(req.body);
    toggleMenuItemAvailability(organisationId, String(req.params.id), isAvailable);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

merchantRouter.post('/enquiries/:id/respond', (req, res, next) => {
  try {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = respondEnquirySchema.parse(req.body);
    const enquiry = respondToEnquiry(user, organisationId, String(req.params.id), {
      status: input.status,
      quotedPriceNaira: input.quotedPriceNaira,
      collectionReadyText: input.collectionReadyText,
      eligibleForLocalDelivery: input.eligibleForLocalDelivery,
      pharmacistNote: input.pharmacistNote,
    });
    res.json({ enquiry });
  } catch (err) {
    next(err);
  }
});

merchantRouter.post('/orders/:id/status', (req, res, next) => {
  try {
    const { user, organisationId } = requireMerchantTenant(req);
    const input = updateOrderStatusSchema.parse(req.body);
    const order = transitionMerchantOrderStatus(
      user,
      organisationId,
      String(req.params.id),
      input.nextStatus,
      input.note,
      { verifyPrescription: input.verifyPrescription },
    );
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

const deliveryUpdateSchema = z.object({
  status: z.enum(['REQUESTED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'ISSUE_REPORTED']),
  isApproachingDestination: z.boolean().optional(),
  proofNote: z.string().trim().max(240).optional(),
  issueReport: z.string().trim().max(240).optional(),
});

merchantRouter.post('/orders/:id/delivery', (req, res, next) => {
  try {
    const { user } = requireMerchantTenant(req);
    const input = deliveryUpdateSchema.parse(req.body);
    updateDeliveryProgress(user, String(req.params.id), input);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
