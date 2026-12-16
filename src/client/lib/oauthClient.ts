import { apiFetch } from './api';
import { useAuthStore } from '../stores/authStore';
import type { AuthUser, SafeReturnRoute } from '../../shared/types';

export interface OAuthExchangeResult {
  alreadyHandled: boolean;
  token?: string;
  user: AuthUser | null;
  intentId: string | null;
  returnRoute: SafeReturnRoute;
  isNewAccount: boolean;
  linkedExistingAccount: boolean;
}

interface CompletedExchangeMeta {
  intentId: string | null;
  returnRoute: SafeReturnRoute;
  isNewAccount: boolean;
  linkedExistingAccount: boolean;
  completedAt: number;
}

const COMPLETED_CACHE_PREFIX = 'nitosi_oauth_done:';
const inflightExchanges = new Map<string, Promise<OAuthExchangeResult>>();
const completedExchanges = new Map<string, CompletedExchangeMeta>();
let inflightSessionInit: Promise<AuthUser | null> | null = null;
let sessionInitSettled = false;

/**
 * Computes a short non-reversible FNV-1a hex tag so neither raw OAuth handoff
 * codes nor bearer tokens are ever persisted in sessionStorage/localStorage.
 */
function hashCodeTag(code: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < code.length; i += 1) {
    const c = code.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function readCompletedFromSessionStorage(tag: string): CompletedExchangeMeta | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(`${COMPLETED_CACHE_PREFIX}${tag}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CompletedExchangeMeta>;
    if (!parsed || typeof parsed.completedAt !== 'number') return null;
    if (Date.now() - parsed.completedAt > 5 * 60 * 1000) {
      window.sessionStorage.removeItem(`${COMPLETED_CACHE_PREFIX}${tag}`);
      return null;
    }
    return {
      intentId: parsed.intentId ?? null,
      returnRoute: (parsed.returnRoute as SafeReturnRoute) || 'home',
      isNewAccount: Boolean(parsed.isNewAccount),
      linkedExistingAccount: Boolean(parsed.linkedExistingAccount),
      completedAt: parsed.completedAt,
    };
  } catch {
    return null;
  }
}

function writeCompletedToSessionStorage(tag: string, meta: CompletedExchangeMeta): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(`${COMPLETED_CACHE_PREFIX}${tag}`, JSON.stringify(meta));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export async function initializeAuthSessionOnce(options?: { force?: boolean }): Promise<AuthUser | null> {
  if (!options?.force) {
    if (inflightSessionInit) {
      return inflightSessionInit;
    }
    if (sessionInitSettled) {
      return useAuthStore.getState().user;
    }
  }

  inflightSessionInit = (async () => {
    try {
      const sessionRes = await apiFetch<{ authenticated: boolean; user: AuthUser | null }>('/api/auth/session');
      if (sessionRes.authenticated && sessionRes.user) {
        useAuthStore.getState().hydrateAuthenticated(sessionRes.user);
        sessionInitSettled = true;
        return sessionRes.user;
      }

      // Only transition to UNAUTHENTICATED if still INITIALIZING (never wipe an active login)
      const current = useAuthStore.getState();
      if (current.authStatus === 'INITIALIZING') {
        current.finishUnauthenticated();
      } else {
        current.setHydrated(true);
      }
      sessionInitSettled = true;
      return useAuthStore.getState().user;
    } catch {
      // Transient 5xx / network failure must NOT destroy an existing authenticated session or trigger retry loops
      const current = useAuthStore.getState();
      if (current.authStatus === 'INITIALIZING') {
        current.finishUnauthenticated();
      } else {
        current.setHydrated(true);
      }
      sessionInitSettled = true;
      return useAuthStore.getState().user;
    } finally {
      inflightSessionInit = null;
    }
  })();

  return inflightSessionInit;
}

export async function exchangeGoogleHandoffOnce(rawCode: string): Promise<OAuthExchangeResult> {
  const code = rawCode.trim();
  const tag = hashCodeTag(code);

  const cachedMeta = completedExchanges.get(tag) || readCompletedFromSessionStorage(tag);
  if (cachedMeta) {
    const user = useAuthStore.getState().user || (await initializeAuthSessionOnce({ force: true }));
    return {
      alreadyHandled: true,
      user,
      intentId: cachedMeta.intentId,
      returnRoute: cachedMeta.returnRoute,
      isNewAccount: cachedMeta.isNewAccount,
      linkedExistingAccount: cachedMeta.linkedExistingAccount,
    };
  }

  const existingPromise = inflightExchanges.get(tag);
  if (existingPromise) {
    return existingPromise;
  }

  const exchangePromise = (async (): Promise<OAuthExchangeResult> => {
    useAuthStore.getState().beginAuth();
    try {
      const data = await apiFetch<{
        token: string;
        user: AuthUser;
        intentId: string | null;
        returnRoute: SafeReturnRoute;
        isNewAccount: boolean;
        linkedExistingAccount: boolean;
      }>('/api/auth/google/exchange', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });

      const meta: CompletedExchangeMeta = {
        intentId: data.intentId,
        returnRoute: data.returnRoute,
        isNewAccount: data.isNewAccount,
        linkedExistingAccount: data.linkedExistingAccount,
        completedAt: Date.now(),
      };
      completedExchanges.set(tag, meta);
      writeCompletedToSessionStorage(tag, meta);

      useAuthStore.getState().setSession(data.token, data.user);
      sessionInitSettled = true;

      return {
        alreadyHandled: false,
        token: data.token,
        user: data.user,
        intentId: data.intentId,
        returnRoute: data.returnRoute,
        isNewAccount: data.isNewAccount,
        linkedExistingAccount: data.linkedExistingAccount,
      };
    } catch (err) {
      const current = useAuthStore.getState();
      if (current.authStatus === 'AUTHENTICATING') {
        current.finishUnauthenticated();
      }
      throw err;
    } finally {
      inflightExchanges.delete(tag);
    }
  })();

  inflightExchanges.set(tag, exchangePromise);
  return exchangePromise;
}

export function resetOAuthClientStateForTest(): void {
  inflightExchanges.clear();
  completedExchanges.clear();
  inflightSessionInit = null;
  sessionInitSettled = false;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const toDelete: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (key?.startsWith(COMPLETED_CACHE_PREFIX)) {
          toDelete.push(key);
        }
      }
      toDelete.forEach((k) => window.sessionStorage.removeItem(k));
    }
  } catch {
    // Ignore
  }
}
