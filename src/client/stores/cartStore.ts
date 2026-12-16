import { create } from 'zustand';
import { trackGaEvent } from '../lib/ga4';
import type {
  BusinessType,
  FulfilmentMethod,
  MenuItemRecord,
  PharmacyProductItem,
} from '../../shared/types';

export type CartItemKind = 'MENU_ITEM' | 'PHARMACY_PRODUCT';

export interface CartItemPayload {
  id: string;
  kind: CartItemKind;
  name: string;
  subtitle: string;
  priceKobo: number;
  imageUrl: string | null;
  requiresPharmacistReview: boolean;
  requiresPrescription: boolean;
  maxStock: number;
}

export interface CartEntry {
  item: CartItemPayload;
  quantity: number;
}

export interface CartBusinessRef {
  id: string;
  name: string;
  slug: string;
  type: BusinessType;
}

interface CartState {
  // Persistent multi-item basket (never overwritten by single-item direct Buy Now)
  businessId: string | null;
  businessName: string | null;
  businessSlug: string | null;
  businessType: BusinessType | null;
  items: CartEntry[];

  // Direct single-item Buy Now session
  checkoutMode: 'basket' | 'direct';
  directBusiness: CartBusinessRef | null;
  directItems: CartEntry[];

  // Shared checkout drawer & intent state
  isOpen: boolean;
  preferredFulfilment: FulfilmentMethod;
  activeIntentId: string | null;
  checkoutWarnings: string[];
  intentExpired: boolean;

  openDrawer: (mode?: 'basket' | 'direct') => void;
  closeDrawer: () => void;
  setPreferredFulfilment: (method: FulfilmentMethod) => void;
  addMenuItem: (
    business: CartBusinessRef,
    menuItem: MenuItemRecord,
    quantity?: number,
  ) => 'ADDED' | 'SWITCHED_MERCHANT';
  addPharmacyProduct: (
    business: CartBusinessRef,
    product: PharmacyProductItem,
    quantity?: number,
  ) => 'ADDED' | 'SWITCHED_MERCHANT';
  startDirectCheckout: (params: {
    business: CartBusinessRef;
    item: CartItemPayload;
    quantity: number;
    fulfilmentMethod: FulfilmentMethod;
    intentId?: string | null;
    warnings?: string[];
    expired?: boolean;
  }) => void;
  restoreIntentCheckout: (params: {
    mode: 'basket' | 'direct';
    business: CartBusinessRef;
    entries: CartEntry[];
    fulfilmentMethod: FulfilmentMethod;
    intentId: string;
    warnings: string[];
    expired: boolean;
  }) => void;
  updateActiveQuantity: (itemId: string, quantity: number) => void;
  updateQuantity: (itemId: string, quantity: number) => void;
  clearActiveCheckout: () => void;
  clearCart: () => void;
  clearWarnings: () => void;
}

export function menuItemToCartPayload(menuItem: MenuItemRecord): CartItemPayload {
  return {
    id: menuItem.id,
    kind: 'MENU_ITEM',
    name: menuItem.name,
    subtitle: menuItem.menuCategory,
    priceKobo: menuItem.priceKobo,
    imageUrl: menuItem.imageUrl,
    requiresPharmacistReview: false,
    requiresPrescription: false,
    maxStock: 25,
  };
}

export function pharmacyProductToCartPayload(product: PharmacyProductItem): CartItemPayload {
  return {
    id: product.id,
    kind: 'PHARMACY_PRODUCT',
    name: product.name,
    subtitle: `${product.strengthOrPack}${product.brand ? ` · ${product.brand}` : ''}`,
    priceKobo: product.indicativePriceKobo ?? 0,
    imageUrl: product.imageUrl,
    requiresPharmacistReview:
      product.requiresPharmacistReview ||
      product.regulatoryClassification === 'REQUIRES_PHARMACIST_REVIEW' ||
      product.regulatoryClassification === 'REQUIRES_PRESCRIPTION',
    requiresPrescription:
      product.requiresPrescription || product.regulatoryClassification === 'REQUIRES_PRESCRIPTION',
    maxStock: Math.max(1, product.stockQuantity),
  };
}

function addPayloadToCart(
  set: (partial: Partial<CartState> | ((state: CartState) => Partial<CartState>)) => void,
  get: () => CartState,
  business: CartBusinessRef,
  payload: CartItemPayload,
  quantityToAdd = 1,
): 'ADDED' | 'SWITCHED_MERCHANT' {
  const state = get();
  const safeQty = Math.max(1, Math.min(payload.maxStock, 25, quantityToAdd));
  if (state.businessId && state.businessId !== business.id && state.items.length > 0) {
    set({
      businessId: business.id,
      businessName: business.name,
      businessSlug: business.slug,
      businessType: business.type,
      items: [{ item: payload, quantity: safeQty }],
    });
    trackGaEvent('add_to_cart', {
      business_type: business.type,
      item_kind: payload.kind,
      quantity: safeQty,
    });
    return 'SWITCHED_MERCHANT';
  }

  const existing = state.items.find((e) => e.item.id === payload.id);
  if (existing) {
    set({
      businessId: business.id,
      businessName: business.name,
      businessSlug: business.slug,
      businessType: business.type,
      items: state.items.map((e) =>
        e.item.id === payload.id
          ? { ...e, quantity: Math.min(payload.maxStock, 25, e.quantity + safeQty) }
          : e,
      ),
    });
  } else {
    set({
      businessId: business.id,
      businessName: business.name,
      businessSlug: business.slug,
      businessType: business.type,
      items: [...state.items, { item: payload, quantity: safeQty }],
    });
  }
  trackGaEvent('add_to_cart', {
    business_type: business.type,
    item_kind: payload.kind,
    quantity: safeQty,
  });
  return 'ADDED';
}

export const useCartStore = create<CartState>((set, get) => ({
  businessId: null,
  businessName: null,
  businessSlug: null,
  businessType: null,
  items: [],

  checkoutMode: 'basket',
  directBusiness: null,
  directItems: [],

  isOpen: false,
  preferredFulfilment: 'DELIVERY',
  activeIntentId: null,
  checkoutWarnings: [],
  intentExpired: false,

  openDrawer: (mode) =>
    set((state) => ({
      isOpen: true,
      checkoutMode: mode || (state.items.length > 0 ? 'basket' : state.checkoutMode),
    })),

  closeDrawer: () => set({ isOpen: false }),

  setPreferredFulfilment: (method) => set({ preferredFulfilment: method }),

  addMenuItem: (business, menuItem, quantity = 1) =>
    addPayloadToCart(set, get, business, menuItemToCartPayload(menuItem), quantity),

  addPharmacyProduct: (business, product, quantity = 1) =>
    addPayloadToCart(set, get, business, pharmacyProductToCartPayload(product), quantity),

  startDirectCheckout: ({
    business,
    item,
    quantity,
    fulfilmentMethod,
    intentId = null,
    warnings = [],
    expired = false,
  }) => {
    const safeQty = Math.max(1, Math.min(item.maxStock || 25, 25, quantity));
    set({
      checkoutMode: 'direct',
      directBusiness: business,
      directItems: [{ item, quantity: safeQty }],
      preferredFulfilment: fulfilmentMethod,
      activeIntentId: intentId,
      checkoutWarnings: warnings,
      intentExpired: expired,
      isOpen: true,
    });
  },

  restoreIntentCheckout: ({
    mode,
    business,
    entries,
    fulfilmentMethod,
    intentId,
    warnings,
    expired,
  }) => {
    if (mode === 'direct') {
      set({
        checkoutMode: 'direct',
        directBusiness: business,
        directItems: entries,
        preferredFulfilment: fulfilmentMethod,
        activeIntentId: intentId,
        checkoutWarnings: warnings,
        intentExpired: expired,
        isOpen: true,
      });
    } else {
      set({
        checkoutMode: 'basket',
        businessId: business.id,
        businessName: business.name,
        businessSlug: business.slug,
        businessType: business.type,
        items: entries,
        preferredFulfilment: fulfilmentMethod,
        activeIntentId: intentId,
        checkoutWarnings: warnings,
        intentExpired: expired,
        isOpen: true,
      });
    }
  },

  updateActiveQuantity: (itemId, quantity) => {
    const mode = get().checkoutMode;
    if (mode === 'direct') {
      set((state) => {
        const next =
          quantity <= 0
            ? []
            : state.directItems.map((e) =>
                e.item.id === itemId
                  ? { ...e, quantity: Math.min(Math.max(1, e.item.maxStock), 25, quantity) }
                  : e,
              );
        return {
          directItems: next,
          directBusiness: next.length === 0 ? null : state.directBusiness,
        };
      });
      return;
    }
    get().updateQuantity(itemId, quantity);
  },

  updateQuantity: (itemId, quantity) => {
    set((state) => {
      const next =
        quantity <= 0
          ? state.items.filter((e) => e.item.id !== itemId)
          : state.items.map((e) =>
              e.item.id === itemId
                ? { ...e, quantity: Math.min(Math.max(1, e.item.maxStock), 25, quantity) }
                : e,
            );
      return {
        items: next,
        businessId: next.length === 0 ? null : state.businessId,
        businessName: next.length === 0 ? null : state.businessName,
        businessSlug: next.length === 0 ? null : state.businessSlug,
        businessType: next.length === 0 ? null : state.businessType,
      };
    });
  },

  clearActiveCheckout: () =>
    set((state) =>
      state.checkoutMode === 'direct'
        ? {
            directBusiness: null,
            directItems: [],
            activeIntentId: null,
            checkoutWarnings: [],
            intentExpired: false,
            checkoutMode: 'basket',
          }
        : {
            businessId: null,
            businessName: null,
            businessSlug: null,
            businessType: null,
            items: [],
            activeIntentId: null,
            checkoutWarnings: [],
            intentExpired: false,
          },
    ),

  clearCart: () =>
    set({
      businessId: null,
      businessName: null,
      businessSlug: null,
      businessType: null,
      items: [],
      directBusiness: null,
      directItems: [],
      activeIntentId: null,
      checkoutWarnings: [],
      intentExpired: false,
    }),

  clearWarnings: () => set({ checkoutWarnings: [], intentExpired: false }),
}));
