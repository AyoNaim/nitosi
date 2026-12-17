import type {
  BusinessSummary,
  EditorialArticle,
  MenuItemRecord,
  PharmacyProductItem,
  SeoFaqItem,
} from './types';

export const NITOSI_DEFAULT_CANONICAL_ORIGIN = 'https://nitosi.ng';
export const NITOSI_SUPPORT_EMAIL = 'support@nitosi.ng';
export const NITOSI_SUPPORT_PHONE = '+234 800 648 6740';
export const NITOSI_HUB_ADDRESS = 'Oke-Fia Operations Hub, Osogbo, Osun State, Nigeria';
export const NITOSI_DEFAULT_OG_IMAGE = '/images/hero_osogbo_market.jpg';
export const NITOSI_LOGO_PATH = '/pwa-512x512.png';

export interface OsogboAreaPageConfig {
  slug: string;
  areaName: string;
  title: string;
  metaDescription: string;
  headline: string;
  subtitle: string;
  corridorSummary: string;
  landmarks: string[];
  deliveryNotes: string;
  faqs: SeoFaqItem[];
}

export const OSOGBO_AREA_PAGES: OsogboAreaPageConfig[] = [
  {
    slug: 'oke-fia',
    areaName: 'Oke-Fia',
    title: 'Verified Pharmacies & Food Delivery in Oke-Fia, Osogbo | Nítòsí',
    metaDescription:
      'Find verified pharmacies, local kitchens, and household essentials around Oke-Fia, Osogbo. Check real-time pharmacy stock or order meals for fast delivery or pickup.',
    headline: 'Oke-Fia verified pharmacies, kitchens & local delivery',
    subtitle:
      'Serving households, clinics, and offices around Oke-Fia Roundabout, Gbongan Road, and the Government House corridor.',
    corridorSummary:
      'Oke-Fia sits at one of Osogbo’s busiest civic and healthcare intersections. Customers around Oke-Fia Roundabout and Gbongan Road rely on verified neighborhood dispensaries and local heritage kitchens with short courier handoff windows.',
    landmarks: ['Oke-Fia Roundabout', 'Gbongan Road Axis', 'Government House Corridor'],
    deliveryNotes:
      'Typical rider dispatch within Oke-Fia takes 18–30 minutes depending on kitchen prep time or pharmacist verification.',
    faqs: [
      {
        question: 'Can I order both food and pharmacy essentials around Oke-Fia on Nítòsí?',
        answer:
          'Yes. Verified restaurants and eligible over-the-counter pharmacy products in Oke-Fia can be ordered directly, while prescription or pharmacist-reviewed items begin with a quick stock confirmation enquiry.',
      },
      {
        question: 'Can I pick up my pharmacy items in person near Oke-Fia Roundabout?',
        answer:
          'Yes. Choose Collection at checkout or when sending an availability enquiry so the dispensary confirms readiness at the counter before you travel.',
      },
    ],
  },
  {
    slug: 'olaiya',
    areaName: 'Olaiya',
    title: 'Pharmacies & Local Delivery in Olaiya, Osogbo | Nítòsí',
    metaDescription:
      'Discover PCN-verified pharmacies and local merchants near Olaiya Junction, Osogbo. Verify medicine stock online and arrange collection or neighbourhood delivery.',
    headline: 'Olaiya verified pharmacies & local commerce',
    subtitle:
      'Covering Olaiya Flyover, Station Road, and adjoining commercial lanes across central Osogbo.',
    corridorSummary:
      'Olaiya Junction connects Osogbo’s historic commercial arteries along Station Road and Alekuwodo. Nítòsí links residents and commuters to verified community pharmacies and trusted retailers with transparent opening hours.',
    landmarks: ['Olaiya Flyover', 'Station Road', 'Olaiya Commercial Junction'],
    deliveryNotes:
      'Central Olaiya orders benefit from high rider availability and collection options along Station Road.',
    faqs: [
      {
        question: 'How do Nítòsí pharmacy enquiries work near Olaiya?',
        answer:
          'Select any verified Olaiya pharmacy on Nítòsí, submit the formulation or strength you need, and receive a confirmation note with collection timing or eligible delivery options.',
      },
      {
        question: 'Are pharmacy business hours checked for Olaiya branches?',
        answer:
          'Verified pharmacies maintain published daily opening windows so you can see whether the dispensary counter is currently open before ordering.',
      },
    ],
  },
  {
    slug: 'oja-oba',
    areaName: 'Oja Oba',
    title: 'Local Markets, Pharmacies & Food Delivery in Oja Oba, Osogbo | Nítòsí',
    metaDescription:
      'Browse verified Osogbo stores, botanicals, and local essentials around Oja Oba and Ataoja Palace Road on Nítòsí.',
    headline: 'Oja Oba local merchants & verified delivery',
    subtitle:
      'Connecting historic central Osogbo around Ataoja Palace Road and Union Bank Annex with modern order tracking.',
    corridorSummary:
      'Oja Oba represents the heart of Osogbo’s heritage trade. Nítòsí helps verified neighbourhood merchants and nearby pharmacies serve customers across the town without confusing phone-only directions.',
    landmarks: ['Ataoja Palace Road', 'Oja Oba Market Square', 'Central Osogbo'],
    deliveryNotes:
      'Clear gate and street landmarks help dispatch riders locate residential compounds and shops smoothly around Oja Oba.',
    faqs: [
      {
        question: 'What types of merchants operate around Oja Oba on Nítòsí?',
        answer:
          'Verified local retail businesses, nearby pharmacies, and central Osogbo kitchens operate across the Oja Oba corridor with clear addresses and opening hours.',
      },
    ],
  },
  {
    slug: 'alekuwodo',
    areaName: 'Alekuwodo',
    title: 'Food & Pharmacy Delivery in Alekuwodo, Osogbo | Nítòsí',
    metaDescription:
      'Order fresh meals and verify healthcare stock for delivery to Alekuwodo, Osogbo via Nítòsí with live rider tracking.',
    headline: 'Alekuwodo food & pharmacy delivery corridor',
    subtitle:
      'Connecting Alekuwodo streets with verified Osogbo kitchens, pharmacies, and real-time rider tracking.',
    corridorSummary:
      'Alekuwodo is a dense residential and retail corridor linking Olaiya toward Osogbo’s western neighborhoods. Customers use Nítòsí to order meals, daily OTC care, and verify medicine availability before heading out.',
    landmarks: ['Alekuwodo Road', 'Odi-Olowo Link', 'Central Commercial Spine'],
    deliveryNotes:
      'Dispatch partners covering Alekuwodo and Olaiya provide live courier route updates directly inside your Nítòsí account.',
    faqs: [
      {
        question: 'Can riders deliver directly to residential streets in Alekuwodo?',
        answer:
          'Yes. Add your street name and nearest junction or gate landmark during checkout so your assigned rider can navigate accurately.',
      },
    ],
  },
  {
    slug: 'dada-estate',
    areaName: 'Dada Estate',
    title: 'Pharmacy & Restaurant Delivery in Dada Estate, Osogbo | Nítòsí',
    metaDescription:
      'Browse verified pharmacies and restaurant delivery serving Dada Estate, Osogbo with Paystack, Flutterwave, and live order tracking.',
    headline: 'Dada Estate neighbourhood delivery & pharmacy access',
    subtitle:
      'Serving residential estates, clinics, and schools along the Dada Estate corridor in Osogbo.',
    corridorSummary:
      'Dada Estate households depend on reliable evening meal delivery and weekend pharmacy confirmation without having to drive across town unnecessarily. Nítòsí coordinates verified Osogbo merchants directly to Dada Estate addresses.',
    landmarks: ['Dada Estate Junction', 'Estate Residential Lanes', 'Osogbo West Corridor'],
    deliveryNotes:
      'Orders placed to Dada Estate include estate gate instructions and live rider tracking once dispatched.',
    faqs: [
      {
        question: 'Are pharmacy orders available for delivery to Dada Estate?',
        answer:
          'Eligible OTC wellness items can be ordered for delivery, while prescription medicines require valid prescription confirmation by a licensed Osogbo pharmacy before dispatch.',
      },
    ],
  },
  {
    slug: 'ring-road-lameco',
    areaName: 'Ring Road / Lameco',
    title: 'Restaurants, Suya & Local Delivery in Ring Road / Lameco, Osogbo | Nítòsí',
    metaDescription:
      'Order grilled suya, Ofada rice, fresh local meals, and pharmacy essentials around Ring Road & Lameco Roundabout, Osogbo.',
    headline: 'Ring Road & Lameco kitchens and local dispatch',
    subtitle:
      'Serving the Lameco Roundabout and Ring Road commercial axis with verified kitchens, pharmacies, and rider delivery.',
    corridorSummary:
      'Ring Road and Lameco Roundabout form one of Osogbo’s fastest-growing evening dining and residential belts. Verified grill kitchens and neighbourhood dispensaries serve customers across the ring corridor and surrounding estates.',
    landmarks: ['Lameco Roundabout', 'Osogbo Ring Road', 'Lameco Commercial Plaza'],
    deliveryNotes:
      'Meals ordered from verified Lameco kitchens include real kitchen prep estimates and live dispatch confirmation.',
    faqs: [
      {
        question: 'Can I order grilled suya and Ofada rice around Lameco Roundabout?',
        answer:
          'Yes. Verified restaurants along the Lameco and Ring Road corridor list full menus, prep times, and prices in Naira for delivery or pickup.',
      },
    ],
  },
  {
    slug: 'osunjela',
    areaName: 'Osunjela',
    title: 'Local Food & Pharmacy Delivery to Osunjela, Osogbo | Nítòsí',
    metaDescription:
      'Connect with verified Osogbo pharmacies and restaurants delivering toward Osunjela and nearby Osogbo corridors on Nítòsí.',
    headline: 'Osunjela delivery coverage from verified Osogbo merchants',
    subtitle:
      'Extending verified food ordering, pharmacy stock checks, and dispatch coordination to households along the Osunjela axis.',
    corridorSummary:
      'Residents and students living toward Osunjela often face inconsistent stock information or long travel times into central Osogbo. Nítòsí lets you confirm stock availability and pay securely online before dispatch.',
    landmarks: ['Osunjela Axis', 'Ilesa-Osogbo Approach', 'Outer Osogbo Delivery Zone'],
    deliveryNotes:
      'Providing a clear landmark and active phone number helps riders complete Osunjela drop-offs reliably.',
    faqs: [
      {
        question: 'How does Nítòsí confirm pharmacy availability before I travel from Osunjela?',
        answer:
          'Submit a pharmacy availability enquiry with the medicine name and strength. Once the pharmacist responds with availability, you can choose delivery or collection.',
      },
    ],
  },
];

export interface SeoKeywordMappingEntry {
  cluster: 'Brand' | 'Transactional' | 'Commercial Investigation' | 'Informational' | 'Local Osogbo';
  primaryKeyword: string;
  secondaryKeywords: string[];
  targetPath: string;
  searchIntent: string;
}

export const SEO_KEYWORD_MAP: SeoKeywordMappingEntry[] = [
  {
    cluster: 'Brand',
    primaryKeyword: 'Nitosi Osogbo',
    secondaryKeywords: ['Nítòsí Nigeria', 'nitosi.ng', 'Nitosi local commerce Osogbo'],
    targetPath: '/',
    searchIntent: 'Navigational / Brand discovery',
  },
  {
    cluster: 'Transactional',
    primaryKeyword: 'food delivery in Osogbo',
    secondaryKeywords: ['order food online Osogbo', 'order Jollof and swallow Osogbo', 'local kitchens Osogbo'],
    targetPath: '/osogbo/food-delivery',
    searchIntent: 'Transactional food ordering',
  },
  {
    cluster: 'Transactional',
    primaryKeyword: 'pharmacy delivery Osogbo',
    secondaryKeywords: ['verified pharmacy Osogbo', 'check medicine availability Osogbo', 'order OTC medicine Osogbo'],
    targetPath: '/osogbo/pharmacy-delivery',
    searchIntent: 'Transactional pharmacy & stock enquiry',
  },
  {
    cluster: 'Commercial Investigation',
    primaryKeyword: 'verified pharmacies in Osogbo',
    secondaryKeywords: ['PCN registered pharmacies Osogbo', 'pharmacy open now Osogbo', 'Oke-Fia Olaiya pharmacy'],
    targetPath: '/pharmacies',
    searchIntent: 'Commercial comparison directory',
  },
  {
    cluster: 'Commercial Investigation',
    primaryKeyword: 'best restaurants in Osogbo',
    secondaryKeywords: ['Osogbo restaurants delivery', 'pounded yam and suya Osogbo', 'Ofada rice Osogbo'],
    targetPath: '/restaurants',
    searchIntent: 'Commercial restaurant comparison',
  },
  {
    cluster: 'Local Osogbo',
    primaryKeyword: 'Oke-Fia Olaiya Dada Estate Lameco delivery Osogbo',
    secondaryKeywords: ['pharmacy Oke-Fia Osogbo', 'Lameco Ring Road food delivery', 'Oja Oba local merchants'],
    targetPath: '/osogbo/area/oke-fia',
    searchIntent: 'Hyperlocal neighbourhood delivery discovery',
  },
  {
    cluster: 'Informational',
    primaryKeyword: 'how to order food and verify pharmacy stock in Osogbo',
    secondaryKeywords: ['pharmacy stock enquiry Osogbo', 'USSD food ordering Osogbo', 'live rider tracking Osogbo'],
    targetPath: '/guides',
    searchIntent: 'Informational customer education & trust',
  },
];

export interface PublicStaticPageSeo {
  path: string;
  title: string;
  description: string;
  h1: string;
  eyebrow: string;
}

export const PUBLIC_STATIC_PAGE_SEO: Record<string, PublicStaticPageSeo> = {
  '/': {
    path: '/',
    title: 'Nítòsí - Verified Pharmacies, Food & Local Delivery in Osogbo',
    description:
      'Discover verified pharmacies, fresh local kitchens, and neighbourhood merchants across Osogbo. Confirm medicine availability safely, order meals online, and track riders live.',
    h1: 'Find what you need in Osogbo, verified and delivered.',
    eyebrow: 'Osogbo Local Discovery & Dispatch',
  },
  '/pharmacies': {
    path: '/pharmacies',
    title: 'Verified Pharmacies in Osogbo - Stock Checks & Eligible Delivery | Nítòsí',
    description:
      'Browse PCN-checked pharmacies across Oke-Fia, Olaiya, and wider Osogbo. Confirm medicine availability with licensed pharmacists and order eligible wellness essentials.',
    h1: 'Verified pharmacies across Osogbo',
    eyebrow: 'Healthcare & Pharmacy Directory',
  },
  '/restaurants': {
    path: '/restaurants',
    title: 'Osogbo Restaurants & Local Kitchens - Order Online | Nítòsí',
    description:
      'Order fresh Jollof, pounded yam, suya, Ofada rice, and local drinks from verified Osogbo kitchens with transparent pricing and live rider tracking.',
    h1: 'Curated kitchens and local food in Osogbo',
    eyebrow: 'Restaurants & Fresh Kitchens',
  },
  '/businesses': {
    path: '/businesses',
    title: 'Verified Local Businesses in Osogbo | Nítòsí',
    description:
      'Explore verified pharmacies, restaurants, and neighbourhood shops operating in Osogbo, Osun State on Nítòsí.',
    h1: 'Verified neighbourhood businesses in Osogbo',
    eyebrow: 'Osogbo Merchant Directory',
  },
  '/osogbo/food-delivery': {
    path: '/osogbo/food-delivery',
    title: 'Food Delivery in Osogbo - Order Meals Online from Local Kitchens | Nítòsí',
    description:
      'Order hot local meals, swallows, grilled suya, and drinks across Oke-Fia, Olaiya, Dada Estate, Alekuwodo, and Lameco in Osogbo with Paystack and Flutterwave.',
    h1: 'Food delivery across Osogbo neighbourhoods',
    eyebrow: 'Osogbo Food Delivery',
  },
  '/osogbo/pharmacy-delivery': {
    path: '/osogbo/pharmacy-delivery',
    title: 'Pharmacy Availability & Delivery in Osogbo - Verified Dispensaries | Nítòsí',
    description:
      'Check stock with verified Osogbo pharmacies, order eligible over-the-counter essentials, and coordinate safe prescription collection or local delivery on Nítòsí.',
    h1: 'Verified pharmacy access & stock checks in Osogbo',
    eyebrow: 'Osogbo Pharmacy Network',
  },
  '/guides': {
    path: '/guides',
    title: 'Osogbo Delivery, Pharmacy & Customer Guides | Nítòsí Journal',
    description:
      'Practical guides on ordering food online in Osogbo, verifying pharmacy stock safely, tracking riders, USSD ordering, and local neighbourhood delivery zones.',
    h1: 'Nítòsí Osogbo guides & neighbourhood journal',
    eyebrow: 'Editorial Guides',
  },
  '/about': {
    path: '/about',
    title: 'About Nítòsí - Neighbourhood Commerce & Pharmacy Verification in Osogbo',
    description:
      'Learn how Nítòsí connects households in Osogbo, Osun State with verified community pharmacies, local kitchens, and structured rider dispatch.',
    h1: 'About Nítòsí',
    eyebrow: 'Our Mission in Osogbo',
  },
  '/contact': {
    path: '/contact',
    title: 'Contact Nítòsí Osogbo - Customer Support & Merchant Onboarding',
    description:
      'Reach Nítòsí customer support, dispatch operations at our Oke-Fia hub in Osogbo, or register your verified pharmacy or restaurant.',
    h1: 'Contact Nítòsí Osogbo',
    eyebrow: 'Support & Operations Hub',
  },
  '/help': {
    path: '/help',
    title: 'Help & Ordering Guide - Delivery, Pharmacy Enquiries & USSD | Nítòsí',
    description:
      'Step-by-step guidance on placing food orders, submitting pharmacy stock enquiries, paying via Paystack, Flutterwave, or USSD, and tracking Osogbo riders.',
    h1: 'How ordering & pharmacy checks work on Nítòsí',
    eyebrow: 'Customer Help Centre',
  },
  '/privacy': {
    path: '/privacy',
    title: 'Privacy & Health Data Safeguards | Nítòsí',
    description:
      'Read how Nítòsí protects customer accounts, delivery addresses, and pharmacy enquiry privacy in Osogbo.',
    h1: 'Privacy & health enquiry safeguards',
    eyebrow: 'Legal & Trust',
  },
  '/terms': {
    path: '/terms',
    title: 'Terms of Service & Pharmacy Safety Rules | Nítòsí',
    description:
      'Review Nítòsí terms of service, merchant verification standards, prescription handling rules, and controlled-substance exclusions.',
    h1: 'Terms of service & safety policy',
    eyebrow: 'Legal & Compliance',
  },
};

export function normalizeCanonicalOrigin(origin?: string | null): string {
  const cleaned = (origin || '').trim().replace(/\/+$/, '');
  if (!cleaned) return NITOSI_DEFAULT_CANONICAL_ORIGIN;
  return cleaned;
}

export function buildCanonicalUrl(origin: string, path: string): string {
  const base = normalizeCanonicalOrigin(origin);
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (cleanPath === '/') return `${base}/`;
  return `${base}${cleanPath.replace(/\/+$/, '')}`;
}

export function isNoindexPath(pathname: string): boolean {
  const clean = pathname.split('?')[0].toLowerCase();
  if (clean === '/search') return true;
  return (
    clean.startsWith('/login') ||
    clean.startsWith('/register') ||
    clean.startsWith('/merchant-verify') ||
    clean.startsWith('/account') ||
    clean.startsWith('/wallet') ||
    clean.startsWith('/track') ||
    clean.startsWith('/merchant') ||
    clean.startsWith('/admin') ||
    clean.startsWith('/dispatch') ||
    clean.startsWith('/architecture') ||
    clean.startsWith('/api')
  );
}

export function findOsogboAreaBySlug(areaSlug: string): OsogboAreaPageConfig | null {
  const target = areaSlug.trim().toLowerCase();
  return OSOGBO_AREA_PAGES.find((area) => area.slug === target) ?? null;
}

export function findOsogboAreaByName(areaName: string): OsogboAreaPageConfig | null {
  const target = areaName.trim().toLowerCase();
  return OSOGBO_AREA_PAGES.find((area) => area.areaName.toLowerCase() === target) ?? null;
}

export function buildOrganizationSchema(origin: string) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${canonicalOrigin}/#organization`,
    name: 'Nítòsí',
    alternateName: 'Nitosi Osogbo',
    url: `${canonicalOrigin}/`,
    logo: {
      '@type': 'ImageObject',
      url: `${canonicalOrigin}${NITOSI_LOGO_PATH}`,
      width: 512,
      height: 512,
    },
    description:
      'Local commerce, verified pharmacy availability discovery, and food delivery coordination across Osogbo, Osun State, Nigeria.',
    areaServed: {
      '@type': 'City',
      name: 'Osogbo',
      containedInPlace: {
        '@type': 'State',
        name: 'Osun State',
        containedInPlace: {
          '@type': 'Country',
          name: 'Nigeria',
        },
      },
    },
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'Oke-Fia Operations Hub',
      addressLocality: 'Osogbo',
      addressRegion: 'Osun State',
      addressCountry: 'NG',
    },
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        email: NITOSI_SUPPORT_EMAIL,
        telephone: NITOSI_SUPPORT_PHONE,
        areaServed: 'NG',
        availableLanguage: ['English', 'Yoruba'],
      },
    ],
  };
}

export function buildWebsiteSchema(origin: string) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${canonicalOrigin}/#website`,
    name: 'Nítòsí',
    url: `${canonicalOrigin}/`,
    publisher: {
      '@id': `${canonicalOrigin}/#organization`,
    },
    inLanguage: 'en-NG',
    potentialAction: {
      '@type': 'SearchAction',
      target: `${canonicalOrigin}/search?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
}

export function buildBreadcrumbSchema(
  origin: string,
  items: Array<{ name: string; path: string }>,
) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: buildCanonicalUrl(canonicalOrigin, item.path),
    })),
  };
}

export function buildFaqSchema(faqs: SeoFaqItem[]) {
  if (!faqs || faqs.length === 0) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };
}

export function buildCollectionPageSchema(
  origin: string,
  opts: {
    path: string;
    name: string;
    description: string;
    businesses?: BusinessSummary[];
  },
) {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const url = buildCanonicalUrl(canonicalOrigin, opts.path);
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${url}#webpage`,
    url,
    name: opts.name,
    description: opts.description,
    isPartOf: { '@id': `${canonicalOrigin}/#website` },
    mainEntity: opts.businesses
      ? {
        '@type': 'ItemList',
        numberOfItems: opts.businesses.length,
        itemListElement: opts.businesses.slice(0, 20).map((b, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: b.name,
          url: buildCanonicalUrl(canonicalOrigin, `/business/${encodeURIComponent(b.slug)}`),
        })),
      }
      : undefined,
  };
}

const SCHEMA_DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function buildBusinessDetailSchemas(
  origin: string,
  opts: {
    business: BusinessSummary;
    menuItems?: MenuItemRecord[];
    pharmacyProducts?: PharmacyProductItem[];
  },
): Record<string, unknown>[] {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const { business, menuItems = [], pharmacyProducts = [] } = opts;
  const businessPath = `/business/${encodeURIComponent(business.slug)}`;
  const businessUrl = buildCanonicalUrl(canonicalOrigin, businessPath);

  const schemaType =
    business.type === 'PHARMACY'
      ? 'Pharmacy'
      : business.type === 'RESTAURANT'
        ? 'Restaurant'
        : 'LocalBusiness';

  const openingHoursSpecification =
    business.hoursVerified && business.hours.length > 0
      ? business.hours
        .filter((h) => !h.isClosed)
        .map((h) => ({
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: `https://schema.org/${SCHEMA_DAY_NAMES[h.dayOfWeek] || 'Monday'}`,
          opens: h.openTime,
          closes: h.closeTime,
        }))
      : undefined;

  const businessNode: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': schemaType,
    '@id': `${businessUrl}#business`,
    name: business.name,
    url: businessUrl,
    description: business.description || business.tagline,
    image: business.heroImageUrl.startsWith('http')
      ? business.heroImageUrl
      : `${canonicalOrigin}${business.heroImageUrl}`,
    telephone: business.phone || undefined,
    email: business.email || undefined,
    address: {
      '@type': 'PostalAddress',
      streetAddress: business.address,
      addressLocality: business.area ? `${business.area}, Osogbo` : 'Osogbo',
      addressRegion: 'Osun State',
      addressCountry: 'NG',
    },
    geo:
      Number.isFinite(business.latitude) && Number.isFinite(business.longitude)
        ? {
          '@type': 'GeoCoordinates',
          latitude: business.latitude,
          longitude: business.longitude,
        }
        : undefined,
    openingHoursSpecification,
    areaServed: {
      '@type': 'City',
      name: 'Osogbo',
    },
    parentOrganization: {
      '@id': `${canonicalOrigin}/#organization`,
    },
  };

  if (business.type === 'RESTAURANT' && menuItems.length > 0) {
    businessNode.servesCuisine = 'Nigerian';
    businessNode.hasMenu = {
      '@type': 'Menu',
      name: `${business.name} Menu`,
      hasMenuItem: menuItems.slice(0, 15).map((item) => ({
        '@type': 'MenuItem',
        name: item.name,
        description: item.description,
        offers: {
          '@type': 'Offer',
          priceCurrency: 'NGN',
          price: (item.priceKobo / 100).toFixed(2),
          availability: item.isAvailable
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock',
        },
      })),
    };
  }

  if (business.type === 'PHARMACY' && pharmacyProducts.length > 0) {
    const eligibleProducts = pharmacyProducts.filter(
      (p) =>
        p.listingStatus === 'ACTIVE' &&
        p.regulatoryClassification !== 'PROHIBITED_CONTROLLED' &&
        p.regulatoryClassification !== 'NOT_APPROVED',
    );
    if (eligibleProducts.length > 0) {
      businessNode.makesOffer = eligibleProducts.slice(0, 15).map((prod) => ({
        '@type': 'Offer',
        itemOffered: {
          '@type': 'Product',
          name: `${prod.name} (${prod.strengthOrPack})`,
          description: prod.description || `${prod.category} available at ${business.name}, ${business.area}, Osogbo.`,
          category: prod.category,
        },
        priceCurrency: 'NGN',
        price:
          prod.indicativePriceKobo !== null && prod.indicativePriceKobo > 0
            ? (prod.indicativePriceKobo / 100).toFixed(2)
            : undefined,
        availability:
          prod.availabilityConfidence === 'PROVIDER_CONFIRMED' && prod.stockQuantity > 0
            ? 'https://schema.org/InStock'
            : 'https://schema.org/LimitedAvailability',
      }));
    }
  }

  const categoryTrail =
    business.type === 'PHARMACY'
      ? { name: 'Pharmacies', path: '/pharmacies' }
      : business.type === 'RESTAURANT'
        ? { name: 'Restaurants', path: '/restaurants' }
        : { name: 'Local Businesses', path: '/businesses' };

  return [
    buildOrganizationSchema(canonicalOrigin),
    businessNode,
    buildBreadcrumbSchema(canonicalOrigin, [
      { name: 'Home', path: '/' },
      categoryTrail,
      { name: business.name, path: businessPath },
    ]),
  ];
}

export function buildArticleSchemas(
  origin: string,
  article: EditorialArticle,
): Record<string, unknown>[] {
  const canonicalOrigin = normalizeCanonicalOrigin(origin);
  const articlePath = `/guides/${encodeURIComponent(article.slug)}`;
  const articleUrl = buildCanonicalUrl(canonicalOrigin, articlePath);
  const imageUrl = article.featuredImageUrl.startsWith('http')
    ? article.featuredImageUrl
    : `${canonicalOrigin}${article.featuredImageUrl}`;

  const schemas: Record<string, unknown>[] = [
    buildOrganizationSchema(canonicalOrigin),
    {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      '@id': `${articleUrl}#article`,
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': articleUrl,
      },
      headline: article.title,
      description: article.metaDescription,
      image: [imageUrl],
      articleSection: article.category,
      keywords: article.keywords.join(', '),
      datePublished: article.publishedAt || article.createdAt,
      dateModified: article.updatedAt,
      inLanguage: 'en-NG',
      author: {
        '@type': 'Person',
        name: article.authorName,
        jobTitle: article.authorRole,
      },
      publisher: {
        '@id': `${canonicalOrigin}/#organization`,
      },
    },
    buildBreadcrumbSchema(canonicalOrigin, [
      { name: 'Home', path: '/' },
      { name: 'Guides', path: '/guides' },
      { name: article.title, path: articlePath },
    ]),
  ];

  const faqSchema = buildFaqSchema(article.faqs);
  if (faqSchema) {
    schemas.push(faqSchema);
  }
  return schemas;
}
