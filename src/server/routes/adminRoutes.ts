import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth';
import { adminClassifyProductSchema, adminVerifyBusinessSchema } from '../../shared/validation';
import {
  classifyPharmacyProduct,
  getAdminDashboardOverview,
  resolveSupportTicket,
  toggleUserSuspension,
  updateSystemConfiguration,
  verifyOrSuspendBusiness,
} from '../services/adminService';
import { refundOrderPayment } from '../services/paymentService';
import { runPendingBackgroundJobs } from '../services/jobScheduler';

export const adminRouter = Router();

adminRouter.use(requireRole('ADMIN'));

adminRouter.get('/overview', (_req, res) => {
  res.json(getAdminDashboardOverview());
});

adminRouter.post('/pharmacy-products/:id/classify', (req, res, next) => {
  try {
    const input = adminClassifyProductSchema.parse(req.body);
    classifyPharmacyProduct(req.authUser!, String(req.params.id), {
      regulatoryClassification: input.regulatoryClassification,
      listingStatus: input.listingStatus,
      reason: input.reason,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/businesses/:id/verify', (req, res, next) => {
  try {
    const input = adminVerifyBusinessSchema.parse(req.body);
    verifyOrSuspendBusiness(req.authUser!, String(req.params.id), {
      verificationStatus: input.verificationStatus,
      hoursVerified: input.hoursVerified,
      reviewNote: input.reviewNote,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/users/:id/suspend', (req, res, next) => {
  try {
    const { suspended } = z.object({ suspended: z.boolean() }).parse(req.body);
    toggleUserSuspension(req.authUser!, String(req.params.id), suspended);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/tickets/:id/resolve', (req, res, next) => {
  try {
    const input = z
      .object({
        status: z.enum(['IN_PROGRESS', 'RESOLVED']),
        resolutionNote: z.string().trim().min(3).max(400),
      })
      .parse(req.body);
    resolveSupportTicket(req.authUser!, String(req.params.id), input.status, input.resolutionNote);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/orders/:id/refund', (req, res, next) => {
  try {
    const { reason } = z.object({ reason: z.string().trim().min(4).max(240) }).parse(req.body);
    const result = refundOrderPayment(req.authUser!, String(req.params.id), reason);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/config/:key', (req, res, next) => {
  try {
    const { value } = z.object({ value: z.string().trim().min(1).max(120) }).parse(req.body);
    updateSystemConfiguration(req.authUser!, String(req.params.key), value);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/jobs/run-expiry', (_req, res) => {
  const result = runPendingBackgroundJobs();
  res.json(result);
});
