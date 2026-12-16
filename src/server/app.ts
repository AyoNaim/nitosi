import express from 'express';
import path from 'node:path';
import { getAllowedCorsOrigins } from './config/env';
import { attachOptionalAuth, requireAuth } from './middleware/auth';
import { asyncHandler, errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { getAuthorizedVerificationPhoto } from './services/verificationService';
import { authRouter } from './routes/authRoutes';
import { publicRouter } from './routes/publicRoutes';
import { enquiryRouter } from './routes/enquiryRoutes';
import { orderRouter } from './routes/orderRoutes';
import { paymentRouter } from './routes/paymentRoutes';
import { merchantRouter } from './routes/merchantRoutes';
import { adminRouter } from './routes/adminRoutes';
import { seoHtmlPageRouter, seoRouter } from './routes/seoRoutes';
import { purchaseIntentRouter } from './routes/purchaseIntentRoutes';
import { ussdRouter } from './routes/ussdRoutes';
import { walletRouter } from './routes/walletRoutes';
import { mountBetterAuthRoutes } from './services/betterAuthBridge';

export interface CreateApiAppOptions {
  mountSsrHtml?: boolean;
  staticDistDir?: string;
}

function isAllowedOrigin(origin: string, req: express.Request, configuredOrigins: Set<string>): boolean {
  try {
    const parsedOrigin = new URL(origin);
    if (configuredOrigins.has(parsedOrigin.origin)) {
      return true;
    }
    const requestHost = (
      (typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
        : null) ||
      req.get('host') ||
      ''
    ).toLowerCase();
    if (requestHost && parsedOrigin.host.toLowerCase() === requestHost) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function createApiApp(options: CreateApiAppOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = new Set(getAllowedCorsOrigins());

  app.use(requestLogger);

  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (origin) {
      res.setHeader('Vary', 'Origin');
      if (isAllowedOrigin(origin, req, allowedOrigins)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Requested-With, X-Request-Id, X-Correlation-Id, X-Admin-Passcode, X-Filename',
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      } else if (req.method === 'OPTIONS') {
        res.status(403).end();
        return;
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  // Basic security headers appropriate for iframe preview and production hosting
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(attachOptionalAuth);

  // Better Auth endpoint mount & session bridge
  mountBetterAuthRoutes(app);

  // SEO endpoints & canonical redirects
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
  app.use('/api/wallet', walletRouter);

  // Private verification photographs: strictly authenticated (Admin OR owning business tenant)
  app.get(
    '/api/verification-photos/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const file = await getAuthorizedVerificationPhoto(req.authUser!, String(req.params.id));
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `inline; filename="${file.filename.replace(/"/g, '')}"`);
      res.send(file.buffer);
    }),
  );

  // Serve manifest cleanly with proper content type and cache headers
  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.resolve(process.cwd(), 'public/manifest.webmanifest'));
  });

  if (options.staticDistDir) {
    app.use(
      express.static(options.staticDistDir, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (filePath.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
  }

  if (options.mountSsrHtml !== false) {
    app.use('/', seoHtmlPageRouter);
  }

  app.use(errorHandler);
  return app;
}
