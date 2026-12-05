import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { rateLimit } from '../middleware/rateLimit';
import {
  initializeOrderPayment,
  verifyAndProcessPaymentWebhook,
} from '../services/paymentService';

export const paymentRouter = Router();

const paymentLimiter = rateLimit({ keyPrefix: 'payment', windowMs: 60_000, maxRequests: 30 });

const initSchema = z.object({
  orderId: z.string().uuid(),
  paymentProvider: z.enum(['FLUTTERWAVE', 'PAYSTACK']).optional(),
});

paymentRouter.post(
  '/initialize',
  requireAuth,
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const { orderId, paymentProvider } = initSchema.parse(req.body);
    const result = await initializeOrderPayment(req.authUser!, orderId, paymentProvider, req.requestId);
    res.json(result);
  }),
);

const webhookSchema = z.object({
  provider: z.enum(['FLUTTERWAVE', 'PAYSTACK']).default('FLUTTERWAVE'),
  eventId: z.string().min(3),
  reference: z.string().min(3),
  amountKobo: z.number().int().positive(),
  gatewayTransactionId: z.string().min(2),
  status: z.enum(['successful', 'failed']),
});

paymentRouter.post(
  '/webhook',
  paymentLimiter,
  asyncHandler(async (req, res) => {
    const body = webhookSchema.parse(req.body);
    const signatureHeader =
      (req.headers['verif-hash'] as string | undefined) ||
      (req.headers['x-paystack-signature'] as string | undefined) ||
      (req.headers['x-nitosi-sandbox-sig'] as string | undefined);

    const rawBody = (req as unknown as { rawBody?: string }).rawBody;

    const result = await verifyAndProcessPaymentWebhook({
      provider: body.provider,
      eventId: body.eventId,
      reference: body.reference,
      amountKobo: body.amountKobo,
      gatewayTransactionId: body.gatewayTransactionId,
      status: body.status,
      signatureHeader,
      rawBody,
      requestId: req.requestId,
    });

    res.json(result);
  }),
);
