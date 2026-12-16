import { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  ArrowLeft,
  Phone,
  Mail,
  MapPin,
  ShieldCheck,
  ShoppingBag,
  Clock,
  Search,
  Lock,
  FileText,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeRegulatoryClassification,
  formatNairaFromKobo,
  formatWatTime,
  getDayLabel,
} from '../../lib/format';
import {
  buildBusinessDetailSchemas,
  findOsogboAreaByName,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
} from '../../../shared/seo';
import { useSeoHead } from '../../lib/seoHead';
import { trackGaEvent } from '../../lib/ga4';
import type {
  AvailabilityEnquiryRecord,
  BusinessSummary,
  FulfilmentMethod,
  MenuItemRecord,
  PharmacyProductItem,
  PurchaseIntentRecord,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import { useCartStore } from '../../stores/cartStore';
import { useIntentStore } from '../../stores/intentStore';
import { notify } from '../../lib/notify';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { ConfidenceLabel, VerificationLabel } from '../ui/StatusLabel';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from '../layout/TopBar';
import type { ProductSheetTarget } from './ProductDetailSheet';

const MapView = lazy(() => import('../ui/MapView').then((m) => ({ default: m.MapView })));

interface BusinessDetailViewProps {
  slug: string;
  prefillProductId?: string | null;
  prefillQuery?: string | null;
  onBack: () => void;
  onNavigate?: (route: AppRoute, options?: { slug?: string | null }) => void;
  onRequireAuth: () => void;
  onEnquirySuccess: () => void;
  onOpenProductSheet?: (target: ProductSheetTarget) => void;
}

export function BusinessDetailView({
  slug,
  prefillProductId,
  prefillQuery,
  onBack,
  onNavigate,
  onRequireAuth,
  onEnquirySuccess,
  onOpenProductSheet,
}: BusinessDetailViewProps) {
  const user = useAuthStore((s) => s.user);
  const addMenuItem = useCartStore((s) => s.addMenuItem);
  const addPharmacyProduct = useCartStore((s) => s.addPharmacyProduct);
  const openCartDrawer = useCartStore((s) => s.openDrawer);
  const cartItems = useCartStore((s) => s.items);
  const enquiryDraft = useIntentStore((s) => s.enquiryDraft);
  const setEnquiryDraft = useIntentStore((s) => s.setEnquiryDraft);
  const savePendingIntent = useIntentStore((s) => s.savePendingIntent);
  const clearPendingIntent = useIntentStore((s) => s.clearPendingIntent);

  const enquiryFormRef = useRef<HTMLFormElement | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(prefillProductId ?? null);
  const [requestedQuery, setRequestedQuery] = useState(prefillQuery ?? '');
  const [quantityRequested, setQuantityRequested] = useState(1);
  const [fulfilmentPreference, setFulfilmentPreference] = useState<FulfilmentMethod>('COLLECTION');
  const [customerNote, setCustomerNote] = useState('');

  const [storeSearch, setStoreSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('ALL');

  useEffect(() => {
    if (prefillProductId) setSelectedProductId(prefillProductId);
    if (prefillQuery) setRequestedQuery(prefillQuery);
  }, [prefillProductId, prefillQuery]);

  useEffect(() => {
    if (enquiryDraft && enquiryDraft.businessSlug === slug) {
      setSelectedProductId(enquiryDraft.pharmacyProductId ?? null);
      setRequestedQuery(enquiryDraft.requestedQuery || '');
      setQuantityRequested(enquiryDraft.quantityRequested || 1);
      setCustomerNote(enquiryDraft.customerNote || '');
      setFulfilmentPreference(enquiryDraft.fulfilmentPreference || 'COLLECTION');
      setEnquiryDraft(null);
      window.setTimeout(() => {
        enquiryFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [enquiryDraft, setEnquiryDraft, slug]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['business-detail', slug],
    queryFn: () =>
      apiFetch<{
        business: BusinessSummary;
        pharmacyProducts: PharmacyProductItem[];
        menuItems: MenuItemRecord[];
        pharmacyCheckoutEnabled?: boolean;
      }>(`/api/businesses/${encodeURIComponent(slug)}`),
  });

  const enquiryMutation = useMutation({
    mutationFn: () => {
      if (!data) throw new Error('Business not loaded');
      return apiFetch<{ enquiry: AvailabilityEnquiryRecord }>('/api/enquiries', {
        method: 'POST',
        body: JSON.stringify({
          businessId: data.business.id,
          pharmacyProductId: selectedProductId,
          requestedQuery,
          quantityRequested,
          customerNote,
          fulfilmentPreference,
        }),
      });
    },
    onSuccess: (res) => {
      notify.success(
        `Enquiry ${res.enquiry.referenceCode} sent`,
        `${data?.business.name} has been notified. Follow updates in My Requests.`,
      );
      setCustomerNote('');
      onEnquirySuccess();
    },
    onError: (err) => {
      notify.error(
        'Unable to submit enquiry',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  const pharmacyCategories = useMemo(() => {
    if (!data) return ['ALL'];
    const cats = Array.from(new Set(data.pharmacyProducts.map((p) => p.category)));
    return ['ALL', ...cats];
  }, [data]);

  const filteredPharmacyProducts = useMemo(() => {
    if (!data) return [];
    return data.pharmacyProducts.filter((p) => {
      const catOk = activeCategory === 'ALL' || p.category === activeCategory;
      const q = storeSearch.trim().toLowerCase();
      const queryOk =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.genericName.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q);
      return catOk && queryOk;
    });
  }, [data, activeCategory, storeSearch]);

  const originForSchema =
    (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : NITOSI_DEFAULT_CANONICAL_ORIGIN);

  const detailSeoConfig = useMemo(() => {
    if (!data?.business) {
      return {
        title: isError ? 'Business Not Found | Nítòsí Osogbo' : 'Loading Business | Nítòsí Osogbo',
        description:
          'Browse verified Osogbo pharmacies, local kitchens, and neighbourhood merchants on Nítòsí.',
        canonicalPath: `/business/${encodeURIComponent(slug)}`,
        noindex: isError,
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
      };
    }
    const { business, menuItems, pharmacyProducts } = data;
    const isVerified = business.verificationStatus === 'VERIFIED';
    const typeLabel =
      business.type === 'PHARMACY'
        ? 'Verified Pharmacy'
        : business.type === 'RESTAURANT'
          ? 'Restaurant & Kitchen'
          : 'Local Business';
    return {
      title: `${business.name} — ${typeLabel} in ${business.area}, Osogbo | Nítòsí`,
      description:
        business.description?.trim() ||
        `${business.name} in ${business.area}, Osogbo (${business.address}). View verified hours and order on Nítòsí.`,
      canonicalPath: `/business/${encodeURIComponent(business.slug)}`,
      noindex: !isVerified,
      ogImagePath: business.heroImageUrl || NITOSI_DEFAULT_OG_IMAGE,
      schemas: isVerified
        ? buildBusinessDetailSchemas(originForSchema, {
            business,
            menuItems,
            pharmacyProducts,
          })
        : [],
    };
  }, [data, isError, originForSchema, slug]);

  useSeoHead(detailSeoConfig);

  useEffect(() => {
    if (!data?.business) return;
    trackGaEvent('view_business', {
      business_slug: data.business.slug,
      business_type: data.business.type,
      area: data.business.area,
    });
  }, [data?.business?.id, data?.business?.slug, data?.business?.type, data?.business?.area]);

  if (isLoading) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 space-y-6">
        <div className="h-8 w-40 bg-[#E4DFD3] animate-pulse" />
        <div className="h-80 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 space-y-4">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
        <p className="text-sm text-[#7A2E2E]">Business listing could not be loaded.</p>
      </div>
    );
  }

  const { business, pharmacyProducts, menuItems, pharmacyCheckoutEnabled = false } = data;
  const cartCount = cartItems.reduce((sum, entry) => sum + entry.quantity, 0);

  const handleSubmitEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      try {
        const res = await apiFetch<{ intent: PurchaseIntentRecord }>('/api/purchase-intents', {
          method: 'POST',
          body: JSON.stringify({
            intentType: 'PHARMACY_ENQUIRY',
            returnRoute: 'business-detail',
            businessId: business.id,
            businessSlug: business.slug,
            fulfilmentMethod: fulfilmentPreference,
            enquiry: {
              pharmacyProductId: selectedProductId,
              requestedQuery: requestedQuery.trim(),
              quantityRequested,
              customerNote: customerNote.trim(),
              fulfilmentPreference,
            },
          }),
        });
        savePendingIntent({
          intentId: res.intent.id,
          intentType: 'PHARMACY_ENQUIRY',
          businessName: business.name,
          businessSlug: business.slug,
          summaryTitle: `Pharmacist enquiry: ${requestedQuery.trim()}`,
          fulfilmentMethod: fulfilmentPreference,
          returnRoute: 'business-detail',
          expiresAt: res.intent.expiresAt,
        });
      } catch {
        // Allow sign-in prompt even if pre-save fails
      }
      notify.info(
        'Sign in to submit your enquiry',
        'Your enquiry details are saved and ready right after sign-in.',
      );
      onRequireAuth();
      return;
    }
    clearPendingIntent();
    enquiryMutation.mutate();
  };

  const handleAddMenuToCart = (item: MenuItemRecord) => {
    const result = addMenuItem(
      { id: business.id, name: business.name, slug: business.slug, type: business.type },
      item,
    );
    notify.success(
      result === 'SWITCHED_MERCHANT' ? `Started new bag for ${business.name}` : `Added ${item.name}`,
      formatNairaFromKobo(item.priceKobo),
    );
  };

  const handleAddPharmacyToCart = (prod: PharmacyProductItem) => {
    const result = addPharmacyProduct(
      { id: business.id, name: business.name, slug: business.slug, type: business.type },
      prod,
    );
    notify.success(
      result === 'SWITCHED_MERCHANT' ? `Started new pharmacy bag for ${business.name}` : `Added ${prod.name}`,
      `${formatNairaFromKobo(prod.indicativePriceKobo)} · View bag to checkout`,
    );
  };

  const menuGroups = menuItems.reduce<Record<string, MenuItemRecord[]>>((acc, item) => {
    acc[item.menuCategory] = acc[item.menuCategory] || [];
    acc[item.menuCategory].push(item);
    return acc;
  }, {});

  const categoryRoute: AppRoute =
    business.type === 'PHARMACY'
      ? 'pharmacies'
      : business.type === 'RESTAURANT'
        ? 'restaurants'
        : 'businesses';
  const categoryHref =
    business.type === 'PHARMACY'
      ? '/pharmacies'
      : business.type === 'RESTAURANT'
        ? '/restaurants'
        : '/businesses';
  const categoryNavLabel =
    business.type === 'PHARMACY'
      ? 'Pharmacies'
      : business.type === 'RESTAURANT'
        ? 'Restaurants'
        : 'Local Businesses';
  const matchedAreaPage = findOsogboAreaByName(business.area);

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-8 sm:px-8 space-y-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
          <AppLink
            href="/"
            onNavigate={() => (onNavigate ? onNavigate('home') : onBack())}
            className="hover:text-[#22221F] inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Home</span>
          </AppLink>
          <span aria-hidden="true">/</span>
          <AppLink
            href={categoryHref}
            onNavigate={() => (onNavigate ? onNavigate(categoryRoute) : onBack())}
            className="hover:text-[#22221F]"
          >
            {categoryNavLabel}
          </AppLink>
          <span aria-hidden="true">/</span>
          <span className="font-medium text-[#22221F]">{business.name}</span>
        </nav>

        {cartCount > 0 && (
          <button
            type="button"
            onClick={() => openCartDrawer('basket')}
            className="inline-flex items-center gap-2 bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
          >
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Bag ({cartCount})</span>
          </button>
        )}
      </div>

      {/* Top Storefront Hero */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch border-b border-[#22221F]/12 pb-10">
        <div className="lg:col-span-6">
          <ProgressiveImage
            src={business.heroImageUrl}
            alt={`${business.name} — ${business.categoryLabel} in ${business.area}, Osogbo`}
            aspectClass="aspect-[4/3] lg:h-full"
            priority
          />
        </div>

        <div className="lg:col-span-6 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
              <span>{business.categoryLabel}</span>
              <span aria-hidden="true">·</span>
              {matchedAreaPage ? (
                <AppLink
                  href={`/osogbo/area/${matchedAreaPage.slug}`}
                  onNavigate={() => onNavigate?.('osogbo-area', { slug: matchedAreaPage.slug })}
                  className="underline decoration-[#22221F]/25 underline-offset-4 hover:text-[#B86B49]"
                >
                  {business.area}, Osogbo
                </AppLink>
              ) : (
                <span>{business.area}, Osogbo</span>
              )}
            </div>

            <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F] leading-[1.06]">
              {business.name}
            </h1>

            <VerificationLabel
              status={business.verificationStatus}
              hoursVerified={business.hoursVerified}
              isOpenNow={business.isOpenNow}
            />

            <p className="text-sm leading-relaxed text-[#45443F]">{business.description}</p>

            {business.type === 'PHARMACY' && (
              <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 space-y-1.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#22221F]">
                  <ShieldCheck className="h-4 w-4 text-[#2C4A2B]" aria-hidden="true" />
                  <span>Pharmacy Registry &amp; Dispensing Standards</span>
                </div>
                <div className="text-[#45443F]">
                  Superintendent Pharmacist:{' '}
                  <span className="text-[#22221F] font-medium">
                    {business.superintendentPharmacist || 'On record'}
                  </span>
                </div>
                <div className="text-[#45443F]">
                  PCN Premise Ref:{' '}
                  <span className="font-mono text-[#22221F]">
                    {business.pcnLicenseRef || 'Pending verification'}
                  </span>
                </div>
                <p className="pt-1 text-[11px] text-[#45443F] leading-relaxed">
                  {pharmacyCheckoutEnabled && business.verificationStatus === 'VERIFIED'
                    ? 'Verified for eligible OTC & pharmacist-reviewed orders on Nítòsí. Controlled substances remain strictly blocked, and prescription items require pharmacist verification before dispatch.'
                    : 'This pharmacy is currently configured for availability enquiries only while verification or online checkout approval completes.'}
                </p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-[#22221F]/12 pt-5 text-xs text-[#45443F]">
            <div className="space-y-1.5">
              <div className="flex items-start gap-2 text-[#22221F]">
                <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B49]" aria-hidden="true" />
                <span>{business.address}</span>
              </div>
              {business.landmark && <div className="pl-5 text-[11px]">Landmark: {business.landmark}</div>}
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[#22221F]">
                <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <a href={`tel:${business.phone}`} className="font-mono underline underline-offset-4 hover:text-[#B86B49]">
                  {business.phone}
                </a>
              </div>
              <div className="flex items-center gap-2">
                <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="font-mono">{business.email}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Pharmacy Storefront: Eligible Catalogue Ordering + Availability Enquiry Desk */}
      {business.type === 'PHARMACY' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
          <div className="lg:col-span-7 space-y-5">
            <div className="border-b border-[#22221F]/12 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div>
                <h2 className="font-editorial text-3xl text-[#22221F]">Pharmacy Storefront</h2>
                <p className="text-xs text-[#45443F] mt-1">
                  {pharmacyCheckoutEnabled && business.verificationStatus === 'VERIFIED'
                    ? 'Order eligible items directly from this pharmacy, or select any item to ask the pharmacist first.'
                    : 'Select any item below to check live stock with the dispensing desk.'}
                </p>
              </div>
              {pharmacyCheckoutEnabled && business.verificationStatus === 'VERIFIED' && (
                <button
                  type="button"
                  onClick={() => openCartDrawer('basket')}
                  className="inline-flex items-center gap-2 border border-[#22221F] bg-[#F5F2EA] px-3.5 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] shrink-0 cursor-pointer"
                >
                  <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>View Bag ({cartCount})</span>
                </button>
              )}
            </div>

            {/* Storefront search + category filter */}
            {pharmacyProducts.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 border border-[#22221F]/20 bg-[#F5F2EA] px-3 py-2">
                  <Search className="h-3.5 w-3.5 text-[#45443F] shrink-0" aria-hidden="true" />
                  <input
                    type="text"
                    value={storeSearch}
                    onChange={(e) => setStoreSearch(e.target.value)}
                    placeholder={`Search products inside ${business.name}...`}
                    aria-label="Filter store products"
                    className="w-full bg-transparent text-xs text-[#22221F] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  {pharmacyCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setActiveCategory(cat)}
                      className={`px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        activeCategory === cat
                          ? 'bg-[#22221F] text-[#EDE9DF]'
                          : 'border border-[#22221F]/15 bg-[#F5F2EA] text-[#45443F] hover:text-[#22221F]'
                      }`}
                    >
                      {cat === 'ALL' ? 'All Items' : cat}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {filteredPharmacyProducts.length === 0 ? (
              <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 text-xs text-[#45443F]">
                No matching items found in this storefront view. Submit a custom medicine request using the enquiry form.
              </div>
            ) : (
              <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
                {filteredPharmacyProducts.map((prod) => {
                  const isSelected = selectedProductId === prod.id;
                  const regInfo = describeRegulatoryClassification(
                    prod.regulatoryClassification,
                    prod.listingStatus,
                  );
                  const canAddOnline =
                    pharmacyCheckoutEnabled &&
                    business.verificationStatus === 'VERIFIED' &&
                    regInfo.orderable &&
                    prod.indicativePriceKobo !== null &&
                    prod.stockQuantity > 0;

                  const isControlled = prod.regulatoryClassification === 'PROHIBITED_CONTROLLED';
                  const isNotApproved =
                    prod.regulatoryClassification === 'NOT_APPROVED' ||
                    prod.listingStatus === 'PENDING_ADMIN_APPROVAL';

                  return (
                    <div
                      key={prod.id}
                      className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 transition-colors ${
                        isSelected ? 'bg-[#E6E0D1]' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3.5 min-w-0 flex-1">
                        {prod.imageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenProductSheet?.({
                                kind: 'PHARMACY_PRODUCT',
                                product: prod,
                                business,
                                pharmacyCheckoutEnabled,
                              })
                            }
                            className="shrink-0 cursor-pointer"
                          >
                            <img
                              src={prod.imageUrl}
                              alt={prod.name}
                              className="h-16 w-16 object-cover border border-[#22221F]/12 bg-[#EDE9DF]"
                            />
                          </button>
                        )}
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#45443F]">
                            <span>{prod.category}</span>
                            <span aria-hidden="true">·</span>
                            <span className={`font-semibold ${regInfo.toneClass}`}>{regInfo.label}</span>
                            {prod.stockQuantity > 0 && regInfo.orderable && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono">{prod.stockQuantity} in stock</span>
                              </>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              onOpenProductSheet?.({
                                kind: 'PHARMACY_PRODUCT',
                                product: prod,
                                business,
                                pharmacyCheckoutEnabled,
                              })
                            }
                            className="text-left text-base font-semibold text-[#22221F] hover:text-[#B86B49] transition-colors cursor-pointer"
                          >
                            {prod.name}{' '}
                            <span className="text-xs font-normal text-[#45443F]">· {prod.strengthOrPack}</span>
                          </button>

                          {(prod.brand || prod.genericName) && (
                            <div className="text-xs text-[#45443F]">
                              {prod.brand ? `${prod.brand}` : ''}
                              {prod.brand && prod.genericName ? ' · ' : ''}
                              {prod.genericName ? `Generic: ${prod.genericName}` : ''}
                            </div>
                          )}

                          {prod.description && (
                            <p className="text-xs text-[#45443F] leading-relaxed">{prod.description}</p>
                          )}

                          <div className="pt-1 flex flex-wrap items-center gap-3">
                            <ConfidenceLabel confidence={prod.availabilityConfidence} />
                            {prod.lastConfirmedAt && (
                              <span className="text-[11px] font-mono text-[#45443F] tabular-nums">
                                Checked {formatWatTime(prod.lastConfirmedAt)}
                              </span>
                            )}
                          </div>

                          {prod.regulatoryClassification === 'REQUIRES_PRESCRIPTION' && (
                            <div className="inline-flex items-center gap-1.5 text-[11px] text-[#8C4D30] pt-0.5">
                              <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>Prescription reference verified by pharmacist before dispatch.</span>
                            </div>
                          )}

                          {(isControlled || isNotApproved) && (
                            <div className="inline-flex items-center gap-1.5 text-[11px] text-[#7A2E2E] pt-0.5">
                              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>{regInfo.helper}</span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                        <div className="font-mono text-sm font-semibold text-[#22221F] tabular-nums">
                          {formatNairaFromKobo(prod.indicativePriceKobo)}
                        </div>

                        <div className="flex flex-wrap sm:flex-col items-end gap-2">
                          {canAddOnline ? (
                            <div className="flex flex-wrap gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenProductSheet
                                    ? onOpenProductSheet({
                                        kind: 'PHARMACY_PRODUCT',
                                        product: prod,
                                        business,
                                        pharmacyCheckoutEnabled,
                                      })
                                    : handleAddPharmacyToCart(prod)
                                }
                                className="min-h-[44px] bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors whitespace-nowrap cursor-pointer"
                              >
                                View &amp; Buy
                              </button>
                              <button
                                type="button"
                                onClick={() => handleAddPharmacyToCart(prod)}
                                className="min-h-[44px] border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-medium text-[#22221F] hover:border-[#22221F] transition-colors whitespace-nowrap cursor-pointer"
                              >
                                + Bag
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] font-medium text-[#45443F] border border-[#22221F]/20 px-2.5 py-1.5">
                              {isControlled
                                ? 'Blocked online'
                                : prod.stockQuantity <= 0
                                  ? 'Out of stock'
                                  : 'Enquiry only'}
                            </span>
                          )}

                          {!isControlled && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedProductId(prod.id);
                                setRequestedQuery(`${prod.name} (${prod.strengthOrPack})`);
                                enquiryFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                              }}
                              className={`min-h-[38px] px-3 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-[#B86B49] text-[#EDE9DF]'
                                  : 'border border-[#22221F]/30 text-[#22221F] hover:border-[#22221F]'
                              }`}
                            >
                              {isSelected ? 'Selected for Enquiry' : 'Ask Pharmacist'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right sticky Availability Enquiry Desk */}
          <div className="lg:col-span-5">
            <form
              ref={enquiryFormRef}
              id="enquiry-desk-form"
              onSubmit={handleSubmitEnquiry}
              className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 space-y-4 lg:sticky lg:top-20"
            >
              <div className="border-b border-[#22221F]/10 pb-3">
                <h2 className="font-editorial text-3xl text-[#22221F]">
                  Ask the Dispensing Desk
                </h2>
                <p className="text-xs text-[#45443F] mt-1">
                  Want to confirm a specific brand, dosage, or unpriced medicine before ordering or visiting? Send an availability enquiry directly to {business.name}.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#22221F] mb-1">
                  Medicine or healthcare product
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={requestedQuery}
                  onChange={(e) => {
                    setRequestedQuery(e.target.value);
                    if (selectedProductId) setSelectedProductId(null);
                  }}
                  placeholder="e.g. Coartem 80/480mg or Insulin Glargine"
                  className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3.5 py-2.5 text-sm text-[#22221F]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#22221F] mb-1">Quantity / Packs</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={quantityRequested}
                    onChange={(e) => setQuantityRequested(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#22221F] mb-1">Preference</label>
                  <select
                    value={fulfilmentPreference}
                    onChange={(e) => setFulfilmentPreference(e.target.value as FulfilmentMethod)}
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-xs font-medium"
                  >
                    <option value="COLLECTION">In-Pharmacy Collection</option>
                    <option value="DELIVERY">Local Delivery</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#22221F] mb-1">
                  Brief note for pharmacist (optional)
                </label>
                <textarea
                  rows={3}
                  value={customerNote}
                  onChange={(e) => setCustomerNote(e.target.value)}
                  placeholder="Preferred brand, dosage form, or pickup timing (avoid sensitive medical history)."
                  className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3.5 py-2 text-xs text-[#22221F]"
                />
              </div>

              <button
                type="submit"
                disabled={enquiryMutation.isPending}
                className="w-full bg-[#22221F] py-3.5 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors disabled:opacity-50 cursor-pointer"
              >
                {enquiryMutation.isPending
                  ? 'Sending to pharmacy...'
                  : user
                    ? 'Send Availability Enquiry'
                    : 'Sign In & Send Enquiry'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Restaurant Ordering Menu */}
      {business.type === 'RESTAURANT' && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#22221F]/12 pb-4">
            <div>
              <h2 className="font-editorial text-3xl text-[#22221F]">Menu</h2>
              <p className="text-xs text-[#45443F]">
                Prices are verified server-side in Naira (₦). Eligible for collection or local rider delivery.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openCartDrawer('basket')}
              className="inline-flex items-center gap-2 border border-[#22221F] bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] transition-colors cursor-pointer"
            >
              <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Open Order Bag ({cartCount})</span>
            </button>
          </div>

          {Object.entries(menuGroups).map(([category, items]) => (
            <section key={category} className="space-y-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#B86B49]">{category}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 sm:p-5 flex flex-col justify-between gap-4 hover:border-[#B86B49] transition-colors"
                  >
                    <div className="flex items-start gap-3.5">
                      {item.imageUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenProductSheet?.({
                              kind: 'MENU_ITEM',
                              item,
                              business,
                            })
                          }
                          className="shrink-0 cursor-pointer"
                        >
                          <img
                            src={item.imageUrl}
                            alt={item.name}
                            className="h-20 w-20 object-cover border border-[#22221F]/12 bg-[#EDE9DF]"
                          />
                        </button>
                      )}
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              onOpenProductSheet?.({
                                kind: 'MENU_ITEM',
                                item,
                                business,
                              })
                            }
                            className="text-left text-base font-semibold text-[#22221F] hover:text-[#B86B49] transition-colors cursor-pointer"
                          >
                            {item.name}
                          </button>
                          <span className="font-mono text-sm font-semibold text-[#22221F] tabular-nums shrink-0">
                            {formatNairaFromKobo(item.priceKobo)}
                          </span>
                        </div>
                        <p className="text-xs text-[#45443F] leading-relaxed">{item.description}</p>
                        <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-[#45443F]">
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            {item.prepTimeMinutes}m prep
                          </span>
                          {item.dietaryNote && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{item.dietaryNote}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#22221F]/10 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-[#45443F]">
                        {item.isAvailable ? 'Available today' : 'Sold out'}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!item.isAvailable}
                          onClick={() =>
                            onOpenProductSheet
                              ? onOpenProductSheet({ kind: 'MENU_ITEM', item, business })
                              : handleAddMenuToCart(item)
                          }
                          className="min-h-[44px] bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-40 transition-colors cursor-pointer"
                        >
                          {item.isAvailable ? 'Buy / Order' : 'Unavailable'}
                        </button>
                        {item.isAvailable && (
                          <button
                            type="button"
                            onClick={() => handleAddMenuToCart(item)}
                            className="min-h-[44px] border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs font-medium text-[#22221F] hover:border-[#22221F] transition-colors cursor-pointer"
                          >
                            + Bag
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Operating Hours + Interactive Map */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 border-t border-[#22221F]/12 pt-10">
        <div className="lg:col-span-5 space-y-3">
          <h2 className="font-editorial text-2xl text-[#22221F]">
            Operating Hours {business.hoursVerified ? '(Verified)' : '(Unverified)'}
          </h2>
          <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA] text-xs">
            {business.hours.map((h) => (
              <div key={h.dayOfWeek} className="flex items-center justify-between px-4 py-2.5">
                <span className="font-medium text-[#22221F]">{getDayLabel(h.dayOfWeek)}</span>
                <span className="font-mono tabular-nums text-[#45443F]">
                  {h.isClosed ? 'Closed' : `${h.openTime} – ${h.closeTime}`}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7">
          <Suspense fallback={<div className="h-[280px] bg-[#E4DFD3]" />}>
            <MapView businesses={[business]} selectedId={business.id} heightClass="h-[280px]" />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
