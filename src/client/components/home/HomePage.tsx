import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { ArrowRight, Search, MapPin, ShieldCheck, ShoppingBag, BookOpen } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatNairaFromKobo, describeRegulatoryClassification } from '../../lib/format';
import { OSOGBO_AREAS } from '../../../shared/validation';
import { OSOGBO_AREA_PAGES } from '../../../shared/seo';
import type {
  BusinessSummary,
  EditorialArticle,
  PaginatedBusinessesResponse,
  UniversalSearchResults,
} from '../../../shared/types';
import { useLocationStore } from '../../stores/locationStore';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { VerificationLabel } from '../ui/StatusLabel';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from '../layout/TopBar';
import type { ProductSheetTarget } from '../discovery/ProductDetailSheet';

interface HomePageProps {
  onSearchSubmit: (query: string) => void;
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
  onSelectBusiness: (slug: string, prefillProductId?: string, prefillQuery?: string) => void;
  onOpenAuth: (tab?: 'login' | 'register' | 'merchant') => void;
  onOpenProductSheet: (target: ProductSheetTarget) => void;
}

export function HomePage({
  onSearchSubmit,
  onNavigate,
  onSelectBusiness,
  onOpenAuth,
  onOpenProductSheet,
}: HomePageProps) {
  const [heroQuery, setHeroQuery] = useState('');
  const [spotTab, setSpotTab] = useState<'PHARMACY' | 'FOOD'>('PHARMACY');
  const activeArea = useLocationStore((s) => s.activeArea);
  const setActiveArea = useLocationStore((s) => s.setActiveArea);

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['businesses-discovery', 'home', activeArea],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams({
        area: activeArea,
        limit: '5',
      });
      if (pageParam) {
        qs.set('cursor', pageParam);
      }
      return apiFetch<PaginatedBusinessesResponse>(`/api/businesses?${qs.toString()}`);
    },
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
  });

  const { data: featuredSearch } = useQuery({
    queryKey: ['home-featured-items', activeArea],
    queryFn: () =>
      apiFetch<UniversalSearchResults>(
        `/api/search?q=&area=${encodeURIComponent(activeArea)}`,
      ),
  });

  const { data: guidesData } = useQuery({
    queryKey: ['home-editorial-guides'],
    queryFn: () => apiFetch<{ articles: EditorialArticle[] }>('/api/guides'),
  });

  const businesses = useMemo(() => {
    const seen = new Set<string>();
    const list: BusinessSummary[] = [];
    for (const page of data?.pages ?? []) {
      for (const b of page.businesses) {
        if (!seen.has(b.id)) {
          seen.add(b.id);
          list.push(b);
        }
      }
    }
    return list;
  }, [data?.pages]);

  const pharmacies = businesses.filter((b) => b.type === 'PHARMACY');
  const pharmacyCheckoutEnabled = featuredSearch?.pharmacyCheckoutEnabled ?? true;
  const orderablePharmacyItems = (featuredSearch?.pharmacyProducts ?? []).filter(
    (p) =>
      p.regulatoryClassification !== 'PROHIBITED_CONTROLLED' &&
      p.regulatoryClassification !== 'NOT_APPROVED' &&
      p.listingStatus === 'ACTIVE',
  );
  const featuredDishes = featuredSearch?.menuItems ?? [];
  const featuredGuides = (guidesData?.articles ?? []).slice(0, 3);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit(heroQuery.trim());
  };

  return (
    <div className="bg-[#EDE9DF] text-[#22221F]">
      {/* Section 1: Warm Osogbo Consumer Hero */}
      <section className="mx-auto max-w-[1280px] px-5 pt-8 pb-14 sm:px-8 lg:pt-12 lg:pb-20">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-between gap-7">
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#B86B49]">
                <span>Osogbo, Osun State</span>
                <span aria-hidden="true">·</span>
                <span>Right around your corner</span>
              </div>

              <h1 className="font-editorial text-[clamp(2.4rem,4.7vw,4.2rem)] leading-[1.03] tracking-tight text-[#22221F]">
                Everything you need in Osogbo, right nearby.
              </h1>

              <p className="max-w-[52ch] text-base leading-relaxed text-[#45443F]">
                Find verified pharmacies across Oke-Fia, Olaiya, and Dada Estate, order eligible wellness
                items online, check hard-to-find medicines with live pharmacists, and order fresh local
                plates delivered to your gate.
              </p>

              {/* Universal Search + Location Selector */}
              <form
                onSubmit={handleSubmit}
                className="border border-[#22221F]/25 bg-[#F5F2EA] p-2 sm:p-2.5"
              >
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex items-center gap-2 border-b sm:border-b-0 sm:border-r border-[#22221F]/15 px-3 py-2 sm:w-44 shrink-0">
                    <MapPin className="h-4 w-4 text-[#B86B49] shrink-0" aria-hidden="true" />
                    <label htmlFor="hero-area-select" className="sr-only">
                      Select Osogbo neighbourhood
                    </label>
                    <select
                      id="hero-area-select"
                      value={activeArea}
                      onChange={(e) => setActiveArea(e.target.value)}
                      className="w-full bg-transparent text-xs font-medium text-[#22221F] focus:outline-none cursor-pointer"
                    >
                      {OSOGBO_AREAS.map((area) => (
                        <option key={area} value={area}>
                          {area}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-1 items-center gap-2 px-3 py-2">
                    <Search className="h-4 w-4 text-[#45443F] shrink-0" aria-hidden="true" />
                    <label htmlFor="hero-universal-search" className="sr-only">
                      Search medicines, pharmacies, or Osogbo restaurants
                    </label>
                    <input
                      id="hero-universal-search"
                      type="text"
                      value={heroQuery}
                      onChange={(e) => setHeroQuery(e.target.value)}
                      placeholder="Try Paracetamol, Coartem, Insulin, Jollof..."
                      className="w-full bg-transparent text-sm text-[#22221F] placeholder:text-[#45443F]/65 focus:outline-none"
                    />
                  </div>

                  <button
                    type="submit"
                    className="bg-[#22221F] px-5 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Search Nearby
                  </button>
                </div>
              </form>

              {/* Quick consumer searches */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#45443F]">
                <span className="font-medium text-[#22221F]">Popular right now:</span>
                {['Coartem', 'Paracetamol', 'Glucometer', 'Ofada Rice'].map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => onSearchSubmit(term)}
                    className="underline decoration-[#22221F]/25 underline-offset-4 hover:text-[#B86B49] hover:decoration-[#B86B49] cursor-pointer"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-3 border-t border-[#22221F]/12">
              <AppLink
                href="/pharmacies"
                onNavigate={() => onNavigate('pharmacies')}
                className="inline-flex items-center gap-2 text-sm font-semibold text-[#22221F] hover:text-[#B86B49] transition-colors cursor-pointer"
              >
                <span>Browse Verified Pharmacies</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </AppLink>
              <AppLink
                href="/restaurants"
                onNavigate={() => onNavigate('restaurants')}
                className="inline-flex items-center gap-2 text-sm font-medium text-[#45443F] hover:text-[#22221F] transition-colors cursor-pointer"
              >
                <span>Explore Local Kitchens</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </AppLink>
            </div>
          </div>

          {/* Right column: Full Osogbo market photography + crisp caption strip */}
          <div className="lg:col-span-6 flex flex-col border border-[#22221F]/15 bg-[#F5F2EA]">
            <ProgressiveImage
              src="/images/hero_osogbo_market.jpg"
              alt="Local storefronts and bustling market life in Osogbo, Osun State"
              aspectClass="aspect-[4/3] lg:flex-1 lg:min-h-[300px]"
              priority
            />
            <div className="bg-[#22221F] text-[#EDE9DF] px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#B7C5A5]">
                <span>Oke-Fia · Olaiya · Dada Estate · Lameco</span>
                <span className="font-mono tabular-nums">Osogbo Live</span>
              </div>
              <p className="mt-1 text-xs sm:text-sm leading-snug text-[#EDE9DF]/90">
                Order eligible OTC essentials from verified PCN-licensed pharmacies or confirm shelf stock directly with a pharmacist.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Quick Order Spotlight (Switchable Pharmacies / Local Meals) */}
      <section className="border-t border-[#22221F]/12 bg-[#F5F2EA]">
        <div className="mx-auto max-w-[1280px] px-5 py-14 sm:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#22221F]/12 pb-5">
            <div>
              <div className="text-xs font-medium text-[#B86B49]">Ready Around Town</div>
              <h2 className="mt-1 font-editorial text-3xl sm:text-4xl text-[#22221F]">
                Pick up or get it delivered across Osogbo
              </h2>
            </div>

            <div className="inline-grid grid-cols-2 border border-[#22221F]/20 bg-[#EDE9DF] p-1 text-xs font-medium shrink-0">
              <button
                type="button"
                onClick={() => setSpotTab('PHARMACY')}
                className={`px-4 py-2 transition-colors cursor-pointer ${
                  spotTab === 'PHARMACY' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                }`}
              >
                Pharmacy Essentials
              </button>
              <button
                type="button"
                onClick={() => setSpotTab('FOOD')}
                className={`px-4 py-2 transition-colors cursor-pointer ${
                  spotTab === 'FOOD' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F]'
                }`}
              >
                Hot Kitchen Plates
              </button>
            </div>
          </div>

          {spotTab === 'PHARMACY' ? (
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {orderablePharmacyItems.slice(0, 4).map((prod) => {
                const reg = describeRegulatoryClassification(
                  prod.regulatoryClassification,
                  prod.listingStatus,
                );
                const openSheet = () =>
                  onOpenProductSheet({
                    kind: 'PHARMACY_PRODUCT',
                    product: prod,
                    business: {
                      id: prod.businessId,
                      name: prod.businessName,
                      slug: prod.businessSlug,
                      type: 'PHARMACY',
                      area: prod.businessArea,
                      verificationStatus: prod.businessVerificationStatus,
                    },
                    pharmacyCheckoutEnabled,
                  });

                return (
                  <article
                    key={prod.id}
                    className="border border-[#22221F]/15 bg-[#EDE9DF] p-4 flex flex-col justify-between gap-4 hover:border-[#B86B49] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={openSheet}
                      className="text-left space-y-2 cursor-pointer"
                    >
                      {prod.imageUrl && (
                        <ProgressiveImage
                          src={prod.imageUrl}
                          alt={`${prod.name} (${prod.strengthOrPack}) at ${prod.businessName}, ${prod.businessArea}`}
                          aspectClass="aspect-[4/3]"
                        />
                      )}
                      <div className="text-[11px] font-medium text-[#B86B49]">{prod.category}</div>
                      <h3 className="text-base font-semibold text-[#22221F] leading-snug hover:text-[#B86B49] transition-colors">
                        {prod.name}
                      </h3>
                      <p className="text-xs text-[#45443F]">
                        {prod.strengthOrPack} · {prod.businessName}
                      </p>
                      <div className={`text-[11px] font-medium ${reg.toneClass}`}>{reg.label}</div>
                    </button>

                    <div className="pt-3 border-t border-[#22221F]/10 flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold tabular-nums">
                        {formatNairaFromKobo(prod.indicativePriceKobo)}
                      </span>
                      <button
                        type="button"
                        onClick={openSheet}
                        className="min-h-[44px] inline-flex items-center gap-1.5 bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
                      >
                        <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Buy Now</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {featuredDishes.slice(0, 4).map((dish) => {
                const openDishSheet = () =>
                  onOpenProductSheet({
                    kind: 'MENU_ITEM',
                    item: dish,
                    business: {
                      id: dish.businessId,
                      name: dish.businessName,
                      slug: dish.businessSlug,
                      type: 'RESTAURANT',
                      area: dish.businessArea,
                      verificationStatus: dish.businessVerificationStatus || 'VERIFIED',
                    },
                  });

                return (
                  <article
                    key={dish.id}
                    className="border border-[#22221F]/15 bg-[#EDE9DF] p-4 flex flex-col justify-between gap-4 hover:border-[#B86B49] transition-colors"
                  >
                    <button
                      type="button"
                      onClick={openDishSheet}
                      className="text-left space-y-2 cursor-pointer"
                    >
                      {dish.imageUrl && (
                        <ProgressiveImage
                          src={dish.imageUrl}
                          alt={`${dish.name} from ${dish.businessName} in ${dish.businessArea}, Osogbo`}
                          aspectClass="aspect-[4/3]"
                        />
                      )}
                      <div className="text-[11px] font-medium text-[#B86B49]">
                        {dish.businessName} · {dish.businessArea}
                      </div>
                      <h3 className="text-base font-semibold text-[#22221F] leading-snug hover:text-[#B86B49] transition-colors">
                        {dish.name}
                      </h3>
                      <p className="text-xs text-[#45443F] leading-relaxed line-clamp-2">{dish.description}</p>
                    </button>
                    <div className="pt-3 border-t border-[#22221F]/10 flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold tabular-nums">
                        {formatNairaFromKobo(dish.priceKobo)}
                      </span>
                      <button
                        type="button"
                        onClick={openDishSheet}
                        className="min-h-[44px] inline-flex items-center gap-1.5 bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
                      >
                        <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Order Now</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Pharmacy Discovery & Safety Confidence */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4 }}
        className="border-t border-[#22221F]/12 bg-[#E5E0D4]"
      >
        <div className="mx-auto max-w-[1280px] px-5 py-16 sm:px-8 lg:py-20">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5 space-y-5">
              <div className="text-xs font-medium text-[#B86B49]">Verified Healthcare Nearby</div>
              <h2 className="font-editorial text-4xl leading-tight text-[#22221F]">
                Real shelf clarity, plus direct pharmacist confirmation.
              </h2>
              <p className="text-sm leading-relaxed text-[#45443F]">
                Nítòsí never guesses what is on the shelf. Order approved wellness essentials online or
                send a live availability enquiry straight to the superintendent pharmacist before heading out.
              </p>

              <dl className="grid grid-cols-1 gap-3 border-t border-[#22221F]/12 pt-5 text-xs">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="font-semibold text-[#2C4A2B]">Provider-confirmed</dt>
                  <dd className="text-[#45443F] text-right">Checked on shelf by pharmacy staff</dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="font-semibold text-[#8C4D30]">Pharmacist / Rx review</dt>
                  <dd className="text-[#45443F] text-right">Verified by licensed staff before dispatch</dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="font-semibold text-[#7A2E2E]">Controlled substances</dt>
                  <dd className="text-[#45443F] text-right">Strictly blocked from online checkout</dd>
                </div>
              </dl>

              <div className="pt-2">
                <AppLink
                  href="/osogbo/pharmacy-delivery"
                  onNavigate={() => onNavigate('osogbo-pharmacy')}
                  className="inline-flex items-center gap-2 text-xs font-semibold text-[#22221F] hover:text-[#B86B49]"
                >
                  <span>Explore Osogbo Pharmacy Delivery Guide</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </AppLink>
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6">
              {pharmacies.slice(0, 2).map((pharm) => (
                <article
                  key={pharm.id}
                  className="flex flex-col border border-[#22221F]/15 bg-[#EDE9DF] group"
                >
                  <ProgressiveImage
                    src={pharm.heroImageUrl}
                    alt={`${pharm.name} — verified pharmacy in ${pharm.area}, Osogbo`}
                    aspectClass="aspect-[4/3]"
                  />
                  <div className="flex flex-1 flex-col justify-between p-5 space-y-4">
                    <div className="space-y-2">
                      <VerificationLabel
                        status={pharm.verificationStatus}
                        hoursVerified={pharm.hoursVerified}
                        isOpenNow={pharm.isOpenNow}
                      />
                      <h3 className="font-editorial text-2xl text-[#22221F] leading-snug">
                        <AppLink
                          href={`/business/${encodeURIComponent(pharm.slug)}`}
                          onNavigate={() => onSelectBusiness(pharm.slug)}
                          className="hover:text-[#B86B49] transition-colors"
                        >
                          {pharm.name}
                        </AppLink>
                      </h3>
                      <p className="text-xs text-[#45443F] leading-relaxed">{pharm.tagline}</p>
                    </div>

                    <div className="space-y-3 border-t border-[#22221F]/10 pt-3">
                      <div className="flex items-center justify-between text-xs text-[#45443F]">
                        <span>{pharm.area}</span>
                        <span className="font-mono tabular-nums">
                          {pharm.averageResponseMinutes ? `~${pharm.averageResponseMinutes}m reply` : 'Direct desk'}
                        </span>
                      </div>
                      <AppLink
                        href={`/business/${encodeURIComponent(pharm.slug)}`}
                        onNavigate={() => onSelectBusiness(pharm.slug)}
                        className="block w-full text-center border border-[#22221F] py-2.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] transition-colors cursor-pointer"
                      >
                        Open Pharmacy Storefront
                      </AppLink>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      </motion.section>

      {/* Section 4: Curated Local Restaurants, Shops & Verified Directory */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4 }}
        className="mx-auto max-w-[1280px] px-5 py-16 sm:px-8 lg:py-20"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#22221F]/12 pb-6">
          <div>
            <div className="text-xs font-medium text-[#B86B49]">Verified Around Osogbo</div>
            <h2 className="mt-2 font-editorial text-4xl text-[#22221F]">
              Kitchens, pharmacies &amp; local businesses.
            </h2>
          </div>
          <AppLink
            href="/businesses"
            onNavigate={() => onNavigate('businesses')}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[#22221F] hover:text-[#B86B49] whitespace-nowrap cursor-pointer"
          >
            <span>Browse full directory</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </AppLink>
        </div>

        {businesses.length === 0 ? (
          <div className="mt-8 border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-center text-sm text-[#45443F]">
            No verified businesses found in {activeArea} yet.
          </div>
        ) : (
          <div className="mt-8 space-y-8">
            <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
              {businesses.map((biz) => (
                <article key={biz.id} className="flex flex-col border border-[#22221F]/12 bg-[#F5F2EA]">
                  <ProgressiveImage
                    src={biz.heroImageUrl}
                    alt={`${biz.name} — ${biz.categoryLabel} in ${biz.area}, Osogbo`}
                    aspectClass="aspect-[4/3]"
                  />
                  <div className="flex flex-1 flex-col justify-between p-5 space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 text-xs text-[#45443F]">
                        <span>{biz.categoryLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span>{biz.area}</span>
                      </div>
                      <h3 className="font-editorial text-2xl text-[#22221F]">
                        <AppLink
                          href={`/business/${encodeURIComponent(biz.slug)}`}
                          onNavigate={() => onSelectBusiness(biz.slug)}
                          className="hover:text-[#B86B49] transition-colors"
                        >
                          {biz.name}
                        </AppLink>
                      </h3>
                      <p className="text-xs leading-relaxed text-[#45443F]">{biz.tagline}</p>
                    </div>

                    <div className="pt-3 border-t border-[#22221F]/10 flex items-center justify-between">
                      <span className="text-xs font-medium text-[#2C4A2B]">
                        {biz.verificationStatus === 'VERIFIED' ? 'Verified merchant' : 'In review'}
                      </span>
                      <AppLink
                        href={`/business/${encodeURIComponent(biz.slug)}`}
                        onNavigate={() => onSelectBusiness(biz.slug)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22221F] hover:text-[#B86B49] cursor-pointer"
                      >
                        <span>
                          {biz.type === 'RESTAURANT'
                            ? 'Open Menu'
                            : biz.type === 'PHARMACY'
                              ? 'Open Pharmacy'
                              : 'View Profile'}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </AppLink>
                    </div>
                  </div>
                </article>
              ))}
            </div>

            {hasNextPage && (
              <div className="flex justify-center">
                <button
                  type="button"
                  disabled={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                  className="min-h-[44px] border border-[#22221F] px-6 py-2.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {isFetchingNextPage ? 'Loading more...' : 'Load more verified businesses'}
                </button>
              </div>
            )}
          </div>
        )}
      </motion.section>

      {/* Section 4b: Osogbo Delivery Corridors & Editorial Guides */}
      <section className="border-t border-[#22221F]/12 bg-[#F5F2EA]">
        <div className="mx-auto max-w-[1280px] px-5 py-16 sm:px-8 space-y-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5 space-y-3">
              <div className="text-xs font-medium text-[#B86B49]">Osogbo Neighbourhood Network</div>
              <h2 className="font-editorial text-3xl sm:text-4xl text-[#22221F]">
                Local coverage built corridor by corridor.
              </h2>
              <p className="text-sm text-[#45443F] leading-relaxed">
                Explore dedicated Osogbo delivery guides and live verified storefronts tailored to your
                neighbourhood.
              </p>
              <div className="flex flex-wrap gap-5 pt-2 text-xs font-semibold">
                <AppLink
                  href="/osogbo/food-delivery"
                  onNavigate={() => onNavigate('osogbo-food')}
                  className="inline-flex items-center gap-1.5 text-[#22221F] hover:text-[#B86B49]"
                >
                  <span>Osogbo Food Delivery</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </AppLink>
                <AppLink
                  href="/osogbo/pharmacy-delivery"
                  onNavigate={() => onNavigate('osogbo-pharmacy')}
                  className="inline-flex items-center gap-1.5 text-[#22221F] hover:text-[#B86B49]"
                >
                  <span>Osogbo Pharmacy Care</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </AppLink>
              </div>
            </div>

            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {OSOGBO_AREA_PAGES.map((area) => (
                <AppLink
                  key={area.slug}
                  href={`/osogbo/area/${area.slug}`}
                  onNavigate={() => onNavigate('osogbo-area', { slug: area.slug })}
                  className="border border-[#22221F]/15 bg-[#EDE9DF] p-4 hover:border-[#B86B49] transition-colors flex flex-col justify-between gap-2"
                >
                  <div className="text-sm font-semibold text-[#22221F]">{area.areaName}</div>
                  <div className="text-xs text-[#45443F] leading-snug">{area.landmarks[0]}</div>
                </AppLink>
              ))}
            </div>
          </div>

          {featuredGuides.length > 0 && (
            <div className="border-t border-[#22221F]/12 pt-10 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B86B49]">
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Osogbo Customer &amp; Local Guides</span>
                  </div>
                  <h2 className="mt-1 font-editorial text-3xl text-[#22221F]">
                    Practical guides for ordering in Osogbo
                  </h2>
                </div>
                <AppLink
                  href="/guides"
                  onNavigate={() => onNavigate('guides')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22221F] hover:text-[#B86B49]"
                >
                  <span>Read all guides</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </AppLink>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {featuredGuides.map((guide) => (
                  <article key={guide.id} className="border border-[#22221F]/15 bg-[#EDE9DF] flex flex-col">
                    <ProgressiveImage
                      src={guide.featuredImageUrl}
                      alt={guide.featuredImageAlt}
                      aspectClass="aspect-[4/3]"
                    />
                    <div className="p-5 flex-1 flex flex-col justify-between space-y-3">
                      <div className="space-y-2">
                        <div className="text-[11px] font-medium text-[#B86B49]">
                          {guide.category} · {guide.readingTimeMinutes} min read
                        </div>
                        <h3 className="font-editorial text-2xl text-[#22221F] leading-snug">
                          <AppLink
                            href={`/guides/${encodeURIComponent(guide.slug)}`}
                            onNavigate={() => onNavigate('guide-detail', { slug: guide.slug })}
                            className="hover:text-[#B86B49] transition-colors"
                          >
                            {guide.title}
                          </AppLink>
                        </h3>
                        <p className="text-xs text-[#45443F] leading-relaxed line-clamp-3">{guide.excerpt}</p>
                      </div>
                      <AppLink
                        href={`/guides/${encodeURIComponent(guide.slug)}`}
                        onNavigate={() => onNavigate('guide-detail', { slug: guide.slug })}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22221F] hover:text-[#B86B49] pt-2 border-t border-[#22221F]/10"
                      >
                        <span>Read guide</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </AppLink>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Section 5: Obsidian Contrast Band — Partner Onboarding */}
      <section className="bg-[#22221F] text-[#EDE9DF]">
        <div className="mx-auto max-w-[1280px] px-5 py-16 sm:px-8 lg:py-20">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center">
            <div className="lg:col-span-7 space-y-4">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-[#B7C5A5]">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>Nítòsí Business · Osogbo Partner Network</span>
              </div>
              <h2 className="font-editorial text-4xl sm:text-5xl leading-tight text-[#EDE9DF]">
                Built for licensed pharmacies and neighbourhood kitchens.
              </h2>
              <p className="text-sm leading-relaxed text-[#EDE9DF]/75 max-w-[56ch]">
                Respond to customer availability enquiries, fulfil approved pharmaceutical and meal
                orders, and keep your Osogbo customers updated in real time.
              </p>
            </div>

            <div className="lg:col-span-5 flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end justify-end gap-3">
              <button
                type="button"
                onClick={() => onOpenAuth('merchant')}
                className="bg-[#B86B49] px-6 py-3.5 text-sm font-medium text-[#EDE9DF] hover:bg-[#9E5739] transition-colors cursor-pointer"
              >
                Join as a Partner Business
              </button>
              <AppLink
                href="/merchant"
                onNavigate={() => onNavigate('merchant')}
                className="border border-[#EDE9DF]/30 px-6 py-3.5 text-sm font-medium text-[#EDE9DF] hover:border-[#EDE9DF] transition-colors text-center cursor-pointer"
              >
                Open Merchant Workspace
              </AppLink>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
