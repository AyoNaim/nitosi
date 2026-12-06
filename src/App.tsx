import { useState, useEffect, useCallback } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { TopBar, type AppRoute } from './client/components/layout/TopBar';
import { Footer, type CustomerInfoTopic } from './client/components/layout/Footer';
import { MobileBottomNav } from './client/components/layout/MobileBottomNav';
import { AuthModal, AuthPanel } from './client/components/layout/AuthModal';
import { CartDrawer } from './client/components/layout/CartDrawer';
import { InfoSheetModal } from './client/components/layout/InfoSheetModal';
import { ToastContainer } from './client/components/layout/ToastContainer';
import { HomePage } from './client/components/home/HomePage';
import { UniversalSearchView } from './client/components/discovery/UniversalSearchView';
import { DirectoryView } from './client/components/discovery/DirectoryView';
import { BusinessDetailView } from './client/components/discovery/BusinessDetailView';
import {
  ProductDetailSheet,
  type ProductSheetTarget,
} from './client/components/discovery/ProductDetailSheet';
import { CustomerAccountView } from './client/components/customer/CustomerAccountView';
import { MerchantPortalView } from './client/components/merchant/MerchantPortalView';
import { AdminOperationsView } from './client/components/admin/AdminOperationsView';
import { ArchitectureView } from './client/components/docs/ArchitectureView';
import { apiFetch, ApiClientError } from './client/lib/api';
import { exchangeGoogleHandoffOnce, initializeAuthSessionOnce } from './client/lib/oauthClient';
import { useAuthStore } from './client/stores/authStore';
import { useCartStore, type CartEntry } from './client/stores/cartStore';
import { useIntentStore } from './client/stores/intentStore';
import { useToastStore } from './client/stores/toastStore';
import type {
  AuthUser,
  PurchaseIntentRevalidationResult,
  SafeReturnRoute,
} from './shared/types';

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
    route === 'account'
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
    case 'account':
      return '/account';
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
  if (normalized.startsWith('/business/')) {
    const slug = decodeURIComponent(normalized.slice('/business/'.length));
    if (slug) return { route: 'business-detail', slug };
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
    case '/account':
      return { route: 'account', slug: null };
    case '/merchant':
      return { route: 'merchant', slug: null };
    case '/merchant/verify':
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
  const [infoTopic, setInfoTopic] = useState<CustomerInfoTopic | null>(null);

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
  const pushToast = useToastStore((s) => s.pushToast);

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

  // Notify cleanly if a previously active session transitioned to SESSION_EXPIRED
  useEffect(() => {
    if (authStatus === 'SESSION_EXPIRED' && sessionExpiredReason) {
      pushToast({
        title: 'Session expired',
        detail: sessionExpiredReason,
        tone: 'error',
      });
    }
  }, [authStatus, sessionExpiredReason, pushToast]);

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
          pushToast({
            title: `Order ${res.alreadyCompletedOrder.orderNumber} already placed`,
            detail: 'Viewing your order updates in My Orders.',
            tone: 'success',
          });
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
            pushToast({ title: 'Enquiry notice', detail: res.warnings[0] });
          } else {
            pushToast({
              title: 'Enquiry restored',
              detail: `Ready to submit to ${res.intent.payload.businessName}.`,
              tone: 'success',
            });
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
          pushToast({
            title: 'Checkout restored with updates',
            detail: res.warnings[0],
          });
        } else {
          pushToast({
            title: 'Checkout ready to finish',
            detail: res.intent.payload.businessName,
            tone: 'success',
          });
        }
        return true;
      } catch (err) {
        clearPendingIntent();
        pushToast({
          title: 'Could not restore previous selection',
          detail: err instanceof ApiClientError ? err.message : 'Please select your item again.',
          tone: 'error',
        });
        return false;
      }
    },
    [clearPendingIntent, navigate, pushToast, restoreIntentCheckout, setEnquiryDraft],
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
        pushToast({
          title: 'Google sign-in cancelled',
          detail: 'Your saved item or basket is still waiting for you.',
        });
        if (active) setHydrated(true);
        return;
      }

      if (googleError) {
        cleanQueryParams();
        await initializeAuthSessionOnce();
        pushToast({
          title: 'Google sign-in unavailable',
          detail: googleError,
          tone: 'error',
        });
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
            pushToast({
              title: data.linkedExistingAccount
                ? `Signed in & linked Google to ${data.user.fullName}`
                : `Signed in as ${data.user.fullName}`,
              tone: 'success',
            });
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
          pushToast({
            title: 'Google sign-in failed',
            detail: err instanceof ApiClientError ? err.message : 'Unable to complete sign-in.',
            tone: 'error',
          });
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
            pushToast({
              title: `Lovely! Payment confirmed for ${verifyRes.orderNumber}`,
              detail: 'Your order is live in My Orders.',
              tone: 'success',
            });
          } else {
            pushToast({
              title:
                verifyRes.paymentStatus === 'FAILED'
                  ? `Payment declined for ${verifyRes.orderNumber}`
                  : `Payment pending for ${verifyRes.orderNumber}`,
              detail:
                verifyRes.message || 'Your order is saved in My Orders so you can retry payment anytime.',
              tone: verifyRes.paymentStatus === 'FAILED' ? 'error' : undefined,
            });
          }
          navigate('account', { replace: true });
        } catch (err) {
          pushToast({
            title: 'Could not verify returned payment',
            detail: err instanceof ApiClientError ? err.message : 'Check My Orders for the latest status.',
            tone: 'error',
          });
          navigate('account', { replace: true });
        }
      }

      if (active) setHydrated(true);
    };

    void bootSessionAndCallbacks();
    return () => {
      active = false;
    };
  }, [clearActiveCheckout, clearPendingIntent, navigate, pushToast, resumePendingIntent, setHydrated]);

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
      <TopBar currentRoute={route} onNavigate={navigate} onOpenAuth={openAuth} />

      <main className="flex-1 min-w-0">
        {showAuthHydrationSkeleton ? (
          <div className="mx-auto max-w-[960px] px-5 py-14 sm:px-8 space-y-5" aria-busy="true">
            <div className="h-12 w-64 bg-[#E4DFD3] animate-pulse" />
            <div className="h-56 bg-[#E4DFD3] animate-pulse" />
          </div>
        ) : (
          <>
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
                onRequireAuth={() => openAuth('login')}
                onEnquirySuccess={() => navigate('account')}
                onOpenProductSheet={setSheetTarget}
              />
            )}

            {route === 'account' && (
              <CustomerAccountView
                onOpenAuth={openAuth}
                onSelectBusiness={(slug) => openBusinessDetail(slug)}
                onNavigateDashboard={() => user && navigate(getDashboardRouteForUser(user))}
              />
            )}

            {(route === 'merchant' || route === 'merchant-verify') && (
              <MerchantPortalView
                onOpenAuth={openAuth}
                defaultOpenVerify={route === 'merchant-verify'}
                onNavigateDashboard={() => user && navigate(getDashboardRouteForUser(user))}
              />
            )}

            {route === 'admin' && <AdminOperationsView />}

            {route === 'architecture' && <ArchitectureView />}

            {(route === 'login' || route === 'register' || route === 'register-merchant') && (
              // Guard: if authenticated on /login, useEffect redirects immediately; avoid painting login form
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
          </>
        )}
      </main>

      <Footer onNavigate={navigate} onOpenInfo={setInfoTopic} />

      <MobileBottomNav
        currentRoute={route}
        hidden={cartOpen || authModalOpen || infoTopic !== null || sheetTarget !== null}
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
        onOrderCompleted={() => {
          queryClient.invalidateQueries({ queryKey: ['my-orders'] });
          navigate('account');
        }}
      />

      <InfoSheetModal topic={infoTopic} onClose={() => setInfoTopic(null)} />

      <ToastContainer />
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
