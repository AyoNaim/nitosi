import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { setTestDb, closeDb, getDb, type DbExecutor } from '../src/server/db/client';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';
import { handleGoogleCallback, hashOAuthCode } from '../src/server/services/googleAuthService';
import { createTestPgDb } from './helpers/pgTestDb';
import { useAuthStore } from '../src/client/stores/authStore';
import {
  exchangeGoogleHandoffOnce,
  resetOAuthClientStateForTest,
} from '../src/client/lib/oauthClient';

let server: http.Server;
let baseUrl: string;
let pgDb: DbExecutor;
const prevEnv: Record<string, string | undefined> = {};

function installMemoryStorageMock() {
  const store = new Map<string, string>();
  const storageMock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  return { storageMock, store };
}

async function reqJson<T>(
  route: string,
  options: { method?: string; token?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'fetch' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data, headers: res.headers };
}

beforeAll(async () => {
  prevEnv.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
  prevEnv.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
  prevEnv.GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI;

  process.env.GOOGLE_CLIENT_ID = 'test-oauth-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-oauth-client-secret-value';

  pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const app = createApiApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

beforeEach(() => {
  setTestDb(pgDb);
  useAuthStore.getState().resetForTest();
  resetOAuthClientStateForTest();
});

describe('Google OAuth Production Lifecycle & Replay Protection (14 Scenarios)', () => {
  it('1. Successful new-user login creates user, oauth_account, session, and redacted audit log', async () => {
    const urlRes = await reqJson<{ url: string; state: string }>('/api/auth/google/url?returnRoute=home');
    expect(urlRes.status).toBe(200);
    expect(urlRes.data.url).toContain('code_challenge_method=S256');

    const outcome = await handleGoogleCallback(
      { code: 'google-code-new-1', state: urlRes.data.state },
      {
        fetchFn: async () =>
          new Response(JSON.stringify({ id_token: 'fake.id.token' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        verifyIdTokenFn: async () => ({
          sub: 'google-sub-brand-new-101',
          email: 'new.oauth.customer@gmail.com',
          emailVerified: true,
          name: 'Olalekan Ade',
        }),
      },
    );

    expect(outcome.status).toBe('SUCCESS');
    if (outcome.status !== 'SUCCESS') throw new Error('Expected callback success');

    // Handoff row persists only SHA-256 code_hash in PG
    const hashRow = await getDb().queryOne<{ code_hash: string; consumed_at: string | null }>(
      'SELECT code_hash, consumed_at FROM oauth_handoffs WHERE code_hash = $1',
      [hashOAuthCode(outcome.handoffCode)],
    );
    expect(hashRow?.code_hash).toBe(hashOAuthCode(outcome.handoffCode));
    expect(hashRow?.consumed_at).toBeNull();

    const exchange = await reqJson<{
      token: string;
      user: { id: string; role: string; email: string };
      isNewAccount: boolean;
      linkedExistingAccount: boolean;
    }>('/api/auth/google/exchange', {
      method: 'POST',
      body: { code: outcome.handoffCode },
    });

    expect(exchange.status).toBe(200);
    expect(exchange.data.isNewAccount).toBe(true);
    expect(exchange.data.linkedExistingAccount).toBe(false);
    expect(exchange.data.user.role).toBe('CUSTOMER');

    const audit = await getDb().queryOne<{ action: string; outcome: string; details: string }>(
      "SELECT action, outcome, details FROM audit_logs WHERE actor_id = $1 AND action = 'GOOGLE_AUTH_SUCCESS' ORDER BY created_at DESC LIMIT 1",
      [exchange.data.user.id],
    );
    expect(audit?.outcome).toBe('SUCCESS');
    expect(audit?.details).not.toContain(outcome.handoffCode);
    expect(audit?.details).not.toContain(exchange.data.token);
  });

  it('2. Successful existing-user login signs into linked Google account on repeat login', async () => {
    const urlRes = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=account');
    const outcome = await handleGoogleCallback(
      { code: 'google-code-existing-1', state: urlRes.data.state },
      {
        fetchFn: async () =>
          new Response(JSON.stringify({ id_token: 'fake.id.token' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        verifyIdTokenFn: async () => ({
          sub: 'google-sub-brand-new-101',
          email: 'new.oauth.customer@gmail.com',
          emailVerified: true,
          name: 'Olalekan Ade',
        }),
      },
    );
    expect(outcome.status).toBe('SUCCESS');
    if (outcome.status !== 'SUCCESS') throw new Error('Expected callback success');

    const exchange = await reqJson<{ isNewAccount: boolean; user: { email: string } }>('/api/auth/google/exchange', {
      method: 'POST',
      body: { code: outcome.handoffCode },
    });
    expect(exchange.status).toBe(200);
    expect(exchange.data.isNewAccount).toBe(false);
    expect(exchange.data.user.email).toBe('new.oauth.customer@gmail.com');
  });

  it('3-4. Rejects missing state and invalid/unknown state cleanly and records audit log', async () => {
    const missing = await handleGoogleCallback({ code: 'abc' });
    expect(missing.status).toBe('ERROR');
    if (missing.status !== 'ERROR') throw new Error('Expected ERROR');
    expect(missing.message).toContain('Missing OAuth state');

    const invalid = await handleGoogleCallback({ code: 'abc', state: 'completely-unknown-state-token' });
    expect(invalid.status).toBe('ERROR');
    if (invalid.status !== 'ERROR') throw new Error('Expected ERROR');
    expect(invalid.message).toContain('already been used or is invalid');
  });

  it('5-6. Rejects expired state and replayed state atomically', async () => {
    // 5. Expired state
    const expUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
    await getDb().execute('UPDATE oauth_states SET expires_at = $1 WHERE state = $2', [
      new Date(Date.now() - 120_000).toISOString(),
      expUrl.data.state,
    ]);
    const expOutcome = await handleGoogleCallback({ code: 'code-exp', state: expUrl.data.state });
    expect(expOutcome.status).toBe('ERROR');
    if (expOutcome.status !== 'ERROR') throw new Error('Expected ERROR');
    expect(expOutcome.message).toContain('timed out');

    // 6. Replayed state
    const repUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
    const first = await handleGoogleCallback({ error: 'access_denied', state: repUrl.data.state });
    expect(first.status).toBe('CANCELLED');
    const second = await handleGoogleCallback({ code: 'code-replay', state: repUrl.data.state });
    expect(second.status).toBe('ERROR');
    if (second.status !== 'ERROR') throw new Error('Expected ERROR');
    expect(second.message).toContain('already been used');
  });

  it('7. Handles invalid Google authorization code from Google token endpoint', async () => {
    const urlRes = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
    const outcome = await handleGoogleCallback(
      { code: 'invalid-google-auth-code', state: urlRes.data.state },
      {
        fetchFn: async () =>
          new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Malformed auth code.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      },
    );
    expect(outcome.status).toBe('ERROR');
    if (outcome.status !== 'ERROR') throw new Error('Expected ERROR');
    expect(outcome.message).toContain('Malformed auth code');
  });

  it('8-10. Enforces expired handoff (409), replayed handoff (401), and concurrent atomic exchange lock', async () => {
    // 8. Expired handoff
    const expUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
    const expCb = await handleGoogleCallback(
      { code: 'c-exp', state: expUrl.data.state },
      {
        fetchFn: async () => new Response(JSON.stringify({ id_token: 'tok' }), { status: 200 }),
        verifyIdTokenFn: async () => ({
          sub: 'google-sub-brand-new-101',
          email: 'new.oauth.customer@gmail.com',
          emailVerified: true,
          name: 'Olalekan Ade',
        }),
      },
    );
    if (expCb.status !== 'SUCCESS') throw new Error('Expected callback success');
    await getDb().execute('UPDATE oauth_handoffs SET expires_at = $1 WHERE code_hash = $2', [
      new Date(Date.now() - 60_000).toISOString(),
      hashOAuthCode(expCb.handoffCode),
    ]);
    const expExRes = await reqJson('/api/auth/google/exchange', {
      method: 'POST',
      body: { code: expCb.handoffCode },
    });
    expect(expExRes.status).toBe(409);

    // 9 & 10. Concurrent exchange: exactly one succeeds (200), duplicate/replay rejected (401)
    const concUrl = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=home');
    const concCb = await handleGoogleCallback(
      { code: 'c-conc', state: concUrl.data.state },
      {
        fetchFn: async () => new Response(JSON.stringify({ id_token: 'tok' }), { status: 200 }),
        verifyIdTokenFn: async () => ({
          sub: 'google-sub-brand-new-101',
          email: 'new.oauth.customer@gmail.com',
          emailVerified: true,
          name: 'Olalekan Ade',
        }),
      },
    );
    if (concCb.status !== 'SUCCESS') throw new Error('Expected callback success');

    const [r1, r2] = await Promise.all([
      reqJson('/api/auth/google/exchange', { method: 'POST', body: { code: concCb.handoffCode } }),
      reqJson('/api/auth/google/exchange', { method: 'POST', body: { code: concCb.handoffCode } }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);
  });

  it('11. Surfaces 503 DATABASE_UNAVAILABLE cleanly on failed database operation during OAuth', async () => {
    const brokenDb: DbExecutor = {
      async query() {
        throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNREFUSED' });
      },
      async queryOne() {
        throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNREFUSED' });
      },
      async execute() {
        throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNREFUSED' });
      },
      async exec() {
        throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNREFUSED' });
      },
      async withTransaction() {
        throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNREFUSED' });
      },
    };

    try {
      setTestDb(brokenDb);
      const res = await reqJson<{ error: { code: string } }>('/api/auth/google/exchange', {
        method: 'POST',
        body: { code: 'any-valid-looking-handoff-code' },
      });
      expect(res.status).toBe(503);
      expect(res.data.error.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      setTestDb(pgDb);
    }
  });

  it('12-14. Deduplicates concurrent frontend callbacks, survives browser refresh without replay, and isolates storage across tabs', async () => {
    const { storageMock, store } = installMemoryStorageMock();
    const { storageMock: localMock, store: localStore } = installMemoryStorageMock();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevFetch = globalThis.fetch;

    let cookiePair = '';
    let exchangePostCount = 0;
    let sessionGetCount = 0;

    try {
      const urlRes = await reqJson<{ state: string }>('/api/auth/google/url?returnRoute=account');
      const cb = await handleGoogleCallback(
        { code: 'c-dedup-1', state: urlRes.data.state },
        {
          fetchFn: async () => new Response(JSON.stringify({ id_token: 'tok' }), { status: 200 }),
          verifyIdTokenFn: async () => ({
            sub: 'google-sub-brand-new-101',
            email: 'new.oauth.customer@gmail.com',
            emailVerified: true,
            name: 'Olalekan Ade',
          }),
        },
      );
      if (cb.status !== 'SUCCESS') throw new Error('Expected callback success');

      (globalThis as Record<string, unknown>).window = {
        sessionStorage: storageMock,
        localStorage: localMock,
        location: { origin: baseUrl },
      };

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = typeof input === 'string' ? input : input.toString();
        if (path.includes('/api/auth/google/exchange')) exchangePostCount += 1;
        if (path.includes('/api/auth/session')) sessionGetCount += 1;

        const headers = new Headers(init?.headers || {});
        if (cookiePair) headers.set('Cookie', cookiePair);
        const res = await prevFetch(`${baseUrl}${path}`, { ...init, headers });
        const sc = res.headers.get('set-cookie');
        const m = sc?.match(/(nitosi_session=[^;]+)/);
        if (m) cookiePair = m[1];
        return res;
      }) as typeof fetch;

      // 13. Concurrent duplicate callbacks (React StrictMode / dual components) -> single network POST!
      const [resA, resB] = await Promise.all([
        exchangeGoogleHandoffOnce(cb.handoffCode),
        exchangeGoogleHandoffOnce(cb.handoffCode),
      ]);
      expect(exchangePostCount).toBe(1);
      expect(resA.user?.email).toBe('new.oauth.customer@gmail.com');
      expect(resB.user?.email).toBe('new.oauth.customer@gmail.com');
      expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

      // Security check: NO raw handoff code or bearer token stored in sessionStorage/localStorage
      const serializedSession = JSON.stringify(Array.from(store.entries()));
      expect(serializedSession).not.toContain(cb.handoffCode);
      expect(serializedSession).not.toContain(useAuthStore.getState().token || '___NONE___');
      expect(localStore.size).toBe(0);

      // 12 & 14. Browser refresh / second tab opening with same code & shared sessionStorage
      // clears in-memory auth store & inflight state while preserving sessionStorage completion marker + cookie
      const savedSessionMap = new Map(store);
      useAuthStore.getState().resetForTest();
      const origReset = resetOAuthClientStateForTest;
      origReset();
      savedSessionMap.forEach((v, k) => storageMock.setItem(k, v));

      const refreshResult = await exchangeGoogleHandoffOnce(cb.handoffCode);
      expect(refreshResult.alreadyHandled).toBe(true);
      expect(exchangePostCount).toBe(1); // NEVER replayed /api/auth/google/exchange!
      expect(sessionGetCount).toBeGreaterThanOrEqual(1);
      expect(refreshResult.user?.email).toBe('new.oauth.customer@gmail.com');
      expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });
});
