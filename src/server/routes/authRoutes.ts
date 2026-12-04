import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/client';
import {
  clearSessionCookie,
  hashPassword,
  loadAuthUserById,
  rejectIfAuthenticated,
  requireAuth,
  revokeAuthSession,
  setSessionCookie,
  signAuthToken,
  verifyPassword,
} from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../middleware/errorHandler';
import {
  createSupportTicketSchema,
  loginSchema,
  registerCustomerSchema,
  registerMerchantSchema,
  updateProfileSchema,
} from '../../shared/validation';
import { rebuildSearchIndex } from '../db/seed';
import { createNotificationSafe } from '../services/jobScheduler';
import {
  createGoogleAuthUrl,
  exchangeGoogleHandoff,
  getGoogleOAuthDiagnostics,
  getGoogleRedirectUri,
  handleGoogleCallback,
} from '../services/googleAuthService';

export const authRouter = Router();

const authLimiter = rateLimit({ keyPrefix: 'auth', windowMs: 60_000, maxRequests: 30 });

authRouter.post('/register', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'register a new customer account');
    const input = registerCustomerSchema.parse(req.body);
    const db = getDb();
    const existing = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(input.email);
    if (existing) {
      throw new ConflictError('An account with this email already exists.');
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (
        id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'CUSTOMER', ?, ?, ?, ?)`,
    ).run(
      id,
      input.email.toLowerCase(),
      hashPassword(input.password),
      input.fullName,
      input.phone,
      input.defaultArea,
      input.savedAddress,
      nowIso,
      nowIso,
    );

    createNotificationSafe({
      userId: id,
      title: 'Welcome to Nítòsí Osogbo',
      message: 'You can now track pharmacy orders, availability enquiries, and neighbourhood kitchen deliveries.',
      category: 'SYSTEM',
    });

    const user = loadAuthUserById(id)!;
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/register-merchant', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'register a new business account');
    const input = registerMerchantSchema.parse(req.body);
    const nowIso = new Date().toISOString();

    const result = withTransaction((db) => {
      const existing = db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(input.email);
      if (existing) {
        throw new ConflictError('An account with this email already exists.');
      }

      const userId = crypto.randomUUID();
      const orgId = crypto.randomUUID();
      const bizId = crypto.randomUUID();
      const baseSlug = input.businessName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      const slug = `${baseSlug || 'business'}-${crypto.randomInt(100, 999)}`;

      db.prepare(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'MERCHANT_OWNER', ?, '', ?, ?)`,
      ).run(userId, input.email.toLowerCase(), hashPassword(input.password), input.fullName, input.phone, input.area, nowIso, nowIso);

      db.prepare('INSERT INTO organisations (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run(
        orgId,
        input.businessName,
        `${slug}-org`,
        nowIso,
      );

      db.prepare(
        "INSERT INTO organisation_memberships (id, organisation_id, user_id, role, created_at) VALUES (?, ?, ?, 'MERCHANT_OWNER', ?)",
      ).run(crypto.randomUUID(), orgId, userId, nowIso);

      const defaultHero =
        input.businessType === 'PHARMACY'
          ? '/images/pharm_oluyole_store.jpg'
          : input.businessType === 'RESTAURANT'
            ? '/images/rest_oriolokun_dining.jpg'
            : '/images/local_odua_botanical.jpg';

      // Newly registered businesses ALWAYS start UNVERIFIED and are hidden from public discovery
      // until verification details + premises photographs are submitted and approved by an admin.
      db.prepare(
        `INSERT INTO businesses (
          id, organisation_id, slug, name, type, category_label, tagline, description,
          verification_status, pcn_license_ref, superintendent_pharmacist,
          area, address, landmark, latitude, longitude, phone, email, hero_image_url,
          is_featured, hours_verified, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UNVERIFIED', ?, ?, ?, ?, ?, 7.7710, 4.5560, ?, ?, ?, 0, 0, ?, ?)`,
      ).run(
        bizId,
        orgId,
        slug,
        input.businessName,
        input.businessType,
        input.businessType === 'PHARMACY'
          ? 'Community Pharmacy'
          : input.businessType === 'RESTAURANT'
            ? 'Independent Kitchen'
            : 'Local Business',
        'Newly registered Osogbo business awaiting verification.',
        'Complete business verification from your dashboard to go live in public discovery.',
        input.pcnLicenseRef || null,
        input.superintendentPharmacist || null,
        input.area,
        input.address,
        input.landmark,
        input.phone,
        input.email.toLowerCase(),
        defaultHero,
        nowIso,
        nowIso,
      );

      for (let day = 0; day < 7; day++) {
        db.prepare(
          'INSERT INTO business_hours (id, business_id, day_of_week, open_time, close_time, is_closed) VALUES (?, ?, ?, ?, ?, 0)',
        ).run(crypto.randomUUID(), bizId, day, '08:30', '20:30');
      }

      rebuildSearchIndex(db);
      return userId;
    });

    const user = loadAuthUserById(result)!;
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.status(201).json({ token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'sign into a different account');
    const input = loginSchema.parse(req.body);
    const db = getDb();
    const row = db
      .prepare('SELECT id, password_hash, is_suspended FROM users WHERE email = ? LIMIT 1')
      .get(input.email.toLowerCase()) as { id: string; password_hash: string | null; is_suspended: number } | undefined;

    if (!row || !row.password_hash || !verifyPassword(input.password, row.password_hash)) {
      throw new UnauthorizedError('Invalid email or password.');
    }
    if (row.is_suspended === 1) {
      throw new ForbiddenError('This account has been suspended by Nítòsí Operations.');
    }

    const user = loadAuthUserById(row.id);
    if (!user) throw new UnauthorizedError('Unable to load account.');
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/admin/status', (_req, res) => {
  const db = getDb();
  const countRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'ADMIN'").get() as { c: number };
  const passcodeConfigured = Boolean(process.env.NITOSI_ADMIN_PASSCODE?.trim());
  res.json({
    hasClaimedAdmin: countRow.c > 0,
    passcodeConfigured,
  });
});

const adminClaimOrLoginSchema = z.object({
  email: z.string().trim().email(),
  fullName: z.string().trim().min(2).max(100).optional(),
  password: z.string().min(8).max(128),
});

authRouter.post('/admin/claim', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'sign into operations admin');
    const input = adminClaimOrLoginSchema.parse(req.body);
    const envPasscode = process.env.NITOSI_ADMIN_PASSCODE?.trim();
    const db = getDb();

    // If env passcode is configured, verify against it (overrides claimed fallback)
    if (envPasscode) {
      const passBuf = Buffer.from(input.password, 'utf8');
      const envBuf = Buffer.from(envPasscode, 'utf8');
      if (passBuf.length !== envBuf.length || !crypto.timingSafeEqual(passBuf, envBuf)) {
        throw new UnauthorizedError('Invalid operations passcode.');
      }

      let adminRow = db
        .prepare("SELECT id FROM users WHERE role = 'ADMIN' AND email = ? LIMIT 1")
        .get(input.email.toLowerCase()) as { id: string } | undefined;

      if (!adminRow) {
        const id = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
           VALUES (?, ?, ?, ?, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', ?, ?)`,
        ).run(id, input.email.toLowerCase(), hashPassword(input.password), input.fullName || 'Nítòsí Operations Lead', nowIso, nowIso);
        adminRow = { id };
      }

      const user = loadAuthUserById(adminRow.id)!;
      const token = signAuthToken(user.id, user.role);
      setSessionCookie(req, res, token);
      res.json({ token, user });
      return;
    }

    // First-run atomic bootstrap if no admin claimed yet
    const userId = withTransaction((txDb) => {
      const existingAdmin = txDb
        .prepare("SELECT id, email, password_hash FROM users WHERE role = 'ADMIN' LIMIT 1")
        .get() as { id: string; email: string; password_hash: string | null } | undefined;

      if (existingAdmin) {
        if (
          existingAdmin.email.toLowerCase() !== input.email.toLowerCase() ||
          !existingAdmin.password_hash ||
          !verifyPassword(input.password, existingAdmin.password_hash)
        ) {
          throw new UnauthorizedError('Operations console already claimed. Sign in with the claimed administrator credentials.');
        }
        return existingAdmin.id;
      }

      const emailConflict = txDb
        .prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
        .get(input.email.toLowerCase());
      if (emailConflict) {
        throw new ConflictError('Use a dedicated operations email not already registered as a customer or merchant.');
      }

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      txDb.prepare(
        `INSERT INTO users (id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at)
         VALUES (?, ?, ?, ?, '+234 800 000 0000', 'ADMIN', 'Oke-Fia', '', ?, ?)`,
      ).run(
        id,
        input.email.toLowerCase(),
        hashPassword(input.password),
        input.fullName || 'Nítòsí Operations Administrator',
        nowIso,
        nowIso,
      );
      return id;
    });

    const user = loadAuthUserById(userId)!;
    const token = signAuthToken(user.id, user.role);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/session', (req, res) => {
  res.json({
    authenticated: Boolean(req.authUser),
    user: req.authUser ?? null,
  });
});

authRouter.post('/logout', (req, res) => {
  revokeAuthSession(req.authSessionId);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.authUser });
});

authRouter.patch('/me', requireAuth, (req, res, next) => {
  try {
    const input = updateProfileSchema.parse(req.body);
    const db = getDb();
    db.prepare(
      `UPDATE users
       SET full_name = ?, phone = ?, default_area = ?, saved_address = ?, notify_sms = ?, notify_email = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.fullName,
      input.phone,
      input.defaultArea,
      input.savedAddress,
      input.notifySms ? 1 : 0,
      input.notifyEmail ? 1 : 0,
      new Date().toISOString(),
      req.authUser!.id,
    );
    res.json({ user: loadAuthUserById(req.authUser!.id) });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/notifications', requireAuth, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, title, message, category, is_read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30')
    .all(req.authUser!.id) as {
    id: string;
    title: string;
    message: string;
    category: 'ENQUIRY' | 'ORDER' | 'SYSTEM';
    is_read: number;
    created_at: string;
  }[];

  res.json({
    notifications: rows.map((r) => ({
      id: r.id,
      title: r.title,
      message: r.message,
      category: r.category,
      isRead: r.is_read === 1,
      createdAt: r.created_at,
    })),
  });
});

authRouter.post('/notifications/read-all', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.authUser!.id);
  res.json({ ok: true });
});

authRouter.get('/support-tickets', requireAuth, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.authUser!.id);
  res.json({ tickets: rows });
});

authRouter.post('/support-tickets', requireAuth, (req, res, next) => {
  try {
    const input = createSupportTicketSchema.parse(req.body);
    const db = getDb();
    const id = crypto.randomUUID();
    const ref = `TKT-OSG-${crypto.randomInt(1000, 9999)}`;
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO support_tickets (id, reference_code, user_id, subject, category, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)`,
    ).run(id, ref, req.authUser!.id, input.subject, input.category, input.description, nowIso, nowIso);

    res.status(201).json({
      ticket: {
        id,
        referenceCode: ref,
        subject: input.subject,
        category: input.category,
        description: input.description,
        status: 'OPEN',
        createdAt: nowIso,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/google/status', (req, res) => {
  const diag = getGoogleOAuthDiagnostics();
  res.json({
    configured: diag.configured,
    callbackPath: '/api/auth/google/callback',
    redirectUri: getGoogleRedirectUri(req),
    missing: diag.missing,
    warnings: diag.warnings,
  });
});

authRouter.get('/google/url', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'sign in with Google');
    const returnRoute = typeof req.query.returnRoute === 'string' ? req.query.returnRoute : 'home';
    const intentId = typeof req.query.intentId === 'string' ? req.query.intentId : null;
    const flowMode = req.query.flowMode === 'redirect' ? 'redirect' : 'popup';
    const redirectUri = getGoogleRedirectUri(req);
    const data = createGoogleAuthUrl({
      redirectUri,
      returnRoute,
      intentId,
      flowMode,
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

function renderGoogleCallbackHtml(payload: Record<string, unknown>, fallbackRelativeUrl: string): string {
  const safePayload = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeFallback = JSON.stringify(fallbackRelativeUrl).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Signing in to Nítòsí...</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #EDE9DF; color: #22221F; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      .card { max-width: 380px; border: 1px solid rgba(34,34,31,.2); background: #F5F2EA; padding: 24px; }
    </style>
  </head>
  <body>
    <div class="card">
      <p>Completing Google sign-in for Nítòsí...</p>
    </div>
    <script>
      (function () {
        var data = ${safePayload};
        var fallbackUrl = ${safeFallback};
        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(data, '*');
            window.close();
            return;
          } catch (e) {}
        }
        window.location.replace(fallbackUrl);
      })();
    </script>
  </body>
</html>`;
}

authRouter.get(['/google/callback', '/google/callback/'], async (req, res) => {
  const outcome = await handleGoogleCallback({
    code: typeof req.query.code === 'string' ? req.query.code : undefined,
    state: typeof req.query.state === 'string' ? req.query.state : undefined,
    error: typeof req.query.error === 'string' ? req.query.error : undefined,
  });

  if (outcome.status === 'SUCCESS') {
    const qs = new URLSearchParams({
      google_auth_code: outcome.handoffCode,
      view: outcome.returnRoute,
    });
    if (outcome.intentId) qs.set('intent', outcome.intentId);
    res
      .status(200)
      .type('html')
      .send(
        renderGoogleCallbackHtml(
          {
            type: 'NITOSI_GOOGLE_AUTH_SUCCESS',
            code: outcome.handoffCode,
            intentId: outcome.intentId,
            returnRoute: outcome.returnRoute,
          },
          `/?${qs.toString()}`,
        ),
      );
    return;
  }

  if (outcome.status === 'CANCELLED') {
    const qs = new URLSearchParams({
      google_auth_cancelled: '1',
      view: outcome.returnRoute,
    });
    if (outcome.intentId) qs.set('intent', outcome.intentId);
    res
      .status(200)
      .type('html')
      .send(
        renderGoogleCallbackHtml(
          {
            type: 'NITOSI_GOOGLE_AUTH_CANCELLED',
            intentId: outcome.intentId,
            returnRoute: outcome.returnRoute,
            message: outcome.message,
          },
          `/?${qs.toString()}`,
        ),
      );
    return;
  }

  const qs = new URLSearchParams({
    google_auth_error: outcome.message,
    view: outcome.returnRoute,
  });
  if (outcome.intentId) qs.set('intent', outcome.intentId);
  res
    .status(200)
    .type('html')
    .send(
      renderGoogleCallbackHtml(
        {
          type: 'NITOSI_GOOGLE_AUTH_ERROR',
          intentId: outcome.intentId,
          returnRoute: outcome.returnRoute,
          message: outcome.message,
        },
        `/?${qs.toString()}`,
      ),
    );
});

const exchangeSchema = z.object({
  code: z.string().trim().min(4).max(256),
});

authRouter.post('/google/exchange', authLimiter, (req, res, next) => {
  try {
    rejectIfAuthenticated(req, 'complete another Google sign-in');
    const { code } = exchangeSchema.parse(req.body);
    const result = exchangeGoogleHandoff(code);
    setSessionCookie(req, res, result.token);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

