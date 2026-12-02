import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, Marker, setWorkerUrl } from 'maplibre-gl';
import { MapPin, ExternalLink } from 'lucide-react';
import type { BusinessSummary } from '../../../shared/types';

const baseUrl = import.meta.env.BASE_URL || '/';
setWorkerUrl(`${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}maplibre-gl-worker.mjs`);

interface MapViewProps {
  businesses: BusinessSummary[];
  selectedId?: string | null;
  onSelectBusiness?: (business: BusinessSummary) => void;
  heightClass?: string;
}

export function MapView({
  businesses,
  selectedId,
  onSelectBusiness,
  heightClass = 'h-[320px]',
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [tileError, setTileError] = useState(false);

  const focused = businesses.find((b) => b.id === selectedId) || businesses[0];

  useEffect(() => {
    if (!containerRef.current || tileError) return;

    const centerLng = focused?.longitude ?? 4.556;
    const centerLat = focused?.latitude ?? 7.771;

    let map: MapLibreMap | null = null;
    try {
      map = new MapLibreMap({
        container: containerRef.current,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
              tileSize: 256,
              attribution: '&copy; OpenStreetMap contributors',
            },
          },
          layers: [
            {
              id: 'osm-tiles',
              type: 'raster',
              source: 'osm',
              minzoom: 0,
              maxzoom: 19,
            },
          ],
        },
        center: [centerLng, centerLat],
        zoom: businesses.length === 1 ? 15 : 13.2,
      });

      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

      map.on('error', () => {
        setTileError(true);
      });

      for (const biz of businesses) {
        const el = document.createElement('button');
        el.type = 'button';
        el.setAttribute('aria-label', `${biz.name} in ${biz.area}`);
        const isSelected = biz.id === selectedId;
        el.className = `px-2.5 py-1 text-[11px] font-medium border transition-transform cursor-pointer ${
          isSelected
            ? 'bg-[#B86B49] text-[#EDE9DF] border-[#22221F] scale-105 z-10'
            : 'bg-[#22221F] text-[#EDE9DF] border-[#EDE9DF]/60 hover:bg-[#B86B49]'
        }`;
        el.textContent = biz.name.split(' ').slice(0, 2).join(' ');
        el.addEventListener('click', () => {
          onSelectBusiness?.(biz);
        });

        new Marker({ element: el })
          .setLngLat([biz.longitude, biz.latitude])
          .addTo(map);
      }

      mapRef.current = map;
    } catch {
      setTileError(true);
    }

    return () => {
      map?.remove();
      mapRef.current = null;
    };
  }, [businesses, selectedId, tileError, focused?.latitude, focused?.longitude, onSelectBusiness]);

  const directionsHref = focused
    ? `https://www.openstreetmap.org/directions?to=${focused.latitude}%2C${focused.longitude}`
    : 'https://www.openstreetmap.org/?mlat=7.7710&mlon=4.5560#map=14/7.7710/4.5560';

  return (
    <div className="border border-[#22221F]/15 bg-[#E5E0D4]">
      <div className="flex items-center justify-between border-b border-[#22221F]/10 px-4 py-2.5 text-xs text-[#45443F]">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#B86B49]" aria-hidden="true" />
          <span className="truncate font-medium text-[#22221F]">
            {focused ? `${focused.name} — ${focused.address}` : 'Osogbo Discovery Map (OpenStreetMap)'}
          </span>
        </div>
        <a
          href={directionsHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-[#22221F] underline underline-offset-4 hover:text-[#B86B49]"
        >
          <span>OpenStreetMap Directions</span>
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>

      {tileError ? (
        /* Resilient local coordinate grid fallback if sandbox blocks external OSM tiles */
        <div className={`relative w-full ${heightClass} overflow-hidden bg-[#E5E0D4] p-5 flex flex-col justify-between`}>
          <div
            aria-hidden="true"
            className="absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                'linear-gradient(to right, #22221F 1px, transparent 1px), linear-gradient(to bottom, #22221F 1px, transparent 1px)',
              backgroundSize: '36px 36px',
            }}
          />
          <div className="relative z-10 flex items-center justify-between text-xs text-[#45443F]">
            <span>Osogbo Spatial Reference (7.7710° N, 4.5560° E)</span>
            <span className="font-mono tabular-nums">{businesses.length} locations</span>
          </div>
          <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-2.5 my-auto">
            {businesses.map((biz) => {
              const isSelected = biz.id === selectedId;
              return (
                <button
                  key={biz.id}
                  type="button"
                  onClick={() => onSelectBusiness?.(biz)}
                  className={`text-left p-3 border transition-colors ${
                    isSelected
                      ? 'bg-[#22221F] text-[#EDE9DF] border-[#22221F]'
                      : 'bg-[#EDE9DF]/95 text-[#22221F] border-[#22221F]/15 hover:border-[#B86B49]'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{biz.name}</div>
                  <div className="text-[11px] opacity-80 truncate mt-0.5">
                    {biz.area} · {biz.landmark || biz.address}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums opacity-70 mt-1">
                    {biz.latitude.toFixed(4)}° N, {biz.longitude.toFixed(4)}° E
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div ref={containerRef} className={`w-full ${heightClass}`} />
      )}
    </div>
  );
}
