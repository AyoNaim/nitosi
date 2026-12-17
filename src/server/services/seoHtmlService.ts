import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';
import type { BusinessSummary, EditorialArticle } from '../../shared/types';
import {
  buildArticleSchemas,
  buildBreadcrumbSchema,
  buildBusinessDetailSchemas,
  buildCanonicalUrl,
  buildCollectionPageSchema,
  buildFaqSchema,
  buildOrganizationSchema,
  buildWebsiteSchema,
  findOsogboAreaBySlug,
  isNoindexPath,
  NITOSI_DEFAULT_OG_IMAGE,
  NITOSI_HUB_ADDRESS,
  NITOSI_SUPPORT_EMAIL,
  NITOSI_SUPPORT_PHONE,
  OSOGBO_AREA_PAGES,
  PUBLIC_STATIC_PAGE_SEO,
} from '../../shared/seo';
import { getCanonicalSiteUrl, getSeoIntegrationConfig } from '../config/env';
import { getBusinessBySlugOrId, listBusinesses } from './searchService';
import {
  getEditorialArticleBySlug,
  getRelatedEditorialArticles,
  listEditorialArticles,
} from './editorialService';

interface SeoPagePayload {
  statusCode: number;
  title: string;
  description: string;
  canonicalPath: string;
  noindex: boolean;
  ogType: 'website' | 'article';
  ogImagePath: string;
  schemas: Record<string, unknown>[];
  ssrHeadline: string;
  ssrBodyHtml: string;
  articlePublishedTime?: string | null;
  articleModifiedTime?: string | null;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function serializeJsonLd(schemaObj: Record<string, unknown>): string {
  // Prevent closing </script> injection inside JSON-LD blocks
  return JSON.stringify(schemaObj).replace(/</g, '\\u003c');
}

let cachedTemplateHtml: string | null = null;

export function loadHtmlTemplate(): string {
  if (process.env.NODE_ENV === 'production' && cachedTemplateHtml) {
    return cachedTemplateHtml;
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '_index.html'),
    path.resolve(process.cwd(), 'api', '_index.html'),
    path.resolve(process.cwd(), 'dist', 'index.html'),
    path.resolve(process.cwd(), 'index.html'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const content = fs.readFileSync(candidate, 'utf8');
      if (process.env.NODE_ENV === 'production') {
        cachedTemplateHtml = content;
      }
      return content;
    }
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Nítòsí</title>
    <meta name="description" content="Find what you need in Osogbo on Nítòsí." />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;
}

export function getRequestCanonicalOrigin(req: Request): string {
  const host = req.get('host');
  const fallback = host ? `${req.protocol}://${host}` : undefined;
  return getCanonicalSiteUrl(fallback);
}

function renderBusinessSummaryListHtml(businesses: BusinessSummary[]): string {
  if (businesses.length === 0) {
    return '<p>No verified merchants matched right now. Explore all Osogbo categories on Nítòsí.</p>';
  }
  return `<ul>${businesses
    .slice(0, 12)
    .map(
      (b) =>
        `<li><a href="/business/${encodeURIComponent(b.slug)}">${escapeHtml(b.name)}</a> - ${escapeHtml(b.categoryLabel)} in ${escapeHtml(b.area)}, Osogbo (${escapeHtml(b.address)})</li>`,
    )
    .join('')}</ul>`;
}

function renderFooterLinksHtml(): string {
  return `<nav aria-label="Primary sections">
    <a href="/">Home</a> ·
    <a href="/pharmacies">Pharmacies</a> ·
    <a href="/restaurants">Restaurants</a> ·
    <a href="/osogbo/food-delivery">Osogbo Food Delivery</a> ·
    <a href="/osogbo/pharmacy-delivery">Osogbo Pharmacy Delivery</a> ·
    <a href="/guides">Guides</a> ·
    <a href="/about">About</a> ·
    <a href="/contact">Contact</a> ·
    <a href="/help">Help</a>
  </nav>`;
}

async function resolveSeoPagePayload(pathname: string, canonicalOrigin: string): Promise<SeoPagePayload> {
  const cleanPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');

  // 1. Private / utility / search routes -> explicit noindex, nofollow
  if (isNoindexPath(cleanPath)) {
    const titleMap: Array<[string, string, string]> = [
      ['/search', 'Search Verified Pharmacies & Restaurants in Osogbo | Nítòsí', 'Search verified Osogbo pharmacies, healthcare products, restaurants, and local stores on Nítòsí.'],
      ['/login', 'Sign In to Nítòsí', 'Sign in to track orders, pharmacy stock enquiries, or manage your Osogbo merchant workspace.'],
      ['/register', 'Create a Customer Account | Nítòsí', 'Create your Nítòsí customer account for Osogbo food delivery and pharmacy stock enquiries.'],
      ['/register-merchant', 'List Your Osogbo Business | Nítòsí', 'Register your Osogbo pharmacy, restaurant, or local business for Nítòsí verification.'],
      ['/merchant-verify', 'Merchant Verification Submission | Nítòsí', 'Submit physical business photos and PCN credentials for Osogbo verification.'],
      ['/merchant/verify', 'Merchant Verification Submission | Nítòsí', 'Submit physical business photos and PCN credentials for Osogbo verification.'],
      ['/account', 'My Account & Order History | Nítòsí', 'Manage your Nítòsí orders, live rider tracking, and pharmacy enquiries.'],
      ['/wallet', 'Nítòsí Wallet & Bank Transfers | Nítòsí', 'Manage prepaid Nítòsí Wallet balances, PayVessel virtual accounts, and order payments.'],
      ['/track', 'Live Order & Rider Tracking | Nítòsí', 'Follow your assigned Nítòsí dispatch rider live on an interactive Osogbo map.'],
      ['/merchant', 'Merchant Operations Portal | Nítòsí', 'Manage incoming Osogbo orders, menu items, and pharmacy stock confirmations.'],
      ['/admin', 'Nítòsí Operations Console', 'Internal moderation, verification, and dispatch oversight.'],
      ['/dispatch', 'Nítòsí Dispatch Console', 'Live Osogbo rider dispatch management.'],
      ['/architecture', 'System Architecture | Nítòsí', 'Nítòsí platform engineering architecture overview.'],
    ];

    const matched = titleMap.find(([prefix]) => cleanPath === prefix || cleanPath.startsWith(`${prefix}/`));
    return {
      statusCode: 200,
      title: matched?.[1] ?? 'Nítòsí',
      description: matched?.[2] ?? 'Osogbo verified pharmacies, restaurants, and local delivery.',
      canonicalPath: cleanPath,
      noindex: true,
      ogType: 'website',
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [],
      ssrHeadline: matched?.[1] ?? 'Nítòsí',
      ssrBodyHtml: `<main><p>${escapeHtml(matched?.[2] ?? '')}</p>${renderFooterLinksHtml()}</main>`,
    };
  }

  // 2. Homepage
  if (cleanPath === '/') {
    const meta = PUBLIC_STATIC_PAGE_SEO['/'];
    const [businesses, guides] = await Promise.all([
      listBusinesses({ verifiedOnly: true }),
      listEditorialArticles({ includeDrafts: false, limit: 6 }),
    ]);

    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: '/',
      noindex: false,
      ogType: 'website',
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildWebsiteSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: '/',
          name: meta.title,
          description: meta.description,
          businesses,
        }),
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(meta.h1)}</h1>
        <p>${escapeHtml(meta.description)}</p>
        <h2>Verified Osogbo Pharmacies &amp; Kitchens</h2>
        ${renderBusinessSummaryListHtml(businesses)}
        <h2>Osogbo Delivery Corridors</h2>
        <ul>${OSOGBO_AREA_PAGES.map((a) => `<li><a href="/osogbo/area/${a.slug}">${escapeHtml(a.areaName)}</a></li>`).join('')}</ul>
        <h2>Editorial Guides</h2>
        <ul>${guides.map((g) => `<li><a href="/guides/${encodeURIComponent(g.slug)}">${escapeHtml(g.title)}</a></li>`).join('')}</ul>
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 3. Directory category pages: /pharmacies, /restaurants, /businesses
  if (cleanPath === '/pharmacies' || cleanPath === '/restaurants' || cleanPath === '/businesses') {
    const meta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
    const typeFilter =
      cleanPath === '/pharmacies'
        ? 'PHARMACY'
        : cleanPath === '/restaurants'
          ? 'RESTAURANT'
          : undefined;
    const businesses = await listBusinesses({ verifiedOnly: true, type: typeFilter });
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: cleanPath,
      noindex: false,
      ogType: 'website',
      ogImagePath:
        cleanPath === '/pharmacies'
          ? '/images/pharm_oluyole_store.jpg'
          : cleanPath === '/restaurants'
            ? '/images/rest_oriolokun_dining.jpg'
            : NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: cleanPath,
          name: meta.title,
          description: meta.description,
          businesses,
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: 'Home', path: '/' },
          {
            name:
              cleanPath === '/pharmacies'
                ? 'Pharmacies'
                : cleanPath === '/restaurants'
                  ? 'Restaurants'
                  : 'Local Businesses',
            path: cleanPath,
          },
        ]),
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(meta.h1)}</h1>
        <p>${escapeHtml(meta.description)}</p>
        ${renderBusinessSummaryListHtml(businesses)}
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 4. Business profile detail: /business/:slug
  if (cleanPath.startsWith('/business/')) {
    const rawSlug = decodeURIComponent(cleanPath.slice('/business/'.length));
    const detail = await getBusinessBySlugOrId(rawSlug);
    if (!detail) {
      return {
        statusCode: 404,
        title: 'Business Not Found | Nítòsí Osogbo',
        description: 'This business profile could not be found on Nítòsí. Browse verified Osogbo pharmacies and restaurants.',
        canonicalPath: cleanPath,
        noindex: true,
        ogType: 'website',
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: 'Business profile not found',
        ssrBodyHtml: `<main><h1>Business profile not found</h1><p>Explore verified businesses across Osogbo.</p>${renderFooterLinksHtml()}</main>`,
      };
    }

    const { business, menuItems, pharmacyProducts } = detail;
    const isVerified = business.verificationStatus === 'VERIFIED';
    const canonicalBizPath = `/business/${encodeURIComponent(business.slug)}`;
    const typeLabel =
      business.type === 'PHARMACY'
        ? 'Verified Pharmacy'
        : business.type === 'RESTAURANT'
          ? 'Restaurant & Kitchen'
          : 'Local Business';

    const title = `${business.name} - ${typeLabel} in ${business.area}, Osogbo | Nítòsí`;
    const description =
      business.description?.trim() ||
      `${business.name} in ${business.area}, Osogbo (${business.address}). View verified opening hours, products, and local delivery options on Nítòsí.`;

    const itemsSummaryHtml =
      business.type === 'RESTAURANT'
        ? `<ul>${menuItems.map((m) => `<li>${escapeHtml(m.name)} - ₦${(m.priceKobo / 100).toLocaleString()}</li>`).join('')}</ul>`
        : `<ul>${pharmacyProducts
          .filter((p) => p.listingStatus === 'ACTIVE')
          .map((p) => `<li>${escapeHtml(p.name)} (${escapeHtml(p.strengthOrPack)})</li>`)
          .join('')}</ul>`;

    return {
      statusCode: 200,
      title,
      description,
      canonicalPath: canonicalBizPath,
      noindex: !isVerified,
      ogType: 'website',
      ogImagePath: business.heroImageUrl || NITOSI_DEFAULT_OG_IMAGE,
      schemas: isVerified
        ? buildBusinessDetailSchemas(canonicalOrigin, {
          business,
          menuItems,
          pharmacyProducts,
        })
        : [],
      ssrHeadline: business.name,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(business.name)}</h1>
        <p>${escapeHtml(business.categoryLabel)} in ${escapeHtml(business.area)}, Osogbo · ${escapeHtml(business.address)}</p>
        <p>${escapeHtml(description)}</p>
        ${itemsSummaryHtml}
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 5. Dedicated Osogbo service landing pages: /osogbo/food-delivery & /osogbo/pharmacy-delivery
  if (cleanPath === '/osogbo/food-delivery' || cleanPath === '/osogbo/pharmacy-delivery') {
    const meta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
    const isFood = cleanPath === '/osogbo/food-delivery';
    const businesses = await listBusinesses({
      verifiedOnly: true,
      type: isFood ? 'RESTAURANT' : 'PHARMACY',
    });
    const faqs = isFood
      ? [
        {
          question: 'How fast is food delivery in Osogbo on Nítòsí?',
          answer:
            'Once the kitchen prepares your meal, Osogbo dispatch riders typically complete deliveries within 20 to 40 minutes depending on your neighbourhood.',
        },
        {
          question: 'Which Osogbo neighbourhoods are supported for meal delivery?',
          answer:
            'Coverage includes Oke-Fia, Olaiya, Oja Oba, Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela.',
        },
      ]
      : [
        {
          question: 'How does Nítòsí verify pharmacies in Osogbo?',
          answer:
            'Pharmacies submit physical premises photographs, PCN registration details, and superintendent pharmacist oversight before receiving verified public listing status.',
        },
        {
          question: 'Can I confirm if a medicine is in stock before paying?',
          answer:
            'Yes. Submit an availability enquiry to the verified pharmacy and receive stock confirmation before scheduling collection or eligible local delivery.',
        },
      ];

    const faqSchema = buildFaqSchema(faqs);
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: cleanPath,
      noindex: false,
      ogType: 'website',
      ogImagePath: isFood ? '/images/menu_jollof_goat.jpg' : '/images/pharm_oluyole_store.jpg',
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: cleanPath,
          name: meta.title,
          description: meta.description,
          businesses,
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: 'Home', path: '/' },
          { name: isFood ? 'Osogbo Food Delivery' : 'Osogbo Pharmacy Delivery', path: cleanPath },
        ]),
        ...(faqSchema ? [faqSchema] : []),
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(meta.h1)}</h1>
        <p>${escapeHtml(meta.description)}</p>
        ${renderBusinessSummaryListHtml(businesses)}
        <h2>Frequently Asked Questions</h2>
        <dl>${faqs.map((f) => `<dt>${escapeHtml(f.question)}</dt><dd>${escapeHtml(f.answer)}</dd>`).join('')}</dl>
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 6. Hyperlocal Osogbo neighbourhood hubs: /osogbo/area/:areaSlug
  if (cleanPath.startsWith('/osogbo/area/')) {
    const areaSlug = cleanPath.slice('/osogbo/area/'.length);
    const areaConfig = findOsogboAreaBySlug(areaSlug);
    if (!areaConfig) {
      return {
        statusCode: 404,
        title: 'Area Guide Not Found | Nítòsí Osogbo',
        description: 'This Osogbo area page does not exist. Explore active Osogbo delivery areas on Nítòsí.',
        canonicalPath: cleanPath,
        noindex: true,
        ogType: 'website',
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: 'Area page not found',
        ssrBodyHtml: `<main><h1>Area page not found</h1>${renderFooterLinksHtml()}</main>`,
      };
    }

    const areaBusinesses = await listBusinesses({ verifiedOnly: true, area: areaConfig.areaName });
    const allOsogboBusinesses =
      areaBusinesses.length > 0 ? areaBusinesses : await listBusinesses({ verifiedOnly: true });
    const faqSchema = buildFaqSchema(areaConfig.faqs);

    return {
      statusCode: 200,
      title: areaConfig.title,
      description: areaConfig.metaDescription,
      canonicalPath: `/osogbo/area/${areaConfig.slug}`,
      noindex: false,
      ogType: 'website',
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: `/osogbo/area/${areaConfig.slug}`,
          name: areaConfig.title,
          description: areaConfig.metaDescription,
          businesses: allOsogboBusinesses,
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: 'Home', path: '/' },
          { name: areaConfig.areaName, path: `/osogbo/area/${areaConfig.slug}` },
        ]),
        ...(faqSchema ? [faqSchema] : []),
      ],
      ssrHeadline: areaConfig.headline,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(areaConfig.headline)}</h1>
        <p>${escapeHtml(areaConfig.corridorSummary)}</p>
        ${renderBusinessSummaryListHtml(allOsogboBusinesses)}
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 7. Editorial guides index (/guides) and articles (/guides/:slug)
  if (cleanPath === '/guides') {
    const meta = PUBLIC_STATIC_PAGE_SEO['/guides'];
    const articles = await listEditorialArticles({ includeDrafts: false, limit: 50 });
    return {
      statusCode: 200,
      title: meta.title,
      description: meta.description,
      canonicalPath: '/guides',
      noindex: false,
      ogType: 'website',
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildCollectionPageSchema(canonicalOrigin, {
          path: '/guides',
          name: meta.title,
          description: meta.description,
        }),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: 'Home', path: '/' },
          { name: 'Guides', path: '/guides' },
        ]),
      ],
      ssrHeadline: meta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(meta.h1)}</h1>
        <p>${escapeHtml(meta.description)}</p>
        <ul>${articles.map((a) => `<li><a href="/guides/${encodeURIComponent(a.slug)}">${escapeHtml(a.title)}</a> - ${escapeHtml(a.excerpt)}</li>`).join('')}</ul>
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  if (cleanPath.startsWith('/guides/')) {
    const slug = decodeURIComponent(cleanPath.slice('/guides/'.length));
    const article: EditorialArticle | null = await getEditorialArticleBySlug(slug, { includeDrafts: false });
    if (!article) {
      return {
        statusCode: 404,
        title: 'Guide Not Found | Nítòsí',
        description: 'This editorial guide could not be found. Browse all Osogbo delivery and pharmacy guides on Nítòsí.',
        canonicalPath: cleanPath,
        noindex: true,
        ogType: 'website',
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
        ssrHeadline: 'Guide not found',
        ssrBodyHtml: `<main><h1>Guide not found</h1><p>Explore published Nítòsí guides.</p>${renderFooterLinksHtml()}</main>`,
      };
    }

    const related = await getRelatedEditorialArticles(article, 3);
    const articleHtml = article.sections
      .map(
        (sec) =>
          `<section><h2>${escapeHtml(sec.heading)}</h2>${sec.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}${sec.bullets && sec.bullets.length > 0
            ? `<ul>${sec.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
            : ''
          }</section>`,
      )
      .join('');

    return {
      statusCode: 200,
      title: `${article.title} | Nítòsí Guides`,
      description: article.metaDescription,
      canonicalPath: `/guides/${encodeURIComponent(article.slug)}`,
      noindex: false,
      ogType: 'article',
      ogImagePath: article.featuredImageUrl,
      schemas: buildArticleSchemas(canonicalOrigin, article),
      ssrHeadline: article.title,
      articlePublishedTime: article.publishedAt,
      articleModifiedTime: article.updatedAt,
      ssrBodyHtml: `<main>
        <article>
          <h1>${escapeHtml(article.title)}</h1>
          <p>By ${escapeHtml(article.authorName)} · ${escapeHtml(article.category)}</p>
          <p>${escapeHtml(article.excerpt)}</p>
          ${articleHtml}
          ${related.length > 0 ? `<h2>Related Guides</h2><ul>${related.map((r) => `<li><a href="/guides/${encodeURIComponent(r.slug)}">${escapeHtml(r.title)}</a></li>`).join('')}</ul>` : ''}
        </article>
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 8. Brand / Legal / Support static pages (/about, /contact, /help, /privacy, /terms)
  const staticMeta = PUBLIC_STATIC_PAGE_SEO[cleanPath];
  if (staticMeta) {
    return {
      statusCode: 200,
      title: staticMeta.title,
      description: staticMeta.description,
      canonicalPath: staticMeta.path,
      noindex: false,
      ogType: 'website',
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      schemas: [
        buildOrganizationSchema(canonicalOrigin),
        buildBreadcrumbSchema(canonicalOrigin, [
          { name: 'Home', path: '/' },
          { name: staticMeta.h1, path: staticMeta.path },
        ]),
      ],
      ssrHeadline: staticMeta.h1,
      ssrBodyHtml: `<main>
        <h1>${escapeHtml(staticMeta.h1)}</h1>
        <p>${escapeHtml(staticMeta.description)}</p>
        <p>${escapeHtml(NITOSI_HUB_ADDRESS)} · ${escapeHtml(NITOSI_SUPPORT_EMAIL)} · ${escapeHtml(NITOSI_SUPPORT_PHONE)}</p>
        ${renderFooterLinksHtml()}
      </main>`,
    };
  }

  // 9. Genuine 404 (no soft-404 on unknown routes)
  return {
    statusCode: 404,
    title: 'Page Not Found (404) | Nítòsí',
    description: 'The requested page on Nítòsí was not found. Browse verified Osogbo pharmacies, kitchens, and guides.',
    canonicalPath: cleanPath,
    noindex: true,
    ogType: 'website',
    ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
    schemas: [],
    ssrHeadline: 'Page not found',
    ssrBodyHtml: `<main>
      <h1>Page not found</h1>
      <p>The page you requested could not be found on Nítòsí.</p>
      ${renderFooterLinksHtml()}
    </main>`,
  };
}

function buildInjectedHeadTags(payload: SeoPagePayload, canonicalOrigin: string): string {
  const canonicalUrl = buildCanonicalUrl(canonicalOrigin, payload.canonicalPath);
  const ogImageUrl = payload.ogImagePath.startsWith('http')
    ? payload.ogImagePath
    : `${canonicalOrigin}${payload.ogImagePath.startsWith('/') ? '' : '/'}${payload.ogImagePath}`;

  const { googleSiteVerification, bingSiteVerification, ga4MeasurementId } = getSeoIntegrationConfig();
  const robotsContent = payload.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large';

  const tags: string[] = [
    `<meta name="robots" content="${robotsContent}" />`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="Nítòsí" />`,
    `<meta property="og:locale" content="en_NG" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta name="twitter:title" content="${escapeHtml(payload.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(payload.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`,
  ];

  if (payload.ogType === 'article') {
    if (payload.articlePublishedTime) {
      tags.push(`<meta property="article:published_time" content="${escapeHtml(payload.articlePublishedTime)}" />`);
    }
    if (payload.articleModifiedTime) {
      tags.push(`<meta property="article:modified_time" content="${escapeHtml(payload.articleModifiedTime)}" />`);
    }
  }

  if (googleSiteVerification) {
    tags.push(`<meta name="google-site-verification" content="${escapeHtml(googleSiteVerification)}" />`);
  }
  if (bingSiteVerification) {
    tags.push(`<meta name="msvalidate.01" content="${escapeHtml(bingSiteVerification)}" />`);
  }
  if (ga4MeasurementId && !payload.noindex) {
    tags.push(
      `<script async src="https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4MeasurementId)}"></script>`,
      `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${escapeHtml(ga4MeasurementId)}',{send_page_view:false});</script>`,
    );
  }

  for (const schemaObj of payload.schemas) {
    tags.push(
      `<script type="application/ld+json" data-nitosi-schema="ssr">${serializeJsonLd(schemaObj)}</script>`,
    );
  }

  return tags.join('\n    ');
}

export function applySeoPayloadToHtml(
  templateHtml: string,
  payload: SeoPagePayload,
  canonicalOrigin: string,
): string {
  let html = templateHtml;

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(payload.title)}</title>`);
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/?>/i,
    `<meta name="description" content="${escapeHtml(payload.description)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:title"[\s\S]*?\/?>/i,
    `<meta property="og:title" content="${escapeHtml(payload.title)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:description"[\s\S]*?\/?>/i,
    `<meta property="og:description" content="${escapeHtml(payload.description)}" />`,
  );
  html = html.replace(
    /<meta\s+property="og:type"[\s\S]*?\/?>/i,
    `<meta property="og:type" content="${payload.ogType}" />`,
  );

  // Strip any existing canonical/robots/nitosi-schema placeholders before injecting fresh ones
  html = html
    .replace(/<link\s+rel="canonical"[\s\S]*?\/?>\s*/gi, '')
    .replace(/<meta\s+name="robots"[\s\S]*?\/?>\s*/gi, '');

  const injectedHeadTags = buildInjectedHeadTags(payload, canonicalOrigin);
  html = html.replace(/<\/head>/i, `    ${injectedHeadTags}\n  </head>`);

  // Inject semantic visible fallback content inside <div id="root">...</div>.
  // React 19 createRoot(root).render(<App />) replaces #root cleanly upon mount with zero cloaking.
  html = html.replace(
    /<div\s+id="root"\s*><\/div>/i,
    `<div id="root">${payload.ssrBodyHtml}</div>`,
  );

  return html;
}

export async function renderSeoHtmlResponse(
  req: Request,
  res: Response,
  overrideTemplateHtml?: string,
): Promise<void> {
  const canonicalOrigin = getRequestCanonicalOrigin(req);
  const rawPath = req.path || '/';
  const payload = await resolveSeoPagePayload(rawPath, canonicalOrigin);
  const templateHtml = overrideTemplateHtml ?? loadHtmlTemplate();
  const renderedHtml = applySeoPayloadToHtml(templateHtml, payload, canonicalOrigin);

  if (payload.noindex) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
  } else {
    res.setHeader('X-Robots-Tag', 'index, follow, max-image-preview:large');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  }

  res.status(payload.statusCode).type('html').send(renderedHtml);
}
