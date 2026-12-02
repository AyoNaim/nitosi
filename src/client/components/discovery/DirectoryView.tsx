import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Phone, MapPin, Clock } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type { BusinessSummary, BusinessType } from '../../../shared/types';
import { useLocationStore } from '../../stores/locationStore';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { VerificationLabel } from '../ui/StatusLabel';
import { MapView } from '../ui/MapView';

interface DirectoryViewProps {
  type: Extract<BusinessType, 'PHARMACY' | 'RESTAURANT'>;
  onSelectBusiness: (slug: string) => void;
}

export function DirectoryView({ type, onSelectBusiness }: DirectoryViewProps) {
  const activeArea = useLocationStore((s) => s.activeArea);
  const setActiveArea = useLocationStore((s) => s.setActiveArea);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['directory', type, activeArea, verifiedOnly],
    queryFn: () => {
      const qs = new URLSearchParams({
        type,
        area: activeArea,
        verifiedOnly: String(verifiedOnly),
      });
      return apiFetch<{ businesses: BusinessSummary[] }>(`/api/businesses?${qs.toString()}`);
    },
  });

  const businesses = data?.businesses ?? [];

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-10">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end border-b border-[#22221F]/12 pb-8">
        <div className="lg:col-span-7 space-y-3">
          <div className="text-xs font-medium text-[#B86B49]">
            {type === 'PHARMACY' ? 'Nítòsí · Osogbo Pharmacy Network' : 'Nítòsí · Osogbo Dining'}
          </div>
          <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">
            {type === 'PHARMACY'
              ? 'Licensed Osogbo pharmacies, ready for pickup or delivery.'
              : 'Independent Osogbo kitchens & dining rooms.'}
          </h1>
          <p className="text-sm text-[#45443F] max-w-[56ch]">
            {type === 'PHARMACY'
              ? 'Verify provider credentials, order eligible healthcare essentials online, or send a live availability enquiry before travelling.'
              : 'Browse curated menus with server-verified pricing and partner-managed local delivery.'}
          </p>
        </div>

        <div className="lg:col-span-5 flex flex-wrap items-center justify-start lg:justify-end gap-3">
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
              checked={verifiedOnly}
              onChange={(e) => setVerifiedOnly(e.target.checked)}
              className="accent-[#22221F]"
            />
            <span>Verified only</span>
          </label>
        </div>
      </div>

      {/* Interactive Osogbo Map */}
      {businesses.length > 0 && (
        <MapView
          businesses={businesses}
          selectedId={selectedMapId}
          onSelectBusiness={(biz) => setSelectedMapId(biz.id)}
          heightClass="h-[300px]"
        />
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-72 bg-[#E4DFD3] animate-pulse" />
          <div className="h-72 bg-[#E4DFD3] animate-pulse" />
        </div>
      ) : businesses.length === 0 ? (
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-8 text-center space-y-3">
          <p className="text-sm text-[#45443F]">No listings match your current filters in {activeArea}.</p>
          <button
            type="button"
            onClick={() => {
              setActiveArea('All Osogbo');
              setVerifiedOnly(false);
            }}
            className="border border-[#22221F] px-4 py-2 text-xs font-medium cursor-pointer"
          >
            Show All Osogbo
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
          {businesses.map((biz) => (
            <article
              key={biz.id}
              onMouseEnter={() => setSelectedMapId(biz.id)}
              className="flex flex-col border border-[#22221F]/15 bg-[#F5F2EA]"
            >
              <ProgressiveImage src={biz.heroImageUrl} alt={biz.name} aspectClass="aspect-[4/3]" />
              <div className="flex flex-1 flex-col justify-between p-5 space-y-4">
                <div className="space-y-2">
                  <VerificationLabel
                    status={biz.verificationStatus}
                    hoursVerified={biz.hoursVerified}
                    isOpenNow={biz.isOpenNow}
                  />
                  <h2 className="font-editorial text-2xl text-[#22221F] leading-snug">{biz.name}</h2>
                  <p className="text-xs text-[#45443F] leading-relaxed">{biz.tagline}</p>
                </div>

                <div className="space-y-2 border-t border-[#22221F]/10 pt-3 text-xs text-[#45443F]">
                  <div className="flex items-start gap-2">
                    <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B49]" aria-hidden="true" />
                    <span>{biz.address} ({biz.area})</span>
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

                  <button
                    type="button"
                    onClick={() => onSelectBusiness(biz.slug)}
                    className="mt-2 min-h-[44px] w-full bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors cursor-pointer"
                  >
                    {type === 'PHARMACY' ? 'View Storefront & Enquire' : 'View Menu & Order'}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
