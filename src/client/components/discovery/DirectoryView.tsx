import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Phone, MapPin, Clock, Store } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type { BusinessSummary, BusinessType, PaginatedBusinessesResponse } from '../../../shared/types';
import { useLocationStore } from '../../stores/locationStore';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { VerificationLabel } from '../ui/StatusLabel';
import { AppLink } from '../ui/AppLink';

const MapView = lazy(() => import('../ui/MapView').then((m) => ({ default: m.MapView })));

interface DirectoryViewProps {
  initialType?: BusinessType | 'ALL';
  onSelectBusiness: (slug: string) => void;
}

export function DirectoryView({ initialType = 'ALL', onSelectBusiness }: DirectoryViewProps) {
  const activeArea = useLocationStore((s) => s.activeArea);
  const setActiveArea = useLocationStore((s) => s.setActiveArea);
  const [category, setCategory] = useState<BusinessType | 'ALL'>(initialType);
  const [openNowOnly, setOpenNowOnly] = useState(false);
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null);

  useEffect(() => {
    setCategory(initialType);
  }, [initialType]);

  const {
    data,
    isLoading,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['businesses-discovery', 'directory', category, activeArea, openNowOnly],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const qs = new URLSearchParams({
        area: activeArea,
        openNowOnly: String(openNowOnly),
        limit: '5',
      });
      if (category !== 'ALL') {
        qs.set('type', category);
      }
      if (pageParam) {
        qs.set('cursor', pageParam);
      }
      return apiFetch<PaginatedBusinessesResponse>(`/api/businesses?${qs.toString()}`);
    },
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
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

  const headerEyebrow =
    category === 'PHARMACY'
      ? 'Nítòsí · Osogbo Pharmacy Network'
      : category === 'RESTAURANT'
        ? 'Nítòsí · Osogbo Dining'
        : category === 'LOCAL_BUSINESS'
          ? 'Nítòsí · Retail & Local Providers'
          : 'Nítòsí · Verified Osogbo Directory';

  const headerTitle =
    category === 'PHARMACY'
      ? 'Licensed Osogbo pharmacies, ready for pickup or delivery.'
      : category === 'RESTAURANT'
        ? 'Independent Osogbo kitchens & dining rooms.'
        : 'Verified pharmacies, kitchens & local businesses across Osogbo.';

  const headerCopy =
    category === 'PHARMACY'
      ? 'Verify provider credentials, order eligible healthcare essentials online, or send a live availability enquiry before travelling.'
      : category === 'RESTAURANT'
        ? 'Browse curated menus with server-verified pricing and partner-managed local delivery.'
        : 'Every listed provider has completed physical premises and identity verification before appearing in public discovery.';

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-10">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end border-b border-[#22221F]/12 pb-8">
        <div className="lg:col-span-7 space-y-3">
          <div className="text-xs font-medium text-[#B86B49]">{headerEyebrow}</div>
          <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">{headerTitle}</h1>
          <p className="text-sm text-[#45443F] max-w-[56ch]">{headerCopy}</p>
        </div>

        <div className="lg:col-span-5 flex flex-wrap items-center justify-start lg:justify-end gap-3">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as BusinessType | 'ALL')}
            aria-label="Filter by business category"
            className="border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-xs font-medium text-[#22221F]"
          >
            <option value="ALL">All Categories</option>
            <option value="PHARMACY">Pharmacies</option>
            <option value="RESTAURANT">Restaurants &amp; Kitchens</option>
            <option value="LOCAL_BUSINESS">Retail &amp; Local Businesses</option>
          </select>

          <select
            value={activeArea}
            onChange={(e) => setActiveArea(e.target.value)}
            aria-label="Filter by Osogbo area"
            className="border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-xs font-medium text-[#22221F]"
          >
            {OSOGBO_AREAS.map((area) => (
              <option key={area} value={area}>
                {area}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-2 border border-[#22221F]/20 bg-[#F5F2EA] px-3.5 py-2.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={openNowOnly}
              onChange={(e) => setOpenNowOnly(e.target.checked)}
              className="accent-[#22221F]"
            />
            <span>Open now</span>
          </label>
        </div>
      </div>

      {/* Interactive Osogbo Map (lazy chunked so initial paint stays lightweight) */}
      {businesses.length > 0 && (
        <Suspense fallback={<div className="h-[300px] bg-[#E4DFD3]" />}>
          <MapView
            businesses={businesses}
            selectedId={selectedMapId}
            onSelectBusiness={(biz) => setSelectedMapId(biz.id)}
            heightClass="h-[300px]"
          />
        </Suspense>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="h-72 bg-[#E4DFD3] animate-pulse" />
          <div className="h-72 bg-[#E4DFD3] animate-pulse" />
          <div className="h-72 bg-[#E4DFD3] animate-pulse" />
        </div>
      ) : isError ? (
        <div className="border border-[#7A2E2E]/30 bg-[#F5F2EA] p-8 text-center space-y-3">
          <p className="text-sm text-[#7A2E2E]">Unable to load verified businesses right now.</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="border border-[#22221F] px-4 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : businesses.length === 0 ? (
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-center space-y-3">
          <p className="text-sm text-[#45443F]">
            No verified businesses match your current filters in {activeArea}.
          </p>
          <button
            type="button"
            onClick={() => {
              setCategory('ALL');
              setActiveArea('All Osogbo');
              setOpenNowOnly(false);
            }}
            className="border border-[#22221F] px-4 py-2 text-xs font-medium cursor-pointer"
          >
            Show All Verified Osogbo Businesses
          </button>
        </div>
      ) : (
        <div className="space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {businesses.map((biz) => (
              <article
                key={biz.id}
                onMouseEnter={() => setSelectedMapId(biz.id)}
                className="flex flex-col border border-[#22221F]/15 bg-[#F5F2EA]"
              >
                <ProgressiveImage
                  src={biz.heroImageUrl}
                  alt={`${biz.name} — ${biz.categoryLabel} in ${biz.area}, Osogbo`}
                  aspectClass="aspect-[4/3]"
                />
                <div className="flex flex-1 flex-col justify-between p-5 space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <VerificationLabel
                        status={biz.verificationStatus}
                        hoursVerified={biz.hoursVerified}
                        isOpenNow={biz.isOpenNow}
                      />
                    </div>
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#45443F]">
                      <Store className="h-3 w-3 text-[#B86B49]" aria-hidden="true" />
                      <span>{biz.categoryLabel}</span>
                    </div>
                    <h2 className="font-editorial text-2xl text-[#22221F] leading-snug">
                      <AppLink
                        href={`/business/${encodeURIComponent(biz.slug)}`}
                        onNavigate={() => onSelectBusiness(biz.slug)}
                        className="hover:text-[#B86B49] transition-colors"
                      >
                        {biz.name}
                      </AppLink>
                    </h2>
                    <p className="text-xs text-[#45443F] leading-relaxed">{biz.tagline}</p>
                  </div>

                  <div className="space-y-2 border-t border-[#22221F]/10 pt-3 text-xs text-[#45443F]">
                    <div className="flex items-start gap-2">
                      <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B49]" aria-hidden="true" />
                      <span>
                        {biz.address} ({biz.area})
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Phone className="h-3.5 w-3.5 shrink-0 text-[#45443F]" aria-hidden="true" />
                      <span className="font-mono tabular-nums">{biz.phone}</span>
                    </div>
                    {biz.averageResponseMinutes && (
                      <div className="flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[#45443F]" aria-hidden="true" />
                        <span className="font-mono tabular-nums">
                          Typical reply ~{biz.averageResponseMinutes} mins
                        </span>
                      </div>
                    )}

                    <AppLink
                      href={`/business/${encodeURIComponent(biz.slug)}`}
                      onNavigate={() => onSelectBusiness(biz.slug)}
                      className="mt-2 min-h-[44px] w-full flex items-center justify-center bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
                    >
                      {biz.type === 'PHARMACY'
                        ? 'View Storefront & Enquire'
                        : biz.type === 'RESTAURANT'
                          ? 'View Menu & Order'
                          : 'View Business Details'}
                    </AppLink>
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="flex flex-col items-center justify-center gap-2.5 border-t border-[#22221F]/12 pt-6">
            <div className="text-xs font-mono text-[#45443F] tabular-nums">
              Showing {businesses.length} verified {businesses.length === 1 ? 'business' : 'businesses'}
            </div>
            {hasNextPage ? (
              <button
                type="button"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
                className="min-h-[44px] border border-[#22221F] bg-[#22221F] px-7 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] hover:border-[#B86B49] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {isFetchingNextPage ? 'Loading more businesses...' : 'Load more businesses'}
              </button>
            ) : (
              <div className="text-xs text-[#45443F]">All matching verified businesses loaded.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
