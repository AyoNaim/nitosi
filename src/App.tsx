import { lazy, Suspense, useState, useEffect, useCallback, useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { TopBar, type AppRoute } from './client/components/layout/TopBar';
import { Footer } from './client/components/layout/Footer';
import { MobileBottomNav } from './client/components/layout/MobileBottomNav';
import { AuthModal, AuthPanel } from './client/components/layout/AuthModal';
import { CartDrawer } from './client/components/layout/CartDrawer';
import { registerSW } from 'virtual:pwa-register';
import { Toaster } from './client/components/ui/Sonner';
import { HomePage } from './client/components/home/HomePage';
import { UniversalSearchView } from './client/components/discovery/UniversalSearchView';
import { DirectoryView } from './client/components/discovery/DirectoryView';
import { BusinessDetailView } from './client/components/discovery/BusinessDetailView';
import {
  ProductDetailSheet,
  type ProductSheetTarget,
} from './client/components/discovery/ProductDetailSheet';
import { MerchantOrderAlertBanner } from './client/components/merchant/MerchantOrderAlertBanner';
import { apiFetch, ApiClientError } from './client/lib/api';
import { exchangeGoogleHandoffOnce, initializeAuthSessionOnce } from './client/lib/oauthClient';
import { useMerchantOrderAlerts } from './client/hooks/useMerchantOrderAlerts';
import { notify } from './client/lib/notify';
import { useAuthStore } from './client/stores/authStore';
import { useCartStore, type CartEntry } from './client/stores/cartStore';
import { useIntentStore } from './client/stores/intentStore';
import { useSeoHead } from './client/lib/seoHead';
import { trackGaPageView } from './client/lib/ga4';
import {
  buildBreadcrumbSchema,
  buildCollectionPageSchema,
  buildOrganizationSchema,
  buildWebsiteSchema,
  isNoindexPath,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
  PUBLIC_STATIC_PAGE_SEO,
} from './shared/seo';
import type {
  AuthUser,
  PurchaseIntentRevalidationResult,
  SafeReturnRoute,
} from './shared/types';

const CustomerAccountView = lazy(() =>
  import('./client/components/customer/CustomerAccountView').then((m) => ({
    default: m.CustomerAccountView,
  })),
);
const LiveTrackOrderView = lazy(() =>
  import('./client/components/customer/LiveTrackOrderView').then((m) => ({
    default: m.LiveTrackOrderView,
  })),
);
const MerchantPortalView = lazy(() =>
  import('./client/components/merchant/MerchantPortalView').then((m) => ({
    default: m.MerchantPortalView,
  })),
);
const AdminOperationsView = lazy(() =>
  import('./client/components/admin/AdminOperationsView').then((m) => ({
    default: m.AdminOperationsView,
  })),
);
const ArchitectureView = lazy(() =>
  import('./client/components/docs/ArchitectureView').then((m) => ({
    default: m.ArchitectureView,
  })),
);
const OsogboLandingView = lazy(() =>
  import('./client/components/seo/OsogboLandingView').then((m) => ({
    default: m.OsogboLandingView,
  })),
);
const EditorialGuidesView = lazy(() =>
  import('./client/components/seo/EditorialGuidesView').then((m) => ({
    default: m.EditorialGuidesView,
  })),
);
const PublicInfoView = lazy(() =>
  import('./client/components/seo/PublicInfoView').then((m) => ({
    default: m.PublicInfoView,
  })),
);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const AUTH_SENSITIVE_ROUTES = new Set<AppRoute>([
  'account',
  'wallet',
  'track-order',
  'merchant',
  'merchant-verify',
  'admin',
  'login',
  'register',
  'register-merchant',
]);

function toSafeReturnRoute(route: AppRoute): SafeReturnRoute {
  if (
    route === 'home' ||
    route === 'search' ||
    route === 'pharmacies' ||
    route === 'restaurants' ||
    route === 'business-detail' ||
    route === 'account' ||
    route === 'wallet'
  ) {
    return route;
  }
  return 'home';
}

function getDashboardRouteForUser(user: AuthUser): AppRoute {
  if (user.role === 'ADMIN') return 'admin';
  if (user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF') return 'merchant';
  return 'account';
}

function routeToPath(route: AppRoute, slug?: string | null): string {
  switch (route) {
    case 'home':
      return '/';
    case 'search':
      return '/search';
    case 'businesses':
      return '/businesses';
    case 'pharmacies':
      return '/pharmacies';
    case 'restaurants':
      return '/restaurants';
    case 'business-detail':
      return slug ? `/business/${encodeURIComponent(slug)}` : '/businesses';
    case 'osogbo-food':
      return '/osogbo/food-delivery';
    case 'osogbo-pharmacy':
      return '/osogbo/pharmacy-delivery';
    case 'osogbo-area':
      return slug ? `/osogbo/area/${encodeURIComponent(slug)}` : '/osogbo/food-delivery';
    case 'guides':
      return '/guides';
    case 'guide-detail':
      return slug ? `/guides/${encodeURIComponent(slug)}` : '/guides';
    case 'about':
      return '/about';
    case 'contact':
      return '/contact';
    case 'help':
      return '/help';
    case 'privacy':
      return '/privacy';
    case 'terms':
      return '/terms';
    case 'account':
      return '/account';
    case 'wallet':
      return '/wallet';
    case 'track-order':
      return slug ? `/track/${encodeURIComponent(slug)}` : '/account';
    case 'merchant':
      return '/merchant';
    case 'merchant-verify':
      return '/merchant/verify';
    case 'admin':
      return '/admin';
    case 'architecture':
      return '/architecture';
    case 'login':
      return '/login';
    case 'register':
      return '/register';
    case 'register-merchant':
      return '/register-merchant';
    case 'not-found':
      return '/404';
  }
}

function parseLocationToRoute(
  pathname: string,
  search: string,
): { route: AppRoute; slug: string | null } {
  const params = new URLSearchParams(search);
  const bizParam = params.get('business');
  const viewParam = params.get('view') as AppRoute | null;

  if (bizParam) {
    return { route: 'business-detail', slug: bizParam };
  }

  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/') {
    if (
      viewParam &&
      [
        'home',
        'search',
        'businesses',
        'pharmacies',
        'restaurants',
        'account',
        'merchant',
        'merchant-verify',
        'admin',
        'login',
        'register',
        'register-merchant',
      ].includes(viewParam)
    ) {
      return { route: viewParam, slug: null };
    }
    return { route: 'home', slug: null };
  }

  if (normalized.startsWith('/business/')) {
    const slug = decodeURIComponent(normalized.slice('/business/'.length));
    if (slug) return { route: 'business-detail', slug };
  }
  if (normalized.startsWith('/osogbo/area/')) {
    const slug = decodeURIComponent(normalized.slice('/osogbo/area/'.length));
    if (slug) return { route: 'osogbo-area', slug };
  }
  if (normalized.startsWith('/guides/')) {
    const slug = decodeURIComponent(normalized.slice('/guides/'.length));
    if (slug) return { route: 'guide-detail', slug };
  }
  if (normalized.startsWith('/track/')) {
    const orderId = decodeURIComponent(normalized.slice('/track/'.length));
    if (orderId) return { route: 'track-order', slug: orderId };
  }

  switch (normalized) {
    case '/search':
      return { route: 'search', slug: null };
    case '/businesses':
      return { route: 'businesses', slug: null };
    case '/pharmacies':
      return { route: 'pharmacies', slug: null };
    case '/restaurants':
      return { route: 'restaurants', slug: null };
    case '/osogbo/food-delivery':
      return { route: 'osogbo-food', slug: null };
    case '/osogbo/pharmacy-delivery':
      return { route: 'osogbo-pharmacy', slug: null };
    case '/guides':
      return { route: 'guides', slug: null };
    case '/about':
      return { route: 'about', slug: null };
    case '/contact':
      return { route: 'contact', slug: null };
    case '/help':
      return { route: 'help', slug: null };
    case '/privacy':
      return { route: 'privacy', slug: null };
    case '/terms':
      return { route: 'terms', slug: null };
    case '/account':
      return { route: 'account', slug: null };
    case '/wallet':
      return { route: 'wallet', slug: null };
    case '/merchant':
      return { route: 'merchant', slug: null };
    case '/merchant/verify':
    case '/merchant-verify':
      return { route: 'merchant-verify', slug: null };
    case '/admin':
      return { route: 'admin', slug: null };
    case '/architecture':
      return { route: 'architecture', slug: null };
    case '/login':
      return { route: 'login', slug: null };
    case '/register':
      return { route: 'register', slug: null };
    case '/register-merchant':
      return { route: 'register-merchant', slug: null };
  }

  return { route: 'not-found', slug: null };
}

function ShellRouteHead({ route }: { route: AppRoute }) {
  const origin =
    (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : NITOSI_DEFAULT_CANONICAL_ORIGIN);

  const seoConfig = useMemo(() => {
    const path = routeToPath(route);
    if (isNoindexPath(path)) {
      const noindexTitleMap: Partial<Record<AppRoute, { title: string; description: string }>> = {
        search: {
          title: 'Search Verified Pharmacies & Restaurants in Osogbo | Nítòsí',
          description:
            'Search verified Osogbo pharmacies, healthcare products, restaurants, and local stores on Nítòsí.',
        },
        login: {
          title: 'Sign In to Nítòsí',
          description: 'Sign in to track orders, pharmacy enquiries, or manage your merchant account.',
        },
        register: {
          title: 'Create Customer Account | Nítòsí',
          description: 'Create a Nítòsí customer account for Osogbo local ordering and delivery.',
        },
        'register-merchant': {
          title: 'List Your Osogbo Business | Nítòsí',
          description: 'Register your Osogbo pharmacy, restaurant, or local shop for verification.',
        },
        account: {
          title: 'My Account & Orders | Nítòsí',
          description: 'Track active Osogbo deliveries, USSD orders, and pharmacy stock enquiries.',
        },
        wallet: {
          title: 'Nítòsí Wallet & Bank Transfers | Nítòsí',
          description: 'Manage prepaid Nítòsí Wallet balances, PayVessel virtual accounts, and order payments.',
        },
        'track-order': {
          title: 'Live Order & Rider Tracking | Nítòsí',
          description: 'Follow your assigned Nítòsí dispatch rider live on an interactive Osogbo map.',
        },
        merchant: {
          title: 'Merchant Operations Portal | Nítòsí',
          description: 'Manage incoming Osogbo orders and pharmacy availability confirmations.',
        },
        'merchant-verify': {
          title: 'Merchant Verification | Nítòsí',
          description: 'Submit premises photos and regulatory credentials for Osogbo verification.',
        },
        admin: {
          title: 'Nítòsí Operations Console',
          description: 'Internal Nítòsí merchant verification and dispatch operations.',
        },
      };
      const entry = noindexTitleMap[route];
      return {
        title: entry?.title ?? 'Nítòsí',
        description: entry?.description ?? 'Osogbo local discovery and delivery platform.',
        canonicalPath: path,
        noindex: true,
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
      };
    }

    const staticMeta = PUBLIC_STATIC_PAGE_SEO[path] ?? PUBLIC_STATIC_PAGE_SEO['/'];
    const schemas: Record<string, unknown>[] = [buildOrganizationSchema(origin)];
    if (route === 'home') {
      schemas.push(buildWebsiteSchema(origin));
    }
    if (route === 'pharmacies' || route === 'restaurants' || route === 'businesses' || route === 'home') {
      schemas.push(
        buildCollectionPageSchema(origin, {
          path: staticMeta.path,
          name: staticMeta.title,
          description: staticMeta.description,
        }),
      );
      if (route !== 'home') {
        schemas.push(
          buildBreadcrumbSchema(origin, [
            { name: 'Home', path: '/' },
            {
              name:
                route === 'pharmacies'
                  ? 'Pharmacies'
                  : route === 'restaurants'
                    ? 'Restaurants'
                    : 'Local Businesses',
              path: staticMeta.path,
            },
          ]),
        );
      }
    }

    return {
      title: staticMeta.title,
      description: staticMeta.description,
      canonicalPath: staticMeta.path,
      noindex: route === 'architecture',
      ogImagePath:
        route === 'pharmacies'
          ? '/images/pharm_oluyole_store.jpg'
          : route === 'restaurants'
            ? '/images/rest_oriolokun_dining.jpg'
            : NITOSI_DEFAULT_OG_IMAGE,
      schemas,
    };
  }, [origin, route]);

  useSeoHead(seoConfig);
  return null;
}

const ROUTES_WITH_OWN_SEO_HEAD = new Set<AppRoute>([
  'business-detail',
  'osogbo-food',
  'osogbo-pharmacy',
  'osogbo-area',
  'guides',
  'guide-detail',
  'about',
  'contact',
  'help',
  'privacy',
  'terms',
  'not-found',
]);

function AppShell() {
  const initialLocation = parseLocationToRoute(window.location.pathname, window.location.search);
  const [route, setRoute] = useState<AppRoute>(initialLocation.route);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialLocation.slug);
  const [prefillProductId, setPrefillProductId] = useState<string | null>(null);
  const [prefillQuery, setPrefillQuery] = useState<string | null>(null);

  const [sheetTarget, setSheetTarget] = useState<ProductSheetTarget>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalTab, setAuthModalTab] = useState<'login' | 'register' | 'merchant'>('login');
  const [focusedMerchantOrderId, setFocusedMerchantOrderId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('orderId');
  });

  const user = useAuthStore((s) => s.user);
  const authStatus = useAuthStore((s) => s.authStatus);
  const sessionExpiredReason = useAuthStore((s) => s.sessionExpiredReason);
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const setHydrated = useAuthStore((s) => s.setHydrated);
  const cartOpen = useCartStore((s) => s.isOpen);
  const restoreIntentCheckout = useCartStore((s) => s.restoreIntentCheckout);
  const clearActiveCheckout = useCartStore((s) => s.clearActiveCheckout);
  const clearPendingIntent = useIntentStore((s) => s.clearPendingIntent);
  const setEnquiryDraft = useIntentStore((s) => s.setEnquiryDraft);

  const navigate = useCallback((nextRoute: AppRoute, options?: { replace?: boolean; slug?: string | null }) => {
    const nextSlug = options?.slug !== undefined ? options.slug : undefined;
    if (nextSlug !== undefined) {
      setSelectedSlug(nextSlug);
    }
    setRoute(nextRoute);
    const targetPath = routeToPath(nextRoute, nextSlug);
    if (window.location.pathname !== targetPath || window.location.search) {
      if (options?.replace) {
        window.history.replaceState({}, '', targetPath);
      } else {
        window.history.pushState({}, '', targetPath);
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openBusinessDetail = useCallback(
    (slug: string, prodId?: string, queryText?: string) => {
      setSelectedSlug(slug);
      setPrefillProductId(prodId ?? null);
      setPrefillQuery(queryText ?? null);
      navigate('business-detail', { slug });
    },
    [navigate],
  );

  // Track GA4 page_view on public route changes
  useEffect(() => {
    const path = routeToPath(route, selectedSlug);
    if (!isNoindexPath(path) && route !== 'not-found') {
      trackGaPageView(path, document.title || 'Nítòsí');
    }
  }, [route, selectedSlug]);

  // Sync browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseLocationToRoute(window.location.pathname, window.location.search);
      setSelectedSlug(parsed.slug);
      setRoute(parsed.route);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Register service worker for PWA standalone experience and Web Push
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        notify.info('App update ready', 'Refresh to load the latest Nítòsí update.', {
          duration: 10_000,
          action: {
            label: 'Reload',
            onClick: () => {
              void updateSW(true);
            },
          },
        });
      },
    });
  }, []);

  // Listen for service worker notification click messages to deep-link merchant orders
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; orderId?: string | null } | undefined;
      if (data?.type === 'NITOSI_OPEN_MERCHANT_ORDER') {
        if (data.orderId) {
          setFocusedMerchantOrderId(data.orderId);
        }
        navigate('merchant');
        void queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
        void queryClient.invalidateQueries({ queryKey: ['merchant-alerts'] });
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [navigate]);

  // Notify cleanly if a previously active session transitioned to SESSION_EXPIRED
  useEffect(() => {
    if (authStatus === 'SESSION_EXPIRED' && sessionExpiredReason) {
      notify.error('Session expired', sessionExpiredReason);
    }
  }, [authStatus, sessionExpiredReason]);

  const isMerchantSession = Boolean(
    isHydrated &&
    authStatus === 'AUTHENTICATED' &&
    user &&
    (user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF'),
  );

  const merchantAlerts = useMerchantOrderAlerts({
    enabled: isMerchantSession,
    organisationId: user?.organisationId,
    onNavigateOrder: (orderId) => {
      setFocusedMerchantOrderId(orderId);
      navigate('merchant');
    },
  });

  // Authenticated users navigating to /login are redirected immediately to their dashboard preserving session
  useEffect(() => {
    if (isHydrated && authStatus === 'AUTHENTICATED' && user && route === 'login') {
      navigate(getDashboardRouteForUser(user), { replace: true });
    }
  }, [isHydrated, authStatus, user, route, navigate]);

  const resumePendingIntent = useCallback(
    async (intentId: string) => {
      try {
        const res = await apiFetch<PurchaseIntentRevalidationResult>(
          `/api/purchase-intents/${encodeURIComponent(intentId)}/revalidate`,
        );

        if (res.alreadyCompletedOrder) {
          clearPendingIntent();
          queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          notify.success(
            `Order ${res.alreadyCompletedOrder.orderNumber} already placed`,
            'Viewing your order updates in My Orders.',
          );
          navigate('account');
          return true;
        }

        if (res.intent.intentType === 'PHARMACY_ENQUIRY') {
          const enq = res.intent.payload.enquiry;
          setEnquiryDraft({
            businessSlug: res.intent.businessSlug,
            pharmacyProductId: enq?.pharmacyProductId ?? null,
            requestedQuery: enq?.requestedQuery || '',
            quantityRequested: enq?.quantityRequested || 1,
            customerNote: enq?.customerNote || '',
            fulfilmentPreference: enq?.fulfilmentPreference || 'COLLECTION',
            intentId: res.intent.id,
          });
          clearPendingIntent();
          setSelectedSlug(res.intent.businessSlug);
          navigate('business-detail', { slug: res.intent.businessSlug });
          if (res.warnings.length > 0) {
            notify.warning('Enquiry notice', res.warnings[0]);
          } else {
            notify.success(
              'Enquiry restored',
              `Ready to submit to ${res.intent.payload.businessName}.`,
            );
          }
          return true;
        }

        const validEntries: CartEntry[] = res.revalidatedItems
          .filter((i) => i.available && i.validatedQuantity > 0)
          .map((i) => ({
            quantity: i.validatedQuantity,
            item: {
              id: i.id,
              kind: i.kind,
              name: i.name,
              subtitle: i.subtitle,
              priceKobo: i.liveUnitPriceKobo,
              imageUrl: i.imageUrl,
              requiresPharmacistReview: i.requiresPharmacistReview,
              requiresPrescription: i.requiresPrescription,
              maxStock: i.maxStock,
            },
          }));

        if (res.intent.returnRoute === 'business-detail' && res.intent.businessSlug) {
          setSelectedSlug(res.intent.businessSlug);
          navigate('business-detail', { slug: res.intent.businessSlug });
        } else {
          navigate(res.intent.returnRoute || 'home');
        }

        restoreIntentCheckout({
          mode: res.intent.intentType === 'DIRECT_CHECKOUT' ? 'direct' : 'basket',
          business: {
            id: res.intent.payload.businessId,
            name: res.intent.payload.businessName,
            slug: res.intent.payload.businessSlug,
            type: res.intent.payload.businessType,
          },
          entries: validEntries,
          fulfilmentMethod: res.intent.payload.fulfilmentMethod,
          intentId: res.intent.id,
          warnings: res.warnings,
          expired: res.expired,
        });

        clearPendingIntent();
        if (res.warnings.length > 0) {
          notify.warning('Checkout restored with updates', res.warnings[0]);
        } else {
          notify.success('Checkout ready to finish', res.intent.payload.businessName);
        }
        return true;
      } catch (err) {
        clearPendingIntent();
        notify.error(
          'Could not restore previous selection',
          err instanceof ApiClientError ? err.message : 'Please select your item again.',
        );
        return false;
      }
    },
    [clearPendingIntent, navigate, restoreIntentCheckout, setEnquiryDraft],
  );

  // Hydrate persistent HttpOnly cookie session + handle Google OAuth and payment gateway return callbacks on boot
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const biz = params.get('business');
    const view = params.get('view') as AppRoute | null;
    const googleCode = params.get('google_auth_code');
    const googleCancelled = params.get('google_auth_cancelled');
    const googleError = params.get('google_auth_error');
    const paramIntentId = params.get('intent');

    const paymentRef =
      params.get('payment_ref') || params.get('tx_ref') || params.get('reference') || params.get('trxref');
    const paymentOrderId = params.get('order_id');
    const paymentProviderRaw = params.get('payment_provider');
    const paymentProvider =
      paymentProviderRaw === 'FLUTTERWAVE' || paymentProviderRaw === 'PAYSTACK'
        ? paymentProviderRaw
        : undefined;
    const paymentTxId = params.get('transaction_id');
    const paymentGatewayStatus = params.get('status');

    const cleanQueryParams = () => {
      if (
        params.has('google_auth_code') ||
        params.has('google_auth_cancelled') ||
        params.has('google_auth_error') ||
        params.has('intent') ||
        params.has('payment_ref') ||
        params.has('payment_provider') ||
        params.has('order_id') ||
        params.has('tx_ref') ||
        params.has('transaction_id') ||
        params.has('status') ||
        params.has('trxref') ||
        params.has('reference')
      ) {
        const cleaned = new URLSearchParams();
        if (biz) cleaned.set('business', biz);
        else if (view) cleaned.set('view', view);
        const qs = cleaned.toString();
        window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
      }
    };

    const bootSessionAndCallbacks = async () => {
      if (googleCancelled) {
        cleanQueryParams();
        await initializeAuthSessionOnce();
        const pending = useIntentStore.getState().pendingMeta;
        if (pending?.businessSlug && (view === 'business-detail' || pending.returnRoute === 'business-detail')) {
          setSelectedSlug(pending.businessSlug);
          setRoute('business-detail');
        }
        notify.info(
          'Google sign-in cancelled',
          'Your saved item or basket is still waiting for you.',
        );
        if (active) setHydrated(true);
        return;
      }

      if (googleError) {
        cleanQueryParams();
        await initializeAuthSessionOnce();
        notify.error('Google sign-in unavailable', googleError);
        if (active) setHydrated(true);
        return;
      }

      if (googleCode) {
        // Immediately clean URL query parameters synchronously so refreshes or remounts cannot replay
        cleanQueryParams();
        try {
          const data = await exchangeGoogleHandoffOnce(googleCode);
          if (!active) return;

          if (!data.alreadyHandled && data.user) {
            notify.success(
              data.linkedExistingAccount
                ? `Signed in & linked Google to ${data.user.fullName}`
                : `Signed in as ${data.user.fullName}`,
            );
          }

          const pendingId =
            data.intentId || paramIntentId || useIntentStore.getState().pendingMeta?.intentId;
          if (pendingId) {
            await resumePendingIntent(pendingId);
          } else if (data.user && (data.user.role === 'MERCHANT_OWNER' || data.user.role === 'MERCHANT_STAFF')) {
            navigate('merchant', { replace: true });
          } else if (data.user && data.user.role === 'ADMIN') {
            navigate('admin', { replace: true });
          } else if (data.returnRoute) {
            navigate(data.returnRoute, { replace: true });
          }
        } catch (err) {
          notify.error(
            'Google sign-in failed',
            err instanceof ApiClientError ? err.message : 'Unable to complete sign-in.',
          );
        } finally {
          if (active) setHydrated(true);
        }
        return;
      }

      if (paymentRef) {
        cleanQueryParams();
      }

      const restoredUser = await initializeAuthSessionOnce();
      if (!active) return;

      if (paymentRef && restoredUser) {
        try {
          const verifyRes = await apiFetch<{
            orderNumber: string;
            paymentStatus: string;
            message?: string;
          }>('/api/payments/verify', {
            method: 'POST',
            body: JSON.stringify({
              reference: paymentRef,
              orderId: paymentOrderId || undefined,
              provider: paymentProvider,
              transactionId: paymentTxId || undefined,
              gatewayStatus: paymentGatewayStatus || undefined,
            }),
          });

          if (!active) return;
          queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          queryClient.invalidateQueries({ queryKey: ['my-notifications'] });

          if (verifyRes.paymentStatus === 'PAID') {
            clearActiveCheckout();
            clearPendingIntent();
            notify.success(
              'Your order wà nítòsí!',
              `Payment confirmed for ${verifyRes.orderNumber}. Your order is live in My Orders.`,
            );
          } else if (verifyRes.paymentStatus === 'FAILED') {
            notify.error(
              `Payment declined for ${verifyRes.orderNumber}`,
              verifyRes.message || 'Your order is saved in My Orders so you can retry payment anytime.',
            );
          } else {
            notify.info(
              `Payment pending for ${verifyRes.orderNumber}`,
              verifyRes.message || 'Your order is saved in My Orders so you can retry payment anytime.',
            );
          }
          navigate('account', { replace: true });
        } catch (err) {
          notify.error(
            'Could not verify returned payment',
            err instanceof ApiClientError ? err.message : 'Check My Orders for the latest status.',
          );
          navigate('account', { replace: true });
        }
      }

      if (active) setHydrated(true);
    };

    void bootSessionAndCallbacks();
    return () => {
      active = false;
    };
  }, [clearActiveCheckout, clearPendingIntent, navigate, resumePendingIntent, setHydrated]);

  const openAuth = (tab: 'login' | 'register' | 'merchant' = 'login') => {
    setAuthModalTab(tab);
    setAuthModalOpen(true);
  };

  const handleAuthSuccess = async (authedUser: AuthUser) => {
    const pendingId = useIntentStore.getState().pendingMeta?.intentId;
    if (pendingId) {
      await resumePendingIntent(pendingId);
      return;
    }
    navigate(getDashboardRouteForUser(authedUser));
  };

  // Prevent auth flickering on protected or auth routes until initial session check finishes
  const showAuthHydrationSkeleton =
    (!isHydrated || authStatus === 'INITIALIZING' || authStatus === 'AUTHENTICATING') &&
    AUTH_SENSITIVE_ROUTES.has(route);

  return (
    <div className="min-h-screen flex flex-col bg-[#EDE9DF] text-[#22221F] pb-16 md:pb-0">
      {!ROUTES_WITH_OWN_SEO_HEAD.has(route) && <ShellRouteHead route={route} />}
      <TopBar currentRoute={route} onNavigate={navigate} onOpenAuth={openAuth} />

      {isMerchantSession && (
        <MerchantOrderAlertBanner
          alerts={merchantAlerts.alerts}
          onOpenOrder={(orderId, alertId) => {
            setFocusedMerchantOrderId(orderId);
            navigate('merchant');
            void merchantAlerts.acknowledgeAlert(alertId);
          }}
          onAcknowledge={(alertId) => {
            void merchantAlerts.acknowledgeAlert(alertId);
          }}
        />
      )}

      <main className="flex-1 min-w-0">
        {showAuthHydrationSkeleton ? (
          <div className="mx-auto max-w-[960px] px-5 py-14 sm:px-8 space-y-5" aria-busy="true">
            <div className="h-12 w-64 bg-[#E4DFD3] animate-pulse" />
            <div className="h-56 bg-[#E4DFD3] animate-pulse" />
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="mx-auto max-w-[1280px] px-5 py-14 sm:px-8 space-y-5" aria-busy="true">
                <div className="h-10 w-72 bg-[#E4DFD3] animate-pulse" />
                <div className="h-64 bg-[#E4DFD3] animate-pulse" />
              </div>
            }
          >
            {route === 'home' && (
              <HomePage
                onSearchSubmit={(q) => {
                  setSearchQuery(q);
                  navigate('search');
                }}
                onNavigate={navigate}
                onSelectBusiness={openBusinessDetail}
                onOpenAuth={openAuth}
                onOpenProductSheet={setSheetTarget}
              />
            )}

            {route === 'search' && (
              <UniversalSearchView
                initialQuery={searchQuery}
                onSelectBusiness={openBusinessDetail}
                onOpenProductSheet={setSheetTarget}
              />
            )}

            {route === 'businesses' && (
              <DirectoryView
                initialType="ALL"
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'pharmacies' && (
              <DirectoryView
                initialType="PHARMACY"
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'restaurants' && (
              <DirectoryView
                initialType="RESTAURANT"
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'business-detail' && selectedSlug && (
              <BusinessDetailView
                slug={selectedSlug}
                prefillProductId={prefillProductId}
                prefillQuery={prefillQuery}
                onBack={() => navigate('businesses')}
                onNavigate={navigate}
                onRequireAuth={() => openAuth('login')}
                onEnquirySuccess={() => navigate('account')}
                onOpenProductSheet={setSheetTarget}
              />
            )}

            {route === 'osogbo-food' && (
              <OsogboLandingView
                mode="food"
                onNavigate={navigate}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'osogbo-pharmacy' && (
              <OsogboLandingView
                mode="pharmacy"
                onNavigate={navigate}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'osogbo-area' && (
              <OsogboLandingView
                mode="area"
                areaSlug={selectedSlug}
                onNavigate={navigate}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {route === 'guides' && (
              <EditorialGuidesView onNavigate={navigate} />
            )}

            {route === 'guide-detail' && (
              <EditorialGuidesView slug={selectedSlug} onNavigate={navigate} />
            )}

            {(route === 'about' ||
              route === 'contact' ||
              route === 'help' ||
              route === 'privacy' ||
              route === 'terms' ||
              route === 'not-found') && (
                <PublicInfoView topic={route} onNavigate={navigate} />
              )}

            {(route === 'account' || route === 'wallet') && (
              <CustomerAccountView
                initialTab={route === 'wallet' ? 'wallet' : 'orders'}
                onOpenAuth={openAuth}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
                onNavigateDashboard={() => user && navigate(getDashboardRouteForUser(user))}
                onTrackOrder={(orderId) => navigate('track-order', { slug: orderId })}
              />
            )}

            {route === 'track-order' && selectedSlug && (
              <LiveTrackOrderView
                orderId={selectedSlug}
                onBackToOrders={() => navigate('account')}
                onOpenAuth={openAuth}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
              />
            )}

            {(route === 'merchant' || route === 'merchant-verify') && (
              <MerchantPortalView
                onOpenAuth={openAuth}
                defaultOpenVerify={route === 'merchant-verify'}
                onNavigateDashboard={() => user && navigate(getDashboardRouteForUser(user))}
                focusedOrderId={focusedMerchantOrderId}
                onClearFocusedOrder={() => setFocusedMerchantOrderId(null)}
              />
            )}

            {route === 'admin' && <AdminOperationsView />}

            {route === 'architecture' && <ArchitectureView />}

            {(route === 'login' || route === 'register' || route === 'register-merchant') && (
              user && route === 'login' ? (
                <div className="mx-auto max-w-[540px] px-5 py-16 text-center text-xs text-[#45443F]">
                  Redirecting to your dashboard...
                </div>
              ) : (
                <div className="mx-auto max-w-lg px-5 py-12 sm:px-8">
                  <div className="border border-[#22221F]/20 bg-[#EDE9DF] p-5 sm:p-8 shadow-xs">
                    <AuthPanel
                      embedded
                      initialTab={
                        route === 'register'
                          ? 'register'
                          : route === 'register-merchant'
                            ? 'merchant'
                            : 'login'
                      }
                      onSuccess={(u) => void handleAuthSuccess(u)}
                      onGoToDashboard={(u) => navigate(getDashboardRouteForUser(u))}
                      onTabChange={(tab) => {
                        const target: AppRoute =
                          tab === 'register'
                            ? 'register'
                            : tab === 'merchant'
                              ? 'register-merchant'
                              : 'login';
                        navigate(target);
                      }}
                    />
                  </div>
                </div>
              )
            )}
          </Suspense>
        )}
      </main>

      <Footer onNavigate={navigate} />

      <MobileBottomNav
        currentRoute={route}
        hidden={cartOpen || authModalOpen || sheetTarget !== null}
        onNavigate={navigate}
      />

      <ProductDetailSheet
        target={sheetTarget}
        returnRoute={toSafeReturnRoute(route)}
        onClose={() => setSheetTarget(null)}
        onRequireAuth={() => openAuth('login')}
        onStartEnquiry={(draft) => {
          setSelectedSlug(draft.businessSlug);
          setPrefillProductId(draft.pharmacyProductId ?? null);
          setPrefillQuery(draft.requestedQuery);
          navigate('business-detail', { slug: draft.businessSlug });
        }}
      />

      <AuthModal
        isOpen={authModalOpen}
        initialTab={authModalTab}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={(u) => void handleAuthSuccess(u)}
        onGoToDashboard={(u) => navigate(getDashboardRouteForUser(u))}
      />

      <CartDrawer
        onRequireAuth={() => openAuth('login')}
        onNavigateWallet={() => navigate('wallet')}
        onTrackOrder={(orderId) => {
          queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          navigate('track-order', { slug: orderId });
        }}
        onOrderCompleted={() => {
          queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          navigate('account');
        }}
      />

      <Toaster />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <AppShell />
      </MotionConfig>
    </QueryClientProvider>
  );
}
