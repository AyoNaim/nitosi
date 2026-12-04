import express from 'express';
import path from 'node:path';
import { attachOptionalAuth, requireAuth } from './middleware/auth';
import { getAuthorizedVerificationPhoto } from './services/verificationService';
import { errorHandler } from './middleware/errorHandler';
import { authRouter } from './routes/authRoutes';
import { publicRouter } from './routes/publicRoutes';
import { enquiryRouter } from './routes/enquiryRoutes';
import { orderRouter } from './routes/orderRoutes';
import { paymentRouter } from './routes/paymentRoutes';
import { merchantRouter } from './routes/merchantRoutes';
import { adminRouter } from './routes/adminRoutes';
import { seoRouter } from './routes/seoRoutes';
import { purchaseIntentRouter } from './routes/purchaseIntentRoutes';
import { ussdRouter } from './routes/ussdRoutes';

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  // Basic security headers appropriate for iframe preview
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(attachOptionalAuth);

  // SEO endpoints
  app.use('/', seoRouter);

  // Domain API routes
  app.use('/api/auth', authRouter);
  app.use('/api', publicRouter);
  app.use('/api/enquiries', enquiryRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/payments', paymentRouter);
  app.use('/api/merchant', merchantRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/purchase-intents', purchaseIntentRouter);
  app.use('/api/ussd', ussdRouter);

  // Private verification photographs: strictly authenticated (Admin OR owning business tenant)
  app.get('/api/verification-photos/:id', requireAuth, (req, res, next) => {
    try {
      const file = getAuthorizedVerificationPhoto(req.authUser!, String(req.params.id));
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `inline; filename="${file.filename.replace(/"/g, '')}"`);
      res.send(file.buffer);
    } catch (err) {
      next(err);
    }
  });

  // Serve manifest cleanly
  app.get('/manifest.webmanifest', (_req, res) => {
    res.sendFile(path.resolve(process.cwd(), 'public/manifest.webmanifest'));
  });

  app.use(errorHandler);
  return app;
}
