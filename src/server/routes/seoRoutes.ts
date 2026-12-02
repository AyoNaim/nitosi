import { Router } from 'express';
import { listBusinesses } from '../services/searchService';

export const seoRouter = Router();

seoRouter.get('/robots.txt', (req, res) => {
  const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /merchant\nDisallow: /admin\nSitemap: ${baseUrl}/sitemap.xml\n`,
  );
});

seoRouter.get('/sitemap.xml', (req, res) => {
  const baseUrl = process.env.APP_URL?.replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`;
  const businesses = listBusinesses({ verifiedOnly: true });

  const urls = [
    `${baseUrl}/`,
    `${baseUrl}/?view=pharmacies`,
    `${baseUrl}/?view=restaurants`,
    ...businesses.map((b) => `${baseUrl}/?business=${encodeURIComponent(b.slug)}`),
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${u}</loc>
    <changefreq>daily</changefreq>
  </url>`,
  )
  .join('\n')}
</urlset>`;

  res.type('application/xml').send(xml);
});
