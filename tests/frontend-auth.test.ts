import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AuthUser } from '../src/shared/types';
import { useAuthStore } from '../src/client/stores/authStore';
import { apiFetch, ApiClientError } from '../src/client/lib/api';
import {
  exchangeGoogleHandoffOnce,
  initializeAuthSessionOnce,
  resetOAuthClientStateForTest,
} from '../src/client/lib/oauthClient';

const SAMPLE_USER: AuthUser = {
  id: 'usr-frontend-1',
  email: 'ada@nitosi.ng',
  fullName: 'Adaeze Customer',
  phone: '+2348031234567',
  role: 'CUSTOMER',
  organisationId: null,
  organisationName: null,
  defaultArea: 'Oke-Fia',
  savedAddress: '12 Ring Road, Osogbo',
  notifySms: true,
  notifyEmail: true,
};

function setupMockWindow() {
  const sessionMap = new Map<string, string>();
  const storageMock: Storage = {
    get length() {
      return sessionMap.size;
    },
    clear() {
      sessionMap.clear();
    },
    getItem(k: string) {
      return sessionMap.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(sessionMap.keys())[i] ?? null;
    },
    removeItem(k: string) {
      sessionMap.delete(k);
    },
    setItem(k: string, v: string) {
      sessionMap.set(k, String(v));
    },
  };
  (globalThis as Record<string, unknown>).window = {
    sessionStorage: storageMock,
    location: { origin: 'https://nitosi.vercel.app' },
  };
  return { sessionMap };
}

const origFetch = globalThis.fetch;
const origWindow = (globalThis as Record<string, unknown>).window;

beforeEach(() => {
  setupMockWindow();
  useAuthStore.getState().resetForTest();
  resetOAuthClientStateForTest();
});

afterEach(() => {
  globalThis.fetch = origFetch;
  if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
  else (globalThis as Record<string, unknown>).window = origWindow;
});

describe('Frontend Auth Lifecycle, Guard Hydration & Transient Resilience (9 Scenarios)', () => {
  it('1-2. Initializes deterministically (INITIALIZING -> AUTHENTICATED / UNAUTHENTICATED) and restores session on page refresh', async () => {
    expect(useAuthStore.getState().authStatus).toBe('INITIALIZING');
    expect(useAuthStore.getState().isHydrated).toBe(false);

    let sessionCalls = 0;
    globalThis.fetch = (async () => {
      sessionCalls += 1;
      return new Response(JSON.stringify({ authenticated: true, user: SAMPLE_USER }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    // Single-flight across concurrent StrictMode initializers
    const [u1, u2] = await Promise.all([initializeAuthSessionOnce(), initializeAuthSessionOnce()]);
    expect(sessionCalls).toBe(1);
    expect(u1?.id).toBe(SAMPLE_USER.id);
    expect(u2?.id).toBe(SAMPLE_USER.id);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
    expect(useAuthStore.getState().isHydrated).toBe(true);

    // Simulated refresh where backend cookie is absent
    resetOAuthClientStateForTest();
    useAuthStore.getState().resetForTest();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ authenticated: false, user: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const anon = await initializeAuthSessionOnce();
    expect(anon).toBeNull();
    expect(useAuthStore.getState().authStatus).toBe('UNAUTHENTICATED');
    expect(useAuthStore.getState().isHydrated).toBe(true);
  });

  it('3-4. Protects routes during INITIALIZING and maintains AUTHENTICATED state across route navigations', async () => {
    let resolveSession!: () => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveSession = () =>
          resolve(
            new Response(JSON.stringify({ authenticated: true, user: SAMPLE_USER }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
      })) as typeof fetch;

    // Direct navigation starts while auth is unresolved -> remains INITIALIZING (never flashes logout)
    const initPromise = initializeAuthSessionOnce();
    expect(useAuthStore.getState().authStatus).toBe('INITIALIZING');
    expect(useAuthStore.getState().isHydrated).toBe(false);

    resolveSession();
    await initPromise;
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

    // Subsequent authenticated API calls while navigating keep session intact
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ orders: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await apiFetch('/api/orders/mine');
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
    expect(useAuthStore.getState().user?.email).toBe(SAMPLE_USER.email);
  });

  it('5 & 7. Transitions to SESSION_EXPIRED only on explicit 401 for active sessions, never on 500/503/403/network errors', async () => {
    useAuthStore.getState().setSession('bearer-tok-1', SAMPLE_USER);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

    // Temporary 503 DB failure MUST NOT clear session
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'DATABASE_UNAVAILABLE', message: 'DB restarting' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await expect(apiFetch('/api/orders/mine')).rejects.toBeInstanceOf(ApiClientError);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
    expect(useAuthStore.getState().token).toBe('bearer-tok-1');

    // 403 Forbidden MUST NOT log out the user
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Admin only' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await expect(apiFetch('/api/admin/overview')).rejects.toBeInstanceOf(ApiClientError);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

    // Network failure MUST NOT log out the user
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(apiFetch('/api/orders/mine')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

    // True server-confirmed 401 on protected endpoint transitions cleanly to SESSION_EXPIRED
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Session revoked or expired.' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    await expect(apiFetch('/api/orders/mine')).rejects.toMatchObject({ status: 401 });
    expect(useAuthStore.getState().authStatus).toBe('SESSION_EXPIRED');
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().sessionExpiredReason).toContain('Session revoked');
  });

  it('6 & 8. Deduplicates duplicate OAuth callbacks and skips redundant exchange on browser tab reload', async () => {
    let exchangeCalls = 0;
    let sessionCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/google/exchange')) {
        exchangeCalls += 1;
        return new Response(
          JSON.stringify({
            token: 'oauth-session-token-xyz',
            user: SAMPLE_USER,
            intentId: null,
            returnRoute: 'account',
            isNewAccount: false,
            linkedExistingAccount: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/auth/session')) {
        sessionCalls += 1;
        return new Response(JSON.stringify({ authenticated: true, user: SAMPLE_USER }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const handoff = 'handoff-code-duplicate-check-999';
    const [r1, r2] = await Promise.all([exchangeGoogleHandoffOnce(handoff), exchangeGoogleHandoffOnce(handoff)]);
    expect(exchangeCalls).toBe(1);
    expect(r1.alreadyHandled).toBe(false);
    expect(r2.alreadyHandled).toBe(false);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');

    // Simulate reload in same tab (in-memory store & maps cleared, sessionStorage retained)
    const storageSnapshot = new Map(
      Array.from({ length: window.sessionStorage.length }, (_, idx) => {
        const k = window.sessionStorage.key(idx)!;
        return [k, window.sessionStorage.getItem(k)!] as const;
      }),
    );
    resetOAuthClientStateForTest();
    useAuthStore.getState().resetForTest();
    storageSnapshot.forEach((v, k) => window.sessionStorage.setItem(k, v));

    const afterReload = await exchangeGoogleHandoffOnce(handoff);
    expect(afterReload.alreadyHandled).toBe(true);
    expect(exchangeCalls).toBe(1);
    expect(sessionCalls).toBe(1);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
  });

  it('9. Handles login -> authenticated -> server-backed logout transition deterministically', async () => {
    let logoutCalled = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/logout')) {
        logoutCalled = true;
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    useAuthStore.getState().beginAuth();
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATING');

    useAuthStore.getState().setSession('live-token', SAMPLE_USER);
    expect(useAuthStore.getState().authStatus).toBe('AUTHENTICATED');
    expect(useAuthStore.getState().user?.email).toBe(SAMPLE_USER.email);

    await useAuthStore.getState().logout();
    expect(logoutCalled).toBe(true);
    expect(useAuthStore.getState().authStatus).toBe('UNAUTHENTICATED');
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });
});
