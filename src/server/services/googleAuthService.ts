import crypto from 'node:crypto';
import type { Request } from 'express';
import { getDb, withTransaction } from '../db/client';
import { loadAuthUserById, signAuthToken } from '../middleware/auth';
import { AppError, ConflictError, ForbiddenError, UnauthorizedError } from '../middleware/errorHandler';
import type { AuthUser, SafeReturnRoute } from '../../shared/types';
import { createNotificationSafe } from './jobScheduler';
import { trackAnalyticsEvent } from './analyticsService';

const ALLOWED_RETURN_ROUTES = new Set<SafeReturnRoute>([
  'home',
  'search',
  'pharmacies',
  'restaurants',
  'business-detail',
  'account',
]);

export function normalizeSafeReturnRoute(raw?: string | null): SafeReturnRoute {
  if (raw && ALLOWED_RETURN_ROUTES.has(raw as SafeReturnRoute)) {
    return raw as SafeReturnRoute;
  }
  return 'home';
}

export function getGoogleOAuthDiagnostics(): {
  configured: boolean;
  missing: string[];
  warnings: string[];
} {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  const missing: string[] = [];
  const warnings: string[] = [];

  if (!clientId || clientId === 'MY_GOOGLE_CLIENT_ID') {
    missing.push('GOOGLE_CLIENT_ID');
  } else if (!clientId.endsWith('.apps.googleusercontent.com')) {
    warnings.push('GOOGLE_CLIENT_ID does not end with .apps.googleusercontent.com — verify Web application client ID.');
  }

  if (!clientSecret || clientSecret === 'MY_GOOGLE_CLIENT_SECRET') {
    missing.push('GOOGLE_CLIENT_SECRET');
  }

  if (process.env.VITE_GOOGLE_CLIENT_SECRET) {
    warnings.push('Remove VITE_GOOGLE_CLIENT_SECRET immediately — OAuth secrets must remain strictly server-side.');
  }

  return {
    configured: missing.length === 0,
    missing,
    warnings,
  };
}

export function getGoogleOAuthCredentials(): { clientId: string; clientSecret: string } | null {
  const diag = getGoogleOAuthDiagnostics();
  if (!diag.configured) return null;
  return {
    clientId: process.env.GOOGLE_CLIENT_ID!.trim(),
    clientSecret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
  };
}

export function isGoogleOAuthConfigured(): boolean {
  return getGoogleOAuthDiagnostics().configured;
}

export function logGoogleOAuthStartupDiagnostics(): void {
  const diag = getGoogleOAuthDiagnostics();
  const isProd = process.env.NODE_ENV === 'production';
  const appUrl = process.env.APP_URL?.trim();
  if (!diag.configured) {
    const level = isProd ? console.warn : console.info;
    level(
      `[Nitosi Auth] Google Sign-In disabled cleanly: missing ${diag.missing.join(', ')}. ` +
        'Configure both Web OAuth 2.0 credentials on the server and add /api/auth/google/callback to Google Cloud Console Authorized Redirect URIs.',
    );
  } else {
    console.info(
      `[Nitosi Auth] Google Sign-In configured (callback path: /api/auth/google/callback${
        appUrl && appUrl !== 'MY_APP_URL' ? `, APP_URL: ${appUrl}` : ''
      }).`,
    );
  }
  for (const w of diag.warnings) {
    console.warn(`[Nitosi Auth] Warning: ${w}`);
  }
}

function isTrustedRequestHost(host: string): boolean {
  const hostname = host.split(':')[0]?.toLowerCase() || '';
  if (!hostname || hostname === '0.0.0.0') return false;
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.run.app') ||
    hostname.endsWith('.vercel.app')
  ) {
    return true;
  }
  const vercelHosts = [
    process.env.VERCEL_URL?.trim(),
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim(),
  ].filter(Boolean) as string[];
  for (const vh of vercelHosts) {
    if (vh.toLowerCase() === hostname) {
      return true;
    }
  }
  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== 'MY_APP_URL') {
    try {
      if (new URL(envAppUrl).hostname.toLowerCase() === hostname) {
        return true;
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }
  return false;
}

export function getGoogleRedirectUri(req: Request): string {
  const explicitRedirect = process.env.GOOGLE_REDIRECT_URI?.trim();
  if (explicitRedirect) {
    try {
      const parsed = new URL(explicitRedirect);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        if (!parsed.pathname || parsed.pathname === '/') {
          return `${parsed.origin}/api/auth/google/callback`;
        }
        return parsed.toString();
      }
    } catch {
      // Ignore invalid override and fall back
    }
  }

  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const host = forwardedHost || req.get('host') || '';

  if (host && isTrustedRequestHost(host)) {
    const isLocal = host.startsWith('127.0.0.1') || host.startsWith('localhost');
    const proto = forwardedProto || (isLocal ? req.protocol || 'http' : 'https');
    return `${proto}://${host}/api/auth/google/callback`;
  }

  const envAppUrl = process.env.APP_URL?.trim();
  if (envAppUrl && envAppUrl !== 'MY_APP_URL') {
    try {
      const parsed = new URL(envAppUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.origin}/api/auth/google/callback`;
      }
    } catch {
      // Fall back to local host
    }
  }

  return 'http://127.0.0.1:3000/api/auth/google/callback';
}

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture?: string;
}

export interface GoogleOAuthDeps {
  fetchFn?: typeof fetch;
  verifyIdTokenFn?: (idToken: string, expectedNonce: string, expectedClientId: string) => Promise<VerifiedGoogleIdentity>;
}

interface GoogleJwk extends crypto.JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let cachedGoogleJwks: { keys: GoogleJwk[]; expiresAt: number } | null = null;

async function fetchGoogleJwks(fetchFn: typeof fetch, forceRefresh = false): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedGoogleJwks && Date.now() < cachedGoogleJwks.expiresAt) {
    return cachedGoogleJwks.keys;
  }

  const res = await fetchFn(GOOGLE_JWKS_URL, { method: 'GET' });
  if (!res.ok) {
    throw new UnauthorizedError('Unable to retrieve Google public signing keys for token verification.');
  }
  const body = (await res.json()) as { keys?: GoogleJwk[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new UnauthorizedError('Google returned an empty JWKS keyset.');
  }

  let ttlMs = 60 * 60 * 1000;
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  if (maxAgeMatch) {
    const secs = Number(maxAgeMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      ttlMs = Math.min(secs * 1000, 6 * 60 * 60 * 1000);
    }
  }

  cachedGoogleJwks = { keys: body.keys, expiresAt: Date.now() + ttlMs };
  return body.keys;
}

export function clearGoogleJwksCache(): void {
  cachedGoogleJwks = null;
}

function decodeJwtSegment(segment: string, label: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new UnauthorizedError(`Unable to parse Google identity token ${label}.`);
  }
}

export async function verifyGoogleIdTokenWithJwks(
  idToken: string,
  expectedNonce: string,
  expectedClientId: string,
  fetchFn: typeof fetch = fetch,
): Promise<VerifiedGoogleIdentity> {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new UnauthorizedError('Invalid Google identity token format received.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeJwtSegment(headerB64, 'header');
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new UnauthorizedError('Unsupported Google identity token signing algorithm or missing key ID.');
  }

  let keys = await fetchGoogleJwks(fetchFn, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(fetchFn, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new UnauthorizedError('Google signing key for identity token could not be found.');
  }

  let signatureValid = false;
  try {
    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(signatureB64, 'base64url');
    signatureValid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    throw new UnauthorizedError('Google identity token signature verification failed.');
  }

  const claims = decodeJwtSegment(payloadB64, 'claims');
  const iss = String(claims.iss || '');
  if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') {
    throw new UnauthorizedError('Untrusted Google token issuer.');
  }

  const aud = String(claims.aud || '');
  if (aud !== expectedClientId) {
    throw new UnauthorizedError('Google token audience mismatch.');
  }

  const exp = Number(claims.exp || 0);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) {
    throw new UnauthorizedError('Google identity token has expired.');
  }

  const nonce = String(claims.nonce || '');
  if (!nonce || nonce !== expectedNonce) {
    throw new UnauthorizedError('Google authentication nonce check failed.');
  }

  const sub = String(claims.sub || '').trim();
  const email = String(claims.email || '').trim().toLowerCase();
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  if (!sub || !email) {
    throw new UnauthorizedError('Google account did not return a valid email identity.');
  }

  return {
    sub,
    email,
    emailVerified,
    name: String(claims.name || email.split('@')[0] || 'Nítòsí Customer').trim(),
    picture: claims.picture ? String(claims.picture) : undefined,
  };
}

export function createGoogleAuthUrl(params: {
  redirectUri: string;
  returnRoute?: string | null;
  intentId?: string | null;
  flowMode?: 'popup' | 'redirect';
}): { url: string; state: string } {
  const diag = getGoogleOAuthDiagnostics();
  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    throw new AppError(
      503,
      'GOOGLE_AUTH_UNCONFIGURED',
      `Google Sign-In is not configured (${diag.missing.join(', ')} missing on the server). Use email sign-in or configure server OAuth credentials.`,
    );
  }

  const db = getDb();
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAtIso = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  const safeRoute = normalizeSafeReturnRoute(params.returnRoute);
  let validIntentId: string | null = null;
  if (params.intentId) {
    const intentRow = db.prepare('SELECT id FROM purchase_intents WHERE id = ? LIMIT 1').get(params.intentId) as
      | { id: string }
      | undefined;
    if (intentRow) validIntentId = intentRow.id;
  }

  db.prepare(
    `INSERT INTO oauth_states (
      state, nonce, code_verifier, redirect_uri, return_route, intent_id, flow_mode, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    state,
    nonce,
    codeVerifier,
    params.redirectUri,
    safeRoute,
    validIntentId,
    params.flowMode === 'redirect' ? 'redirect' : 'popup',
    expiresAtIso,
    nowIso,
  );

  const authParams = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`,
    state,
  };
}

export type GoogleCallbackOutcome =
  | {
      status: 'SUCCESS';
      handoffCode: string;
      intentId: string | null;
      returnRoute: SafeReturnRoute;
      flowMode: 'popup' | 'redirect';
    }
  | {
      status: 'CANCELLED';
      intentId: string | null;
      returnRoute: SafeReturnRoute;
      flowMode: 'popup' | 'redirect';
      message: string;
    }
  | {
      status: 'ERROR';
      intentId: string | null;
      returnRoute: SafeReturnRoute;
      flowMode: 'popup' | 'redirect';
      message: string;
    };

export async function handleGoogleCallback(
  query: { code?: string; state?: string; error?: string },
  deps: GoogleOAuthDeps = {},
): Promise<GoogleCallbackOutcome> {
  const db = getDb();
  const stateParam = typeof query.state === 'string' ? query.state.trim() : '';
  if (!stateParam) {
    return {
      status: 'ERROR',
      intentId: null,
      returnRoute: 'home',
      flowMode: 'popup',
      message: 'Missing OAuth state parameter. Please try signing in with Google again.',
    };
  }

  const nowIso = new Date().toISOString();
  const stateRow = withTransaction((txDb) => {
    const row = txDb
      .prepare('SELECT * FROM oauth_states WHERE state = ? LIMIT 1')
      .get(stateParam) as
      | {
          state: string;
          nonce: string;
          code_verifier: string;
          redirect_uri: string;
          return_route: string;
          intent_id: string | null;
          flow_mode: 'popup' | 'redirect';
          expires_at: string;
          consumed_at: string | null;
        }
      | undefined;

    if (!row || row.consumed_at) {
      return null;
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      txDb.prepare('UPDATE oauth_states SET consumed_at = ? WHERE state = ?').run(nowIso, row.state);
      return 'EXPIRED' as const;
    }
    txDb.prepare('UPDATE oauth_states SET consumed_at = ? WHERE state = ?').run(nowIso, row.state);
    return row;
  });

  if (!stateRow) {
    return {
      status: 'ERROR',
      intentId: null,
      returnRoute: 'home',
      flowMode: 'popup',
      message: 'This Google sign-in link has already been used or is invalid. Please try again.',
    };
  }
  if (stateRow === 'EXPIRED') {
    return {
      status: 'ERROR',
      intentId: null,
      returnRoute: 'home',
      flowMode: 'popup',
      message: 'Google sign-in timed out. Please try again.',
    };
  }

  const safeRoute = normalizeSafeReturnRoute(stateRow.return_route);
  const flowMode = stateRow.flow_mode === 'redirect' ? 'redirect' : 'popup';

  if (query.error) {
    if (query.error === 'access_denied') {
      return {
        status: 'CANCELLED',
        intentId: stateRow.intent_id,
        returnRoute: safeRoute,
        flowMode,
        message: 'Google sign-in was cancelled. Your selection is still right here.',
      };
    }
    return {
      status: 'ERROR',
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: `Google sign-in could not complete (${query.error}).`,
    };
  }

  const codeParam = typeof query.code === 'string' ? query.code.trim() : '';
  if (!codeParam) {
    return {
      status: 'ERROR',
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: 'Google authorization code missing.',
    };
  }

  const creds = getGoogleOAuthCredentials();
  if (!creds) {
    return {
      status: 'ERROR',
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: 'Google Sign-In credentials are not configured on the server.',
    };
  }

  try {
    const fetchFn = deps.fetchFn || fetch;
    const tokenRes = await fetchFn('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: codeParam,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: stateRow.redirect_uri,
        grant_type: 'authorization_code',
        code_verifier: stateRow.code_verifier,
      }).toString(),
    });

    const tokenJson = (await tokenRes.json()) as { id_token?: string; error?: string; error_description?: string };
    if (!tokenRes.ok || !tokenJson.id_token) {
      if (tokenJson.error === 'redirect_uri_mismatch') {
        throw new UnauthorizedError(
          `Google redirect URI mismatch (${stateRow.redirect_uri}). Add this exact callback URI to Google Cloud Console.`,
        );
      }
      if (tokenJson.error === 'invalid_client') {
        throw new UnauthorizedError(
          'Google OAuth client credentials were rejected. Verify GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server.',
        );
      }
      throw new UnauthorizedError(tokenJson.error_description || 'Google rejected the authorization exchange.');
    }

    const identity = deps.verifyIdTokenFn
      ? await deps.verifyIdTokenFn(tokenJson.id_token, stateRow.nonce, creds.clientId)
      : await verifyGoogleIdTokenWithJwks(tokenJson.id_token, stateRow.nonce, creds.clientId, fetchFn);

    if (!identity.emailVerified) {
      throw new ForbiddenError('Please verify your Google email address before signing in to Nítòsí.');
    }

    const result = withTransaction((txDb) => {
      const txNow = new Date().toISOString();
      let userId: string | null = null;
      let isNewAccount = false;
      let linkedExistingAccount = false;

      // 1. Check existing linked Google OAuth account by provider + subject
      const existingOauth = txDb
        .prepare("SELECT id, user_id FROM oauth_accounts WHERE provider = 'GOOGLE' AND provider_subject = ? LIMIT 1")
        .get(identity.sub) as { id: string; user_id: string } | undefined;

      if (existingOauth) {
        const userRow = txDb
          .prepare('SELECT id, is_suspended FROM users WHERE id = ? LIMIT 1')
          .get(existingOauth.user_id) as { id: string; is_suspended: number } | undefined;
        if (!userRow || userRow.is_suspended === 1) {
          throw new ForbiddenError('This account has been suspended by Nítòsí Operations.');
        }
        userId = userRow.id;
        txDb
          .prepare('UPDATE oauth_accounts SET email = ?, avatar_url = ?, updated_at = ? WHERE id = ?')
          .run(identity.email, identity.picture || null, txNow, existingOauth.id);
      } else {
        // 2. Check existing account by verified email (preserves role, no duplicate account)
        const existingUser = txDb
          .prepare('SELECT id, role, is_suspended FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')
          .get(identity.email) as { id: string; role: string; is_suspended: number } | undefined;

        if (existingUser) {
          if (existingUser.is_suspended === 1) {
            throw new ForbiddenError('This account has been suspended by Nítòsí Operations.');
          }
          const boundGoogle = txDb
            .prepare("SELECT provider_subject FROM oauth_accounts WHERE user_id = ? AND provider = 'GOOGLE' LIMIT 1")
            .get(existingUser.id) as { provider_subject: string } | undefined;
          if (boundGoogle && boundGoogle.provider_subject !== identity.sub) {
            throw new ForbiddenError(
              'This account is already linked to a different Google identity. Sign in with that Google account or email password.',
            );
          }
          userId = existingUser.id;
          linkedExistingAccount = true;
          if (!boundGoogle) {
            txDb
              .prepare(
                `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
                 VALUES (?, ?, 'GOOGLE', ?, ?, 1, ?, ?, ?)`,
              )
              .run(
                crypto.randomUUID(),
                existingUser.id,
                identity.sub,
                identity.email,
                identity.picture || null,
                txNow,
                txNow,
              );
          }
        } else {
          // 3. Create brand new user strictly as CUSTOMER
          userId = crypto.randomUUID();
          isNewAccount = true;
          txDb
            .prepare(
              `INSERT INTO users (
                id, email, password_hash, full_name, phone, role, default_area, saved_address, created_at, updated_at
              ) VALUES (?, ?, '!OAUTH_GOOGLE_ONLY!', ?, '', 'CUSTOMER', 'Oke-Fia', '', ?, ?)`,
            )
            .run(userId, identity.email, identity.name, txNow, txNow);

          txDb
            .prepare(
              `INSERT INTO oauth_accounts (id, user_id, provider, provider_subject, email, email_verified, avatar_url, created_at, updated_at)
               VALUES (?, ?, 'GOOGLE', ?, ?, 1, ?, ?, ?)`,
            )
            .run(
              crypto.randomUUID(),
              userId,
              identity.sub,
              identity.email,
              identity.picture || null,
              txNow,
              txNow,
            );

          createNotificationSafe({
            userId,
            title: 'Welcome to Nítòsí Osogbo',
            message: 'Your Google account is ready. Add a phone number at checkout so riders and pharmacists can reach you.',
            category: 'SYSTEM',
          });
        }
      }

      // Bind any unowned pre-auth purchase intent to the authenticated user
      if (stateRow.intent_id) {
        txDb
          .prepare('UPDATE purchase_intents SET user_id = COALESCE(user_id, ?), updated_at = ? WHERE id = ?')
          .run(userId, txNow, stateRow.intent_id);
      }

      const handoffCode = crypto.randomBytes(24).toString('base64url');
      const handoffExpires = new Date(Date.now() + 2 * 60 * 1000).toISOString();
      txDb
        .prepare(
          `INSERT INTO oauth_handoffs (
            code, user_id, intent_id, return_route, is_new_account, linked_existing_account, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          handoffCode,
          userId,
          stateRow.intent_id,
          safeRoute,
          isNewAccount ? 1 : 0,
          linkedExistingAccount ? 1 : 0,
          handoffExpires,
          txNow,
        );

      return { handoffCode, userId, isNewAccount, linkedExistingAccount };
    });

    trackAnalyticsEvent('google_auth_completed', 'CUSTOMER', {
      isNewAccount: result.isNewAccount,
      linkedExistingAccount: result.linkedExistingAccount,
    });

    return {
      status: 'SUCCESS',
      handoffCode: result.handoffCode,
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
    };
  } catch (err) {
    const msg = err instanceof AppError ? err.message : 'Unable to complete Google sign-in right now.';
    return {
      status: 'ERROR',
      intentId: stateRow.intent_id,
      returnRoute: safeRoute,
      flowMode,
      message: msg,
    };
  }
}

export function exchangeGoogleHandoff(code: string): {
  token: string;
  user: AuthUser;
  intentId: string | null;
  returnRoute: SafeReturnRoute;
  isNewAccount: boolean;
  linkedExistingAccount: boolean;
} {
  const trimmed = code.trim();
  if (!trimmed) {
    throw new UnauthorizedError('Missing sign-in exchange code.');
  }

  const nowIso = new Date().toISOString();
  const handoff = withTransaction((db) => {
    const row = db
      .prepare('SELECT * FROM oauth_handoffs WHERE code = ? LIMIT 1')
      .get(trimmed) as
      | {
          code: string;
          user_id: string;
          intent_id: string | null;
          return_route: string;
          is_new_account: number;
          linked_existing_account: number;
          expires_at: string;
          consumed_at: string | null;
        }
      | undefined;

    if (!row || row.consumed_at) {
      throw new UnauthorizedError('This sign-in code is invalid or has already been used.');
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new ConflictError('Sign-in session expired. Please sign in with Google again.');
    }
    db.prepare('UPDATE oauth_handoffs SET consumed_at = ? WHERE code = ?').run(nowIso, row.code);
    return row;
  });

  const user = loadAuthUserById(handoff.user_id);
  if (!user) {
    throw new ForbiddenError('Unable to sign in: account is unavailable or suspended.');
  }

  const token = signAuthToken(user.id, user.role);
  return {
    token,
    user,
    intentId: handoff.intent_id,
    returnRoute: normalizeSafeReturnRoute(handoff.return_route),
    isNewAccount: handoff.is_new_account === 1,
    linkedExistingAccount: handoff.linked_existing_account === 1,
  };
}
