import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  X,
  Plus,
  Minus,
  ShieldCheck,
  CheckCircle2,
  FileText,
  MapPin,
  Phone,
  AlertTriangle,
  RefreshCw,
  Wallet,
  LocateFixed,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { formatNairaFromKobo, isSafeHttpsCheckoutUrl } from '../../lib/format';
import { calculateOrderTotalsKobo } from '../../../shared/stateMachines';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type {
  CustomerWalletOverview,
  FulfilmentMethod,
  OrderRecord,
  PurchaseIntentRevalidationResult,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import { useCartStore, type CartEntry } from '../../stores/cartStore';
import { useIntentStore } from '../../stores/intentStore';
import { notify } from '../../lib/notify';
import { trackGaEvent } from '../../lib/ga4';

interface CartDrawerProps {
  onRequireAuth: () => void;
  onOrderCompleted: () => void;
  onNavigateWallet?: () => void;
  onTrackOrder?: (orderId: string) => void;
}

interface PendingPaymentSession {
  order: OrderRecord;
  provider: 'FLUTTERWAVE' | 'PAYSTACK';
  reference: string;
  amountKobo: number;
  mode: 'LIVE' | 'SANDBOX';
  checkoutUrl: string | null;
  sandboxVerificationToken?: string;
  failedMessage?: string | null;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function tryTopLevelGatewayRedirect(checkoutUrl: string): boolean {
  try {
    if (typeof window !== 'undefined' && window.self === window.top) {
      window.location.assign(checkoutUrl);
      return true;
    }
  } catch {
    // Embedded cross-origin frame; keep explicit button link visible
  }
  return false;
}

export function CartDrawer({
  onRequireAuth,
  onOrderCompleted,
  onNavigateWallet,
  onTrackOrder,
}: CartDrawerProps) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const {
    isOpen,
    closeDrawer,
    checkoutMode,
    businessId,
    businessName,
    businessType,
    items,
    directBusiness,
    directItems,
    preferredFulfilment,
    setPreferredFulfilment,
    activeIntentId,
    checkoutWarnings,
    intentExpired,
    updateActiveQuantity,
    restoreIntentCheckout,
    clearActiveCheckout,
    clearWarnings,
  } = useCartStore();
  const clearPendingIntent = useIntentStore((s) => s.clearPendingIntent);
  const savePendingIntent = useIntentStore((s) => s.savePendingIntent);

  const activeBusinessId = checkoutMode === 'direct' ? directBusiness?.id ?? null : businessId;
  const activeBusinessName = checkoutMode === 'direct' ? directBusiness?.name ?? null : businessName;
  const activeBusinessSlug = checkoutMode === 'direct' ? directBusiness?.slug ?? null : useCartStore.getState().businessSlug;
  const activeBusinessType = checkoutMode === 'direct' ? directBusiness?.type ?? null : businessType;
  const activeItems: CartEntry[] = checkoutMode === 'direct' ? directItems : items;

  const [fulfilmentMethod, setFulfilmentMethod] = useState<FulfilmentMethod>(preferredFulfilment);
  const [deliveryArea, setDeliveryArea] = useState(user?.defaultArea || 'Oke-Fia');
  const [deliveryAddress, setDeliveryAddress] = useState(user?.savedAddress || '');
  const [deliveryLatitude, setDeliveryLatitude] = useState<number | null>(null);
  const [deliveryLongitude, setDeliveryLongitude] = useState<number | null>(null);
  const [capturingGps, setCapturingGps] = useState(false);
  const [customerPhone, setCustomerPhone] = useState(user?.phone || '');
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [prescriptionReference, setPrescriptionReference] = useState('');
  const [paymentProvider, setPaymentProvider] = useState<'FLUTTERWAVE' | 'PAYSTACK' | 'WALLET'>('FLUTTERWAVE');
  const [submitting, setSubmitting] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeIdempotencyKey());
  const [pendingPayment, setPendingPayment] = useState<PendingPaymentSession | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<OrderRecord | null>(null);

  const { data: walletOverview } = useQuery({
    queryKey: ['customer-wallet', user?.id],
    enabled: Boolean(isOpen && user?.role === 'CUSTOMER'),
    queryFn: () => apiFetch<CustomerWalletOverview>('/api/wallet'),
  });

  useEffect(() => {
    setFulfilmentMethod(preferredFulfilment);
  }, [preferredFulfilment]);

  useEffect(() => {
    if (user?.defaultArea && !deliveryArea) setDeliveryArea(user.defaultArea);
    if (user?.savedAddress && !deliveryAddress) setDeliveryAddress(user.savedAddress);
    if (user?.phone) setCustomerPhone(user.phone);
  }, [user?.defaultArea, user?.savedAddress, user?.phone]);

  useEffect(() => {
    if (!pendingPayment) {
      setIdempotencyKey(makeIdempotencyKey());
    }
  }, [activeBusinessId, activeItems.length, checkoutMode]);

  if (!isOpen) return null;

  const isPharmacyOrder =
    activeBusinessType === 'PHARMACY' ||
    activeItems.some((entry) => entry.item.kind === 'PHARMACY_PRODUCT');
  const needsPharmacistConfirmation = activeItems.some((entry) => entry.item.requiresPharmacistReview);
  const needsPrescriptionRef = activeItems.some((entry) => entry.item.requiresPrescription);

  const totals = calculateOrderTotalsKobo({
    lineItems: activeItems.map((e) => ({ unitPriceKobo: e.item.priceKobo, quantity: e.quantity })),
    fulfilmentMethod,
    deliveryArea,
  });

  const handleClose = () => {
    setConfirmedOrder(null);
    closeDrawer();
  };

  const handleCaptureDropoffGps = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      notify.info('GPS unavailable', 'Your browser does not support automatic location pin capture.');
      return;
    }
    setCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCapturingGps(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        if (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01) {
          notify.error('Invalid GPS fix', 'Please rely on your Osogbo street address and landmark.');
          return;
        }
        setDeliveryLatitude(lat);
        setDeliveryLongitude(lng);
        notify.success('Exact drop-off pin saved', 'Your dispatch rider will see this exact pin on their map.');
      },
      (err) => {
        setCapturingGps(false);
        notify.info(
          'GPS pin not captured',
          err.message || 'Your rider will use your Osogbo street address and landmark instead.',
        );
      },
      { enableHighAccuracy: true, timeout: 8_000, maximumAge: 60_000 },
    );
  };

  const handleRefreshExpiredIntent = async () => {
    if (!activeIntentId) return;
    setRevalidating(true);
    try {
      const res = await apiFetch<PurchaseIntentRevalidationResult>(
        `/api/purchase-intents/${activeIntentId}/refresh`,
        { method: 'POST' },
      );
      if (res.alreadyCompletedOrder) {
        clearPendingIntent();
        clearActiveCheckout();
        setConfirmedOrder(res.alreadyCompletedOrder);
        return;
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
      notify.success('Availability and live prices refreshed');
    } catch (err) {
      notify.error(
        'Could not refresh saved checkout',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    } finally {
      setRevalidating(false);
    }
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBusinessId || activeItems.length === 0) return;

    if (!user) {
      try {
        const res = await apiFetch<{ intent: { id: string; expiresAt: string } }>('/api/purchase-intents', {
          method: 'POST',
          body: JSON.stringify({
            intentType: checkoutMode === 'direct' ? 'DIRECT_CHECKOUT' : 'CART_CHECKOUT',
            returnRoute: 'business-detail',
            businessId: activeBusinessId,
            businessSlug: activeBusinessSlug || 'business',
            fulfilmentMethod,
            deliveryArea,
            deliveryAddress: deliveryAddress.trim(),
            deliveryInstructions: deliveryInstructions.trim(),
            prescriptionReference: prescriptionReference.trim(),
            paymentProvider,
            items: activeItems.map((entry) => ({
              kind: entry.item.kind,
              id: entry.item.id,
              name: entry.item.name,
              subtitle: entry.item.subtitle,
              unitPriceKobo: entry.item.priceKobo,
              quantity: entry.quantity,
              imageUrl: entry.item.imageUrl,
            })),
          }),
        });
        savePendingIntent({
          intentId: res.intent.id,
          intentType: checkoutMode === 'direct' ? 'DIRECT_CHECKOUT' : 'CART_CHECKOUT',
          businessName: activeBusinessName || 'Osogbo Storefront',
          businessSlug: activeBusinessSlug || 'business',
          summaryTitle:
            activeItems.length === 1
              ? `${activeItems[0].quantity}× ${activeItems[0].item.name}`
              : `${activeItems.reduce((s, i) => s + i.quantity, 0)} items`,
          fulfilmentMethod,
          returnRoute: 'business-detail',
          expiresAt: res.intent.expiresAt,
        });
      } catch {
        // Still allow sign-in modal to open even if saving fails
      }
      notify.info('Sign in to continue your checkout', 'Your selection stays saved');
      onRequireAuth();
      return;
    }

    if (customerPhone.trim().length < 10) {
      notify.error(
        'Phone number required',
        'Add a phone number so our Osogbo rider or pharmacist can reach you.',
      );
      return;
    }

    if (needsPrescriptionRef && prescriptionReference.trim().length < 3) {
      notify.error(
        'Prescription reference required',
        'Please enter a valid clinic or hospital prescription reference before placing this order.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const orderRes = await apiFetch<{ order: OrderRecord }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          businessId: activeBusinessId.trim(),
          fulfilmentMethod,
          deliveryArea,
          deliveryAddress:
            fulfilmentMethod === 'COLLECTION'
              ? deliveryAddress.trim() || `In-person collection at ${activeBusinessName || 'provider counter'}`
              : deliveryAddress.trim(),
          deliveryLatitude:
            fulfilmentMethod === 'DELIVERY' && deliveryLatitude !== null && deliveryLongitude !== null
              ? deliveryLatitude
              : undefined,
          deliveryLongitude:
            fulfilmentMethod === 'DELIVERY' && deliveryLatitude !== null && deliveryLongitude !== null
              ? deliveryLongitude
              : undefined,
          deliveryInstructions: deliveryInstructions.trim(),
          prescriptionReference: needsPrescriptionRef ? prescriptionReference.trim() : undefined,
          customerPhone: customerPhone.trim(),
          idempotencyKey,
          intentId: activeIntentId?.trim() || undefined,
          paymentProvider,
          items: activeItems.map((i) =>
            i.item.kind === 'PHARMACY_PRODUCT'
              ? { pharmacyProductId: i.item.id.trim(), quantity: i.quantity }
              : { menuItemId: i.item.id.trim(), quantity: i.quantity },
          ),
        }),
      });

      if (user.phone !== customerPhone.trim()) {
        setUser({ ...user, phone: customerPhone.trim() });
      }

      trackGaEvent('begin_checkout', {
        business_type: activeBusinessType || 'LOCAL_BUSINESS',
        fulfilment_method: fulfilmentMethod,
        payment_provider: paymentProvider,
        value_ngn: Math.round(orderRes.order.totalKobo / 100),
      });

      void queryClient.invalidateQueries({ queryKey: ['my-orders'] });

      if (paymentProvider === 'WALLET' && orderRes.order.paymentStatus === 'PAID') {
        clearPendingIntent();
        clearActiveCheckout();
        setDeliveryLatitude(null);
        setDeliveryLongitude(null);
        void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
        void queryClient.invalidateQueries({ queryKey: ['customer-wallet-transactions'] });
        void queryClient.invalidateQueries({ queryKey: ['my-notifications'] });
        notify.success(
          'Your order wà nítòsí!',
          `Paid instantaneously via Nítòsí Wallet (${orderRes.order.orderNumber}).`,
        );
        setConfirmedOrder(orderRes.order);
        return;
      }

      const gatewayProvider: 'FLUTTERWAVE' | 'PAYSTACK' =
        paymentProvider === 'WALLET' ? 'PAYSTACK' : paymentProvider;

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
          body: JSON.stringify({ orderId: orderRes.order.id, paymentProvider: gatewayProvider }),
        });

        void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
        setPendingPayment({
          order: orderRes.order,
          ...initRes,
          failedMessage: null,
        });

        if (initRes.mode === 'LIVE' && isSafeHttpsCheckoutUrl(initRes.checkoutUrl)) {
          const redirected = tryTopLevelGatewayRedirect(initRes.checkoutUrl);
          notify.info(
            `Opening ${initRes.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'} checkout...`,
            redirected
              ? 'Redirecting you to complete secure payment.'
              : 'Click Continue to Checkout below to complete secure payment.',
          );
        }
      } catch (initErr) {
        void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
        const initErrMessage =
          initErr instanceof ApiClientError
            ? initErr.message
            : 'Unable to reach the payment gateway right now.';

        setPendingPayment({
          order: orderRes.order,
          provider: gatewayProvider,
          reference: orderRes.order.paymentReference,
          amountKobo: orderRes.order.totalKobo,
          mode: 'LIVE',
          checkoutUrl: null,
          failedMessage: `${initErrMessage} Your order ${orderRes.order.orderNumber} is saved safely without marking it initialized - retry below or switch payment method.`,
        });
        notify.error('Payment initialization failed', initErrMessage);
      }
    } catch (err) {
      notify.error(
        'Checkout could not be started',
        err instanceof ApiClientError ? err.message : 'Unable to initialize order.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryPayment = async (nextProvider: 'FLUTTERWAVE' | 'PAYSTACK') => {
    if (!pendingPayment) return;
    setSubmitting(true);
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
        body: JSON.stringify({
          orderId: pendingPayment.order.id,
          paymentProvider: nextProvider,
        }),
      });
      void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      setPaymentProvider(nextProvider);
      setPendingPayment({
        ...pendingPayment,
        ...initRes,
        failedMessage: null,
      });
      if (initRes.mode === 'LIVE' && isSafeHttpsCheckoutUrl(initRes.checkoutUrl)) {
        tryTopLevelGatewayRedirect(initRes.checkoutUrl);
      }
      notify.info(`New ${nextProvider} payment attempt ready`, `Reference: ${initRes.reference}`);
    } catch (err) {
      void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      const errMessage = err instanceof ApiClientError ? err.message : 'Please try again.';
      setPendingPayment({
        ...pendingPayment,
        provider: nextProvider,
        checkoutUrl: null,
        failedMessage: errMessage,
      });
      notify.error('Unable to re-initialize payment', errMessage);
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyLivePayment = async () => {
    if (!pendingPayment) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        idempotentDuplicate: boolean;
        orderStatus: string;
        paymentStatus: string;
        message?: string;
      }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          reference: pendingPayment.reference,
          orderId: pendingPayment.order.id,
          provider: pendingPayment.provider,
        }),
      });

      void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['my-notifications'] });

      if (res.paymentStatus === 'PAID') {
        const finalizedOrder: OrderRecord = {
          ...pendingPayment.order,
          paymentStatus: 'PAID',
          status: res.orderStatus as OrderRecord['status'],
        };
        trackGaEvent('purchase', {
          transaction_id: finalizedOrder.orderNumber,
          currency: 'NGN',
          value_ngn: Math.round(finalizedOrder.totalKobo / 100),
          payment_provider: finalizedOrder.paymentProvider,
          order_category: finalizedOrder.orderCategory,
        });
        clearActiveCheckout();
        clearPendingIntent();
        setPrescriptionReference('');
        setPendingPayment(null);
        setConfirmedOrder(finalizedOrder);
        notify.success(
          `Your order wà nítòsí!`,
          finalizedOrder.orderCategory === 'PHARMACY'
            ? `Order ${finalizedOrder.orderNumber} confirmed and sent to the pharmacy dispensing desk.`
            : `Order ${finalizedOrder.orderNumber} confirmed and received by the kitchen.`,
        );
      } else if (res.paymentStatus === 'FAILED') {
        setPendingPayment({
          ...pendingPayment,
          failedMessage:
            res.message ||
            'Your payment attempt was declined. Your order and items are preserved - tap Retry Payment or try another method below.',
        });
      } else {
        notify.warning(
          'Payment not completed yet',
          res.message ||
          `Finish paying on ${pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'} and verify again.`,
        );
      }
    } catch (err) {
      notify.error(
        'Could not verify payment status',
        err instanceof ApiClientError ? err.message : 'Please retry.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleWebhookVerification = async (status: 'successful' | 'failed') => {
    if (!pendingPayment) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ idempotentDuplicate: boolean; orderStatus: string; paymentStatus: string }>(
        '/api/payments/sandbox/complete',
        {
          method: 'POST',
          headers: pendingPayment.sandboxVerificationToken
            ? { 'x-nitosi-sandbox-sig': pendingPayment.sandboxVerificationToken }
            : undefined,
          body: JSON.stringify({
            provider: pendingPayment.provider,
            eventId: `evt-${pendingPayment.reference}-${status}-${Date.now()}`,
            reference: pendingPayment.reference,
            amountKobo: pendingPayment.amountKobo,
            gatewayTransactionId: `TXN-${Date.now()}`,
            status,
          }),
        },
      );

      void queryClient.invalidateQueries({ queryKey: ['my-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['my-notifications'] });

      if (res.paymentStatus === 'PAID') {
        const finalizedOrder: OrderRecord = {
          ...pendingPayment.order,
          paymentStatus: 'PAID',
          status: res.orderStatus as OrderRecord['status'],
        };
        trackGaEvent('purchase', {
          transaction_id: finalizedOrder.orderNumber,
          currency: 'NGN',
          value_ngn: Math.round(finalizedOrder.totalKobo / 100),
          payment_provider: finalizedOrder.paymentProvider,
          order_category: finalizedOrder.orderCategory,
        });
        clearActiveCheckout();
        clearPendingIntent();
        setPrescriptionReference('');
        setPendingPayment(null);
        setConfirmedOrder(finalizedOrder);
        notify.success(
          `Your order wà nítòsí!`,
          finalizedOrder.orderCategory === 'PHARMACY'
            ? `Order ${finalizedOrder.orderNumber} confirmed and sent to the pharmacy dispensing desk.`
            : `Order ${finalizedOrder.orderNumber} confirmed and received by the kitchen.`,
        );
      } else {
        setPendingPayment({
          ...pendingPayment,
          failedMessage:
            'Your payment attempt was declined. Your order and items are preserved - tap Retry Payment or try another method below.',
        });
        notify.error(
          `Payment declined for ${pendingPayment.order.orderNumber}`,
          'You can retry payment immediately on the same order.',
        );
      }
    } catch (err) {
      notify.error(
        'Payment confirmation failed',
        err instanceof ApiClientError ? err.message : 'Please retry.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const basketCount = items.reduce((sum, entry) => sum + entry.quantity, 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Order checkout"
      className="fixed inset-0 z-50 flex justify-end bg-[#22221F]/55 backdrop-blur-xs"
    >
      <div className="relative flex h-full w-full max-w-md flex-col border-l border-[#22221F]/20 bg-[#EDE9DF] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#22221F]/12 px-5 py-4 sm:px-6 shrink-0">
          <div className="min-w-0">
            <h2 className="font-editorial text-2xl text-[#22221F] truncate">
              {confirmedOrder
                ? 'Order Confirmed'
                : pendingPayment
                  ? 'Complete Payment'
                  : checkoutMode === 'direct'
                    ? 'Express Checkout'
                    : isPharmacyOrder
                      ? 'Pharmacy Basket'
                      : 'Your Basket'}
            </h2>
            {activeBusinessName && !pendingPayment && !confirmedOrder && (
              <p className="text-xs text-[#45443F] truncate">
                {activeBusinessName}
                {checkoutMode === 'direct' && basketCount > 0 ? ` · Basket (${basketCount}) saved separately` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close checkout"
            className="p-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6 space-y-5">
          {confirmedOrder ? (
            <div className="space-y-5 py-4">
              <div className="border border-[#2C4A2B]/25 bg-[#F5F2EA] p-6 space-y-3">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#2C4A2B]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Order Received</span>
                </div>
                <h3 className="font-editorial text-3xl text-[#22221F] leading-tight">
                  Your order wà nítòsí!
                </h3>
                <p className="text-xs leading-relaxed text-[#45443F]">
                  {confirmedOrder.orderCategory === 'PHARMACY'
                    ? `${confirmedOrder.businessName} has received order ${confirmedOrder.orderNumber}. Follow pharmacist verification and rider updates live in My Orders.`
                    : `${confirmedOrder.businessName} has received order ${confirmedOrder.orderNumber} and is preparing it fresh.`}
                </p>
                <div className="border-t border-[#22221F]/10 pt-3 flex items-center justify-between text-xs">
                  <span className="text-[#45443F]">Reference</span>
                  <span className="font-mono font-semibold text-[#22221F]">{confirmedOrder.orderNumber}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#45443F]">Amount Paid</span>
                  <span className="font-mono font-semibold tabular-nums text-[#22221F]">
                    {formatNairaFromKobo(confirmedOrder.totalKobo)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const targetOrderId = confirmedOrder.id;
                  setConfirmedOrder(null);
                  closeDrawer();
                  if (onTrackOrder) {
                    onTrackOrder(targetOrderId);
                  } else {
                    onOrderCompleted();
                  }
                }}
                className="w-full min-h-[46px] bg-[#22221F] py-3.5 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
              >
                Track Your Order Live
              </button>
            </div>
          ) : pendingPayment ? (
            <div className="space-y-5">
              {pendingPayment.failedMessage && (
                <div
                  role="alert"
                  className="border border-[#7A2E2E]/35 bg-[#7A2E2E]/8 p-4 space-y-3 text-xs text-[#7A2E2E]"
                >
                  <div className="flex items-start gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{pendingPayment.failedMessage}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleRetryPayment(pendingPayment.provider)}
                      className="inline-flex items-center gap-1.5 bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry with {pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() =>
                        handleRetryPayment(
                          pendingPayment.provider === 'FLUTTERWAVE' ? 'PAYSTACK' : 'FLUTTERWAVE',
                        )
                      }
                      className="border border-[#22221F]/30 bg-[#F5F2EA] px-3.5 py-2 text-xs font-medium text-[#22221F] hover:border-[#22221F] cursor-pointer"
                    >
                      Switch to {pendingPayment.provider === 'FLUTTERWAVE' ? 'Paystack' : 'Flutterwave'}
                    </button>
                  </div>
                </div>
              )}

              <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-4 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#22221F]">
                  <ShieldCheck className="h-4 w-4 text-[#2C4A2B]" aria-hidden="true" />
                  <span>Server-Authoritative Payment Session</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#45443F]">Order Number</span>
                  <span className="font-mono font-semibold">{pendingPayment.order.orderNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#45443F]">Gateway</span>
                  <span className="font-mono">{pendingPayment.provider}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#45443F]">Reference</span>
                  <span className="font-mono">{pendingPayment.reference}</span>
                </div>
                <div className="flex justify-between border-t border-[#22221F]/10 pt-2 text-sm font-semibold">
                  <span>Server-Verified Total</span>
                  <span className="font-mono tabular-nums">{formatNairaFromKobo(pendingPayment.amountKobo)}</span>
                </div>
              </div>

              {!pendingPayment.failedMessage && (
                pendingPayment.mode === 'LIVE' && isSafeHttpsCheckoutUrl(pendingPayment.checkoutUrl) ? (
                  <div className="space-y-2.5 border border-[#22221F]/15 bg-[#F5F2EA] p-4 text-xs text-[#45443F]">
                    <p className="font-semibold text-[#22221F]">
                      Hosted {pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'} Checkout
                    </p>
                    <p className="leading-relaxed">
                      Complete payment securely with {pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'}.
                      If the checkout page did not open automatically, tap the button below.
                    </p>
                    <a
                      href={pendingPayment.checkoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block w-full min-h-[44px] bg-[#22221F] py-3 text-center text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49]"
                    >
                      Continue to {pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'} Checkout
                    </a>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleVerifyLivePayment()}
                      className="w-full min-h-[44px] border border-[#22221F]/30 bg-[#EDE9DF] py-2.5 text-xs font-medium text-[#22221F] hover:border-[#22221F] disabled:opacity-50 cursor-pointer"
                    >
                      {submitting ? 'Verifying with gateway...' : 'I Have Paid - Verify Payment Status'}
                    </button>
                  </div>
                ) : pendingPayment.mode === 'SANDBOX' && pendingPayment.sandboxVerificationToken ? (
                  <div className="space-y-3 border border-[#22221F]/15 bg-[#F5F2EA] p-4 text-xs text-[#45443F]">
                    <p className="font-semibold text-[#22221F]">Sandbox Payment Confirmation</p>
                    <p className="leading-relaxed">
                      Confirm payment via the signed server webhook to route order{' '}
                      <span className="font-mono font-medium text-[#22221F]">
                        {pendingPayment.order.orderNumber}
                      </span>{' '}
                      to {activeBusinessName}.
                    </p>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleWebhookVerification('successful')}
                      className="w-full min-h-[44px] bg-[#22221F] py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#2C4A2B] disabled:opacity-50 cursor-pointer"
                    >
                      {submitting
                        ? 'Confirming payment...'
                        : `Pay & Confirm ${formatNairaFromKobo(pendingPayment.amountKobo)}`}
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleWebhookVerification('failed')}
                      className="w-full min-h-[44px] border border-[#7A2E2E]/40 py-2.5 text-xs font-medium text-[#7A2E2E] hover:bg-[#7A2E2E]/10 disabled:opacity-50 cursor-pointer"
                    >
                      Simulate Declined Payment
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 border border-[#7A2E2E]/35 bg-[#7A2E2E]/8 p-4 text-xs text-[#7A2E2E]">
                    <p className="font-semibold">Payment link unavailable</p>
                    <p>
                      The payment gateway did not return a secure checkout URL. Retry with{' '}
                      {pendingPayment.provider} or switch payment method below.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleRetryPayment(pendingPayment.provider)}
                        className="bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] cursor-pointer"
                      >
                        Retry {pendingPayment.provider === 'FLUTTERWAVE' ? 'Flutterwave' : 'Paystack'}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() =>
                          handleRetryPayment(
                            pendingPayment.provider === 'FLUTTERWAVE' ? 'PAYSTACK' : 'FLUTTERWAVE',
                          )
                        }
                        className="border border-[#22221F]/30 bg-[#F5F2EA] px-3.5 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
                      >
                        Switch to {pendingPayment.provider === 'FLUTTERWAVE' ? 'Paystack' : 'Flutterwave'}
                      </button>
                    </div>
                  </div>
                )
              )}
            </div>
          ) : activeItems.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#45443F] space-y-2">
              {checkoutWarnings.length > 0 && (
                <div className="mb-4 border border-[#8C4D30]/35 bg-[#F5F2EA] p-4 text-left space-y-1.5 text-[#8C4D30]">
                  {checkoutWarnings.map((w, idx) => (
                    <p key={idx}>{w}</p>
                  ))}
                </div>
              )}
              <p className="text-sm font-medium text-[#22221F]">No items selected yet</p>
              <p className="max-w-[30ch] mx-auto leading-relaxed">
                Tap any medicine or dish across Osogbo to buy directly in one flow or add to your basket.
              </p>
            </div>
          ) : (
            <form id="checkout-form" onSubmit={handleCheckout} className="space-y-5">
              {/* Revalidation / Expiry Warnings */}
              {(checkoutWarnings.length > 0 || intentExpired) && (
                <div
                  role="status"
                  className="border border-[#B86B49]/45 bg-[#F5F2EA] p-3.5 space-y-2 text-xs text-[#8C4D30]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>Updated while you signed in</span>
                    </div>
                    <button
                      type="button"
                      onClick={clearWarnings}
                      className="text-[11px] underline cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <ul className="space-y-1 pl-6 list-disc text-[#22221F]/85">
                    {checkoutWarnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                  {intentExpired && activeIntentId && (
                    <button
                      type="button"
                      disabled={revalidating}
                      onClick={handleRefreshExpiredIntent}
                      className="inline-flex items-center gap-1.5 bg-[#22221F] px-3 py-1.5 text-[11px] font-medium text-[#EDE9DF] cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>{revalidating ? 'Refreshing...' : 'Confirm Live Prices & Continue'}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Step 1: Items */}
              <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA]">
                {activeItems.map((entry) => (
                  <div key={entry.item.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold text-[#22221F] truncate">{entry.item.name}</div>
                      <div className="text-[11px] text-[#45443F] truncate">{entry.item.subtitle}</div>
                      <div className="font-mono text-xs text-[#22221F] tabular-nums">
                        {formatNairaFromKobo(entry.item.priceKobo)}
                        {entry.item.kind === 'PHARMACY_PRODUCT' && (
                          <span className="ml-2 text-[10px] text-[#45443F]">
                            ({entry.item.maxStock} left)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label={`Decrease quantity of ${entry.item.name}`}
                        onClick={() => updateActiveQuantity(entry.item.id, entry.quantity - 1)}
                        className="border border-[#22221F]/25 min-h-[38px] min-w-[38px] flex items-center justify-center hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="font-mono text-xs w-6 text-center tabular-nums">{entry.quantity}</span>
                      <button
                        type="button"
                        aria-label={`Increase quantity of ${entry.item.name}`}
                        disabled={entry.quantity >= entry.item.maxStock}
                        onClick={() => updateActiveQuantity(entry.item.id, entry.quantity + 1)}
                        className="border border-[#22221F]/25 min-h-[38px] min-w-[38px] flex items-center justify-center hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-35 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Step 2: Regulatory & Pharmacist Safety Gates */}
              {isPharmacyOrder && (needsPharmacistConfirmation || needsPrescriptionRef) && (
                <div className="border border-[#B86B49]/35 bg-[#F5F2EA] p-4 space-y-3 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-[#8C4D30]">
                    <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {needsPrescriptionRef
                        ? 'Prescription Verification Required'
                        : 'Licensed Pharmacist Review'}
                    </span>
                  </div>
                  <p className="text-[#45443F] leading-relaxed">
                    {needsPrescriptionRef
                      ? 'Your selection contains a prescription-only medicine. Enter your clinic or hospital prescription reference below.'
                      : 'The pharmacy dispensing team will verify shelf stock and basic suitability before packing your order.'}
                  </p>
                  {needsPrescriptionRef && (
                    <div>
                      <label htmlFor="checkout-rx-ref" className="block font-medium text-[#22221F] mb-1">
                        Prescription reference number
                      </label>
                      <input
                        id="checkout-rx-ref"
                        type="text"
                        required
                        minLength={3}
                        value={prescriptionReference}
                        onChange={(e) => setPrescriptionReference(e.target.value)}
                        placeholder="e.g. UNIOSUN-RX-2026-4419"
                        className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-xs font-mono text-[#22221F]"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Step 3: Contact Verification (supports Google Sign-In phone capture seamlessly) */}
              {user && (
                <div className="border border-[#22221F]/12 bg-[#F5F2EA] p-3.5 text-xs space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#22221F]">Ordering as {user.fullName}</span>
                    <span className="text-[11px] text-[#45443F] truncate">{user.email}</span>
                  </div>
                  <div>
                    <label htmlFor="checkout-phone" className="block text-[11px] font-medium text-[#45443F] mb-1">
                      Phone number for rider / pharmacist
                    </label>
                    <div className="flex items-center gap-2 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2">
                      <Phone className="h-3.5 w-3.5 text-[#B86B49] shrink-0" aria-hidden="true" />
                      <input
                        id="checkout-phone"
                        type="tel"
                        required
                        minLength={10}
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="+234 803 000 0000"
                        className="w-full bg-transparent text-xs font-mono text-[#22221F] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Step 4: Fulfilment & Address */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 border border-[#22221F]/15 bg-[#E4DFD3] p-1 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => {
                      setFulfilmentMethod('DELIVERY');
                      setPreferredFulfilment('DELIVERY');
                    }}
                    className={`min-h-[40px] cursor-pointer ${fulfilmentMethod === 'DELIVERY' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                      }`}
                  >
                    Partner Delivery
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFulfilmentMethod('COLLECTION');
                      setPreferredFulfilment('COLLECTION');
                    }}
                    className={`min-h-[40px] cursor-pointer ${fulfilmentMethod === 'COLLECTION' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                      }`}
                  >
                    In-Person Pickup
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Osogbo Neighbourhood</label>
                  <select
                    value={deliveryArea}
                    onChange={(e) => setDeliveryArea(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5 text-xs"
                  >
                    {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>

                {fulfilmentMethod === 'DELIVERY' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-xs font-medium">Delivery street address &amp; landmark</label>
                      {deliveryLatitude !== null && deliveryLongitude !== null ? (
                        <button
                          type="button"
                          onClick={() => {
                            setDeliveryLatitude(null);
                            setDeliveryLongitude(null);
                          }}
                          className="text-[11px] font-medium text-[#2C4A2B] underline underline-offset-4 cursor-pointer"
                        >
                          Exact GPS pin saved (Clear)
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={capturingGps}
                          onClick={handleCaptureDropoffGps}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-[#B86B49] underline underline-offset-4 hover:text-[#22221F] cursor-pointer"
                        >
                          <LocateFixed className="h-3 w-3" aria-hidden="true" />
                          <span>{capturingGps ? 'Locating...' : 'Pin current GPS'}</span>
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2 border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5">
                      <MapPin className="h-3.5 w-3.5 text-[#B86B49] shrink-0" aria-hidden="true" />
                      <input
                        type="text"
                        required
                        minLength={4}
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="House number, street & closest landmark"
                        className="w-full bg-transparent text-xs focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium mb-1">
                    {isPharmacyOrder ? 'Note for pharmacist or rider (optional)' : 'Kitchen / rider note (optional)'}
                  </label>
                  <input
                    type="text"
                    value={deliveryInstructions}
                    onChange={(e) => setDeliveryInstructions(e.target.value)}
                    placeholder="e.g. Call on arrival at gate"
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Payment Method</label>
                  <select
                    value={paymentProvider}
                    onChange={(e) =>
                      setPaymentProvider(e.target.value as 'FLUTTERWAVE' | 'PAYSTACK' | 'WALLET')
                    }
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5 text-xs"
                  >
                    <option value="FLUTTERWAVE">Flutterwave (Card / Bank Transfer / USSD)</option>
                    <option value="PAYSTACK">Paystack (Card / Transfer)</option>
                    {user?.role === 'CUSTOMER' && (
                      <option value="WALLET">
                        Nítòsí Wallet{' '}
                        {walletOverview
                          ? `(${formatNairaFromKobo(walletOverview.wallet.availableBalanceKobo)})`
                          : ''}
                      </option>
                    )}
                  </select>

                  {paymentProvider === 'WALLET' && walletOverview && (
                    <div className="mt-2 border border-[#22221F]/15 bg-[#F5F2EA] p-3 text-xs space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[#22221F]">
                          <Wallet className="h-3.5 w-3.5 text-[#B86B49]" />
                          <span>Wallet Available</span>
                        </span>
                        <span className="font-mono font-semibold tabular-nums">
                          {formatNairaFromKobo(walletOverview.wallet.availableBalanceKobo)}
                        </span>
                      </div>

                      {walletOverview.wallet.status === 'FROZEN' ? (
                        <div className="text-[#7A2E2E]">
                          Your wallet is currently frozen. Switch to Paystack/Flutterwave to pay
                          now.
                        </div>
                      ) : walletOverview.wallet.availableBalanceKobo < totals.totalKobo ? (
                        <div className="space-y-2 text-[#8C4D30]">
                          <div>
                            Shortfall:{' '}
                            <strong className="font-mono">
                              {formatNairaFromKobo(
                                totals.totalKobo - walletOverview.wallet.availableBalanceKobo,
                              )}
                            </strong>
                            . Top up via bank transfer (your basket stays saved) or pick another
                            gateway.
                          </div>
                          {onNavigateWallet && (
                            <button
                              type="button"
                              onClick={() => {
                                closeDrawer();
                                onNavigateWallet();
                              }}
                              className="border border-[#22221F] bg-[#22221F] px-3 py-1.5 text-[11px] font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                            >
                              Fund Nítòsí Wallet
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="text-[#2C4A2B]">
                          Sufficient balance available. Order confirms instantly without redirect.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <dl className="space-y-2 border-t border-[#22221F]/12 pt-4 text-xs">
                <div className="flex justify-between text-[#45443F]">
                  <dt>Subtotal</dt>
                  <dd className="font-mono tabular-nums">{formatNairaFromKobo(totals.subtotalKobo)}</dd>
                </div>
                <div className="flex justify-between text-[#45443F]">
                  <dt>{fulfilmentMethod === 'COLLECTION' ? 'Self-collection fee' : 'Local rider delivery'}</dt>
                  <dd className="font-mono tabular-nums">{formatNairaFromKobo(totals.deliveryFeeKobo)}</dd>
                </div>
                <div className="flex justify-between text-[#45443F]">
                  <dt>Nítòsí coordination fee (2.5%)</dt>
                  <dd className="font-mono tabular-nums">{formatNairaFromKobo(totals.serviceFeeKobo)}</dd>
                </div>
                <div className="flex justify-between border-t border-[#22221F]/12 pt-2 text-sm font-semibold text-[#22221F]">
                  <dt>Total Due</dt>
                  <dd className="font-mono tabular-nums">{formatNairaFromKobo(totals.totalKobo)}</dd>
                </div>
              </dl>
            </form>
          )}
        </div>

        {!pendingPayment && !confirmedOrder && activeItems.length > 0 && (
          <div className="border-t border-[#22221F]/12 bg-[#E6E1D5] p-4 sm:p-5 pb-[max(1rem,env(safe-area-inset-bottom))] shrink-0">
            <button
              type="submit"
              form="checkout-form"
              disabled={
                submitting ||
                intentExpired ||
                (paymentProvider === 'WALLET' &&
                  Boolean(
                    walletOverview &&
                    (walletOverview.wallet.status !== 'ACTIVE' ||
                      walletOverview.wallet.availableBalanceKobo < totals.totalKobo),
                  ))
              }
              className="w-full min-h-[46px] bg-[#22221F] py-3.5 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting
                ? 'Preparing checkout...'
                : intentExpired
                  ? 'Tap Confirm Live Prices Above First'
                  : user
                    ? paymentProvider === 'WALLET'
                      ? `Pay with Wallet · ${formatNairaFromKobo(totals.totalKobo)}`
                      : `Place Order & Pay · ${formatNairaFromKobo(totals.totalKobo)}`
                    : 'Sign In to Finish Order'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
