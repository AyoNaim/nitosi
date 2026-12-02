import { create } from 'zustand';
import type { AuthUser } from '../../shared/types';

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  setSession: (token: string, user: AuthUser) => void;
  setUser: (user: AuthUser) => void;
  logout: () => void;
}

// Strictly in-memory session storage (never persisted in localStorage/sessionStorage)
export const useAuthStore = create<AuthState>((set) => ({
  token: null,
  user: null,
  setSession: (token, user) => set({ token, user }),
  setUser: (user) => set((state) => ({ ...state, user })),
  logout: () => set({ token: null, user: null }),
}));
