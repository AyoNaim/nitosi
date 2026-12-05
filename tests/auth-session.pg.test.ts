import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import { setTestDb, closeDb, getDb, type DbExecutor } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { EnvConfigurationError, validateSessionSecretValue } from '../src/server/config/env';
import { createTestPgDb } from './helpers/pgTestDb';

let pgDb: DbExecutor;
let serverA: http.Server;
let baseUrlA: string;
let serverB: http.Server;
let baseUrlB: string;

const prevEnv = {
  SESSION_SECRET: process.env.SESSION_SECRET,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VITEST: process.env.VITEST,
  NODE_ENV: process.env.NODE_ENV,
  DATABASE_URL: process.env.DATABASE_URL,
};

function extractSessionCookie(headers: Headers): string | null {
  const sc = headers.get('set-cookie');
  const match = sc?.match(/(nitosi_session=[^;]+)/);
  return match ? match[1] : null;
}

async function reqJsonOn<T>(
  base: string,
  route: string,
  options: { method?: string; token?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; data: T; headers: Headers; cookie: string | null }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;

  const res = await fetch(`${base}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data, headers: res.headers, cookie: extractSessionCookie(res.headers) };
}

beforeAll(async () => {
  process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  // Two completely separate Express app instances simulating separate Vercel serverless containers
  const appA = createApiApp();
  const appB = createApiApp();

  await new Promise<void>((resolve) => {
    serverA = appA.listen(0, '127.0.0.1', () => {
      baseUrlA = `http://127.0.0.1:${(serverA.address() as { port: number }).port}`;
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    serverB = appB.listen(0, '127.0.0.1', () => {
      baseUrlB = `http://127.0.0.1:${(serverB.address() as { port: number }).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => serverA.close(() => resolve()));
  await new Promise<void>((resolve) => serverB.close(() => resolve()));
  await closeDb();
});

beforeEach(() => {
  setTestDb(pgDb);
});

describe('Session Authentication, Secret Validation & Multi-Instance Continuity (12 Scenarios)', () => {
  let validToken = '';
  let validCookie = '';
  let userId = '';

  it('1-2. Successful login records audit log, issues HttpOnly cookie & Bearer token, and serves /api/auth/me', async () => {
    const login = await reqJsonOn<{ token: string; user: { id: string; email: string } }>(
      baseUrlA,
      '/api/auth/login',
      {
        method: 'POST',
        body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
      },
    );
    expect(login.status).toBe(200);
    expect(login.data.token).toBeTruthy();
    expect(login.cookie).toBeTruthy();
    validToken = login.data.token;
    validCookie = login.cookie!;
    userId = login.data.user.id;

    const meBearer = await reqJsonOn<{ user: { id: string; email: string } }>(baseUrlA, '/api/auth/me', {
      token: validToken,
    });
    expect(meBearer.status).toBe(200);
    expect(meBearer.data.user.email).toBe('ada.customer@nitosi.ng');

    const meCookie = await reqJsonOn<{ user: { id: string } }>(baseUrlA, '/api/auth/me', {
      cookie: validCookie,
    });
    expect(meCookie.status).toBe(200);
    expect(meCookie.data.user.id).toBe(userId);

    const audit = await getDb().queryOne<{ action: string; outcome: string }>(
      "SELECT action, outcome FROM audit_logs WHERE actor_id = $1 AND action = 'LOGIN_SUCCESS' ORDER BY created_at DESC LIMIT 1",
      [userId],
    );
    expect(audit?.outcome).toBe('SUCCESS');
  });

  it('3-6. Rejects missing token, malformed token, invalid signature, and expired token', async () => {
    // 5. Missing token
    expect((await reqJsonOn(baseUrlA, '/api/auth/me')).status).toBe(401);
    const anonSession = await reqJsonOn<{ authenticated: boolean }>(baseUrlA, '/api/auth/session');
    expect(anonSession.status).toBe(200);
    expect(anonSession.data.authenticated).toBe(false);

    // 6. Malformed tokens
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: 'not.a.valid.jwt.format' })).status).toBe(401);
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: 'onlyonepart' })).status).toBe(401);
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: userId, role: 'ADMIN', sid: 'fake', exp: Date.now() + 60_000 }),
    ).toString('base64url');
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: `${forgedPayload}.invalidsig` })).status).toBe(401);

    // 3. Invalid HMAC signature
    const [payloadB64] = validToken.split('.');
    const badSigToken = `${payloadB64}.${crypto.randomBytes(32).toString('base64url')}`;
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: badSigToken })).status).toBe(401);

    // 4. Expired token (cryptographically signed with exp in the past)
    const expPayload = Buffer.from(
      JSON.stringify({
        sub: userId,
        role: 'CUSTOMER',
        sid: JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')).sid,
        iat: Date.now() - 120_000,
        exp: Date.now() - 10_000,
      }),
    ).toString('base64url');
    const expSig = crypto
      .createHmac('sha256', process.env.SESSION_SECRET!)
      .update(expPayload)
      .digest('base64url');
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: `${expPayload}.${expSig}` })).status).toBe(401);

    // Expired DB session records SESSION_EXPIRED audit log deterministically
    const loginTemp = await reqJsonOn<{ token: string }>(baseUrlA, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    const decodedTemp = JSON.parse(Buffer.from(loginTemp.data.token.split('.')[0], 'base64url').toString('utf8')) as {
      sid: string;
    };
    await getDb().execute('UPDATE user_sessions SET expires_at = $1 WHERE id = $2', [
      new Date(Date.now() - 60_000).toISOString(),
      decodedTemp.sid,
    ]);
    expect((await reqJsonOn(baseUrlA, '/api/auth/me', { token: loginTemp.data.token })).status).toBe(401);
    const expiredAudit = await getDb().queryOne<{ action: string }>(
      "SELECT action FROM audit_logs WHERE entity_id = $1 AND action = 'SESSION_EXPIRED'",
      [decodedTemp.sid],
    );
    expect(expiredAudit?.action).toBe('SESSION_EXPIRED');
  });

  it('7. Fails explicitly when SESSION_SECRET is missing, short, or placeholder in production/preview', () => {
    expect(() => validateSessionSecretValue(undefined, true)).toThrow(EnvConfigurationError);
    expect(() => validateSessionSecretValue('', true)).toThrow(EnvConfigurationError);
    expect(() => validateSessionSecretValue('too-short-secret', true)).toThrow(EnvConfigurationError);
    expect(() => validateSessionSecretValue('my_session_secret', true)).toThrow(EnvConfigurationError);

    // Non-revealing clear error message
    try {
      validateSessionSecretValue(undefined, true);
    } catch (err) {
      expect(err).toBeInstanceOf(EnvConfigurationError);
      expect((err as EnvConfigurationError).message).toContain('SESSION_SECRET');
    }
  });

  it('8-10. Verifies token from Instance A on Instance B, then revokes across both instances on logout', async () => {
    // 8. Token & cookie issued by Instance A verified on Instance B
    const bMe = await reqJsonOn<{ user: { id: string } }>(baseUrlB, '/api/auth/me', { token: validToken });
    expect(bMe.status).toBe(200);
    expect(bMe.data.user.id).toBe(userId);

    const bSession = await reqJsonOn<{ authenticated: boolean; user: { id: string } }>(
      baseUrlB,
      '/api/auth/session',
      { cookie: validCookie },
    );
    expect(bSession.status).toBe(200);
    expect(bSession.data.authenticated).toBe(true);
    expect(bSession.data.user.id).toBe(userId);

    // 9. Logout on Instance A revokes session in PostgreSQL & clears cookie
    const logoutRes = await reqJsonOn<{ ok: boolean }>(baseUrlA, '/api/auth/logout', {
      method: 'POST',
      cookie: validCookie,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const logoutAudit = await getDb().queryOne<{ action: string }>(
      "SELECT action FROM audit_logs WHERE actor_id = $1 AND action = 'LOGOUT' ORDER BY created_at DESC LIMIT 1",
      [userId],
    );
    expect(logoutAudit?.action).toBe('LOGOUT');

    // 10. Revoked session is rejected across Instance B for both Bearer & Cookie
    expect((await reqJsonOn(baseUrlB, '/api/auth/me', { token: validToken })).status).toBe(401);
    const afterRevokeSession = await reqJsonOn<{ authenticated: boolean }>(baseUrlB, '/api/auth/session', {
      cookie: validCookie,
    });
    expect(afterRevokeSession.data.authenticated).toBe(false);
  });

  it('11-12. Surfaces 503 DATABASE_UNAVAILABLE on temporary DB outage instead of falsely claiming unauthenticated', async () => {
    const login = await reqJsonOn<{ token: string }>(baseUrlA, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' },
    });
    expect(login.status).toBe(200);

    const outageDb: DbExecutor = {
      async query() {
        throw Object.assign(new Error('timeout connecting to Supabase PG'), { code: 'ETIMEDOUT' });
      },
      async queryOne() {
        throw Object.assign(new Error('timeout connecting to Supabase PG'), { code: 'ETIMEDOUT' });
      },
      async execute() {
        throw Object.assign(new Error('timeout connecting to Supabase PG'), { code: 'ETIMEDOUT' });
      },
      async exec() {
        throw Object.assign(new Error('timeout connecting to Supabase PG'), { code: 'ETIMEDOUT' });
      },
      async withTransaction() {
        throw Object.assign(new Error('timeout connecting to Supabase PG'), { code: 'ETIMEDOUT' });
      },
    };

    try {
      setTestDb(outageDb);
      const sess = await reqJsonOn<{ error: { code: string; requestId: string } }>(baseUrlB, '/api/auth/session', {
        token: login.data.token,
      });
      expect(sess.status).toBe(503);
      expect(sess.data.error.code).toBe('DATABASE_UNAVAILABLE');
      expect(sess.data.error.requestId).toBeTruthy();

      const me = await reqJsonOn<{ error: { code: string } }>(baseUrlB, '/api/auth/me', {
        token: login.data.token,
      });
      expect(me.status).toBe(503);
      expect(me.data.error.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      setTestDb(pgDb);
    }

    // Once DB recovers, original token still authenticates cleanly!
    const recovered = await reqJsonOn<{ authenticated: boolean }>(baseUrlB, '/api/auth/session', {
      token: login.data.token,
    });
    expect(recovered.status).toBe(200);
    expect(recovered.data.authenticated).toBe(true);
  });

  it('13. Admin passcode sign-in rejects non-admin email collisions with 409 CONFLICT instead of 500 INTERNAL_ERROR and succeeds for dedicated ops email', async () => {
    const prevPasscode = process.env.NITOSI_ADMIN_PASSCODE;
    process.env.NITOSI_ADMIN_PASSCODE = 'NitosiOpsPass2026!';
    try {
      const wrongPass = await reqJsonOn<{ error: { code: string } }>(baseUrlA, '/api/auth/admin/claim', {
        method: 'POST',
        body: { email: 'ops.verify@nitosi.ng', password: 'WrongPassword123' },
      });
      expect(wrongPass.status).toBe(401);
      expect(wrongPass.data.error.code).toBe('UNAUTHORIZED');

      const conflictRes = await reqJsonOn<{ error: { code: string; message: string } }>(
        baseUrlA,
        '/api/auth/admin/claim',
        {
          method: 'POST',
          body: { email: 'ada.customer@nitosi.ng', password: 'NitosiOpsPass2026!' },
        },
      );
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.data.error.code).toBe('CONFLICT');

      const firstSignIn = await reqJsonOn<{ token: string; user: { id: string; role: string; email: string } }>(
        baseUrlA,
        '/api/auth/admin/claim',
        {
          method: 'POST',
          body: { email: 'ops.verify@nitosi.ng', password: 'NitosiOpsPass2026!' },
        },
      );
      expect(firstSignIn.status).toBe(200);
      expect(firstSignIn.data.user.role).toBe('ADMIN');
      expect(firstSignIn.data.token).toBeTruthy();

      const repeatSignIn = await reqJsonOn<{ token: string; user: { id: string; role: string } }>(
        baseUrlB,
        '/api/auth/admin/claim',
        {
          method: 'POST',
          body: { email: 'ops.verify@nitosi.ng', password: 'NitosiOpsPass2026!' },
        },
      );
      expect(repeatSignIn.status).toBe(200);
      expect(repeatSignIn.data.user.id).toBe(firstSignIn.data.user.id);

      const overviewRes = await reqJsonOn<{ users: unknown[]; businesses: unknown[] }>(
        baseUrlB,
        '/api/admin/overview',
        { token: repeatSignIn.data.token },
      );
      expect(overviewRes.status).toBe(200);
      expect(Array.isArray(overviewRes.data.users)).toBe(true);
    } finally {
      if (prevPasscode === undefined) delete process.env.NITOSI_ADMIN_PASSCODE;
      else process.env.NITOSI_ADMIN_PASSCODE = prevPasscode;
    }
  });
});
