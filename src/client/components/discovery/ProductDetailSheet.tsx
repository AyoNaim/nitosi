import { useEffect, useState } from 'react';
import {
  X,
  Plus,
  Minus,
  ShoppingBag,
  Clock,
  ShieldCheck,
  Lock,
  FileText,
  Truck,
  Store,
  MessageSquare,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeRegulatoryClassification,
  formatNairaFromKobo,
  formatWatTime,
} from '../../lib/format';
import type {
  BusinessType,
  FulfilmentMethod,
  MenuItemRecord,
  PharmacyProductItem,
  PurchaseIntentRecord,
  SafeReturnRoute,
  VerificationStatus,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import {
  menuItemToCartPayload,
  pharmacyProductToCartPayload,
  useCartStore,
} from '../../stores/cartStore';
import { useIntentStore, type EnquiryResumeDraft } from '../../stores/intentStore';
import { useToastStore } from '../../stores/toastStore';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { ConfidenceLabel } from '../ui/StatusLabel';

export type ProductSheetTarget =
  | {
      kind: 'PHARMACY_PRODUCT';
      product: PharmacyProductItem;
      business: {
        id: string;
        name: string;
        slug: string;
        type: BusinessType;
        area: string;
        verificationStatus: VerificationStatus;
      };
      pharmacyCheckoutEnabled: boolean;
    }
  | {
      kind: 'MENU_ITEM';
      item: MenuItemRecord;
      business: {
        id: string;
        name: string;
        slug: string;
        type: BusinessType;
        area: string;
        verificationStatus: VerificationStatus;
      };
    }
  | null;

interface ProductDetailSheetProps {
  target: ProductSheetTarget;
  returnRoute: SafeReturnRoute;
  onClose: () => void;
  onRequireAuth: () => void;
  onStartEnquiry: (draft: EnquiryResumeDraft) => void;
}

export function ProductDetailSheet({
  target,
  returnRoute,
  onClose,
  onRequireAuth,
  onStartEnquiry,
}: ProductDetailSheetProps) {
  const user = useAuthStore((s) => s.user);
  const startDirectCheckout = useCartStore((s) => s.startDirectCheckout);
  const addMenuItem = useCartStore((s) => s.addMenuItem);
  const addPharmacyProduct = useCartStore((s) => s.addPharmacyProduct);
  const savePendingIntent = useIntentStore((s) => s.savePendingIntent);
  const setEnquiryDraft = useIntentStore((s) => s.setEnquiryDraft);
  const pushToast = useToastStore((s) => s.pushToast);

  const [quantity, setQuantity] = useState(1);
  const [fulfilmentMethod, setFulfilmentMethod] = useState<FulfilmentMethod>('DELIVERY');
  const [savingIntent, setSavingIntent] = useState(false);

  useEffect(() => {
    setQuantity(1);
    setFulfilmentMethod('DELIVERY');
    setSavingIntent(false);
  }, [target]);

  if (!target) return null;

  const isPharmacy = target.kind === 'PHARMACY_PRODUCT';
  const prod = target.kind === 'PHARMACY_PRODUCT' ? target.product : null;
  const dish = target.kind === 'MENU_ITEM' ? target.item : null;
  const business = target.business;

  const regInfo = prod
    ? describeRegulatoryClassification(prod.regulatoryClassification, prod.listingStatus)
    : null;
  const isControlled = prod?.regulatoryClassification === 'PROHIBITED_CONTROLLED';
  const canOrderPharmacyOnline = Boolean(
    prod &&
      regInfo &&
      target.kind === 'PHARMACY_PRODUCT' &&
      target.pharmacyCheckoutEnabled &&
      business.verificationStatus === 'VERIFIED' &&
      regInfo.orderable &&
      prod.indicativePriceKobo !== null &&
      prod.stockQuantity > 0,
  );
  const canOrderDishOnline = Boolean(dish && dish.isAvailable);
  const canOrder = isPharmacy ? canOrderPharmacyOnline : canOrderDishOnline;

  const unitPriceKobo = prod ? prod.indicativePriceKobo ?? 0 : dish?.priceKobo ?? 0;
  const maxStock = prod ? Math.max(1, prod.stockQuantity) : 25;
  const title = prod ? prod.name : dish?.name || '';
  const imageUrl = prod ? prod.imageUrl : dish?.imageUrl || null;
  const lineTotalKobo = unitPriceKobo * quantity;

  const handleBuyNow = async () => {
    if (!canOrder) return;

    const businessRef = {
      id: business.id,
      name: business.name,
      slug: business.slug,
      type: business.type,
    };

    const payload = prod ? pharmacyProductToCartPayload(prod) : menuItemToCartPayload(dish!);

    if (user) {
      startDirectCheckout({
        business: businessRef,
        item: payload,
        quantity,
        fulfilmentMethod,
      });
      onClose();
      return;
    }

    setSavingIntent(true);
    try {
      const res = await apiFetch<{ intent: PurchaseIntentRecord }>('/api/purchase-intents', {
        method: 'POST',
        body: JSON.stringify({
          intentType: 'DIRECT_CHECKOUT',
          returnRoute,
          businessId: business.id,
          businessSlug: business.slug,
          fulfilmentMethod,
          items: [
            {
              kind: payload.kind,
              id: payload.id,
              name: payload.name,
              subtitle: payload.subtitle,
              unitPriceKobo: payload.priceKobo,
              quantity,
              imageUrl: payload.imageUrl,
            },
          ],
        }),
      });

      savePendingIntent({
        intentId: res.intent.id,
        intentType: 'DIRECT_CHECKOUT',
        businessName: business.name,
        businessSlug: business.slug,
        summaryTitle: `${quantity}× ${payload.name}`,
        fulfilmentMethod,
        returnRoute,
        expiresAt: res.intent.expiresAt,
      });

      onClose();
      onRequireAuth();
    } catch (err) {
      pushToast({
        title: 'Unable to prepare checkout',
        detail: err instanceof ApiClientError ? err.message : 'Please try again.',
        tone: 'error',
      });
    } finally {
      setSavingIntent(false);
    }
  };

  const handleAddToBasket = () => {
    if (!canOrder) return;
    const businessRef = {
      id: business.id,
      name: business.name,
      slug: business.slug,
      type: business.type,
    };
    const result = prod
      ? addPharmacyProduct(businessRef, prod, quantity)
      : addMenuItem(businessRef, dish!, quantity);
    pushToast({
      title:
        result === 'SWITCHED_MERCHANT'
          ? `Started new basket for ${business.name}`
          : `Added ${quantity}× ${title} to basket`,
      detail: formatNairaFromKobo(lineTotalKobo),
      tone: 'success',
    });
    onClose();
  };

  const handleEnquiry = async () => {
    if (!prod || isControlled) return;
    const draft: EnquiryResumeDraft = {
      businessSlug: business.slug,
      pharmacyProductId: prod.id,
      requestedQuery: `${prod.name} (${prod.strengthOrPack})`,
      quantityRequested: quantity,
      customerNote: '',
      fulfilmentPreference: fulfilmentMethod,
    };

    if (user) {
      setEnquiryDraft(draft);
      onClose();
      onStartEnquiry(draft);
      return;
    }

    setSavingIntent(true);
    try {
      const res = await apiFetch<{ intent: PurchaseIntentRecord }>('/api/purchase-intents', {
        method: 'POST',
        body: JSON.stringify({
          intentType: 'PHARMACY_ENQUIRY',
          returnRoute: 'business-detail',
          businessId: business.id,
          businessSlug: business.slug,
          fulfilmentMethod,
          enquiry: {
            pharmacyProductId: prod.id,
            requestedQuery: draft.requestedQuery,
            quantityRequested: quantity,
            customerNote: '',
            fulfilmentPreference: fulfilmentMethod,
          },
        }),
      });

      savePendingIntent({
        intentId: res.intent.id,
        intentType: 'PHARMACY_ENQUIRY',
        businessName: business.name,
        businessSlug: business.slug,
        summaryTitle: `Pharmacist enquiry: ${prod.name}`,
        fulfilmentMethod,
        returnRoute: 'business-detail',
        expiresAt: res.intent.expiresAt,
      });

      onClose();
      onRequireAuth();
    } catch (err) {
      pushToast({
        title: 'Unable to prepare enquiry',
        detail: err instanceof ApiClientError ? err.message : 'Please try again.',
        tone: 'error',
      });
    } finally {
      setSavingIntent(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="product-sheet-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#22221F]/60 sm:p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex w-full max-w-lg max-h-[90vh] flex-col rounded-t-2xl sm:rounded-none border border-[#22221F]/20 bg-[#EDE9DF] shadow-2xl overflow-hidden">
        {/* Top Close Bar */}
        <div className="flex items-center justify-between border-b border-[#22221F]/12 px-5 py-3.5 shrink-0">
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-[#B86B49] truncate">
              {business.name} · {business.area}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close product details"
            className="p-2 -mr-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* 1. Real Photo */}
          {imageUrl && (
            <ProgressiveImage
              src={imageUrl}
              alt={`${title} at ${business.name}`}
              aspectClass="aspect-[16/10]"
              priority
            />
          )}

          {/* 2. Name + 3. Price */}
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#45443F]">
                {prod ? prod.category : dish?.menuCategory}
              </div>
              <h2 id="product-sheet-title" className="font-editorial text-2xl sm:text-3xl text-[#22221F] leading-tight">
                {title}
              </h2>
              <p className="text-xs text-[#45443F]">
                {prod
                  ? `${prod.strengthOrPack}${prod.brand ? ` · ${prod.brand}` : ''}${prod.genericName ? ` (${prod.genericName})` : ''}`
                  : `Freshly prepared · ~${dish?.prepTimeMinutes ?? 20} mins prep`}
              </p>
            </div>
            <div className="font-mono text-xl font-semibold text-[#22221F] tabular-nums shrink-0 pt-1">
              {prod ? formatNairaFromKobo(prod.indicativePriceKobo) : formatNairaFromKobo(dish?.priceKobo)}
            </div>
          </div>

          {/* 4. Essential Description + 5. Availability / Regulatory Status */}
          <div className="space-y-2.5 text-xs text-[#45443F]">
            {(prod?.description || dish?.description) && (
              <p className="leading-relaxed text-[#22221F]/90">
                {prod ? prod.description : dish?.description}
              </p>
            )}

            {dish && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#2C4A2B]">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {dish.isAvailable ? 'Ready to order today' : 'Currently sold out'}
                </span>
                {dish.dietaryNote && <span>· {dish.dietaryNote}</span>}
              </div>
            )}

            {prod && regInfo && (
              <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`font-semibold ${regInfo.toneClass}`}>{regInfo.label}</span>
                  <ConfidenceLabel confidence={prod.availabilityConfidence} />
                </div>
                {prod.stockQuantity > 0 && regInfo.orderable && (
                  <div className="font-mono text-[11px] text-[#22221F]">
                    {prod.stockQuantity} packs confirmed in branch stock
                    {prod.lastConfirmedAt ? ` · Checked ${formatWatTime(prod.lastConfirmedAt)}` : ''}
                  </div>
                )}
                {prod.regulatoryClassification === 'REQUIRES_PRESCRIPTION' && (
                  <div className="flex items-start gap-2 text-[11px] text-[#8C4D30]">
                    <FileText className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>Enter your clinician prescription reference at checkout for pharmacist verification.</span>
                  </div>
                )}
                {prod.regulatoryClassification === 'REQUIRES_PHARMACIST_REVIEW' && (
                  <div className="flex items-start gap-2 text-[11px] text-[#2C4A2B]">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>Reviewed by an on-duty pharmacist prior to dispatch or pickup.</span>
                  </div>
                )}
                {isControlled && (
                  <div className="flex items-start gap-2 text-[11px] text-[#7A2E2E]">
                    <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{regInfo.helper}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 6. Quantity Selector + 7. Delivery vs Collection */}
          {!isControlled && (canOrder || (isPharmacy && !isControlled)) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[#22221F]/12 pt-4">
              <div>
                <div className="text-[11px] font-medium text-[#45443F] mb-1.5">Quantity</div>
                <div className="inline-flex items-center border border-[#22221F]/25 bg-[#F5F2EA]">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-35 cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-10 text-center font-mono text-sm font-semibold tabular-nums">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={quantity >= maxStock || quantity >= 25}
                    onClick={() => setQuantity((q) => Math.min(maxStock, 25, q + 1))}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-35 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[11px] font-medium text-[#45443F] mb-1.5">How would you like it?</div>
                <div className="grid grid-cols-2 border border-[#22221F]/20 bg-[#E4DFD3] p-1 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setFulfilmentMethod('DELIVERY')}
                    className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      fulfilmentMethod === 'DELIVERY' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                    }`}
                  >
                    <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delivery</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFulfilmentMethod('COLLECTION')}
                    className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      fulfilmentMethod === 'COLLECTION' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                    }`}
                  >
                    <Store className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Pickup</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 8. Clear Action Footer */}
        <div className="shrink-0 border-t border-[#22221F]/12 bg-[#E6E1D5] px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] space-y-2">
          {isControlled ? (
            <div className="text-center text-xs font-medium text-[#7A2E2E] py-2">
              Controlled substances cannot be ordered or requested online.
            </div>
          ) : canOrder ? (
            <>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  disabled={savingIntent}
                  onClick={handleBuyNow}
                  className="flex-1 min-h-[46px] bg-[#22221F] px-5 py-3 text-sm font-semibold text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {savingIntent
                    ? 'Saving selection...'
                    : `Buy Now · ${formatNairaFromKobo(lineTotalKobo)}`}
                </button>
                <button
                  type="button"
                  disabled={savingIntent}
                  onClick={handleAddToBasket}
                  className="min-h-[46px] inline-flex items-center justify-center gap-2 border border-[#22221F] bg-[#F5F2EA] px-4 py-3 text-xs font-semibold text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] transition-colors cursor-pointer"
                >
                  <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                  <span>Add to Basket</span>
                </button>
              </div>
              {isPharmacy && (
                <button
                  type="button"
                  disabled={savingIntent}
                  onClick={handleEnquiry}
                  className="w-full py-1.5 text-[11px] text-[#45443F] hover:text-[#22221F] underline underline-offset-4 cursor-pointer"
                >
                  Prefer to confirm shelf stock first? Ask the pharmacist
                </button>
              )}
            </>
          ) : isPharmacy ? (
            <button
              type="button"
              disabled={savingIntent}
              onClick={handleEnquiry}
              className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 bg-[#22221F] px-5 py-3 text-sm font-semibold text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 transition-colors cursor-pointer"
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>{savingIntent ? 'Saving enquiry...' : 'Request Availability from Pharmacist'}</span>
            </button>
          ) : (
            <div className="text-center text-xs font-medium text-[#45443F] py-2">
              This dish is currently unavailable. Check back shortly.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
