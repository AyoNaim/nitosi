import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/client';
import type { AuthUser, UserRole } from '../../shared/types';
import { ConflictError, ForbiddenError, UnauthorizedError } from './errorHandler';

const FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
export const SESSION_COOKIE_NAME = 'nitosi_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function getSessionSecret(): string {
  return process.env.SESSION_SECRET?.trim() || FALLBACK_SESSION_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

interface TokenPayload {
  sub: string;
  role: UserRole;
  sid: string;
  exp: number;
}

export function signAuthToken(userId: string, role: UserRole): string {
  const sid = crypto.randomUUID();
  const expMs = Date.now() + SESSION_TTL_MS;
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(expMs).toISOString();

  const db = getDb();
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, role, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
  ).run(sid, userId, role, expiresAt, createdAt);

  const payload: TokenPayload = {
    sub: userId,
    role,
    sid,
    exp: expMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyAuthTokenSignature(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');

  try {
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (!decoded.sub || !decoded.role || !decoded.sid || !decoded.exp || decoded.exp <= Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const decoded = verifyAuthTokenSignature(token);
  if (!decoded) return null;

  const db = getDb();
  const sessionRow = db
    .prepare(
      `SELECT id, user_id, revoked_at, expires_at
       FROM user_sessions
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
    )
    .get(decoded.sid, decoded.sub) as
    | { id: string; user_id: string; revoked_at: string | null; expires_at: string }
    | undefined;

  if (!sessionRow || sessionRow.revoked_at !== null) {
    return null;
  }
  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    return null;
  }
  return decoded;
}

export function revokeAuthSession(sessionId: string | null | undefined): void {
  if (!sessionId) return;
  const db = getDb();
  db.prepare('UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(
    new Date().toISOString(),
    sessionId,
  );
}

export function revokeAllUserSessions(userId: string): void {
  const db = getDb();
  db.prepare('UPDATE user_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?').run(
    new Date().toISOString(),
    userId,
  );
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  const proto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0]?.trim().toLowerCase()
    : '';
  return req.secure || proto === 'https';
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function isSafeCookieMutationRequest(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  // Custom request header sent by apiFetch and XHR uploads blocks simple cross-site HTML form submissions
  const xRequestedWith = req.headers['x-requested-with'];
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : null;
  const hostHeader =
    (typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'].split(',')[0]?.trim() : null) ||
    req.get('host') ||
    '';

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host;
      if (hostHeader && originHost.toLowerCase() !== hostHeader.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }

  if (xRequestedWith === 'fetch' || xRequestedWith === 'XMLHttpRequest') {
    return true;
  }

  return Boolean(originHeader && hostHeader);
}

export function loadAuthUserById(userId: string): AuthUser | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.full_name, u.phone, u.role, u.default_area, u.saved_address,
              u.notify_sms, u.notify_email, u.is_suspended, u.is_ussd_guest,
              m.organisation_id, o.name as organisation_name
       FROM users u
       LEFT JOIN organisation_memberships m ON m.user_id = u.id
       LEFT JOIN organisations o ON o.id = m.organisation_id
       WHERE u.id = ?
       LIMIT 1`,
    )
    .get(userId) as
    | {
        id: string;
        email: string | null;
        full_name: string;
        phone: string;
        role: UserRole;
        default_area: string;
        saved_address: string;
        notify_sms: number;
        notify_email: number;
        is_suspended: number;
        is_ussd_guest: number;
        organisation_id: string | null;
        organisation_name: string | null;
      }
    | undefined;

  if (!row || row.is_suspended === 1 || row.is_ussd_guest === 1) {
    return null;
  }

  return {
    id: row.id,
    email: row.email || '',
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    organisationId: row.organisation_id,
    organisationName: row.organisation_name,
    defaultArea: row.default_area,
    savedAddress: row.saved_address,
    notifySms: row.notify_sms === 1,
    notifyEmail: row.notify_email === 1,
  };
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser | null;
      authSessionId?: string | null;
    }
  }
}

export function attachOptionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  let token: string | null = null;
  let viaCookie = false;

  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      viaCookie = true;
    }
  }

  if (!token) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }

  if (viaCookie && !isSafeCookieMutationRequest(req)) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }

  const payload = verifyAuthToken(token);
  if (!payload) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }

  const user = loadAuthUserById(payload.sub);
  if (!user) {
    req.authUser = null;
    req.authSessionId = null;
    next();
    return;
  }

  req.authUser = user;
  req.authSessionId = payload.sid;
  next();
}

export function rejectIfAuthenticated(req: Request, actionLabel = 'switch accounts'): void {
  if (!req.authUser) return;
  const roleLabel =
    req.authUser.role === 'ADMIN'
      ? 'an administrator'
      : req.authUser.role === 'MERCHANT_OWNER' || req.authUser.role === 'MERCHANT_STAFF'
        ? 'a business account'
        : 'an individual customer';
  throw new ConflictError(
    `You are currently signed in as ${roleLabel} (${req.authUser.email || req.authUser.fullName}). Log out before trying to ${actionLabel}.`,
  );
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.authUser) {
    next(new UnauthorizedError('Please sign in to access this workspace.'));
    return;
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      next(new UnauthorizedError('Authentication required.'));
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      next(new ForbiddenError('You do not have permission for this action.'));
      return;
    }
    next();
  };
}

export function requireMerchantTenant(req: Request): { user: AuthUser; organisationId: string } {
  if (!req.authUser) {
    throw new UnauthorizedError('Merchant authentication required.');
  }
  if (req.authUser.role !== 'MERCHANT_OWNER' && req.authUser.role !== 'MERCHANT_STAFF') {
    throw new ForbiddenError('Merchant workspace access only.');
  }
  if (!req.authUser.organisationId) {
    throw new ForbiddenError('No organisation membership linked to this account.');
  }
  return { user: req.authUser, organisationId: req.authUser.organisationId };
}
