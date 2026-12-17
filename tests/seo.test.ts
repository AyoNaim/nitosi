import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { setTestDb, closeDb } from '../src/server/db/client';
import { createTestPgDb } from './helpers/pgTestDb';
import { runMigrations } from '../src/server/db/migrations';
import { seedInitialData } from '../src/server/db/seed';
import { createApiApp } from '../src/server/app';

let server: http.Server;
let baseUrl: string;

function extractJsonLdObjects(html: string): Record<string, unknown>[] {
  const regex = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  const parsed: Record<string, unknown>[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    parsed.push(JSON.parse(match[1]) as Record<string, unknown>);
  }
  return parsed;
}

beforeAll(async () => {
  const pgDb = await createTestPgDb();
  setTestDb(pgDb);
  await runMigrations(pgDb);
  await seedInitialData(pgDb);

  const app = createApiApp({ mountSsrHtml: true });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  delete process.env.ENFORCE_CANONICAL_HOST;
  delete process.env.CANONICAL_SITE_URL;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDb();
});

describe('Nítòsí SEO, Sitemap, Robots, Canonical & Editorial Publishing', () => {
  it('serves clean robots.txt with sitemap reference and private-path disallows', async () => {
    const res = await fetch(`${baseUrl}/robots.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Allow: /');
    expect(body).toContain('Disallow: /api/');
    expect(body).toContain('Disallow: /admin');
    expect(body).toContain('Disallow: /merchant');
    expect(body).toContain('Disallow: /account');
    expect(body).toContain('Sitemap: ');
    expect(body).toContain('/sitemap.xml');
    // Search & login stay crawlable so bots can observe noindex directives
    expect(body).not.toContain('Disallow: /login');
    expect(body).not.toContain('Disallow: /search');
  });

  it('generates valid XML sitemap.xml covering verified Osogbo storefronts, areas, and published guides', async () => {
    const res = await fetch(`${baseUrl}/sitemap.xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    const xml = await res.text();

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('/pharmacies</loc>');
    expect(xml).toContain('/restaurants</loc>');
    expect(xml).toContain('/osogbo/food-delivery</loc>');
    expect(xml).toContain('/osogbo/pharmacy-delivery</loc>');
    expect(xml).toContain('/osogbo/area/oke-fia</loc>');
    expect(xml).toContain('/osogbo/area/dada-estate</loc>');
    expect(xml).toContain('/guides</loc>');
    expect(xml).toContain('/guides/how-to-order-food-online-in-osogbo</loc>');
    expect(xml).toContain('/business/oluyole-care-pharmacy-oke-fia</loc>');
    expect(xml).toContain('/business/ori-olokun-heritage-kitchen-dada-estate</loc>');

    // Private/noindex paths must never appear in sitemap.xml
    expect(xml).not.toContain('/admin</loc>');
    expect(xml).not.toContain('/login</loc>');
    expect(xml).not.toContain('/search</loc>');
    expect(xml).not.toContain('/account</loc>');
  });

  it('renders complete SSR metadata, visible headings/links, and valid JSON-LD on public pages', async () => {
    const pagesToVerify = [
      { path: '/', expectSchemaTypes: ['Organization', 'WebSite', 'CollectionPage'] },
      { path: '/pharmacies', expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList'] },
      { path: '/restaurants', expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList'] },
      {
        path: '/business/oluyole-care-pharmacy-oke-fia',
        expectSchemaTypes: ['Organization', 'Pharmacy', 'BreadcrumbList'],
      },
      {
        path: '/business/ori-olokun-heritage-kitchen-dada-estate',
        expectSchemaTypes: ['Organization', 'Restaurant', 'BreadcrumbList'],
      },
      {
        path: '/osogbo/food-delivery',
        expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList', 'FAQPage'],
      },
      {
        path: '/osogbo/pharmacy-delivery',
        expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList', 'FAQPage'],
      },
      {
        path: '/osogbo/area/oke-fia',
        expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList', 'FAQPage'],
      },
      {
        path: '/guides',
        expectSchemaTypes: ['Organization', 'CollectionPage', 'BreadcrumbList'],
      },
      {
        path: '/guides/how-to-order-food-online-in-osogbo',
        expectSchemaTypes: ['Organization', 'BlogPosting', 'BreadcrumbList', 'FAQPage'],
      },
      { path: '/about', expectSchemaTypes: ['Organization', 'BreadcrumbList'] },
      { path: '/contact', expectSchemaTypes: ['Organization', 'BreadcrumbList'] },
    ];

    const seenTitles = new Set<string>();
    for (const entry of pagesToVerify) {
      const res = await fetch(`${baseUrl}${entry.path}`);
      expect(res.status, `expected 200 for ${entry.path}`).toBe(200);
      expect(res.headers.get('x-robots-tag')).toContain('index, follow');

      const html = await res.text();
      const titleMatch = html.match(/<title>([^<]+)<\/title>/);
      expect(titleMatch?.[1], `missing title on ${entry.path}`).toBeTruthy();
      expect(seenTitles.has(titleMatch![1]), `duplicate title on ${entry.path}`).toBe(false);
      seenTitles.add(titleMatch![1]);

      expect(html).toContain('<meta name="description"');
      expect(html).toContain('<link rel="canonical"');
      expect(html).toContain('<meta name="robots" content="index, follow');
      expect(html).toContain('<h1>');
      expect(html).toContain('<a href="');
      // Guard against fabricated AggregateRating / reviews schema
      expect(html).not.toContain('AggregateRating');

      const schemas = extractJsonLdObjects(html);
      const types = schemas.map((s) => s['@type']);
      for (const expectedType of entry.expectSchemaTypes) {
        expect(types, `${entry.path} missing JSON-LD ${expectedType}`).toContain(expectedType);
      }
    }
  });

  it('enforces noindex, nofollow on auth, private dashboard, and search routes', async () => {
    const noindexRoutes = [
      '/search',
      '/login',
      '/register',
      '/register-merchant',
      '/account',
      '/wallet',
      '/track/test-order-123',
      '/merchant',
      '/merchant/verify',
      '/admin',
    ];

    for (const routePath of noindexRoutes) {
      const res = await fetch(`${baseUrl}${routePath}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const html = await res.text();
      expect(html).toContain('<meta name="robots" content="noindex, nofollow"');
    }

    const apiSearchRes = await fetch(`${baseUrl}/api/search?q=paracetamol`);
    expect(apiSearchRes.status).toBe(200);
    expect(apiSearchRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('returns genuine HTTP 404 (not soft-404) for missing businesses, guides, areas, and unknown paths', async () => {
    const missingPaths = [
      '/business/nonexistent-pharmacy-slug',
      '/guides/nonexistent-osogbo-guide',
      '/osogbo/area/unknown-lagos-city',
      '/nonexistent-page-12345',
    ];

    for (const missingPath of missingPaths) {
      const res = await fetch(`${baseUrl}${missingPath}`);
      expect(res.status, `expected real 404 for ${missingPath}`).toBe(404);
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const html = await res.text();
      expect(html).toContain('<meta name="robots" content="noindex, nofollow"');
    }
  });

  it('performs 301 permanent redirects for trailing slashes and www -> apex when canonical host enforcement is enabled', async () => {
    const slashRes = await fetch(`${baseUrl}/pharmacies/`, { redirect: 'manual' });
    expect(slashRes.status).toBe(301);
    expect(slashRes.headers.get('location')).toBe('/pharmacies');

    process.env.CANONICAL_SITE_URL = 'https://nitosi.ng';
    process.env.ENFORCE_CANONICAL_HOST = 'true';

    const wwwRes = await fetch(`${baseUrl}/restaurants`, {
      redirect: 'manual',
      headers: { 'x-forwarded-host': 'www.nitosi.ng' },
    });
    expect(wwwRes.status).toBe(301);
    expect(wwwRes.headers.get('location')).toBe('https://nitosi.ng/restaurants');

    delete process.env.ENFORCE_CANONICAL_HOST;
    delete process.env.CANONICAL_SITE_URL;
  });

  it('manages editorial guides with strict Admin RBAC and draft exclusion from sitemap and public API', async () => {
    // Public list returns seeded published articles
    const pubListRes = await fetch(`${baseUrl}/api/guides`);
    expect(pubListRes.status).toBe(200);
    const pubList = (await pubListRes.json()) as { articles: { slug: string; status: string }[] };
    expect(pubList.articles.length).toBeGreaterThanOrEqual(7);
    expect(pubList.articles.every((a) => a.status === 'PUBLISHED')).toBe(true);

    // Unauthenticated & customer callers cannot read or mutate /api/admin/guides
    const unauthAdminRes = await fetch(`${baseUrl}/api/admin/guides`);
    expect(unauthAdminRes.status).toBe(401);

    const custLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ada.customer@nitosi.ng', password: 'CustomerDemo2026!' }),
    });
    const custData = (await custLogin.json()) as { token: string };

    const custAdminRes = await fetch(`${baseUrl}/api/admin/guides`, {
      headers: { Authorization: `Bearer ${custData.token}` },
    });
    expect(custAdminRes.status).toBe(403);

    // Claim first-run admin in test DB
    const adminClaimRes = await fetch(`${baseUrl}/api/auth/admin/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'seo-admin@nitosi.ng',
        fullName: 'SEO Admin',
        password: 'AdminSeoPass2026!',
      }),
    });
    expect(adminClaimRes.status).toBe(200);
    const adminData = (await adminClaimRes.json()) as { token: string };

    // Create a DRAFT guide
    const draftSlug = 'osogbo-evening-medicine-pickup-draft';
    const createDraftRes = await fetch(`${baseUrl}/api/admin/guides`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminData.token}`,
      },
      body: JSON.stringify({
        slug: draftSlug,
        title: 'Osogbo Evening Medicine Pickup Checklist for Households',
        metaDescription:
          'Draft checklist explaining evening pharmacy hours and pickup etiquette across Oke-Fia and Dada Estate in Osogbo.',
        excerpt: 'Practical notes on evening dispensary hours and counter confirmation.',
        category: 'Pharmacy and medicine delivery',
        tags: ['Osogbo', 'Pharmacy'],
        keywords: ['evening pharmacy Osogbo'],
        sections: [
          {
            heading: 'Check verified closing hours before sending an enquiry',
            paragraphs: [
              'Most verified Osogbo pharmacies confirm evening stock promptly before their closing window.',
            ],
          },
          {
            heading: 'Choose collection or doorstep handoff near Oke-Fia and Dada Estate',
            paragraphs: [
              'Confirm pickup readiness first or specify a clear street landmark for dispatch riders across Osogbo.',
            ],
          },
        ],
        faqs: [
          {
            question: 'How early should I send an evening pharmacy enquiry?',
            answer: 'Send availability enquiries at least 30 minutes before published closing time.',
          },
        ],
        relatedSlugs: ['verified-pharmacies-in-osogbo-guide'],
        featuredImageUrl: '/images/pharm_oluyole_store.jpg',
        featuredImageAlt: 'Verified pharmacy shelf counter in Osogbo',
        authorName: 'Nítòsí Editorial Desk',
        authorRole: 'Osogbo Pharmacy Operations',
        readingTimeMinutes: 3,
        status: 'DRAFT',
      }),
    });
    expect(createDraftRes.status).toBe(201);
    const created = (await createDraftRes.json()) as { article: { id: string; status: string } };
    expect(created.article.status).toBe('DRAFT');

    // Draft must NOT appear in /api/guides, /sitemap.xml, or /guides/:slug
    const draftPublicCheck = await fetch(`${baseUrl}/guides/${draftSlug}`);
    expect(draftPublicCheck.status).toBe(404);

    const sitemapBeforePublish = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(sitemapBeforePublish).not.toContain(`/guides/${draftSlug}`);

    // Publish the guide
    const publishRes = await fetch(`${baseUrl}/api/admin/guides/${created.article.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminData.token}`,
      },
      body: JSON.stringify({ status: 'PUBLISHED' }),
    });
    expect(publishRes.status).toBe(200);

    // Published guide immediately renders 200 SSR HTML with BlogPosting schema and joins /sitemap.xml
    const publishedSsrRes = await fetch(`${baseUrl}/guides/${draftSlug}`);
    expect(publishedSsrRes.status).toBe(200);
    const publishedHtml = await publishedSsrRes.text();
    expect(publishedHtml).toContain('Osogbo Evening Medicine Pickup Checklist for Households');
    const publishedSchemas = extractJsonLdObjects(publishedHtml);
    expect(publishedSchemas.some((s) => s['@type'] === 'BlogPosting')).toBe(true);

    const sitemapAfterPublish = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(sitemapAfterPublish).toContain(`/guides/${draftSlug}</loc>`);
  });
});
