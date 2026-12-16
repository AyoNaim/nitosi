import { Router } from 'express';
import { z } from 'zod';
import {
  createDisposableFundingIntentSchema,
  createPermanentVirtualAccountSchema,
  entityIdSchema,
  verifyKycSchema,
} from '../../shared/validation';
import { requireAuth } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { rateLimit } from '../middleware/rateLimit';
import { issueRealtimeChannelToken } from '../services/realtimeService';
import { payExistingOrderWithWallet } from '../services/walletCheckoutService';
import {
  createDisposableWalletFundingIntent,
  getCustomerWalletOverview,
  getWalletFundingIntentStatus,
  listCustomerWalletTransactions,
  provisionCustomerPermanentVirtualAccount,
  submitCustomerKycVerification,
} from '../services/walletService';

export const walletRouter = Router();

const walletWriteLimiter = rateLimit({ keyPrefix: 'wallet-write', windowMs: 60_000, maxRequests: 20 });
const kycLimiter = rateLimit({ keyPrefix: 'wallet-kyc', windowMs: 60_000, maxRequests: 10 });

walletRouter.use(requireAuth);

walletRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const overview = await getCustomerWalletOverview(req.authUser!);
    res.json(overview);
  }),
);

walletRouter.get(
  '/transactions',
  asyncHandler(async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 40);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 40;
    const transactions = await listCustomerWalletTransactions(req.authUser!.id, limit);
    res.json({ transactions });
  }),
);

walletRouter.post(
  '/realtime-token',
  asyncHandler(async (req, res) => {
    const tokenInfo = await issueRealtimeChannelToken(req.authUser, `user:${req.authUser!.id}`);
    res.json(tokenInfo);
  }),
);

walletRouter.post(
  '/kyc/verify',
  kycLimiter,
  asyncHandler(async (req, res) => {
    const input = verifyKycSchema.parse(req.body);
    const result = await submitCustomerKycVerification(req.authUser!, input, {
      requestId: req.requestId,
    });
    res.json(result);
  }),
);

walletRouter.post(
  '/virtual-accounts/permanent',
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const input = createPermanentVirtualAccountSchema.parse(req.body ?? {});
    const virtualAccount = await provisionCustomerPermanentVirtualAccount(
      req.authUser!,
      input.bankCode,
      { requestId: req.requestId },
    );
    res.status(201).json({ virtualAccount });
  }),
);

walletRouter.post(
  '/funding-intents',
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const input = createDisposableFundingIntentSchema.parse(req.body);
    const fundingIntent = await createDisposableWalletFundingIntent(req.authUser!, input, {
      requestId: req.requestId,
    });
    res.status(201).json({ fundingIntent });
  }),
);

walletRouter.get(
  '/funding-intents/:id',
  asyncHandler(async (req, res) => {
    const status = await getWalletFundingIntentStatus(req.authUser!, String(req.params.id), {
      requestId: req.requestId,
    });
    res.json(status);
  }),
);

walletRouter.post(
  '/pay-order',
  walletWriteLimiter,
  asyncHandler(async (req, res) => {
    const { orderId } = z.object({ orderId: entityIdSchema }).parse(req.body);
    const order = await payExistingOrderWithWallet(req.authUser!, orderId, req.requestId);
    res.json({ order });
  }),
);
