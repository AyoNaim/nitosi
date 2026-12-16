import { Router } from 'express';
import {
  buildCanonicalUrl,
  OSOGBO_AREA_PAGES,
} from '../../shared/seo';
import {
  getCanonicalSiteUrl,
  shouldEnforceCanonicalHost,
} from '../config/env';
import { asyncHandler } from '../middleware/errorHandler';
import { listEditorialArticles } from '../services/editorialService';
import { listBusinesses } from '../services/searchService';
import { renderSeoHtmlResponse } from '../services/seoHtmlService';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toW3cDate(value?: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function resolveCanonicalBase(req: { protocol: string; get: (header: string) => string | undefined }): string {
  const host = req.get('host');
  const fallback = host ? `${req.protocol}://${host}` : undefined;
  return getCanonicalSiteUrl(fallback);
}

export const seoRouter = Router();

// Canonical host (www -> apex) + trailing-slash normalization (301 permanent redirects)
seoRouter.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }

  // Never redirect API, health, or local/test hosts unless canonical host enforcement is active
  if (!req.path.startsWith('/api') && !req.path.startsWith('/ws')) {
    if (shouldEnforceCanonicalHost()) {
      try {
        const canonical = new URL(getCanonicalSiteUrl());
        const incomingHost = (
          (typeof req.headers['x-forwarded-host'] === 'string'
            ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
            : '') ||
          req.get('host') ||
          ''
        )
          .toLowerCase()
          .replace(/:\d+$/, '');
        const canonicalHost = canonical.hostname.toLowerCase();

        if (
          incomingHost &&
          incomingHost !== 'localhost' &&
          incomingHost !== '127.0.0.1' &&
          (incomingHost === `www.${canonicalHost}` || `www.${incomingHost}` === canonicalHost) &&
          incomingHost !== canonicalHost
        ) {
          res.redirect(301, `${canonical.origin}${req.originalUrl}`);
          return;
        }
      } catch {
        // Ignore malformed canonical URL
      }
    }

    if (req.path.length > 1 && req.path.endsWith('/')) {
      const normalizedPath = req.path.replace(/\/+$/, '') || '/';
      const queryIndex = req.originalUrl.indexOf('?');
      const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
      res.redirect(301, `${normalizedPath}${query}`);
      return;
    }
  }

  next();
});

seoRouter.get('/robots.txt', (req, res) => {
  const baseUrl = resolveCanonicalBase(req);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain').send(
    [
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      'Disallow: /ws/',
      'Disallow: /admin',
      'Disallow: /merchant',
      'Disallow: /account',
      'Disallow: /merchant-verify',
      'Disallow: /dispatch',
      `Sitemap: ${baseUrl}/sitemap.xml`,
      '',
    ].join('\n'),
  );
});

seoRouter.get(
  '/sitemap.xml',
  asyncHandler(async (req, res) => {
    const baseUrl = resolveCanonicalBase(req);
    const [businesses, publishedArticles] = await Promise.all([
      listBusinesses({ verifiedOnly: true }),
      listEditorialArticles({ includeDrafts: false, limit: 500 }),
    ]);

    const todayIso = new Date().toISOString().slice(0, 10);

    interface SitemapUrlEntry {
      loc: string;
      lastmod?: string | null;
      changefreq: 'daily' | 'weekly' | 'monthly';
      priority: string;
    }

    const entries: SitemapUrlEntry[] = [
      { loc: buildCanonicalUrl(baseUrl, '/'), lastmod: todayIso, changefreq: 'daily', priority: '1.0' },
      { loc: buildCanonicalUrl(baseUrl, '/pharmacies'), lastmod: todayIso, changefreq: 'daily', priority: '0.9' },
      { loc: buildCanonicalUrl(baseUrl, '/restaurants'), lastmod: todayIso, changefreq: 'daily', priority: '0.9' },
      { loc: buildCanonicalUrl(baseUrl, '/businesses'), lastmod: todayIso, changefreq: 'daily', priority: '0.8' },
      { loc: buildCanonicalUrl(baseUrl, '/osogbo/food-delivery'), lastmod: todayIso, changefreq: 'weekly', priority: '0.9' },
      { loc: buildCanonicalUrl(baseUrl, '/osogbo/pharmacy-delivery'), lastmod: todayIso, changefreq: 'weekly', priority: '0.9' },
      ...OSOGBO_AREA_PAGES.map((area) => ({
        loc: buildCanonicalUrl(baseUrl, `/osogbo/area/${area.slug}`),
        lastmod: todayIso,
        changefreq: 'weekly' as const,
        priority: '0.8',
      })),
      { loc: buildCanonicalUrl(baseUrl, '/guides'), lastmod: todayIso, changefreq: 'weekly', priority: '0.8' },
      { loc: buildCanonicalUrl(baseUrl, '/about'), lastmod: todayIso, changefreq: 'monthly', priority: '0.6' },
      { loc: buildCanonicalUrl(baseUrl, '/contact'), lastmod: todayIso, changefreq: 'monthly', priority: '0.6' },
      { loc: buildCanonicalUrl(baseUrl, '/help'), lastmod: todayIso, changefreq: 'monthly', priority: '0.6' },
      { loc: buildCanonicalUrl(baseUrl, '/privacy'), lastmod: todayIso, changefreq: 'monthly', priority: '0.4' },
      { loc: buildCanonicalUrl(baseUrl, '/terms'), lastmod: todayIso, changefreq: 'monthly', priority: '0.4' },
      ...businesses.map((b) => ({
        loc: buildCanonicalUrl(baseUrl, `/business/${encodeURIComponent(b.slug)}`),
        lastmod: toW3cDate(b.createdAt) || todayIso,
        changefreq: 'daily' as const,
        priority: '0.8',
      })),
      ...publishedArticles.map((art) => ({
        loc: buildCanonicalUrl(baseUrl, `/guides/${encodeURIComponent(art.slug)}`),
        lastmod: toW3cDate(art.updatedAt || art.publishedAt) || todayIso,
        changefreq: 'weekly' as const,
        priority: '0.7',
      })),
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
        .map(
          (entry) => `  <url>
    <loc>${escapeXml(entry.loc)}</loc>${entry.lastmod ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : ''}
    <changefreq>${entry.changefreq}</changefreq>
    <priority>${entry.priority}</priority>
  </url>`,
        )
        .join('\n')}
</urlset>`;

    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.type('application/xml').send(xml);
  }),
);

export const seoHtmlPageRouter = Router();

const SKIP_HTML_SSR_PREFIXES = ['/api', '/ws', '/assets/', '/images/', '/@', '/src/', '/node_modules/'];
const STATIC_EXTENSION_REGEX = /\.(js|mjs|css|map|png|jpg|jpeg|webp|svg|ico|woff|woff2|ttf|json|webmanifest|txt|xml)$/i;

seoHtmlPageRouter.get(
  '*',
  asyncHandler(async (req, res, next) => {
    const cleanPath = req.path || '/';
    if (
      SKIP_HTML_SSR_PREFIXES.some((prefix) => cleanPath === prefix || cleanPath.startsWith(prefix)) ||
      STATIC_EXTENSION_REGEX.test(cleanPath)
    ) {
      next();
      return;
    }

    await renderSeoHtmlResponse(req, res);
  }),
);
