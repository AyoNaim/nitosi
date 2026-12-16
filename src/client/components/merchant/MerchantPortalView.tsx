import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { LogOut, Check, AlertCircle, Navigation, FileText, Volume2, VolumeX, Bell, BellOff, RefreshCw } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeEnquiryStatus,
  describeOrderStatus,
  describeRegulatoryClassification,
  formatNairaFromKobo,
  formatWatTime,
  getDayLabel,
} from '../../lib/format';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type {
  AvailabilityConfidence,
  AvailabilityEnquiryRecord,
  BusinessHour,
  BusinessSummary,
  BusinessVerificationRecord,
  MenuItemRecord,
  OrderRecord,
  OrderStatus,
  PharmacyProductItem,
  VerificationPhotoRecord,
  VerificationStatus,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import { notify } from '../../lib/notify';
import {
  isMerchantSoundMuted,
  playMerchantOrderChime,
  setMerchantSoundMuted,
  unlockMerchantAlertAudio,
} from '../../lib/alertSound';
import { ConfidenceLabel, VerificationLabel } from '../ui/StatusLabel';
import { BusinessVerificationPanel } from './BusinessVerificationPanel';
import { MerchantWalletPanel } from './MerchantWalletPanel';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

interface MerchantPortalViewProps {
  onOpenAuth: (tab?: 'login' | 'register' | 'merchant') => void;
  defaultOpenVerify?: boolean;
  onNavigateDashboard?: () => void;
  focusedOrderId?: string | null;
  onClearFocusedOrder?: () => void;
}

interface WorkspacePayload {
  business: BusinessSummary;
  pharmacyProducts: PharmacyProductItem[];
  menuItems: MenuItemRecord[];
  verification: {
    verificationStatus: VerificationStatus;
    latestVerification: BusinessVerificationRecord | null;
    draftPhotos: VerificationPhotoRecord[];
  };
  analytics: {
    totalEnquiries: number;
    confirmedEnquiries: number;
    pendingEnquiries: number;
    totalOrders: number;
    revenueKobo: number;
  };
  enquiries: AvailabilityEnquiryRecord[];
  orders: OrderRecord[];
}

export function MerchantPortalView({
  onOpenAuth,
  defaultOpenVerify = false,
  onNavigateDashboard,
  focusedOrderId = null,
  onClearFocusedOrder,
}: MerchantPortalViewProps) {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const queryClient = useQueryClient();

  const isMerchant = user?.role === 'MERCHANT_OWNER' || user?.role === 'MERCHANT_STAFF';
  const [section, setSection] = useState<'orders' | 'enquiries' | 'catalogue' | 'wallet' | 'profile' | 'hours'>('orders');
  const [soundMuted, setSoundMuted] = useState(() => isMerchantSoundMuted());
  const [pushSupported] = useState(
    () =>
      typeof window !== 'undefined' &&
      'Notification' in window &&
      'serviceWorker' in navigator &&
      'PushManager' in window,
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);

  useEffect(() => {
    if (focusedOrderId) {
      setSection('orders');
      const timer = window.setTimeout(() => {
        const el = document.getElementById(`merchant-order-${focusedOrderId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 150);
      return () => window.clearTimeout(timer);
    }
  }, [focusedOrderId]);

  useEffect(() => {
    if (!pushSupported || !isMerchant) return;
    let active = true;
    void navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (active) setPushSubscribed(Boolean(sub));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pushSupported, isMerchant]);

  const handleToggleSound = async () => {
    const nextMuted = !soundMuted;
    setMerchantSoundMuted(nextMuted);
    setSoundMuted(nextMuted);
    if (!nextMuted) {
      await unlockMerchantAlertAudio();
      await playMerchantOrderChime({ force: true });
      notify.success('Order alert chime enabled');
    } else {
      notify.info('Order alert chime muted');
    }
  };

  const handleTogglePushNotifications = async () => {
    if (!pushSupported) {
      notify.warning('Push notifications unavailable', 'Use a supported mobile or desktop browser.');
      return;
    }
    setPushLoading(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existingSub = await reg.pushManager.getSubscription();
      if (existingSub && pushSubscribed) {
        const endpoint = existingSub.endpoint;
        await existingSub.unsubscribe();
        await apiFetch('/api/merchant/push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint }),
        });
        setPushSubscribed(false);
        notify.info('Background push alerts turned off');
        return;
      }

      const vapid = await apiFetch<{ configured: boolean; publicKey: string | null }>(
        '/api/merchant/push/vapid-key',
      );
      if (!vapid.configured || !vapid.publicKey) {
        notify.warning(
          'Push alerts require VAPID server keys',
          'In-app live sound & toast alerts remain active while the dashboard is open.',
        );
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        notify.warning('Notification permission not granted', 'Enable notifications in browser settings to receive background alerts.');
        return;
      }

      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
      });
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('Browser returned incomplete push subscription keys.');
      }

      await apiFetch('/api/merchant/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        }),
      });
      setPushSubscribed(true);
      notify.success('Background push alerts enabled', 'You will receive alerts even when this tab is in the background.');
    } catch (err) {
      notify.error(
        'Could not update push notifications',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    } finally {
      setPushLoading(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    queryClient.removeQueries({ queryKey: ['merchant-workspace'] });
    queryClient.removeQueries({ queryKey: ['merchant-alerts'] });
    queryClient.removeQueries({ queryKey: ['my-orders'] });
    queryClient.removeQueries({ queryKey: ['my-enquiries'] });
    queryClient.removeQueries({ queryKey: ['my-notifications'] });
    queryClient.removeQueries({ queryKey: ['admin-overview'] });
  };

  const { data, isLoading, isError } = useQuery({
    queryKey: ['merchant-workspace', user?.organisationId],
    enabled: Boolean(isMerchant),
    queryFn: () => apiFetch<WorkspacePayload>('/api/merchant/workspace'),
  });

  // Rapid enquiry response state keyed by enquiry ID
  const [replyPrice, setReplyPrice] = useState<Record<string, string>>({});
  const [replyNote, setReplyNote] = useState<Record<string, string>>({});
  const [replyDelivery, setReplyDelivery] = useState<Record<string, boolean>>({});

  // Stock adjustment inputs keyed by product ID
  const [stockDraft, setStockDraft] = useState<Record<string, string>>({});

  // Profile & Hours form state
  const [tagline, setTagline] = useState('');
  const [description, setDescription] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [landmark, setLandmark] = useState('');
  const [area, setArea] = useState('Oke-Fia');
  const [hoursState, setHoursState] = useState<BusinessHour[]>([]);

  // New Pharmacy Product form
  const [prodName, setProdName] = useState('');
  const [prodBrand, setProdBrand] = useState('');
  const [prodGeneric, setProdGeneric] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodPack, setProdPack] = useState('');
  const [prodCat, setProdCat] = useState('General Wellness');
  const [prodConf, setProdConf] = useState<AvailabilityConfidence>('PROVIDER_CONFIRMED');
  const [prodPrice, setProdPrice] = useState('');
  const [prodStock, setProdStock] = useState('12');
  const [prodNote, setProdNote] = useState('');

  // New Menu Item form
  const [menuCat, setMenuCat] = useState('Signature Mains');
  const [menuName, setMenuName] = useState('');
  const [menuDesc, setMenuDesc] = useState('');
  const [menuPrice, setMenuPrice] = useState('');
  const [menuPrep, setMenuPrep] = useState('20');

  useEffect(() => {
    if (data?.business) {
      setTagline(data.business.tagline);
      setDescription(data.business.description);
      setPhone(data.business.phone);
      setAddress(data.business.address);
      setLandmark(data.business.landmark);
      setArea(data.business.area);
      setHoursState(data.business.hours);
    }
  }, [data?.business]);

  const invalidateWorkspace = () => {
    queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
  };

  const respondEnquiryMutation = useMutation({
    mutationFn: (vars: {
      enquiryId: string;
      status: 'CONFIRMED_AVAILABLE' | 'UNAVAILABLE' | 'RESPONDED';
    }) => {
      const priceStr = replyPrice[vars.enquiryId];
      const quotedPriceNaira = priceStr && priceStr.trim() !== '' ? Number(priceStr) : null;
      const defaultNote =
        vars.status === 'CONFIRMED_AVAILABLE'
          ? 'Confirmed physically on our dispensing shelf. Ready for pickup.'
          : 'Currently out of stock at this branch.';
      return apiFetch(`/api/merchant/enquiries/${vars.enquiryId}/respond`, {
        method: 'POST',
        body: JSON.stringify({
          status: vars.status,
          quotedPriceNaira,
          collectionReadyText:
            vars.status === 'CONFIRMED_AVAILABLE' ? 'Ready within 15 minutes at counter' : '',
          eligibleForLocalDelivery: Boolean(replyDelivery[vars.enquiryId]),
          pharmacistNote: replyNote[vars.enquiryId]?.trim() || defaultNote,
        }),
      });
    },
    onSuccess: () => {
      invalidateWorkspace();
      notify.success('Enquiry response sent to customer');
    },
    onError: (err) => {
      notify.error(
        'Unable to respond',
        err instanceof ApiClientError ? err.message : 'Error updating enquiry.',
      );
    },
  });

  const orderStatusMutation = useMutation({
    mutationFn: (vars: {
      orderId: string;
      nextStatus: OrderStatus;
      note?: string;
      verifyPrescription?: boolean;
    }) =>
      apiFetch(`/api/merchant/orders/${vars.orderId}/status`, {
        method: 'POST',
        body: JSON.stringify({
          nextStatus: vars.nextStatus,
          note: vars.note || `Updated to ${vars.nextStatus.replace(/_/g, ' ').toLowerCase()}`,
          verifyPrescription: vars.verifyPrescription,
        }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.success('Order status updated');
    },
    onError: (err) => {
      notify.error(
        'Cannot advance order',
        err instanceof ApiClientError ? err.message : 'Invalid state transition.',
      );
    },
  });

  const retryDispatchMutation = useMutation({
    mutationFn: (orderId: string) =>
      apiFetch<{ dispatched: boolean; outcome: string; offeredRiderIds: string[] }>(
        `/api/merchant/orders/${orderId}/retry-dispatch`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      invalidateWorkspace();
      if (res.dispatched) {
        notify.success('Dispatch wave sent', `Offered to ${res.offeredRiderIds.length} nearby rider(s).`);
      } else if (res.outcome === 'NO_RIDERS_AVAILABLE') {
        notify.warning('No riders online right now', 'We will keep looking and alert you when a rider accepts.');
      } else {
        notify.info('Dispatch status checked', res.outcome.replace(/_/g, ' ').toLowerCase());
      }
    },
    onError: (err) => {
      notify.error(
        'Could not retry dispatch',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  const markApproachingMutation = useMutation({
    mutationFn: (orderId: string) =>
      apiFetch(`/api/merchant/orders/${orderId}/delivery`, {
        method: 'POST',
        body: JSON.stringify({
          status: 'IN_TRANSIT',
          isApproachingDestination: true,
          proofNote: 'Rider approaching drop-off address.',
        }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.success(
        'Customer notified: Rider wà nítòsí!',
        'Live tracking updated with confirmed nearby arrival.',
      );
    },
    onError: (err) => {
      notify.error(
        'Could not update proximity',
        err instanceof ApiClientError ? err.message : 'Ensure order is out for delivery first.',
      );
    },
  });

  const addProductMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/merchant/pharmacy-products', {
        method: 'POST',
        body: JSON.stringify({
          name: prodName,
          brand: prodBrand,
          genericName: prodGeneric,
          description: prodDesc,
          strengthOrPack: prodPack,
          category: prodCat,
          requiresPharmacistReview: true,
          availabilityConfidence: prodConf,
          indicativePriceNaira: prodPrice ? Number(prodPrice) : null,
          stockQuantity: Number(prodStock) || 0,
          notes: prodNote,
        }),
      }),
    onSuccess: () => {
      setProdName('');
      setProdBrand('');
      setProdGeneric('');
      setProdDesc('');
      setProdPack('');
      setProdPrice('');
      setProdStock('12');
      setProdNote('');
      invalidateWorkspace();
      notify.success(
        'Product submitted for Admin safety classification',
        'Customers can enquire immediately; online ordering unlocks after Admin review.',
      );
    },
    onError: (err) => {
      notify.error(
        'Could not add product',
        err instanceof ApiClientError ? err.message : 'Check product details.',
      );
    },
  });

  const toggleConfidenceMutation = useMutation({
    mutationFn: (vars: { id: string; confidence: AvailabilityConfidence; stockQuantity?: number }) =>
      apiFetch(`/api/merchant/pharmacy-products/${vars.id}/confidence`, {
        method: 'PATCH',
        body: JSON.stringify({
          availabilityConfidence: vars.confidence,
          stockQuantity: vars.stockQuantity,
        }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.success('Shelf stock & confidence updated');
    },
  });

  const addMenuMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/merchant/menu-items', {
        method: 'POST',
        body: JSON.stringify({
          menuCategory: menuCat,
          name: menuName,
          description: menuDesc,
          priceNaira: Number(menuPrice),
          prepTimeMinutes: Number(menuPrep) || 20,
          isAvailable: true,
        }),
      }),
    onSuccess: () => {
      setMenuName('');
      setMenuDesc('');
      setMenuPrice('');
      invalidateWorkspace();
      notify.success('Menu item published');
    },
  });

  const toggleMenuAvailability = useMutation({
    mutationFn: (vars: { id: string; isAvailable: boolean }) =>
      apiFetch(`/api/merchant/menu-items/${vars.id}/availability`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: vars.isAvailable }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.info('Menu availability updated');
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/merchant/profile', {
        method: 'PATCH',
        body: JSON.stringify({ tagline, description, phone, address, landmark, area }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.success('Business profile updated');
    },
  });

  const updateHoursMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/merchant/hours', {
        method: 'PUT',
        body: JSON.stringify({ hours: hoursState }),
      }),
    onSuccess: () => {
      invalidateWorkspace();
      notify.success('Operating hours saved & verified');
    },
  });

  if (!user) {
    return (
      <div className="mx-auto max-w-[780px] px-5 py-16 sm:px-8 text-center space-y-5">
        <div className="text-xs font-medium text-[#B86B49]">Nítòsí Business Workspace</div>
        <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">
          Merchant &amp; Pharmacy Desk
        </h1>
        <p className="text-sm text-[#45443F] max-w-[50ch] mx-auto">
          Sign in with an authorised business account to complete verification, respond to customer
          enquiries, fulfil paid orders, and manage your Osogbo storefront.
        </p>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => onOpenAuth('login')}
            className="bg-[#22221F] px-6 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Merchant Sign In
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('merchant')}
            className="border border-[#22221F] px-6 py-3 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
          >
            Register Business Account
          </button>
        </div>
      </div>
    );
  }

  if (!isMerchant) {
    return (
      <div className="mx-auto max-w-[640px] px-5 py-16 sm:px-8">
        <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 sm:p-8 space-y-4">
          <div className="text-xs font-medium text-[#B86B49]">Single-Account Policy</div>
          <h1 className="font-editorial text-3xl text-[#22221F]">
            You are signed in as {user.role === 'ADMIN' ? 'an administrator' : 'an individual customer'}
          </h1>
          <p className="text-xs text-[#45443F] leading-relaxed">
            Signed in as <span className="font-medium text-[#22221F]">{user.email || user.fullName}</span>.
            Nítòsí enforces one account identity per user, so log out before signing into or registering a separate business account.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            {onNavigateDashboard && (
              <button
                type="button"
                onClick={onNavigateDashboard}
                className="bg-[#22221F] px-5 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
              >
                Go to My Dashboard
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="border border-[#22221F] px-5 py-2.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
            >
              Sign Out to Switch
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 space-y-6">
        <div className="h-24 bg-[#E4DFD3] animate-pulse" />
        <div className="h-64 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 text-sm text-[#7A2E2E]">
        Unable to load merchant workspace.
      </div>
    );
  }

  const { business, analytics, enquiries, orders, pharmacyProducts, menuItems, verification } = data;
  const isPharmacy = business.type === 'PHARMACY';

  const tabs: { id: 'orders' | 'enquiries' | 'catalogue' | 'wallet' | 'profile' | 'hours'; label: string }[] = isPharmacy
    ? [
        { id: 'orders', label: `Pharmacy Orders (${orders.length})` },
        { id: 'enquiries', label: `Enquiry Desk (${enquiries.length})` },
        { id: 'catalogue', label: 'Pharmacy Catalogue' },
        { id: 'wallet', label: 'Wallet & Payouts' },
        { id: 'profile', label: 'Business Profile' },
        { id: 'hours', label: 'Operating Hours' },
      ]
    : [
        { id: 'orders', label: `Order Desk (${orders.length})` },
        { id: 'catalogue', label: business.type === 'RESTAURANT' ? 'Menu Management' : 'Catalogue / Offerings' },
        { id: 'wallet', label: 'Wallet & Payouts' },
        { id: 'profile', label: 'Business Profile' },
        { id: 'hours', label: 'Operating Hours' },
      ];

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#22221F]/12 pb-6">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[#B86B49]">
            Nítòsí Business · Tenant-Isolated Workspace ({business.categoryLabel})
          </div>
          <h1 className="font-editorial text-4xl text-[#22221F]">{business.name}</h1>
          <VerificationLabel
            status={business.verificationStatus}
            hoursVerified={business.hoursVerified}
            isOpenNow={business.isOpenNow}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => void handleToggleSound()}
            aria-pressed={!soundMuted}
            className="inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-xs font-medium text-[#22221F] hover:border-[#B86B49] cursor-pointer"
          >
            {soundMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-[#45443F]" aria-hidden="true" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 text-[#2C4A2B]" aria-hidden="true" />
            )}
            <span>{soundMuted ? 'Sound Muted' : 'Chime Active'}</span>
          </button>

          {pushSupported && (
            <button
              type="button"
              disabled={pushLoading}
              onClick={() => void handleTogglePushNotifications()}
              className="inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-xs font-medium text-[#22221F] hover:border-[#B86B49] disabled:opacity-55 cursor-pointer"
            >
              {pushSubscribed ? (
                <Bell className="h-3.5 w-3.5 text-[#2C4A2B]" aria-hidden="true" />
              ) : (
                <BellOff className="h-3.5 w-3.5 text-[#45443F]" aria-hidden="true" />
              )}
              <span>{pushLoading ? 'Updating...' : pushSubscribed ? 'Push Alerts On' : 'Enable Push Alerts'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-2 border border-[#22221F]/25 px-4 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Prominent Business Verification Onboarding & Status Banner */}
      <BusinessVerificationPanel
        business={business}
        verification={
          verification || {
            verificationStatus: business.verificationStatus,
            latestVerification: null,
            draftPhotos: [],
          }
        }
        defaultOpen={defaultOpenVerify}
      />

      {/* Key Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Total Orders</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{analytics.totalOrders}</div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Verified Sales</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#2C4A2B]">
            {formatNairaFromKobo(analytics.revenueKobo)}
          </div>
        </div>
        {isPharmacy ? (
          <>
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
              <div className="text-xs text-[#45443F]">Pending Enquiries</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#B86B49]">
                {analytics.pendingEnquiries}
              </div>
            </div>
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
              <div className="text-xs text-[#45443F]">Catalogue Items</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
                {pharmacyProducts.length}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
              <div className="text-xs text-[#45443F]">Active Menu Items</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
                {menuItems.filter((m) => m.isAvailable).length}
              </div>
            </div>
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
              <div className="text-xs text-[#45443F]">Zone</div>
              <div className="mt-1 text-lg font-semibold truncate">{business.area}</div>
            </div>
          </>
        )}
      </div>

      {/* Workspace Navigation */}
      <div className="flex flex-wrap gap-2 border-b border-[#22221F]/12 pb-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSection(t.id)}
            className={`px-4 py-2 text-xs font-medium cursor-pointer ${
              section === t.id
                ? 'bg-[#22221F] text-[#EDE9DF]'
                : 'border border-[#22221F]/15 bg-[#F5F2EA] text-[#45443F] hover:text-[#22221F]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Wallet & Payouts Workspace */}
      {section === 'wallet' && (
        <MerchantWalletPanel organisationId={user?.organisationId ?? null} />
      )}

      {/* Orders Tab (Unified Pharmacy & Restaurant Order Fulfilment) */}
      {section === 'orders' && (
        <div className="space-y-4">
          {orders.length === 0 ? (
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-xs text-[#45443F]">
              No customer orders received yet.
            </div>
          ) : (
            orders.map((ord) => {
              const awaitingDecision =
                ord.paymentStatus === 'PAID' &&
                (ord.status === 'PENDING' ||
                  ord.status === 'AWAITING_PHARMACY_CONFIRMATION' ||
                  ord.status === 'AWAITING_PRESCRIPTION_VERIFICATION');

              const isReadyState =
                ord.status === 'READY' ||
                ord.status === 'READY_FOR_COLLECTION' ||
                ord.status === 'READY_FOR_DISPATCH';

              const isFocused = focusedOrderId === ord.id;
              return (
                <div
                  key={ord.id}
                  id={`merchant-order-${ord.id}`}
                  className={`border p-5 space-y-4 transition-colors ${
                    isFocused
                      ? 'border-2 border-[#B86B49] bg-[#F5F2EA] shadow-md'
                      : 'border-[#22221F]/15 bg-[#F5F2EA]'
                  }`}
                >
                  {isFocused && onClearFocusedOrder && (
                    <div className="flex items-center justify-between text-[11px] font-medium text-[#B86B49]">
                      <span>Selected from alert</span>
                      <button
                        type="button"
                        onClick={onClearFocusedOrder}
                        className="underline cursor-pointer"
                      >
                        Clear highlight
                      </button>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22221F]/10 pb-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold">{ord.orderNumber}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {ord.customerName} ({ord.customerPhone})
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{ord.fulfilmentMethod}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono font-semibold">Payment: {ord.paymentStatus}</span>
                      <span className="font-semibold text-[#B86B49]">{describeOrderStatus(ord.status)}</span>
                    </div>
                  </div>

                  {ord.requiresPrescriptionValidation && (
                    <div className="border border-[#B86B49]/40 bg-[#EDE9DF] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <FileText className="h-4 w-4 text-[#B86B49] shrink-0" aria-hidden="true" />
                        <span>
                          Customer Prescription Ref:{' '}
                          <strong className="font-mono">{ord.prescriptionReference || 'Missing'}</strong>
                        </span>
                      </div>
                      <span
                        className={`font-semibold ${
                          ord.prescriptionVerified ? 'text-[#2C4A2B]' : 'text-[#8C4D30]'
                        }`}
                      >
                        {ord.prescriptionVerified ? 'Verified by Pharmacist' : 'Verification Required Before Packing'}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <div className="space-y-1">
                      {ord.items.map((item) => (
                        <div key={item.id} className="flex justify-between gap-2">
                          <span>
                            {item.quantity}× {item.itemName}
                          </span>
                          <span className="font-mono tabular-nums">{formatNairaFromKobo(item.lineTotalKobo)}</span>
                        </div>
                      ))}
                      <div className="border-t border-[#22221F]/10 pt-1.5 flex justify-between font-semibold">
                        <span>Order Total</span>
                        <span className="font-mono tabular-nums">{formatNairaFromKobo(ord.totalKobo)}</span>
                      </div>
                    </div>

                    <div className="text-[#45443F] space-y-1">
                      <div>
                        Destination: <strong className="text-[#22221F]">{ord.deliveryAddress}</strong> ({ord.deliveryArea})
                      </div>
                      {ord.deliveryInstructions && <div>Note: “{ord.deliveryInstructions}”</div>}
                      {ord.delivery && (
                        <div className="pt-1 text-[#22221F]">
                          Rider: {ord.delivery.partnerName} · {ord.delivery.status}
                          {ord.delivery.isApproachingDestination && (
                            <span className="ml-2 font-semibold text-[#B86B49]">· Approaching (Wà nítòsí)</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 border-t border-[#22221F]/10 pt-3">
                    {awaitingDecision && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            orderStatusMutation.mutate({
                              orderId: ord.id,
                              nextStatus: 'ACCEPTED',
                              verifyPrescription: ord.requiresPrescriptionValidation ? true : undefined,
                              note: ord.requiresPrescriptionValidation
                                ? 'Prescription verified and shelf stock confirmed by pharmacist'
                                : 'Confirmed by dispensing team',
                            })
                          }
                          className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#2C4A2B] cursor-pointer"
                        >
                          {ord.status === 'AWAITING_PRESCRIPTION_VERIFICATION'
                            ? 'Verify Prescription & Accept'
                            : ord.orderCategory === 'PHARMACY'
                              ? 'Confirm Stock & Accept'
                              : 'Accept Order'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            orderStatusMutation.mutate({
                              orderId: ord.id,
                              nextStatus: 'REJECTED',
                              note: 'Declined by provider desk',
                            })
                          }
                          className="border border-[#7A2E2E] px-4 py-2 text-xs font-medium text-[#7A2E2E] cursor-pointer"
                        >
                          Decline
                        </button>
                      </>
                    )}

                    {ord.status === 'ACCEPTED' && (
                      <button
                        type="button"
                        onClick={() => orderStatusMutation.mutate({ orderId: ord.id, nextStatus: 'PREPARING' })}
                        className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] cursor-pointer"
                      >
                        {isPharmacy ? 'Start Dispensing & Packing' : 'Mark Preparing'}
                      </button>
                    )}

                    {ord.status === 'PREPARING' && (
                      <button
                        type="button"
                        onClick={() =>
                          orderStatusMutation.mutate({
                            orderId: ord.id,
                            nextStatus:
                              ord.fulfilmentMethod === 'COLLECTION'
                                ? isPharmacy
                                  ? 'READY_FOR_COLLECTION'
                                  : 'READY'
                                : isPharmacy
                                  ? 'READY_FOR_DISPATCH'
                                  : 'READY',
                          })
                        }
                        className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] cursor-pointer"
                      >
                        {ord.fulfilmentMethod === 'COLLECTION'
                          ? 'Mark Ready for Customer Pickup'
                          : 'Mark Ready & Assign Partner Rider'}
                      </button>
                    )}

                    {isReadyState && (
                      <button
                        type="button"
                        onClick={() =>
                          orderStatusMutation.mutate({
                            orderId: ord.id,
                            nextStatus: ord.fulfilmentMethod === 'DELIVERY' ? 'OUT_FOR_DELIVERY' : 'DELIVERED',
                          })
                        }
                        className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] cursor-pointer"
                      >
                        {ord.fulfilmentMethod === 'DELIVERY' ? 'Dispatch Out for Delivery' : 'Confirm Collected'}
                      </button>
                    )}

                    {ord.fulfilmentMethod === 'DELIVERY' &&
                      ord.paymentStatus === 'PAID' &&
                      (ord.status === 'READY_FOR_DISPATCH' ||
                        ord.status === 'READY' ||
                        ord.status === 'ACCEPTED' ||
                        ord.status === 'PREPARING') &&
                      (!ord.delivery || ord.delivery.status === 'REQUESTED') && (
                        <button
                          type="button"
                          disabled={retryDispatchMutation.isPending}
                          onClick={() => retryDispatchMutation.mutate(ord.id)}
                          className="inline-flex items-center gap-1.5 border border-[#B86B49] bg-[#EDE9DF] px-4 py-2 text-xs font-medium text-[#B86B49] hover:bg-[#B86B49] hover:text-[#EDE9DF] disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Retry Rider Dispatch</span>
                        </button>
                      )}

                    {ord.status === 'OUT_FOR_DELIVERY' && (
                      <>
                        {ord.delivery && !ord.delivery.isApproachingDestination && (
                          <button
                            type="button"
                            onClick={() => markApproachingMutation.mutate(ord.id)}
                            className="inline-flex items-center gap-1.5 border border-[#B86B49] bg-[#EDE9DF] px-4 py-2 text-xs font-medium text-[#B86B49] hover:bg-[#B86B49] hover:text-[#EDE9DF] cursor-pointer"
                          >
                            <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Mark Rider Nearby (Wà nítòsí)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => orderStatusMutation.mutate({ orderId: ord.id, nextStatus: 'DELIVERED' })}
                          className="bg-[#2C4A2B] px-4 py-2 text-xs font-medium text-[#EDE9DF] cursor-pointer"
                        >
                          Confirm Delivered
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Enquiries Tab (Pharmacies) */}
      {section === 'enquiries' && isPharmacy && (
        <div className="space-y-4">
          {enquiries.length === 0 ? (
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-xs text-[#45443F]">
              No customer availability enquiries yet.
            </div>
          ) : (
            enquiries.map((enq) => {
              const isActionable = enq.status === 'PENDING' || enq.status === 'RESPONDED';
              return (
                <div key={enq.id} className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22221F]/10 pb-3 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold">{enq.referenceCode}</span>
                      <span aria-hidden="true">·</span>
                      <span>Customer: {enq.customerName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{enq.fulfilmentPreference}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-[11px] text-[#45443F] tabular-nums">
                        Expires {formatWatTime(enq.expiresAt)}
                      </span>
                      <span className="font-semibold text-[#B86B49]">{describeEnquiryStatus(enq.status)}</span>
                    </div>
                  </div>

                  <div className="text-sm font-semibold text-[#22221F]">
                    {enq.requestedQuery} · Qty {enq.quantityRequested}
                  </div>
                  {enq.customerNote && (
                    <p className="text-xs text-[#45443F]">Customer note: “{enq.customerNote}”</p>
                  )}

                  {isActionable ? (
                    <div className="border-t border-[#22221F]/10 pt-4 grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
                      <div className="lg:col-span-2">
                        <label className="block text-[11px] font-medium mb-1">Price (₦, optional)</label>
                        <input
                          type="number"
                          min={0}
                          placeholder="e.g. 3800"
                          value={replyPrice[enq.id] ?? ''}
                          onChange={(e) => setReplyPrice({ ...replyPrice, [enq.id]: e.target.value })}
                          className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-2 text-xs font-mono"
                        />
                      </div>
                      <div className="lg:col-span-4">
                        <label className="block text-[11px] font-medium mb-1">Dispensary note</label>
                        <input
                          type="text"
                          placeholder="Confirmed on shelf; bring Rx if applicable"
                          value={replyNote[enq.id] ?? ''}
                          onChange={(e) => setReplyNote({ ...replyNote, [enq.id]: e.target.value })}
                          className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-2 text-xs"
                        />
                      </div>
                      <div className="lg:col-span-2 pb-2">
                        <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(replyDelivery[enq.id])}
                            onChange={(e) =>
                              setReplyDelivery({ ...replyDelivery, [enq.id]: e.target.checked })
                            }
                            className="accent-[#22221F]"
                          />
                          <span>Delivery eligible</span>
                        </label>
                      </div>
                      <div className="lg:col-span-4 flex gap-2">
                        <button
                          type="button"
                          disabled={respondEnquiryMutation.isPending}
                          onClick={() =>
                            respondEnquiryMutation.mutate({
                              enquiryId: enq.id,
                              status: 'CONFIRMED_AVAILABLE',
                            })
                          }
                          className="flex-1 inline-flex items-center justify-center gap-1.5 bg-[#2C4A2B] py-2.5 px-3 text-xs font-medium text-[#EDE9DF] hover:opacity-90 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Confirm Available</span>
                        </button>
                        <button
                          type="button"
                          disabled={respondEnquiryMutation.isPending}
                          onClick={() =>
                            respondEnquiryMutation.mutate({
                              enquiryId: enq.id,
                              status: 'UNAVAILABLE',
                            })
                          }
                          className="inline-flex items-center justify-center gap-1.5 border border-[#7A2E2E] py-2.5 px-3 text-xs font-medium text-[#7A2E2E] hover:bg-[#7A2E2E] hover:text-[#EDE9DF] cursor-pointer"
                        >
                          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Unavailable</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    enq.response && (
                      <div className="text-xs text-[#45443F] border-t border-[#22221F]/10 pt-2">
                        Responded by {enq.response.responderName}: “{enq.response.pharmacistNote}”
                      </div>
                    )
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Catalogue / Menu Management */}
      {section === 'catalogue' && isPharmacy && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-3">
            <div>
              <h2 className="font-editorial text-2xl">Published Pharmacy Catalogue</h2>
              <p className="text-xs text-[#45443F]">
                Regulatory safety classifications are governed exclusively by Nítòsí Operations.
              </p>
            </div>
            <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
              {pharmacyProducts.map((p) => {
                const reg = describeRegulatoryClassification(p.regulatoryClassification, p.listingStatus);
                const draftStock = stockDraft[p.id] ?? String(p.stockQuantity);
                return (
                  <div key={p.id} className="p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">
                          {p.name} ({p.strengthOrPack})
                        </div>
                        <div className="text-xs text-[#45443F]">
                          {p.category} · {formatNairaFromKobo(p.indicativePriceKobo)} · Stock: {p.stockQuantity}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3">
                          <ConfidenceLabel confidence={p.availabilityConfidence} />
                          <span className={`text-[11px] font-semibold ${reg.toneClass}`}>
                            Admin Class: {reg.label}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <input
                          type="number"
                          min={0}
                          max={5000}
                          aria-label={`Stock quantity for ${p.name}`}
                          value={draftStock}
                          onChange={(e) => setStockDraft({ ...stockDraft, [p.id]: e.target.value })}
                          className="w-20 border border-[#22221F]/25 bg-[#EDE9DF] px-2 py-1.5 text-xs font-mono tabular-nums"
                        />
                        <select
                          value={p.availabilityConfidence}
                          onChange={(e) =>
                            toggleConfidenceMutation.mutate({
                              id: p.id,
                              confidence: e.target.value as AvailabilityConfidence,
                              stockQuantity: Number(draftStock),
                            })
                          }
                          className="border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-1.5 text-xs"
                        >
                          <option value="PROVIDER_CONFIRMED">Provider-confirmed</option>
                          <option value="AWAITING_CONFIRMATION">Awaiting confirmation</option>
                          <option value="UNVERIFIED">Unverified</option>
                          <option value="UNAVAILABLE">Unavailable</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            toggleConfidenceMutation.mutate({
                              id: p.id,
                              confidence: p.availabilityConfidence,
                              stockQuantity: Math.max(0, Number(draftStock) || 0),
                            })
                          }
                          className="bg-[#22221F] px-3 py-1.5 text-xs text-[#EDE9DF] cursor-pointer"
                        >
                          Save Stock
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addProductMutation.mutate();
            }}
            className="lg:col-span-5 border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3 self-start"
          >
            <h3 className="font-editorial text-2xl">Submit New Product</h3>
            <p className="text-[11px] text-[#45443F] leading-relaxed">
              New products enter <span className="font-mono">PENDING_ADMIN_APPROVAL</span> until Nítòsí
              Operations classifies them as OTC Eligible, Pharmacist Review, or Prescription Only.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Product name"
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
              <input
                type="text"
                placeholder="Brand (optional)"
                value={prodBrand}
                onChange={(e) => setProdBrand(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
            </div>
            <input
              type="text"
              placeholder="Generic / active ingredient"
              value={prodGeneric}
              onChange={(e) => setProdGeneric(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Strength / Pack"
                value={prodPack}
                onChange={(e) => setProdPack(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                placeholder="Category"
                value={prodCat}
                onChange={(e) => setProdCat(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={prodConf}
                onChange={(e) => setProdConf(e.target.value as AvailabilityConfidence)}
                className="col-span-1 border border-[#22221F]/25 bg-[#EDE9DF] px-2 py-2 text-xs"
              >
                <option value="PROVIDER_CONFIRMED">Confirmed</option>
                <option value="AWAITING_CONFIRMATION">Awaiting</option>
                <option value="UNVERIFIED">Unverified</option>
                <option value="UNAVAILABLE">Unavailable</option>
              </select>
              <input
                type="number"
                min={0}
                placeholder="Price (₦)"
                value={prodPrice}
                onChange={(e) => setProdPrice(e.target.value)}
                className="col-span-1 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-mono"
              />
              <input
                type="number"
                min={0}
                placeholder="Stock qty"
                value={prodStock}
                onChange={(e) => setProdStock(e.target.value)}
                className="col-span-1 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-mono"
              />
            </div>
            <textarea
              rows={2}
              placeholder="Description / patient notes"
              value={prodDesc || prodNote}
              onChange={(e) => {
                setProdDesc(e.target.value);
                setProdNote(e.target.value);
              }}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={addProductMutation.isPending}
              className="w-full bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              Submit for Safety Classification
            </button>
          </form>
        </div>
      )}

      {section === 'catalogue' && !isPharmacy && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-3">
            <h2 className="font-editorial text-2xl">Active Kitchen Menu</h2>
            <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
              {menuItems.map((m) => (
                <div key={m.id} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold">{m.name}</div>
                    <div className="text-xs text-[#45443F]">
                      {m.menuCategory} ·{' '}
                      <span className="font-mono tabular-nums">{formatNairaFromKobo(m.priceKobo)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleMenuAvailability.mutate({ id: m.id, isAvailable: !m.isAvailable })}
                    className={`px-3 py-1.5 text-xs font-medium border cursor-pointer ${
                      m.isAvailable
                        ? 'border-[#2C4A2B] text-[#2C4A2B]'
                        : 'border-[#7A2E2E] text-[#7A2E2E]'
                    }`}
                  >
                    {m.isAvailable ? 'In Stock (Toggle)' : 'Sold Out (Toggle)'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addMenuMutation.mutate();
            }}
            className="lg:col-span-5 border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3 self-start"
          >
            <h3 className="font-editorial text-2xl">Add Menu Dish</h3>
            <input
              type="text"
              required
              placeholder="Dish name"
              value={menuName}
              onChange={(e) => setMenuName(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder="Category"
                value={menuCat}
                onChange={(e) => setMenuCat(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
              <input
                type="number"
                required
                min={100}
                placeholder="Price in Naira (₦)"
                value={menuPrice}
                onChange={(e) => setMenuPrice(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-mono"
              />
            </div>
            <input
              type="number"
              min={5}
              max={180}
              placeholder="Prep time (mins)"
              value={menuPrep}
              onChange={(e) => setMenuPrep(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-mono"
            />
            <textarea
              rows={2}
              required
              placeholder="Description & ingredients"
              value={menuDesc}
              onChange={(e) => setMenuDesc(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={addMenuMutation.isPending}
              className="w-full bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              Add to Menu
            </button>
          </form>
        </div>
      )}

      {/* Business Profile Editor */}
      {section === 'profile' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updateProfileMutation.mutate();
          }}
          className="max-w-xl border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4"
        >
          <h2 className="font-editorial text-2xl">Edit Public Profile</h2>
          <div>
            <label className="block text-xs font-medium mb-1">Tagline</label>
            <input
              type="text"
              required
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Description</label>
            <textarea
              rows={3}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Phone</label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Area</label>
              <select
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
              >
                {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Address</label>
            <input
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Landmark</label>
            <input
              type="text"
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            />
          </div>
          <button
            type="submit"
            disabled={updateProfileMutation.isPending}
            className="bg-[#22221F] px-6 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Save Business Profile
          </button>
        </form>
      )}

      {/* Operating Hours Editor */}
      {section === 'hours' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updateHoursMutation.mutate();
          }}
          className="max-w-xl border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4"
        >
          <h2 className="font-editorial text-2xl">Operating Hours</h2>
          <div className="divide-y divide-[#22221F]/10 text-xs">
            {hoursState.map((h, idx) => (
              <div key={h.dayOfWeek} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                <span className="w-24 font-medium">{getDayLabel(h.dayOfWeek)}</span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={h.isClosed}
                    onChange={(e) =>
                      setHoursState(
                        hoursState.map((row, i) => (i === idx ? { ...row, isClosed: e.target.checked } : row)),
                      )
                    }
                  />
                  <span>Closed</span>
                </label>
                <div className="flex items-center gap-2 font-mono">
                  <input
                    type="time"
                    disabled={h.isClosed}
                    value={h.openTime}
                    onChange={(e) =>
                      setHoursState(
                        hoursState.map((row, i) => (i === idx ? { ...row, openTime: e.target.value } : row)),
                      )
                    }
                    className="border border-[#22221F]/25 bg-[#EDE9DF] px-2 py-1"
                  />
                  <span>–</span>
                  <input
                    type="time"
                    disabled={h.isClosed}
                    value={h.closeTime}
                    onChange={(e) =>
                      setHoursState(
                        hoursState.map((row, i) => (i === idx ? { ...row, closeTime: e.target.value } : row)),
                      )
                    }
                    className="border border-[#22221F]/25 bg-[#EDE9DF] px-2 py-1"
                  />
                </div>
              </div>
            ))}
          </div>
          <button
            type="submit"
            disabled={updateHoursMutation.isPending}
            className="bg-[#22221F] px-6 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Save &amp; Verify Hours
          </button>
        </form>
      )}
    </div>
  );
}
