import { create } from 'zustand';
import type { FulfilmentMethod, PurchaseIntentType, SafeReturnRoute } from '../../shared/types';

const STORAGE_KEY = 'nitosi_pending_intent_v1';

// Strictly non-sensitive UI resume reference only (never stores auth tokens or credentials)
export interface StoredIntentMeta {
  intentId: string;
  intentType: PurchaseIntentType;
  businessName: string;
  businessSlug: string;
  summaryTitle: string;
  fulfilmentMethod: FulfilmentMethod;
  returnRoute: SafeReturnRoute;
  expiresAt: string;
}

export interface EnquiryResumeDraft {
  businessSlug: string;
  pharmacyProductId?: string | null;
  requestedQuery: string;
  quantityRequested: number;
  customerNote: string;
  fulfilmentPreference: FulfilmentMethod;
  intentId?: string;
}

function readStoredMeta(): StoredIntentMeta | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredIntentMeta;
    if (!parsed?.intentId || !parsed?.businessSlug) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredMeta(meta: StoredIntentMeta | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!meta) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(meta));
    }
  } catch {
    // Ignore storage restriction errors gracefully
  }
}

interface IntentState {
  pendingMeta: StoredIntentMeta | null;
  enquiryDraft: EnquiryResumeDraft | null;
  savePendingIntent: (meta: StoredIntentMeta) => void;
  clearPendingIntent: () => void;
  setEnquiryDraft: (draft: EnquiryResumeDraft | null) => void;
}

export const useIntentStore = create<IntentState>((set) => ({
  pendingMeta: readStoredMeta(),
  enquiryDraft: null,
  savePendingIntent: (meta) => {
    writeStoredMeta(meta);
    set({ pendingMeta: meta });
  },
  clearPendingIntent: () => {
    writeStoredMeta(null);
    set({ pendingMeta: null });
  },
  setEnquiryDraft: (draft) => set({ enquiryDraft: draft }),
}));
