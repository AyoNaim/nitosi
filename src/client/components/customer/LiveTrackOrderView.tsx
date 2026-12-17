import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  MapPin,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import type { OrderRecord } from '../../../shared/types';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeOrderStatus,
  formatNairaFromKobo,
  formatWatTime,
  getConsumerDeliveryHeadline,
} from '../../lib/format';
import { useAuthStore } from '../../stores/authStore';
import { GoogleSignInButton } from '../auth/GoogleSignInButton';
import { LiveOrderTrackingPanel } from './LiveOrderTrackingPanel';
import { OrderTrackingStepper, isOrderTerminalForPolling } from './OrderTrackingStepper';

interface LiveTrackOrderViewProps {
  orderId: string;
  onBackToOrders: () => void;
  onOpenAuth: (tab?: 'login' | 'register' | 'merchant') => void;
  onSelectBusiness: (slug: string) => void;
}

export function LiveTrackOrderView({
  orderId,
  onBackToOrders,
  onOpenAuth,
  onSelectBusiness,
}: LiveTrackOrderViewProps) {
  const user = useAuthStore((s) => s.user);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(true);

  const {
    data: ordersData,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['my-orders', user?.id],
    enabled: Boolean(user && orderId),
    queryFn: () => apiFetch<{ orders: OrderRecord[] }>('/api/orders/mine'),
    refetchInterval: (query) => {
      const target = query.state.data?.orders?.find((o) => o.id === orderId);
      if (!target || isOrderTerminalForPolling(target.status)) return false;
      return 6_000;
    },
  });

  if (!user) {
    return (
      <div className="mx-auto max-w-[560px] px-5 py-14 sm:px-8 text-center space-y-6">
        <div className="space-y-3">
          <div className="text-xs font-medium text-[#B86B49]">Live Delivery Tracking</div>
          <h1 className="font-editorial text-3xl sm:text-4xl text-[#22221F]">
            Sign in to follow your rider live.
          </h1>
          <p className="text-sm text-[#45443F] max-w-[44ch] mx-auto">
            Order tracking routes and rider positions are private to your Nítòsí customer account.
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

  const order = ordersData?.orders.find((o) => o.id === orderId) ?? null;

  if (isLoading && !order) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 space-y-6" aria-busy="true">
        <div className="h-8 w-44 bg-[#E4DFD3]" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 h-[420px] bg-[#E4DFD3]" />
          <div className="lg:col-span-5 h-[420px] bg-[#E4DFD3]" />
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="mx-auto max-w-[640px] px-5 py-14 sm:px-8 space-y-5">
        <button
          type="button"
          onClick={onBackToOrders}
          className="min-h-[44px] inline-flex items-center gap-2 text-xs font-medium text-[#22221F] hover:text-[#B86B49] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to My Orders</span>
        </button>

        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-3 text-xs">
          <h1 className="font-editorial text-2xl text-[#22221F]">Order tracking unavailable</h1>
          <p className="text-[#45443F] leading-relaxed">
            {error instanceof ApiClientError
              ? error.message
              : 'We could not find this order under your signed-in account.'}
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={() => void refetch()}
              className="min-h-[44px] border border-[#22221F] px-4 py-2 font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={onBackToOrders}
              className="min-h-[44px] bg-[#22221F] px-4 py-2 font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              View All Orders
            </button>
          </div>
        </div>
      </div>
    );
  }

  const heroStatus = getConsumerDeliveryHeadline(order);

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-6 sm:px-8 sm:py-8 space-y-6">
      {/* Header Navigation + Order Identity */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#22221F]/12 pb-5">
        <div className="space-y-1.5 min-w-0">
          <button
            type="button"
            onClick={onBackToOrders}
            className="min-h-[44px] inline-flex items-center gap-1.5 text-xs font-medium text-[#45443F] hover:text-[#22221F] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to My Orders</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
            <span className="font-mono font-semibold text-[#22221F]">{order.orderNumber}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onSelectBusiness(order.businessSlug)}
              className="font-semibold text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
            >
              {order.businessName}
            </button>
            <span aria-hidden="true">·</span>
            <span>{describeOrderStatus(order.status)}</span>
          </div>

          <h1 className="font-editorial text-2xl sm:text-4xl text-[#22221F] leading-tight">
            {heroStatus.headline}
          </h1>
          <p className="text-xs sm:text-sm text-[#45443F] max-w-[65ch]">{heroStatus.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <a
            href={`tel:${order.businessPhone}`}
            className="min-h-[44px] inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF]"
          >
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Call {order.orderCategory === 'PHARMACY' ? 'Pharmacy' : 'Kitchen'}</span>
          </a>
        </div>
      </div>

      {/* Main Responsive Split Layout (Desktop: 7/5 Interactive Map + Details; Mobile: Full-Bleed Map + Sheet) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-4">
          {order.fulfilmentMethod === 'DELIVERY' ? (
            order.paymentStatus === 'PAID' ? (
              <LiveOrderTrackingPanel order={order} variant="fullscreen" />
            ) : (
              <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-3 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#22221F]">
                  <Clock className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
                  <span>Live map unlocks after payment clears</span>
                </div>
                <p className="text-[#45443F] leading-relaxed">
                  Complete payment in My Orders so {order.businessName} can prepare your items and
                  request an Osogbo dispatch rider.
                </p>
                <button
                  type="button"
                  onClick={onBackToOrders}
                  className="min-h-[44px] bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                >
                  Complete Payment in My Orders
                </button>
              </div>
            )
          ) : (
            <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[#2C4A2B]">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>In-Person Counter Collection</span>
              </div>
              <p className="text-[#45443F] leading-relaxed">
                This order is scheduled for counter collection at {order.businessName}. Follow preparation
                milestones on this page before visiting the branch.
              </p>
            </div>
          )}
        </div>

        {/* Trip Details & Timeline Sheet */}
        <aside className="lg:col-span-5 space-y-4 border border-[#22221F]/15 bg-[#F5F2EA] p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#22221F]/10 pb-3">
            <h2 className="font-editorial text-xl text-[#22221F]">Delivery Progress &amp; Summary</h2>
            <button
              type="button"
              onClick={() => setMobileDetailsOpen((v) => !v)}
              aria-expanded={mobileDetailsOpen}
              className="lg:hidden min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[#45443F] hover:text-[#22221F] cursor-pointer"
            >
              {mobileDetailsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>

          {mobileDetailsOpen && (
            <div className="space-y-5 text-xs">
              <OrderTrackingStepper order={order} />

              <div className="border-t border-[#22221F]/10 pt-4 space-y-2 text-[#45443F]">
                <div className="flex items-start gap-2">
                  <MapPin className="h-4 w-4 text-[#B86B49] shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[#22221F]">
                      {order.fulfilmentMethod === 'COLLECTION'
                        ? `Pickup counter · ${order.businessName}`
                        : `${order.deliveryAddress} (${order.deliveryArea})`}
                    </div>
                    {order.deliveryInstructions && (
                      <div className="text-[11px]">Note: {order.deliveryInstructions}</div>
                    )}
                  </div>
                </div>
              </div>

              <div className="border-t border-[#22221F]/10 pt-4 space-y-2">
                <div className="font-semibold text-[#22221F]">Order Items</div>
                {order.items.map((item) => (
                  <div key={item.id} className="flex justify-between gap-2 text-[#22221F]">
                    <span>
                      {item.quantity}× {item.itemName}
                    </span>
                    <span className="font-mono tabular-nums shrink-0">
                      {formatNairaFromKobo(item.lineTotalKobo)}
                    </span>
                  </div>
                ))}
                <div className="border-t border-[#22221F]/10 pt-2 flex justify-between font-semibold text-[#22221F]">
                  <span>
                    Total · {order.paymentProvider} · {order.paymentStatus}
                  </span>
                  <span className="font-mono tabular-nums">{formatNairaFromKobo(order.totalKobo)}</span>
                </div>
              </div>

              {order.history.length > 0 && (
                <div className="border-t border-[#22221F]/10 pt-4 space-y-2">
                  <div className="font-semibold text-[#22221F]">Timeline Events</div>
                  <ol className="space-y-2">
                    {[...order.history].reverse().map((ev) => (
                      <li key={ev.id} className="flex items-start justify-between gap-3 text-[11px]">
                        <div className="text-[#45443F]">
                          <span className="font-medium text-[#22221F]">{describeOrderStatus(ev.status)}</span>
                          {ev.note ? ` · ${ev.note}` : ''}
                        </div>
                        <span className="font-mono text-[10px] text-[#45443F] tabular-nums shrink-0">
                          {formatWatTime(ev.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
