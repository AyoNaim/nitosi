import { Router } from 'express';
import { requireRole } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { createEnquirySchema } from '../../shared/validation';
import {
  cancelCustomerEnquiry,
  createAvailabilityEnquiry,
  listCustomerEnquiries,
} from '../services/pharmacyService';

export const enquiryRouter = Router();

const enquiryLimiter = rateLimit({ keyPrefix: 'enquiry', windowMs: 60_000, maxRequests: 20 });

enquiryRouter.get('/mine', requireRole('CUSTOMER'), (req, res) => {
  const enquiries = listCustomerEnquiries(req.authUser!.id);
  res.json({ enquiries });
});

enquiryRouter.post('/', requireRole('CUSTOMER'), enquiryLimiter, (req, res, next) => {
  try {
    const input = createEnquirySchema.parse(req.body);
    const enquiry = createAvailabilityEnquiry(req.authUser!, {
      businessId: input.businessId,
      pharmacyProductId: input.pharmacyProductId,
      requestedQuery: input.requestedQuery,
      quantityRequested: input.quantityRequested,
      customerNote: input.customerNote,
      fulfilmentPreference: input.fulfilmentPreference,
    });
    res.status(201).json({ enquiry });
  } catch (err) {
    next(err);
  }
});

enquiryRouter.post('/:id/cancel', requireRole('CUSTOMER'), (req, res, next) => {
  try {
    const enquiry = cancelCustomerEnquiry(req.authUser!.id, String(req.params.id));
    res.json({ enquiry });
  } catch (err) {
    next(err);
  }
});
