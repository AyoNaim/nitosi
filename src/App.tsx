import { useState, useEffect, useCallback } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { TopBar, type AppRoute } from './client/components/layout/TopBar';
import { Footer, type CustomerInfoTopic } from './client/components/layout/Footer';
import { MobileBottomNav } from './client/components/layout/MobileBottomNav';
import { AuthModal } from './client/components/layout/AuthModal';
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
import { useAuthStore } from './client/stores/authStore';
import { useCartStore, type CartEntry } from './client/stores/cartStore';
import { useIntentStore } from './client/stores/intentStore';
import { useToastStore } from './client/stores/toastStore';
import type {
  AuthUser,
  PurchaseIntentRevalidationResult,
  SafeReturnRoute,
} from './shared/types';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      retry: 1,
    },
  },
});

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

function AppShell() {
  const [route, setRoute] = useState<AppRoute>('home');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [prefillProductId, setPrefillProductId] = useState<string | null>(null);
  const [prefillQuery, setPrefillQuery] = useState<string | null>(null);

  const [sheetTarget, setSheetTarget] = useState<ProductSheetTarget>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalTab, setAuthModalTab] = useState<'login' | 'register' | 'merchant'>('login');
  const [infoTopic, setInfoTopic] = useState<CustomerInfoTopic | null>(null);

  const cartOpen = useCartStore((s) => s.isOpen);
  const restoreIntentCheckout = useCartStore((s) => s.restoreIntentCheckout);
  const setSession = useAuthStore((s) => s.setSession);
  const clearPendingIntent = useIntentStore((s) => s.clearPendingIntent);
  const setEnquiryDraft = useIntentStore((s) => s.setEnquiryDraft);
  const pushToast = useToastStore((s) => s.pushToast);

  const navigate = useCallback((nextRoute: AppRoute) => {
    setRoute(nextRoute);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openBusinessDetail = useCallback(
    (slug: string, prodId?: string, queryText?: string) => {
      setSelectedSlug(slug);
      setPrefillProductId(prodId ?? null);
      setPrefillQuery(queryText ?? null);
      navigate('business-detail');
    },
    [navigate],
  );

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
          navigate('business-detail');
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
        }
        navigate(res.intent.returnRoute || 'home');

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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const biz = params.get('business');
    const view = params.get('view') as AppRoute | null;
    const googleCode = params.get('google_auth_code');
    const googleCancelled = params.get('google_auth_cancelled');
    const googleError = params.get('google_auth_error');
    const paramIntentId = params.get('intent');

    const cleanQueryParams = () => {
      if (
        params.has('google_auth_code') ||
        params.has('google_auth_cancelled') ||
        params.has('google_auth_error') ||
        params.has('intent')
      ) {
        const cleaned = new URLSearchParams();
        if (biz) cleaned.set('business', biz);
        else if (view) cleaned.set('view', view);
        const qs = cleaned.toString();
        window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
      }
    };

    if (biz) {
      setSelectedSlug(biz);
      setRoute('business-detail');
    } else if (
      view &&
      ['home', 'search', 'pharmacies', 'restaurants', 'account', 'merchant', 'admin'].includes(view)
    ) {
      setRoute(view);
    }

    if (googleCancelled) {
      cleanQueryParams();
      const pending = useIntentStore.getState().pendingMeta;
      if (pending?.businessSlug && (view === 'business-detail' || pending.returnRoute === 'business-detail')) {
        setSelectedSlug(pending.businessSlug);
        setRoute('business-detail');
      }
      pushToast({
        title: 'Google sign-in cancelled',
        detail: 'Your saved item or basket is still waiting for you.',
      });
      return;
    }

    if (googleError) {
      cleanQueryParams();
      pushToast({
        title: 'Google sign-in unavailable',
        detail: googleError,
        tone: 'error',
      });
      return;
    }

    if (googleCode) {
      cleanQueryParams();
      apiFetch<{
        token: string;
        user: AuthUser;
        intentId: string | null;
        returnRoute: SafeReturnRoute;
        isNewAccount: boolean;
        linkedExistingAccount: boolean;
      }>('/api/auth/google/exchange', {
        method: 'POST',
        body: JSON.stringify({ code: googleCode }),
      })
        .then(async (data) => {
          setSession(data.token, data.user);
          pushToast({
            title: data.linkedExistingAccount
              ? `Signed in & linked Google to ${data.user.fullName}`
              : `Signed in as ${data.user.fullName}`,
            tone: 'success',
          });
          const pendingId = data.intentId || paramIntentId || useIntentStore.getState().pendingMeta?.intentId;
          if (pendingId) {
            await resumePendingIntent(pendingId);
          } else if (data.user.role === 'MERCHANT_OWNER' || data.user.role === 'MERCHANT_STAFF') {
            navigate('merchant');
          } else if (data.user.role === 'ADMIN') {
            navigate('admin');
          } else if (data.returnRoute) {
            navigate(data.returnRoute);
          }
        })
        .catch((err) => {
          pushToast({
            title: 'Google sign-in failed',
            detail: err instanceof ApiClientError ? err.message : 'Unable to complete sign-in.',
            tone: 'error',
          });
        });
    }
  }, [navigate, pushToast, resumePendingIntent, setSession]);

  const openAuth = (tab: 'login' | 'register' | 'merchant' = 'login') => {
    setAuthModalTab(tab);
    setAuthModalOpen(true);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#EDE9DF] text-[#22221F] pb-16 md:pb-0">
      <TopBar currentRoute={route} onNavigate={navigate} onOpenAuth={openAuth} />

      <main className="flex-1 min-w-0">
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

        {route === 'pharmacies' && (
          <DirectoryView type="PHARMACY" onSelectBusiness={(slug) => openBusinessDetail(slug)} />
        )}

        {route === 'restaurants' && (
          <DirectoryView type="RESTAURANT" onSelectBusiness={(slug) => openBusinessDetail(slug)} />
        )}

        {route === 'business-detail' && selectedSlug && (
          <BusinessDetailView
            slug={selectedSlug}
            prefillProductId={prefillProductId}
            prefillQuery={prefillQuery}
            onBack={() => navigate('search')}
            onRequireAuth={() => openAuth('login')}
            onEnquirySuccess={() => navigate('account')}
            onOpenProductSheet={setSheetTarget}
          />
        )}

        {route === 'account' && (
          <CustomerAccountView
            onOpenAuth={openAuth}
            onSelectBusiness={(slug) => openBusinessDetail(slug)}
          />
        )}

        {route === 'merchant' && <MerchantPortalView onOpenAuth={openAuth} />}

        {route === 'admin' && <AdminOperationsView />}

        {route === 'architecture' && <ArchitectureView />}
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
          navigate('business-detail');
        }}
      />

      <AuthModal
        isOpen={authModalOpen}
        initialTab={authModalTab}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={async (user) => {
          const pendingId = useIntentStore.getState().pendingMeta?.intentId;
          if (pendingId) {
            await resumePendingIntent(pendingId);
            return;
          }
          if (user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF') {
            navigate('merchant');
          } else if (user.role === 'ADMIN') {
            navigate('admin');
          }
        }}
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
