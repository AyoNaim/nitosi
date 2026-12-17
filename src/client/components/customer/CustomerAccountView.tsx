import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Phone,
  Bell,
  LogOut,
  MapPin,
  LifeBuoy,
  Navigation,
  FileText,
  RefreshCw,
  AlertTriangle,
  Wallet,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeEnquiryStatus,
  describeOrderStatus,
  formatNairaFromKobo,
  formatWatTime,
  getConsumerDeliveryHeadline,
} from '../../lib/format';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type {
  AuthUser,
  AvailabilityEnquiryRecord,
  CustomerWalletOverview,
  NotificationRecord,
  OrderRecord,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import { notify } from '../../lib/notify';
import { GoogleSignInButton } from '../auth/GoogleSignInButton';
import { OrderTrackingStepper, isOrderTerminalForPolling } from './OrderTrackingStepper';
import { LiveOrderTrackingPanel } from './LiveOrderTrackingPanel';
import { CustomerWalletPanel } from './CustomerWalletPanel';

function isSafeHttpsCheckoutUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

interface CustomerAccountViewProps {
  onOpenAuth: (tab?: 'login' | 'register' | 'merchant') => void;
  onSelectBusiness: (slug: string) => void;
  onNavigateDashboard?: () => void;
  onTrackOrder?: (orderId: string) => void;
  initialTab?: 'orders' | 'wallet' | 'enquiries' | 'profile' | 'support';
}

export function CustomerAccountView({
  onOpenAuth,
  onSelectBusiness,
  onNavigateDashboard,
  onTrackOrder,
  initialTab = 'orders',
}: CustomerAccountViewProps) {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const logout = useAuthStore((s) => s.logout);
  const queryClient = useQueryClient();

  const handleLogout = async () => {
    await logout();
    queryClient.removeQueries({ queryKey: ['my-orders'] });
    queryClient.removeQueries({ queryKey: ['my-enquiries'] });
    queryClient.removeQueries({ queryKey: ['my-notifications'] });
    queryClient.removeQueries({ queryKey: ['customer-wallet'] });
    queryClient.removeQueries({ queryKey: ['customer-wallet-transactions'] });
    queryClient.removeQueries({ queryKey: ['merchant-workspace'] });
    queryClient.removeQueries({ queryKey: ['admin-overview'] });
  };

  const [tab, setTab] = useState<'orders' | 'wallet' | 'enquiries' | 'profile' | 'support'>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [retrySession, setRetrySession] = useState<{
    orderId: string;
    orderNumber: string;
    provider: 'FLUTTERWAVE' | 'PAYSTACK';
    reference: string;
    amountKobo: number;
    mode: 'LIVE' | 'SANDBOX';
    checkoutUrl: string | null;
    sandboxVerificationToken?: string;
  } | null>(null);
  const [retryingOrderId, setRetryingOrderId] = useState<string | null>(null);

  const [fullName, setFullName] = useState(user?.fullName || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [defaultArea, setDefaultArea] = useState(user?.defaultArea || 'Oke-Fia');
  const [savedAddress, setSavedAddress] = useState(user?.savedAddress || '');
  const [notifySms, setNotifySms] = useState(user?.notifySms ?? true);
  const [notifyEmail, setNotifyEmail] = useState(user?.notifyEmail ?? true);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName || '');
      setPhone(user.phone || '');
      setDefaultArea(user.defaultArea || 'Oke-Fia');
      setSavedAddress(user.savedAddress || '');
      setNotifySms(user.notifySms ?? true);
      setNotifyEmail(user.notifyEmail ?? true);
    }
  }, [user]);

  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketCategory, setTicketCategory] = useState<'ENQUIRY_ISSUE' | 'ORDER_DELIVERY' | 'GENERAL'>('ORDER_DELIVERY');
  const [ticketDescription, setTicketDescription] = useState('');

  const isCustomer = user?.role === 'CUSTOMER';

  const { data: walletOverview } = useQuery({
    queryKey: ['customer-wallet', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () => apiFetch<CustomerWalletOverview>('/api/wallet'),
  });

  const { data: enquiriesData } = useQuery({
    queryKey: ['my-enquiries', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () => apiFetch<{ enquiries: AvailabilityEnquiryRecord[] }>('/api/enquiries/mine'),
  });

  const {
    data: ordersData,
    refetch: refetchOrders,
    isFetching: isFetchingOrders,
  } = useQuery({
    queryKey: ['my-orders', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () => apiFetch<{ orders: OrderRecord[] }>('/api/orders/mine'),
    refetchInterval: (query) => {
      const list = query.state.data?.orders ?? [];
      const hasActiveOrder = list.some((ord) => !isOrderTerminalForPolling(ord.status));
      return hasActiveOrder ? 5000 : false;
    },
  });

  const { data: notificationsData } = useQuery({
    queryKey: ['my-notifications', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () => apiFetch<{ notifications: NotificationRecord[] }>('/api/auth/notifications'),
    refetchInterval: () => {
      const list = ordersData?.orders ?? [];
      const hasActiveOrder = list.some((ord) => !isOrderTerminalForPolling(ord.status));
      return hasActiveOrder ? 10000 : false;
    },
  });

  const cancelEnquiryMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/enquiries/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['my-enquiries'] });
      notify.info('Enquiry cancelled');
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ user: AuthUser }>('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName,
          phone,
          defaultArea,
          savedAddress,
          notifySms,
          notifyEmail,
        }),
      }),
    onSuccess: (res) => {
      setUser(res.user);
      notify.success('Profile saved');
    },
    onError: (err) => {
      notify.error(
        'Unable to save profile',
        err instanceof ApiClientError ? err.message : 'Please check your fields.',
      );
    },
  });

  const ticketMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/auth/support-tickets', {
        method: 'POST',
        body: JSON.stringify({
          subject: ticketSubject,
          category: ticketCategory,
          description: ticketDescription,
        }),
      }),
    onSuccess: () => {
      setTicketSubject('');
      setTicketDescription('');
      notify.success(
        'Support ticket submitted',
        'Nítòsí Operations will follow up shortly.',
      );
    },
  });

  const openOrderSupport = (orderNumber: string) => {
    setTicketCategory('ORDER_DELIVERY');
    setTicketSubject(`Help with order ${orderNumber}`);
    setTicketDescription(`Hi Nítòsí Support, I need assistance with my order ${orderNumber}: `);
    setTab('support');
  };

  const handlePayOrderWithWallet = async (ord: OrderRecord) => {
    setRetryingOrderId(ord.id);
    try {
      await apiFetch<{ order: OrderRecord }>('/api/wallet/pay-order', {
        method: 'POST',
        body: JSON.stringify({ orderId: ord.id }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my-orders'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-wallet'] }),
        queryClient.invalidateQueries({ queryKey: ['customer-wallet-transactions'] }),
        queryClient.invalidateQueries({ queryKey: ['my-notifications'] }),
      ]);
      notify.success(
        'Your order wà nítòsí!',
        `Paid ${formatNairaFromKobo(ord.totalKobo)} from your Nítòsí Wallet.`,
      );
      setRetrySession(null);
    } catch (err) {
      notify.error(
        'Wallet payment could not complete',
        err instanceof ApiClientError ? err.message : 'Check your wallet balance or top up.',
      );
    } finally {
      setRetryingOrderId(null);
    }
  };

  const handleStartRetryPayment = async (
    ord: OrderRecord,
    provider: 'FLUTTERWAVE' | 'PAYSTACK',
  ) => {
    setRetryingOrderId(ord.id);
    try {
      const initRes = await apiFetch<{
        provider: 'FLUTTERWAVE' | 'PAYSTACK';
        reference: string;
        amountKobo: number;
        mode: 'LIVE' | 'SANDBOX';
        checkoutUrl: string | null;
        sandboxVerificationToken?: string;
      }>('/api/payments/initialize', {
        method: 'POST',
        body: JSON.stringify({ orderId: ord.id, paymentProvider: provider }),
      });
      setRetrySession({
        orderId: ord.id,
        orderNumber: ord.orderNumber,
        ...initRes,
      });
      if (initRes.mode === 'LIVE' && isSafeHttpsCheckoutUrl(initRes.checkoutUrl)) {
        try {
          if (typeof window !== 'undefined' && window.self === window.top) {
            window.location.assign(initRes.checkoutUrl);
          }
        } catch {
          // Cross-origin frame keeps explicit link below
        }
      }
    } catch (err) {
      notify.error(
        'Unable to restart payment',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    } finally {
      setRetryingOrderId(null);
    }
  };

  const handleVerifyLiveRetryPayment = async () => {
    if (!retrySession) return;
    setRetryingOrderId(retrySession.orderId);
    try {
      const res = await apiFetch<{ paymentStatus: string; message?: string }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          reference: retrySession.reference,
          orderId: retrySession.orderId,
          provider: retrySession.provider,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['my-notifications'] });
      if (res.paymentStatus === 'PAID') {
        notify.success(
          'Your order wà nítòsí!',
          `Payment confirmed for ${retrySession.orderNumber}.`,
        );
        setRetrySession(null);
      } else {
        if (res.paymentStatus === 'FAILED') {
          notify.error(
            'Payment attempt failed',
            res.message || 'Complete payment at the gateway checkout and try verifying again.',
          );
        } else {
          notify.warning(
            'Payment not completed yet',
            res.message || 'Complete payment at the gateway checkout and try verifying again.',
          );
        }
      }
    } catch (err) {
      notify.error(
        'Unable to verify payment',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    } finally {
      setRetryingOrderId(null);
    }
  };

  const handleConfirmRetryWebhook = async (status: 'successful' | 'failed') => {
    if (!retrySession) return;
    setRetryingOrderId(retrySession.orderId);
    try {
      const res = await apiFetch<{ paymentStatus: string; orderStatus: string }>('/api/payments/sandbox/complete', {
        method: 'POST',
        headers: retrySession.sandboxVerificationToken
          ? { 'x-nitosi-sandbox-sig': retrySession.sandboxVerificationToken }
          : undefined,
        body: JSON.stringify({
          provider: retrySession.provider,
          eventId: `evt-${retrySession.reference}-${status}-${Date.now()}`,
          reference: retrySession.reference,
          amountKobo: retrySession.amountKobo,
          gatewayTransactionId: `TXN-${Date.now()}`,
          status,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      await queryClient.invalidateQueries({ queryKey: ['my-notifications'] });
      if (res.paymentStatus === 'PAID') {
        notify.success(
          'Your order wà nítòsí!',
          `Payment confirmed for ${retrySession.orderNumber}.`,
        );
        setRetrySession(null);
      } else {
        notify.error(
          `Payment attempt declined for ${retrySession.orderNumber}`,
          'You can try another provider or retry.',
        );
        setRetrySession(null);
      }
    } catch (err) {
      notify.error(
        'Unable to verify payment',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    } finally {
      setRetryingOrderId(null);
    }
  };

  if (!user) {
    return (
      <div className="mx-auto max-w-[560px] px-5 py-14 sm:px-8 text-center space-y-6">
        <div className="space-y-3">
          <div className="text-xs font-medium text-[#B86B49]">Nítòsí Account</div>
          <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">
            Track your Osogbo orders &amp; pharmacy replies.
          </h1>
          <p className="text-sm text-[#45443F] max-w-[46ch] mx-auto">
            Sign in or create an account to monitor live pharmacy and food deliveries, read pharmacist responses,
            and save your local drop-off details.
          </p>
        </div>
        <div className="max-w-sm mx-auto space-y-3">
          <GoogleSignInButton returnRoute="account" />
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="min-h-[44px] bg-[#22221F] px-4 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              Sign In with Email
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('register')}
              className="min-h-[44px] border border-[#22221F] px-4 py-3 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
            >
              Create Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isCustomer) {
    return (
      <div className="mx-auto max-w-[640px] px-5 py-16 sm:px-8">
        <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 sm:p-8 space-y-4">
          <div className="text-xs font-medium text-[#B86B49]">Single-Account Policy</div>
          <h1 className="font-editorial text-3xl text-[#22221F]">
            You are signed in with {user.role === 'ADMIN' ? 'an Administrator account' : 'a Business account'}
          </h1>
          <p className="text-xs text-[#45443F] leading-relaxed">
            Signed in as <strong className="text-[#22221F]">{user.email || user.fullName}</strong>. Customer
            order accounts are separate from business accounts. Log out before creating or signing into an individual customer account.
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

  const enquiries = enquiriesData?.enquiries ?? [];
  const orders = ordersData?.orders ?? [];
  const notifications = notificationsData?.notifications ?? [];

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#22221F]/12 pb-6">
        <div>
          <div className="text-xs font-medium text-[#B86B49]">Nítòsí Account</div>
          <h1 className="font-editorial text-4xl text-[#22221F] mt-1">{user.fullName}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
            <span>{user.email || user.phone || 'Osogbo Account'}</span>
            <span aria-hidden="true">·</span>
            <span>{user.defaultArea}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 self-start">
          {walletOverview && (
            <button
              type="button"
              onClick={() => setTab('wallet')}
              className="inline-flex items-center gap-2 border border-[#22221F] bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] hover:border-[#B86B49] cursor-pointer"
            >
              <Wallet className="h-3.5 w-3.5 text-[#B86B49]" aria-hidden="true" />
              <span className="font-mono font-semibold tabular-nums">
                {formatNairaFromKobo(walletOverview.wallet.availableBalanceKobo)}
              </span>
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

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#22221F]/12 pb-3">
        {(
          [
            { id: 'orders', label: `Orders (${orders.length})` },
            { id: 'wallet', label: 'Wallet & Top-Ups' },
            { id: 'enquiries', label: `Availability Enquiries (${enquiries.length})` },
            { id: 'profile', label: 'Profile & Preferences' },
            { id: 'support', label: 'Support Desk' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-xs font-medium transition-colors cursor-pointer ${tab === t.id
              ? 'bg-[#22221F] text-[#EDE9DF]'
              : 'border border-[#22221F]/15 bg-[#F5F2EA] text-[#45443F] hover:text-[#22221F]'
              }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'wallet' && <CustomerWalletPanel />}

      {/* Consumer Order Tracking Tab */}
      {tab === 'orders' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 space-y-6">
            {orders.length === 0 ? (
              <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-xs text-[#45443F]">
                You haven&apos;t placed any pharmacy or restaurant orders yet.
              </div>
            ) : (
              orders.map((ord) => {
                const heroStatus = getConsumerDeliveryHeadline(ord);

                return (
                  <article
                    key={ord.id}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 sm:p-6 space-y-5"
                  >
                    {/* Order Top Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22221F]/10 pb-3.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold text-[#22221F]">{ord.orderNumber}</span>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => onSelectBusiness(ord.businessSlug)}
                          className="font-semibold text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
                        >
                          {ord.businessName}
                        </button>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#45443F]">
                          {ord.orderCategory === 'PHARMACY' ? 'Pharmacy' : 'Kitchen'}
                          {ord.orderChannel === 'USSD' ? ' · USSD' : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-semibold text-[#B86B49]">
                          {describeOrderStatus(ord.status)}
                        </span>
                        {!isOrderTerminalForPolling(ord.status) && (
                          <button
                            type="button"
                            onClick={() => refetchOrders()}
                            disabled={isFetchingOrders}
                            className="inline-flex items-center gap-1 border border-[#22221F]/20 px-2 py-1 text-[11px] text-[#45443F] hover:text-[#22221F] cursor-pointer"
                            title="Refresh order status"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${isFetchingOrders ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            <span>Refresh</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Friendly Consumer Tracking Hero Banner */}
                    <div
                      className={`p-4 border space-y-1.5 ${heroStatus.isNear
                        ? 'border-[#B86B49] bg-[#E8DFCE]'
                        : 'border-[#22221F]/12 bg-[#EDE9DF]'
                        }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          {heroStatus.isNear && (
                            <Navigation className="h-4 w-4 text-[#B86B49] shrink-0" aria-hidden="true" />
                          )}
                          <h2 className="font-editorial text-2xl text-[#22221F] leading-tight">
                            {heroStatus.headline}
                          </h2>
                        </div>
                        {ord.delivery && (
                          <span className="font-mono text-xs font-semibold text-[#22221F] shrink-0 tabular-nums">
                            ~{ord.delivery.estimatedMinutes}m
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#45443F] leading-relaxed">{heroStatus.subtitle}</p>
                    </div>

                    {/* Recoverable Payment Action Banner for Unpaid / Failed Payments */}
                    {(ord.status === 'PAYMENT_FAILED' ||
                      ord.paymentStatus === 'FAILED' ||
                      ord.paymentStatus === 'PENDING' ||
                      ord.paymentStatus === 'INITIALIZED') &&
                      ord.status !== 'CANCELLED' &&
                      ord.status !== 'REJECTED' && (
                        <div className="border border-[#7A2E2E]/35 bg-[#7A2E2E]/8 p-4 space-y-3 text-xs text-[#7A2E2E]">
                          <div className="flex items-start gap-2 font-semibold">
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>
                              {ord.status === 'PAYMENT_FAILED' || ord.paymentStatus === 'FAILED'
                                ? 'Payment did not go through for this order. Your items and details are saved - retry payment below.'
                                : 'Awaiting payment confirmation. Complete checkout or switch payment provider below.'}
                            </span>
                          </div>
                          {retrySession?.orderId === ord.id ? (
                            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-3.5 space-y-2.5 text-[#22221F]">
                              <div className="flex justify-between">
                                <span>Gateway · Ref</span>
                                <span className="font-mono font-semibold">
                                  {retrySession.provider} · {retrySession.reference}
                                </span>
                              </div>
                              {retrySession.mode === 'LIVE' && isSafeHttpsCheckoutUrl(retrySession.checkoutUrl) ? (
                                <div className="flex flex-wrap gap-2">
                                  <a
                                    href={retrySession.checkoutUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex min-h-[44px] items-center justify-center bg-[#22221F] px-4 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49]"
                                  >
                                    Continue to {retrySession.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'} Checkout
                                  </a>
                                  <button
                                    type="button"
                                    disabled={retryingOrderId === ord.id}
                                    onClick={() => void handleVerifyLiveRetryPayment()}
                                    className="min-h-[44px] border border-[#22221F]/30 px-4 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
                                  >
                                    {retryingOrderId === ord.id ? 'Verifying...' : 'Verify Payment Status'}
                                  </button>
                                </div>
                              ) : retrySession.mode === 'SANDBOX' && retrySession.sandboxVerificationToken ? (
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    disabled={retryingOrderId === ord.id}
                                    onClick={() => handleConfirmRetryWebhook('successful')}
                                    className="min-h-[44px] bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#2C4A2B] cursor-pointer"
                                  >
                                    Pay &amp; Confirm {formatNairaFromKobo(retrySession.amountKobo)}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRetrySession(null)}
                                    className="min-h-[44px] border border-[#22221F]/25 px-3 py-2 text-xs text-[#45443F] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <p className="text-xs text-[#7A2E2E]">
                                  Payment link could not be generated. Try restarting payment.
                                </p>
                              )}
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={retryingOrderId === ord.id}
                                onClick={() =>
                                  handleStartRetryPayment(
                                    ord,
                                    ord.paymentProvider === 'WALLET' ? 'PAYSTACK' : ord.paymentProvider,
                                  )
                                }
                                className="inline-flex min-h-[44px] items-center gap-1.5 bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                              >
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>
                                  {ord.status === 'PAYMENT_FAILED' || ord.paymentStatus === 'FAILED'
                                    ? 'Retry Payment'
                                    : 'Complete Payment'}{' '}
                                  (
                                  {ord.paymentProvider === 'FLUTTERWAVE'
                                    ? 'Flutterwave'
                                    : 'Paystack'}
                                  )
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={retryingOrderId === ord.id}
                                onClick={() =>
                                  handleStartRetryPayment(
                                    ord,
                                    ord.paymentProvider === 'FLUTTERWAVE' ? 'PAYSTACK' : 'FLUTTERWAVE',
                                  )
                                }
                                className="min-h-[44px] border border-[#22221F]/25 bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
                              >
                                Try {ord.paymentProvider === 'FLUTTERWAVE' ? 'Paystack' : 'Flutterwave'} Instead
                              </button>
                              {walletOverview && walletOverview.wallet.status === 'ACTIVE' && (
                                <button
                                  type="button"
                                  disabled={
                                    retryingOrderId === ord.id ||
                                    walletOverview.wallet.availableBalanceKobo < ord.totalKobo
                                  }
                                  onClick={() => void handlePayOrderWithWallet(ord)}
                                  className="inline-flex min-h-[44px] items-center gap-1.5 border border-[#2C4A2B] bg-[#2C4A2B] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#223921] disabled:opacity-45 cursor-pointer"
                                >
                                  <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    Pay with Wallet (
                                    {formatNairaFromKobo(walletOverview.wallet.availableBalanceKobo)})
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                    {/* Dynamic Real-Time Order Status Tracking Stepper */}
                    <OrderTrackingStepper order={ord} />

                    {/* Live Interactive MapLibre Rider & Dispatch Tracking */}
                    {ord.fulfilmentMethod === 'DELIVERY' && ord.paymentStatus === 'PAID' && (
                      <LiveOrderTrackingPanel
                        order={ord}
                        onOpenFullMap={onTrackOrder ? () => onTrackOrder(ord.id) : undefined}
                      />
                    )}

                    {/* Prescription Verification Notice */}
                    {ord.orderCategory === 'PHARMACY' && ord.requiresPrescriptionValidation && (
                      <div className="border border-[#22221F]/12 bg-[#EDE9DF] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 text-[#22221F]">
                          <FileText className="h-3.5 w-3.5 text-[#B86B49]" aria-hidden="true" />
                          <span>
                            Rx Ref: <span className="font-mono">{ord.prescriptionReference}</span>
                          </span>
                        </div>
                        <span
                          className={`font-semibold ${ord.prescriptionVerified ? 'text-[#2C4A2B]' : 'text-[#8C4D30]'
                            }`}
                        >
                          {ord.prescriptionVerified ? 'Pharmacist Verified' : 'Awaiting Pharmacist Check'}
                        </span>
                      </div>
                    )}

                    {/* Itemized Summary + Details */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-5 text-xs border-t border-[#22221F]/10 pt-4">
                      <div className="md:col-span-6 space-y-1.5">
                        <div className="font-semibold text-[#22221F] mb-1">Order Summary</div>
                        {ord.items.map((item) => (
                          <div key={item.id} className="flex justify-between gap-2">
                            <span className="text-[#22221F]">
                              {item.quantity}× {item.itemName}
                            </span>
                            <span className="font-mono tabular-nums shrink-0">
                              {formatNairaFromKobo(item.lineTotalKobo)}
                            </span>
                          </div>
                        ))}
                        <div className="border-t border-[#22221F]/10 pt-2 flex justify-between font-semibold text-[#22221F]">
                          <span>
                            Total ({ord.paymentProvider} · {ord.paymentStatus})
                          </span>
                          <span className="font-mono tabular-nums">{formatNairaFromKobo(ord.totalKobo)}</span>
                        </div>
                        {(ord.refundedKobo ?? 0) > 0 && (
                          <div className="flex justify-between text-[#2C4A2B] font-mono">
                            <span>Refunded to Wallet</span>
                            <span>{formatNairaFromKobo(ord.refundedKobo ?? 0)}</span>
                          </div>
                        )}
                      </div>

                      <div className="md:col-span-6 space-y-2 text-[#45443F]">
                        <div className="flex items-start gap-2">
                          <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B49]" aria-hidden="true" />
                          <div>
                            <div className="font-medium text-[#22221F]">
                              {ord.fulfilmentMethod === 'COLLECTION'
                                ? `In-person pickup at ${ord.businessName}`
                                : `${ord.deliveryAddress} (${ord.deliveryArea})`}
                            </div>
                            {ord.delivery && (
                              <div className="mt-0.5">
                                Rider: {ord.delivery.partnerName} · {ord.delivery.partnerPhone}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 pt-1">
                          <a
                            href={`tel:${ord.businessPhone}`}
                            className="inline-flex items-center gap-1.5 text-[#22221F] underline underline-offset-4 hover:text-[#B86B49]"
                          >
                            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Call {ord.orderCategory === 'PHARMACY' ? 'Pharmacy' : 'Kitchen'}</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => openOrderSupport(ord.orderNumber)}
                            className="inline-flex items-center gap-1.5 text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
                          >
                            <LifeBuoy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Need help?</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>

          <aside className="lg:col-span-4 space-y-3">
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#22221F]">
                <Bell className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
                <span>Recent Alerts</span>
              </div>
              {notifications.length === 0 ? (
                <p className="text-xs text-[#45443F]">No notifications yet.</p>
              ) : (
                <div className="divide-y divide-[#22221F]/10 text-xs">
                  {notifications.slice(0, 6).map((n) => (
                    <div key={n.id} className="py-2.5 space-y-0.5">
                      <div className="font-medium text-[#22221F]">{n.title}</div>
                      <div className="text-[#45443F]">{n.message}</div>
                      <div className="font-mono text-[10px] text-[#45443F]/80 tabular-nums">
                        {formatWatTime(n.createdAt)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Enquiries Tab */}
      {tab === 'enquiries' && (
        <div className="space-y-4">
          {enquiries.length === 0 ? (
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-xs text-[#45443F]">
              You have not submitted any pharmacy availability enquiries yet.
            </div>
          ) : (
            enquiries.map((enq) => (
              <article key={enq.id} className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#22221F]/10 pb-3">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-[#22221F]">{enq.referenceCode}</span>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => onSelectBusiness(enq.businessSlug)}
                      className="font-medium underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
                    >
                      {enq.businessName}
                    </button>
                  </div>
                  <span className="text-xs font-semibold text-[#B86B49]">
                    {describeEnquiryStatus(enq.status)}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-[#45443F]">Requested Item</div>
                    <div className="font-semibold text-[#22221F] mt-0.5">
                      {enq.requestedQuery} (Qty {enq.quantityRequested})
                    </div>
                  </div>
                  <div>
                    <div className="text-[#45443F]">Submitted · Expires</div>
                    <div className="font-mono tabular-nums text-[#22221F] mt-0.5">
                      {formatWatTime(enq.createdAt)} · {formatWatTime(enq.expiresAt)}
                    </div>
                  </div>
                </div>

                {enq.response && (
                  <div className="border border-[#22221F]/12 bg-[#EDE9DF] p-4 space-y-1.5 text-xs">
                    <div className="font-semibold text-[#22221F]">
                      Pharmacist Response ({enq.response.responderName})
                    </div>
                    <p className="text-[#45443F]">{enq.response.pharmacistNote}</p>
                    <div className="flex flex-wrap items-center gap-4 pt-1 font-mono text-[11px] tabular-nums">
                      {enq.response.quotedPriceKobo !== null && (
                        <span>Quoted: {formatNairaFromKobo(enq.response.quotedPriceKobo)}</span>
                      )}
                      {enq.response.collectionReadyText && (
                        <span>{enq.response.collectionReadyText}</span>
                      )}
                      <span>
                        {enq.response.eligibleForLocalDelivery
                          ? 'Local delivery eligible'
                          : 'Counter collection'}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <a
                    href={`tel:${enq.businessPhone}`}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22221F] underline underline-offset-4 hover:text-[#B86B49]"
                  >
                    <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Call Pharmacy ({enq.businessPhone})</span>
                  </a>

                  {(enq.status === 'PENDING' || enq.status === 'RESPONDED' || enq.status === 'CONFIRMED_AVAILABLE') && (
                    <button
                      type="button"
                      onClick={() => cancelEnquiryMutation.mutate(enq.id)}
                      className="text-xs text-[#7A2E2E] hover:underline cursor-pointer"
                    >
                      Cancel Enquiry
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      {/* Profile Tab */}
      {tab === 'profile' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updateProfileMutation.mutate();
          }}
          className="max-w-xl border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4"
        >
          <h2 className="font-editorial text-2xl text-[#22221F]">Profile &amp; Delivery Details</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1">Full name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Phone number</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+234 803 ..."
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Preferred Osogbo area</label>
            <select
              value={defaultArea}
              onChange={(e) => setDefaultArea(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
            >
              {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Saved street address</label>
            <input
              type="text"
              value={savedAddress}
              onChange={(e) => setSavedAddress(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-wrap gap-5 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={notifySms}
                onChange={(e) => setNotifySms(e.target.checked)}
                className="accent-[#22221F]"
              />
              <span>SMS enquiry &amp; order updates</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyEmail}
                onChange={(e) => setNotifyEmail(e.target.checked)}
                className="accent-[#22221F]"
              />
              <span>Email receipts &amp; alerts</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={updateProfileMutation.isPending}
            className="bg-[#22221F] px-6 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            {updateProfileMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </form>
      )}

      {/* Support Tab */}
      {tab === 'support' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ticketMutation.mutate();
          }}
          className="max-w-xl border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4"
        >
          <h2 className="font-editorial text-2xl text-[#22221F]">Contact Nítòsí Support</h2>
          <p className="text-xs text-[#45443F]">
            Report a delivery delay, pharmacy availability discrepancy, or payment question.
          </p>
          <div>
            <label className="block text-xs font-medium mb-1">Category</label>
            <select
              value={ticketCategory}
              onChange={(e) => setTicketCategory(e.target.value as 'ENQUIRY_ISSUE' | 'ORDER_DELIVERY' | 'GENERAL')}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs"
            >
              <option value="ORDER_DELIVERY">Order / Delivery Issue</option>
              <option value="ENQUIRY_ISSUE">Pharmacy Enquiry Issue</option>
              <option value="GENERAL">General Platform Feedback</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Subject</label>
            <input
              type="text"
              required
              minLength={4}
              value={ticketSubject}
              onChange={(e) => setTicketSubject(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Description</label>
            <textarea
              rows={4}
              required
              minLength={10}
              value={ticketDescription}
              onChange={(e) => setTicketDescription(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={ticketMutation.isPending}
            className="bg-[#22221F] px-6 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Submit Ticket
          </button>
        </form>
      )}
    </div>
  );
}
