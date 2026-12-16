import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import {
  adminClassifyProductSchema,
  adminCreateWalletAdjustmentSchema,
  adminResolveUnmatchedWebhookSchema,
  adminResolveWalletAdjustmentSchema,
  adminVerifyBusinessSchema,
  adminWalletFreezeSchema,
  upsertEditorialArticleSchema,
  walletOrderRefundSchema,
} from '../../shared/validation';
import {
  listEditorialArticles,
  updateEditorialArticleStatus,
  upsertEditorialArticle,
} from '../services/editorialService';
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
import {
  adminCreateWalletAdjustmentRequest,
  adminResolveUnmatchedWebhookEvent,
  adminResolveWalletAdjustmentRequest,
  adminToggleWalletFreeze,
  getAdminWalletFinancialOverview,
  runWalletAndPayVesselReconciliation,
} from '../services/reconciliationService';
import { refreshMerchantWithdrawalStatus } from '../services/merchantPayoutService';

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
    const input = walletOrderRefundSchema.parse(req.body);
    const amountKobo =
      input.amountNaira !== undefined ? Math.round(input.amountNaira * 100) : undefined;
    const result = await refundOrderPayment(
      req.authUser!,
      String(req.params.id),
      input.reason,
      req.requestId,
      { amountKobo, refundDestination: input.refundDestination },
    );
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

adminRouter.get(
  '/guides',
  asyncHandler(async (_req, res) => {
    const articles = await listEditorialArticles({ includeDrafts: true, limit: 200 });
    res.json({ articles });
  }),
);

adminRouter.post(
  '/guides',
  asyncHandler(async (req, res) => {
    const input = upsertEditorialArticleSchema.parse(req.body);
    const article = await upsertEditorialArticle(req.authUser!, input, undefined, req.requestId);
    res.status(201).json({ article });
  }),
);

adminRouter.put(
  '/guides/:id',
  asyncHandler(async (req, res) => {
    const input = upsertEditorialArticleSchema.parse(req.body);
    const article = await upsertEditorialArticle(
      req.authUser!,
      input,
      String(req.params.id),
      req.requestId,
    );
    res.json({ article });
  }),
);

adminRouter.patch(
  '/guides/:id/status',
  asyncHandler(async (req, res) => {
    const { status } = z.object({ status: z.enum(['DRAFT', 'PUBLISHED']) }).parse(req.body);
    const article = await updateEditorialArticleStatus(
      req.authUser!,
      String(req.params.id),
      status,
      req.requestId,
    );
    res.json({ article });
  }),
);

adminRouter.get(
  '/wallets/overview',
  asyncHandler(async (req, res) => {
    const includeLiveBalance = req.query.liveBalance === 'true';
    const overview = await getAdminWalletFinancialOverview({
      includeLiveBalance,
      requestId: req.requestId,
    });
    res.json(overview);
  }),
);

adminRouter.post(
  '/wallets/:id/freeze',
  asyncHandler(async (req, res) => {
    const input = adminWalletFreezeSchema.parse(req.body);
    const wallet = await adminToggleWalletFreeze(
      req.authUser!,
      String(req.params.id),
      input,
      req.requestId,
    );
    res.json({ wallet });
  }),
);

adminRouter.post(
  '/wallets/adjustments',
  asyncHandler(async (req, res) => {
    const input = adminCreateWalletAdjustmentSchema.parse(req.body);
    const adjustment = await adminCreateWalletAdjustmentRequest(
      req.authUser!,
      input,
      req.requestId,
    );
    res.status(201).json({ adjustment });
  }),
);

adminRouter.post(
  '/wallets/adjustments/:id/resolve',
  asyncHandler(async (req, res) => {
    const input = adminResolveWalletAdjustmentSchema.parse(req.body);
    const adjustment = await adminResolveWalletAdjustmentRequest(
      req.authUser!,
      String(req.params.id),
      input,
      req.requestId,
    );
    res.json({ adjustment });
  }),
);

adminRouter.post(
  '/wallets/reconcile',
  asyncHandler(async (req, res) => {
    const report = await runWalletAndPayVesselReconciliation(req.authUser!, {
      requestId: req.requestId,
    });
    res.json(report);
  }),
);

adminRouter.post(
  '/payvessel/webhooks/:id/resolve',
  asyncHandler(async (req, res) => {
    const input = adminResolveUnmatchedWebhookSchema.parse(req.body);
    const result = await adminResolveUnmatchedWebhookEvent(
      req.authUser!,
      String(req.params.id),
      input,
      req.requestId,
    );
    res.json(result);
  }),
);

adminRouter.post(
  '/withdrawals/:id/refresh',
  asyncHandler(async (req, res) => {
    const withdrawal = await refreshMerchantWithdrawalStatus(
      req.authUser!,
      String(req.params.id),
      undefined,
      { requestId: req.requestId },
    );
    res.json({ withdrawal });
  }),
);


