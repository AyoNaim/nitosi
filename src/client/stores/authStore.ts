import { create } from 'zustand';
import type { AuthUser } from '../../shared/types';

export type AuthStatus =
  | 'INITIALIZING'
  | 'UNAUTHENTICATED'
  | 'AUTHENTICATING'
  | 'AUTHENTICATED'
  | 'SESSION_EXPIRED';

interface AuthState {
  authStatus: AuthStatus;
  token: string | null;
  user: AuthUser | null;
  isHydrated: boolean;
  sessionExpiredReason: string | null;
  beginAuth: () => void;
  setSession: (token: string | null | undefined, user: AuthUser) => void;
  hydrateAuthenticated: (user: AuthUser) => void;
  finishUnauthenticated: () => void;
  markSessionExpired: (reason?: string) => void;
  setUser: (user: AuthUser) => void;
  setHydrated: (hydrated: boolean) => void;
  forceClearSession: () => void;
  logout: () => Promise<void>;
  resetForTest: () => void;
}

// Strictly in-memory bearer token alongside HttpOnly session cookie (never persisted in localStorage/sessionStorage)
export const useAuthStore = create<AuthState>((set, get) => ({
  authStatus: 'INITIALIZING',
  token: null,
  user: null,
  isHydrated: false,
  sessionExpiredReason: null,
  beginAuth: () =>
    set((state) => ({
      ...state,
      authStatus: state.authStatus === 'AUTHENTICATED' ? 'AUTHENTICATED' : 'AUTHENTICATING',
      sessionExpiredReason: null,
    })),
  setSession: (token, user) =>
    set((state) => ({
      token: token === undefined ? state.token : token,
      user,
      authStatus: 'AUTHENTICATED',
      isHydrated: true,
      sessionExpiredReason: null,
    })),
  hydrateAuthenticated: (user) =>
    set((state) => ({
      token: state.token,
      user,
      authStatus: 'AUTHENTICATED',
      isHydrated: true,
      sessionExpiredReason: null,
    })),
  finishUnauthenticated: () =>
    set((state) => {
      // Never clobber an active or in-flight authenticated session
      if (state.authStatus === 'AUTHENTICATED' && state.user) {
        return { ...state, isHydrated: true };
      }
      return {
        token: null,
        user: null,
        authStatus: state.authStatus === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
        isHydrated: true,
        sessionExpiredReason: state.sessionExpiredReason,
      };
    }),
  markSessionExpired: (reason) =>
    set({
      token: null,
      user: null,
      authStatus: 'SESSION_EXPIRED',
      isHydrated: true,
      sessionExpiredReason: reason || 'Your session has expired. Please sign in again.',
    }),
  setUser: (user) => set((state) => ({ ...state, user })),
  setHydrated: (hydrated) =>
    set((state) => ({
      ...state,
      isHydrated: hydrated,
      authStatus:
        hydrated && state.authStatus === 'INITIALIZING'
          ? state.user
            ? 'AUTHENTICATED'
            : 'UNAUTHENTICATED'
          : state.authStatus,
    })),
  forceClearSession: () =>
    set({
      token: null,
      user: null,
      authStatus: 'UNAUTHENTICATED',
      isHydrated: true,
      sessionExpiredReason: null,
    }),
  logout: async () => {
    const token = get().token;
    try {
      const headers: Record<string, string> = {
        'X-Requested-With': 'fetch',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
    } catch {
      // Even if offline, clear client session state cleanly
    } finally {
      set({
        token: null,
        user: null,
        authStatus: 'UNAUTHENTICATED',
        isHydrated: true,
        sessionExpiredReason: null,
      });
    }
  },
  resetForTest: () =>
    set({
      authStatus: 'INITIALIZING',
      token: null,
      user: null,
      isHydrated: false,
      sessionExpiredReason: null,
    }),
}));
