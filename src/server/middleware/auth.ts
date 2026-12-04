import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/client';
import type { AuthUser, UserRole } from '../../shared/types';
import { UnauthorizedError, ForbiddenError } from './errorHandler';

const FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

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
  exp: number;
}

export function signAuthToken(userId: string, role: UserRole): string {
  const payload: TokenPayload = {
    sub: userId,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyAuthToken(token: string): TokenPayload | null {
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
    if (!decoded.sub || !decoded.role || !decoded.exp || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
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
    }
  }
}

export function attachOptionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    req.authUser = null;
    next();
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyAuthToken(token);
  if (!payload) {
    req.authUser = null;
    next();
    return;
  }
  req.authUser = loadAuthUserById(payload.sub);
  next();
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
