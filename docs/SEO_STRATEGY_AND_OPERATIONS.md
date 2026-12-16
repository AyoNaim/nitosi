# Nítòsí (`https://nitosi.ng`) — SEO Strategy, Technical Architecture & Growth Operations

**Active Service Geography:** Osogbo, Osun State, Nigeria (`Oke-Fia`, `Olaiya`, `Oja Oba`, `Alekuwodo`, `Dada Estate`, `Ring Road / Lameco`, `Osunjela`).
**Operations Support:** Oke-Fia Operations Hub, Osogbo, Osun State · `support@nitosi.ng` · `+234 800 648 6740`.

---

## 1. Keyword-to-Page Mapping Matrix

| Search Intent | Primary Keywords (Osogbo-Anchored) | Canonical Destination | Schema.org Graph |
| :--- | :--- | :--- | :--- |
| Brand Navigation | `Nítòsí`, `Nitosi Osogbo`, `nitosi.ng` | `/` | `Organization`, `WebSite` (`SearchAction`), `CollectionPage` |
| Pharmacy Transactional | `pharmacies in Osogbo`, `verified pharmacy Osogbo`, `OTC wellness Osogbo` | `/pharmacies` & `/osogbo/pharmacy-delivery` | `Organization`, `CollectionPage`, `BreadcrumbList`, `FAQPage` |
| Food Transactional | `restaurants in Osogbo`, `order food in Osogbo`, `food delivery Osogbo` | `/restaurants` & `/osogbo/food-delivery` | `Organization`, `CollectionPage`, `BreadcrumbList`, `FAQPage` |
| Local Storefront Discovery | `local businesses in Osogbo`, `Osogbo shops delivery` | `/businesses` | `Organization`, `CollectionPage`, `BreadcrumbList` |
| Corridor / Hyperlocal | `food and pharmacy delivery in Oke-Fia`, `Olaiya`, `Oja Oba`, `Alekuwodo`, `Dada Estate`, `Ring Road Lameco`, `Osunjela` | `/osogbo/area/:areaSlug` | `Organization`, `CollectionPage`, `BreadcrumbList`, `FAQPage` |
| Specific Storefront | `<Verified Business Name> Osogbo`, `<Area> pharmacy`, `<Kitchen Name> menu` | `/business/:slug` | `Organization`, `Pharmacy` / `Restaurant` / `LocalBusiness`, `BreadcrumbList` |
| Informational / Editorial | `verify pharmacy Osogbo PCN`, `best amala spot Osogbo`, `prescription vs OTC Nigeria` | `/guides` & `/guides/:slug` | `Organization`, `BlogPosting`, `BreadcrumbList`, `FAQPage` |
| Trust & Support | `about Nítòsí Osogbo`, `Nítòsí support desk`, `Nítòsí privacy terms` | `/about`, `/contact`, `/help`, `/privacy`, `/terms` | `Organization`, `BreadcrumbList` |

---

## 2. Indexability, Crawling & HTTP Status Matrix

| Route Pattern | `robots.txt` | HTTP Robots / Meta | Sitemap | HTTP Status Rules |
| :--- | :--- | :--- | :--- | :--- |
| `/`, `/pharmacies`, `/restaurants`, `/businesses` | Allowed | `index, follow` | Included (`0.8`–`1.0`) | `200` SSR HTML + JSON-LD |
| `/osogbo/food-delivery`, `/osogbo/pharmacy-delivery`, `/osogbo/area/:areaSlug` | Allowed | `index, follow` | Included (`0.8`–`0.9`) | `200` for verified corridors, real `404` for unknown `:areaSlug` |
| `/business/:slug` (verified only) | Allowed | `index, follow` | Included (`0.8`) | `200` for verified merchants, real `404` for unverified/nonexistent |
| `/guides`, `/guides/:slug` (published only) | Allowed | `index, follow` | Included (`0.7`–`0.8`) | `200` for `PUBLISHED`, real `404` for `DRAFT`/missing slugs |
| `/about`, `/contact`, `/help`, `/privacy`, `/terms` | Allowed | `index, follow` | Included (`0.4`–`0.6`) | `200` SSR HTML |
| `/search`, `/login`, `/register`, `/register-merchant`, `/architecture` | Allowed (so bots read `noindex`) | `X-Robots-Tag: noindex, nofollow` + `<meta name="robots">` | Excluded | `200` (with strict `noindex`) |
| `/account`, `/merchant`, `/merchant/verify`, `/merchant-verify`, `/admin`, `/dispatch`, `/api/`, `/ws/` | `Disallow` | `X-Robots-Tag: noindex, nofollow` + auth gating on APIs | Excluded | Auth-protected or SSR shell with `noindex` |
| Trailing slashes (`/pharmacies/`) | Allowed | — | Canonical without slash | `301` redirect to normalized path |
| `www.nitosi.ng` (when `ENFORCE_CANONICAL_HOST=true`) | — | — | Canonical apex (`https://nitosi.ng`) | `301` permanent redirect to apex |
| Nonexistent URLs (`/unknown-page`) | — | `noindex, nofollow` | Excluded | Real HTTP `404` (no soft-404 home fallback) |

---

## 3. Environment Variables & Search Console / GA4 Setup

Configure these variables in production hosting (Vercel / Node) without committing secrets:

- `CANONICAL_SITE_URL="https://nitosi.ng"`
- `VITE_CANONICAL_SITE_URL="https://nitosi.ng"`
- `ENFORCE_CANONICAL_HOST="true"` (only enable on production custom domain `nitosi.ng` so preview URLs remain accessible)
- `GOOGLE_SITE_VERIFICATION="<Google Search Console HTML tag token>"` (renders `<meta name="google-site-verification" content="..." />`)
- `BING_SITE_VERIFICATION="<Bing Webmaster Tools token>"` (renders `<meta name="msvalidate.01" content="..." />`)
- `GA4_MEASUREMENT_ID="G-XXXXXXXXXX"` and `VITE_GA4_MEASUREMENT_ID="G-XXXXXXXXXX"`

### Google Search Console & Bing Verification Steps
1. Verify domain property `nitosi.ng` via DNS TXT record (recommended) or URL-prefix HTML meta tag (`GOOGLE_SITE_VERIFICATION`).
2. Submit `https://nitosi.ng/sitemap.xml` in both Google Search Console and Bing Webmaster Tools.
3. Inspect live URLs with Google URL Inspection for `/`, `/pharmacies`, `/restaurants`, `/osogbo/food-delivery`, `/osogbo/pharmacy-delivery`, and one `/business/:slug` page to confirm rendered HTML + JSON-LD extraction.

### Privacy-Safe GA4 Telemetry Boundaries
- `src/client/lib/ga4.ts` loads `gtag.js` strictly when `VITE_GA4_MEASUREMENT_ID` matches `^G-[A-Z0-9]+$/i`.
- Events tracked: `page_view` (public canonical paths without query strings), `view_business` (slug + business type + Osogbo area), `add_to_cart` (business_type + item_kind + quantity), `begin_checkout` (business_type + fulfilment_method + payment_provider + NGN total), `purchase` (orderNumber + NGN value + provider + category), and `sign_up` / `login` (role + auth method).
- Blocked keys (`email`, `phone`, `address`, `deliveryAddress`, `requestedQuery`, `medicineName`, `prescriptionReference`, `customerNote`, `pharmacistNote`, `query`, `q`) are scrubbed automatically so health queries and PII never reach Google Analytics.

---

## 4. Google Business Profile (GBP) Honesty & Eligibility Assessment

- **Platform Hub Eligibility Constraint:** Nítòsí operates as a local commerce platform and dispatch coordination service anchored at **Oke-Fia Operations Hub, Osogbo**, rather than a public retail walk-in storefront. Under Google Business Profile guidelines, platforms without permanent exterior storefront signage open to walk-in retail customers are **not eligible** for a storefront GBP pin. Unless Nítòsí operates a signed walk-in customer desk during stated hours, set any Nítòsí-owned GBP strictly as a **Service-Area Business** covering Osogbo (hiding street pin) and never claim merchant storefronts as Nítòsí branches.
- **Partner Pharmacy & Restaurant GBP Co-Growth:** Individual verified pharmacies (e.g., Oluyole Care Pharmacy, Alafia Communal Pharmacy) and restaurants (e.g., Ori-Olokun Kitchen, Iya Bose Amala Joint) ARE physical storefronts eligible for their own GBP listings. Encourage verified partners to link their dedicated `https://nitosi.ng/business/<slug>` storefront URL under GBP **"Website"** or **"Order Online"** links to strengthen local NAP (`Name, Address, Phone`) consistency without fake reviews.

---

## 5. High-Authority Osogbo & Nigerian Backlink Outreach

1. **Merchant Link-Back Badge & QR Tent Cards:** Provide verified Osogbo pharmacies and kitchens with a counter QR stand and website link (`Order verified via Nítòsí`) pointing directly to `https://nitosi.ng/business/<slug>`.
2. **Osun State & Nigerian Local Press / Tech Blogs:** Pitch local digital commerce stories highlighting pharmacy stock-verification accountability (`Your order wà nítòsí`) to Osun state news portals, Techpoint Africa, TechCabal, and Benjamindada.
3. **University & Teaching Hospital Community Guides:** Distribute practical neighbourhood food and OTC pharmacy directory guides (`UNIOSUN`, `Osun State University Teaching Hospital`, `Oke-Fia`, `Dada Estate`, `Ring Road / Lameco` student & staff corridors).
4. **PCN & Pharmacy Safety Resource Citations:** Emphasize Nítòsí's strict separation of OTC wellness items vs pharmacist-review vs prescription-only vs blocked controlled medicines as a consumer safety reference for Nigerian health communicators.

---

## 6. 90-Day SEO Growth Plan (Osogbo First)

### Days 1–30: Technical Indexing, Verification & Baseline Hygiene
- Configure `CANONICAL_SITE_URL`, `ENFORCE_CANONICAL_HOST`, `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION`, and `GA4_MEASUREMENT_ID` in production.
- Submit `https://nitosi.ng/sitemap.xml` to Google Search Console & Bing Webmaster Tools; verify zero `5xx` or accidental `noindex` leaks on `/pharmacies`, `/restaurants`, `/osogbo/*`, `/guides/*`, and `/business/*`.
- Validate Rich Results (`Organization`, `WebSite`, `Pharmacy`, `Restaurant`, `BlogPosting`, `FAQPage`, `BreadcrumbList`) on 5 representative URLs via Google Rich Results Test.
- Monitor initial Search Console index coverage and Core Web Vitals (`LCP`, `CLS`, `INP`) on mobile connections typical in Osogbo (3G/4G throttling).

### Days 31–60: Storefront Enrichment & Partner Co-Links
- Expand verified Osogbo merchant coverage across all 7 corridors (`Oke-Fia`, `Olaiya`, `Oja Oba`, `Alekuwodo`, `Dada Estate`, `Ring Road / Lameco`, `Osunjela`) with real operating hours, unique storefront copy, and authentic photography.
- Assist top 10 verified pharmacies and kitchens with claiming/updating their own physical Google Business Profiles and linking `https://nitosi.ng/business/<slug>` as their ordering link.
- Publish 2–4 additional Osogbo-specific guides via the Admin Editorial Guides manager (e.g., Dada Estate & Ring Road family meal spots, Osogbo weekend pharmacy opening hours guide, Nítòsí USSD `*347*882#` fallback walkthrough).

### Days 61–90: Query Refinement, Local Authority & Conversion Optimization
- Audit Search Console Queries report for rising Osogbo long-tail impressions (`position 8–20`), updating meta descriptions, FAQ blocks, and area-corridor cross-links on matching pages.
- Prune/merge underperforming or overlapping content; enrich high-performing `/osogbo/area/:areaSlug` pages with seasonal/weekend verified availability tips.
- Review GA4 funnel drop-off (`view_business -> add_to_cart -> begin_checkout -> purchase`) segmented by landing page (`/pharmacies`, `/restaurants`, `/osogbo/area/*`, `/guides/*`) to improve conversion on top organic landing pages.
