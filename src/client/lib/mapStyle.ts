import type { StyleSpecification } from 'maplibre-gl';

export interface ClientMapConfig {
  styleUrl: string;
  rasterTileUrl: string | null;
  attribution: string;
  providerLabel: string;
}

export const DEFAULT_VECTOR_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DEFAULT_OSM_ATTRIBUTION = '© OpenStreetMap contributors';

/**
 * Resolves the production OpenStreetMap-compatible tile/style configuration from
 * public Vite environment variables without embedding secret API keys in client code.
 */
export function getClientMapConfig(): ClientMapConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const styleUrl = env.VITE_MAP_TILE_STYLE_URL?.trim() || DEFAULT_VECTOR_STYLE_URL;
  const rasterTileUrl = env.VITE_MAP_RASTER_TILE_URL?.trim() || null;
  const attribution = env.VITE_MAP_ATTRIBUTION?.trim() || DEFAULT_OSM_ATTRIBUTION;
  const providerLabel = rasterTileUrl
    ? 'Custom OSM-compatible raster tiles'
    : styleUrl === DEFAULT_VECTOR_STYLE_URL
      ? 'OpenFreeMap (OpenStreetMap vector tiles)'
      : 'Configured OSM-compatible MapLibre style';

  return {
    styleUrl,
    rasterTileUrl,
    attribution,
    providerLabel,
  };
}

/**
 * Returns either a MapLibre vector style URL or a v8 raster style specification
 * suitable for MapLibre GL JS. Never depends on commercial use of tile.openstreetmap.org.
 */
export function buildClientMapStyle(): string | StyleSpecification {
  const cfg = getClientMapConfig();
  if (cfg.rasterTileUrl) {
    return {
      version: 8,
      sources: {
        'nitosi-osm-raster': {
          type: 'raster',
          tiles: [cfg.rasterTileUrl],
          tileSize: 256,
          attribution: cfg.attribution,
        },
      },
      layers: [
        {
          id: 'nitosi-osm-raster-layer',
          type: 'raster',
          source: 'nitosi-osm-raster',
          minzoom: 0,
          maxzoom: 19,
        },
      ],
    };
  }
  return cfg.styleUrl;
}

export function isFatalMapError(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const err = (event as { error?: unknown }).error;
  const msg =
    err instanceof Error
      ? err.message.toLowerCase()
      : typeof err === 'string'
        ? err.toLowerCase()
        : '';
  // Transient individual tile fetch errors should not permanently destroy an active interactive map
  if (msg.includes('webgl') || msg.includes('failed to initialize') || msg.includes('style')) {
    return true;
  }
  const sourceId = (event as { sourceId?: string }).sourceId;
  if (!sourceId && !msg) {
    return true;
  }
  return false;
}
