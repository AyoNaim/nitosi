import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { adminClassifyProductSchema, adminVerifyBusinessSchema } from '../../shared/validation';
import {
  classifyPharmacyProduct,
  getAdminDashboardOverview,
  resolveSupportTicket,
  toggleUserSuspension,
  updateSystemConfiguration,
  verifyOrSuspendBusiness,
} from '../services/adminService';
import {
  findInconsistentPaymentRecords,
  getGatewayDiagnostics,
  reconcilePendingPayments,
  refundOrderPayment,
} from '../services/paymentService';
import { runPendingBackgroundJobs } from '../services/jobScheduler';

export const adminRouter = Router();

adminRouter.use(requireRole('ADMIN'));

adminRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    res.json(await getAdminDashboardOverview());
  }),
);

adminRouter.post(
  '/pharmacy-products/:id/classify',
  asyncHandler(async (req, res) => {
    const input = adminClassifyProductSchema.parse(req.body);
    await classifyPharmacyProduct(
      req.authUser!,
      String(req.params.id),
      {
        regulatoryClassification: input.regulatoryClassification,
        listingStatus: input.listingStatus,
        reason: input.reason,
      },
      req.requestId,
    );
    res.json({ ok: true });
  }),
);

adminRouter.post(
  '/businesses/:id/verify',
  asyncHandler(async (req, res) => {
    const input = adminVerifyBusinessSchema.parse(req.body);
    await verifyOrSuspendBusiness(
      req.authUser!,
      String(req.params.id),
      {
        verificationStatus: input.verificationStatus,
        hoursVerified: input.hoursVerified,
        reviewNote: input.reviewNote,
      },
      req.requestId,
    );
    res.json({ ok: true });
  }),
);

adminRouter.post(
  '/users/:id/suspend',
  asyncHandler(async (req, res) => {
    const { suspended } = z.object({ suspended: z.boolean() }).parse(req.body);
    await toggleUserSuspension(req.authUser!, String(req.params.id), suspended, req.requestId);
    res.json({ ok: true });
  }),
);

adminRouter.post(
  '/tickets/:id/resolve',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        status: z.enum(['IN_PROGRESS', 'RESOLVED']),
        resolutionNote: z.string().trim().min(3).max(400),
      })
      .parse(req.body);
    await resolveSupportTicket(req.authUser!, String(req.params.id), input.status, input.resolutionNote, req.requestId);
    res.json({ ok: true });
  }),
);

adminRouter.post(
  '/orders/:id/refund',
  asyncHandler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(4).max(240) }).parse(req.body);
    const result = await refundOrderPayment(req.authUser!, String(req.params.id), reason, req.requestId);
    res.json(result);
  }),
);

adminRouter.patch(
  '/config/:key',
  asyncHandler(async (req, res) => {
    const { value } = z.object({ value: z.string().trim().min(1).max(120) }).parse(req.body);
    await updateSystemConfiguration(req.authUser!, String(req.params.key), value, req.requestId);
    res.json({ ok: true });
  }),
);

adminRouter.post(
  '/jobs/run-expiry',
  asyncHandler(async (_req, res) => {
    const result = await runPendingBackgroundJobs();
    res.json(result);
  }),
);

adminRouter.get(
  '/payments/inconsistent',
  asyncHandler(async (_req, res) => {
    const report = await findInconsistentPaymentRecords();
    res.json(report);
  }),
);

adminRouter.post(
  '/payments/reconcile',
  asyncHandler(async (req, res) => {
    const body = z.object({ limit: z.number().int().min(1).max(100).optional() }).optional().parse(req.body);
    const summary = await reconcilePendingPayments(req.authUser!, {
      limit: body?.limit,
      requestId: req.requestId,
    });
    res.json(summary);
  }),
);

adminRouter.get(
  '/payments/gateway-diagnostics',
  asyncHandler(async (req, res) => {
    const probe = req.query.probe === 'true';
    const diagnostics = await getGatewayDiagnostics({ probe });
    res.json(diagnostics);
  }),
);

