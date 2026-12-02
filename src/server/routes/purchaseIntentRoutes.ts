import { Router } from 'express';
import { rateLimit } from '../middleware/rateLimit';
import { createPurchaseIntentSchema } from '../../shared/validation';
import {
  createPurchaseIntent,
  refreshExpiredPurchaseIntent,
  revalidatePurchaseIntent,
} from '../services/purchaseIntentService';

export const purchaseIntentRouter = Router();

const intentLimiter = rateLimit({ keyPrefix: 'intent', windowMs: 60_000, maxRequests: 60 });

purchaseIntentRouter.post('/', intentLimiter, (req, res, next) => {
  try {
    const input = createPurchaseIntentSchema.parse(req.body);
    const intent = createPurchaseIntent(
      {
        intentType: input.intentType,
        returnRoute: input.returnRoute,
        businessId: input.businessId,
        businessSlug: input.businessSlug,
        fulfilmentMethod: input.fulfilmentMethod,
        deliveryArea: input.deliveryArea,
        deliveryAddress: input.deliveryAddress,
        deliveryInstructions: input.deliveryInstructions,
        prescriptionReference: input.prescriptionReference,
        paymentProvider: input.paymentProvider,
        items: input.items?.map((i) => ({
          kind: i.kind,
          id: i.id,
          name: i.name,
          subtitle: i.subtitle,
          unitPriceKobo: i.unitPriceKobo,
          quantity: i.quantity,
          imageUrl: i.imageUrl,
        })),
        enquiry: input.enquiry
          ? {
              pharmacyProductId: input.enquiry.pharmacyProductId,
              requestedQuery: input.enquiry.requestedQuery,
              quantityRequested: input.enquiry.quantityRequested,
              customerNote: input.enquiry.customerNote,
              fulfilmentPreference: input.enquiry.fulfilmentPreference,
            }
          : undefined,
      },
      req.authUser,
    );
    res.status(201).json({ intent });
  } catch (err) {
    next(err);
  }
});

purchaseIntentRouter.get('/:id/revalidate', intentLimiter, (req, res, next) => {
  try {
    const result = revalidatePurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

purchaseIntentRouter.post('/:id/refresh', intentLimiter, (req, res, next) => {
  try {
    const result = refreshExpiredPurchaseIntent(String(req.params.id), req.authUser);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
