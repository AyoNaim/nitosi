import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, ArrowRight, Filter } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  describeRegulatoryClassification,
  formatNairaFromKobo,
  formatWatTime,
} from '../../lib/format';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type { BusinessType, UniversalSearchResults } from '../../../shared/types';
import { useLocationStore } from '../../stores/locationStore';
import { ConfidenceLabel, VerificationLabel } from '../ui/StatusLabel';
import type { ProductSheetTarget } from './ProductDetailSheet';

interface UniversalSearchViewProps {
  initialQuery: string;
  onSelectBusiness: (slug: string, prefillProductId?: string, prefillQuery?: string) => void;
  onOpenProductSheet: (target: ProductSheetTarget) => void;
}

export function UniversalSearchView({
  initialQuery,
  onSelectBusiness,
  onOpenProductSheet,
}: UniversalSearchViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [submittedQuery, setSubmittedQuery] = useState(initialQuery);
  const [category, setCategory] = useState<BusinessType | 'ALL'>('ALL');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [openNowOnly, setOpenNowOnly] = useState(false);

  const activeArea = useLocationStore((s) => s.activeArea);
  const setActiveArea = useLocationStore((s) => s.setActiveArea);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['businesses-discovery', 'search', submittedQuery, activeArea, category, verifiedOnly, openNowOnly],
    queryFn: () => {
      const qs = new URLSearchParams({
        q: submittedQuery,
        area: activeArea,
        category,
        verifiedOnly: String(verifiedOnly),
        openNowOnly: String(openNowOnly),
      });
      return apiFetch<UniversalSearchResults>(`/api/search?${qs.toString()}`);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedQuery(query.trim());
  };

  const totalHits = data
    ? data.pharmacyProducts.length +
      data.pharmacies.length +
      data.restaurants.length +
      data.menuItems.length +
      data.localBusinesses.length
    : 0;

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-10">
      <div className="space-y-4 border-b border-[#22221F]/12 pb-8">
        <div className="text-xs font-medium text-[#B86B49]">Nítòsí Discovery · Osogbo</div>
        <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">
          Find medicines, pharmacies &amp; local kitchens nearby
        </h1>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-2">
          <div className="lg:col-span-6 flex items-center gap-2 border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5">
            <Search className="h-4 w-4 text-[#45443F] shrink-0" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. Artemether, Paracetamol, Insulin, Jollof, Oluyole..."
              aria-label="Universal search query"
              className="w-full bg-transparent text-sm text-[#22221F] focus:outline-none"
            />
          </div>

          <div className="lg:col-span-2">
            <select
              value={activeArea}
              onChange={(e) => setActiveArea(e.target.value)}
              aria-label="Filter by Osogbo area"
              className="w-full h-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5 text-xs font-medium text-[#22221F]"
            >
              {OSOGBO_AREAS.map((area) => (
                <option key={area} value={area}>
                  {area}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as BusinessType | 'ALL')}
              aria-label="Filter by category"
              className="w-full h-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2.5 text-xs font-medium text-[#22221F]"
            >
              <option value="ALL">All Categories</option>
              <option value="PHARMACY">Pharmacies &amp; Medicines</option>
              <option value="RESTAURANT">Restaurants &amp; Dishes</option>
              <option value="LOCAL_BUSINESS">Local Businesses</option>
            </select>
          </div>

          <button
            type="submit"
            className="lg:col-span-2 bg-[#22221F] py-2.5 px-5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-[#45443F]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#22221F]">
            <Filter className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Filters:</span>
          </span>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={verifiedOnly}
              onChange={(e) => setVerifiedOnly(e.target.checked)}
              className="accent-[#22221F]"
            />
            <span>Verified providers only</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={openNowOnly}
              onChange={(e) => setOpenNowOnly(e.target.checked)}
              className="accent-[#22221F]"
            />
            <span>Open now (verified hours only)</span>
          </label>
        </div>
      </div>

      {isLoading && (
        <div className="space-y-4">
          <div className="h-24 bg-[#E4DFD3] animate-pulse" />
          <div className="h-24 bg-[#E4DFD3] animate-pulse" />
        </div>
      )}

      {isError && (
        <div className="border border-[#7A2E2E]/30 bg-[#F5F2EA] p-6 text-sm text-[#7A2E2E] space-y-3">
          <p>Unable to complete search right now.</p>
          <button
            type="button"
            onClick={() => refetch()}
            className="border border-[#22221F] px-4 py-2 text-xs font-medium text-[#22221F]"
          >
            Retry Search
          </button>
        </div>
      )}

      {!isLoading && !isError && data && totalHits === 0 && (
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-center space-y-3">
          <h2 className="font-editorial text-2xl text-[#22221F]">No matching listings in {activeArea}</h2>
          <p className="text-xs text-[#45443F] max-w-[46ch] mx-auto">
            Try expanding your search to All Osogbo, or select a participating pharmacy directly to submit a custom availability enquiry.
          </p>
          <button
            type="button"
            onClick={() => {
              setActiveArea('All Osogbo');
              setVerifiedOnly(false);
              setOpenNowOnly(false);
              setSubmittedQuery('');
              setQuery('');
            }}
            className="border border-[#22221F] px-4 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      )}

      {data && (
        <div className="space-y-12">
          {/* Group 1: Pharmacy Products */}
          {data.pharmacyProducts.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-baseline justify-between border-b border-[#22221F]/12 pb-2">
                <h2 className="font-editorial text-3xl text-[#22221F]">
                  Medicines &amp; Healthcare Listings
                </h2>
                <span className="font-mono text-xs text-[#45443F] tabular-nums">
                  {data.pharmacyProducts.length} matches
                </span>
              </div>
              <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
                {data.pharmacyProducts.map((prod) => {
                  const reg = describeRegulatoryClassification(
                    prod.regulatoryClassification,
                    prod.listingStatus,
                  );
                  const pharmacyCheckoutEnabled = data.pharmacyCheckoutEnabled ?? true;
                  const openProduct = () =>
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
                    <div
                      key={prod.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        {prod.imageUrl && (
                          <button type="button" onClick={openProduct} className="shrink-0 cursor-pointer">
                            <img
                              src={prod.imageUrl}
                              alt={prod.name}
                              className="h-14 w-14 object-cover border border-[#22221F]/12"
                            />
                          </button>
                        )}
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
                            <button
                              type="button"
                              onClick={() => onSelectBusiness(prod.businessSlug)}
                              className="font-medium text-[#22221F] hover:text-[#B86B49] cursor-pointer"
                            >
                              {prod.businessName}
                            </button>
                            <span aria-hidden="true">·</span>
                            <span>{prod.businessArea}</span>
                            <span aria-hidden="true">·</span>
                            <span className={`font-semibold ${reg.toneClass}`}>{reg.label}</span>
                          </div>
                          <button
                            type="button"
                            onClick={openProduct}
                            className="text-left text-base font-semibold text-[#22221F] hover:text-[#B86B49] transition-colors cursor-pointer"
                          >
                            {prod.name}{' '}
                            <span className="text-xs font-normal text-[#45443F]">({prod.strengthOrPack})</span>
                          </button>
                          <div className="flex flex-wrap items-center gap-3">
                            <ConfidenceLabel confidence={prod.availabilityConfidence} />
                            {prod.lastConfirmedAt && (
                              <span className="text-[11px] font-mono text-[#45443F] tabular-nums">
                                Checked {formatWatTime(prod.lastConfirmedAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                        <div className="font-mono text-sm font-semibold text-[#22221F] tabular-nums">
                          {formatNairaFromKobo(prod.indicativePriceKobo)}
                        </div>
                        <button
                          type="button"
                          onClick={openProduct}
                          className="min-h-[44px] bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {pharmacyCheckoutEnabled &&
                          reg.orderable &&
                          prod.stockQuantity > 0 &&
                          prod.businessVerificationStatus === 'VERIFIED'
                            ? 'View & Buy'
                            : 'Enquire Availability'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Group 2: Pharmacies */}
          {data.pharmacies.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-baseline justify-between border-b border-[#22221F]/12 pb-2">
                <h2 className="font-editorial text-3xl text-[#22221F]">Participating Pharmacies</h2>
                <span className="font-mono text-xs text-[#45443F] tabular-nums">
                  {data.pharmacies.length} pharmacies
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {data.pharmacies.map((biz) => (
                  <div
                    key={biz.id}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <VerificationLabel
                        status={biz.verificationStatus}
                        hoursVerified={biz.hoursVerified}
                        isOpenNow={biz.isOpenNow}
                      />
                      <h3 className="font-editorial text-2xl text-[#22221F]">{biz.name}</h3>
                      <p className="text-xs text-[#45443F]">{biz.address} · {biz.area}</p>
                      <p className="text-xs text-[#45443F] leading-relaxed">{biz.tagline}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectBusiness(biz.slug)}
                      className="inline-flex items-center justify-between border border-[#22221F] px-4 py-2.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] transition-colors cursor-pointer"
                    >
                      <span>Open Pharmacy &amp; Catalogue</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Group 3: Restaurants & Menu Dishes */}
          {(data.restaurants.length > 0 || data.menuItems.length > 0) && (
            <section className="space-y-4">
              <div className="flex items-baseline justify-between border-b border-[#22221F]/12 pb-2">
                <h2 className="font-editorial text-3xl text-[#22221F]">Restaurants &amp; Dishes</h2>
                <span className="font-mono text-xs text-[#45443F] tabular-nums">
                  {data.restaurants.length} kitchens · {data.menuItems.length} dishes
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {data.restaurants.map((rest) => (
                  <div
                    key={rest.id}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="text-xs text-[#45443F]">{rest.categoryLabel} · {rest.area}</div>
                      <h3 className="font-editorial text-2xl text-[#22221F]">{rest.name}</h3>
                      <p className="text-xs text-[#45443F]">{rest.tagline}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectBusiness(rest.slug)}
                      className="inline-flex items-center justify-between border border-[#22221F] px-4 py-2.5 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] transition-colors cursor-pointer"
                    >
                      <span>View Menu &amp; Order</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
                {data.menuItems.map((dish) => {
                  const openDish = () =>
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
                    <div
                      key={dish.id}
                      className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 sm:p-5 flex items-center justify-between gap-4"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        {dish.imageUrl && (
                          <button type="button" onClick={openDish} className="shrink-0 cursor-pointer">
                            <img
                              src={dish.imageUrl}
                              alt={dish.name}
                              className="h-16 w-16 object-cover border border-[#22221F]/12"
                            />
                          </button>
                        )}
                        <div className="space-y-1 min-w-0">
                          <div className="text-xs text-[#45443F] truncate">
                            {dish.businessName} · {dish.businessArea}
                          </div>
                          <button
                            type="button"
                            onClick={openDish}
                            className="text-left text-base font-semibold text-[#22221F] hover:text-[#B86B49] transition-colors cursor-pointer"
                          >
                            {dish.name}
                          </button>
                          <div className="text-xs text-[#45443F] line-clamp-2">{dish.description}</div>
                        </div>
                      </div>
                      <div className="text-right shrink-0 space-y-2">
                        <div className="font-mono text-sm font-semibold tabular-nums">
                          {formatNairaFromKobo(dish.priceKobo)}
                        </div>
                        <button
                          type="button"
                          onClick={openDish}
                          className="min-h-[44px] bg-[#22221F] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                        >
                          Buy / Order
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Group 4: Local Businesses */}
          {data.localBusinesses.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-baseline justify-between border-b border-[#22221F]/12 pb-2">
                <h2 className="font-editorial text-3xl text-[#22221F]">Local Osogbo Businesses</h2>
                <span className="font-mono text-xs text-[#45443F] tabular-nums">
                  {data.localBusinesses.length} listings
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {data.localBusinesses.map((biz) => (
                  <div key={biz.id} className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3">
                    <div className="text-xs text-[#45443F]">{biz.categoryLabel} · {biz.area}</div>
                    <h3 className="font-editorial text-2xl text-[#22221F]">{biz.name}</h3>
                    <p className="text-xs text-[#45443F]">{biz.tagline}</p>
                    <button
                      type="button"
                      onClick={() => onSelectBusiness(biz.slug)}
                      className="inline-flex items-center gap-2 text-xs font-semibold text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] cursor-pointer"
                    >
                      <span>View Business Details</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
