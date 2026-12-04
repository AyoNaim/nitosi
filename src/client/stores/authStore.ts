import { create } from 'zustand';
import type { AuthUser } from '../../shared/types';

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  isHydrated: boolean;
  setSession: (token: string | null, user: AuthUser) => void;
  setUser: (user: AuthUser) => void;
  setHydrated: (hydrated: boolean) => void;
  forceClearSession: () => void;
  logout: () => Promise<void>;
}

// Strictly in-memory bearer token alongside HttpOnly session cookie (never persisted in localStorage/sessionStorage)
export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  isHydrated: false,
  setSession: (token, user) => set({ token, user, isHydrated: true }),
  setUser: (user) => set((state) => ({ ...state, user })),
  setHydrated: (hydrated) => set({ isHydrated: hydrated }),
  forceClearSession: () => set({ token: null, user: null }),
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
      set({ token: null, user: null });
    }
  },
}));
