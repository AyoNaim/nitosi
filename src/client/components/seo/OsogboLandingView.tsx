import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, MapPin, Phone, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  buildBreadcrumbSchema,
  buildCollectionPageSchema,
  buildFaqSchema,
  buildOrganizationSchema,
  findOsogboAreaBySlug,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
  OSOGBO_AREA_PAGES,
  PUBLIC_STATIC_PAGE_SEO,
} from '../../../shared/seo';
import { useSeoHead } from '../../lib/seoHead';
import type {
  EditorialArticle,
  PaginatedBusinessesResponse,
  SeoFaqItem,
} from '../../../shared/types';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { VerificationLabel } from '../ui/StatusLabel';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from '../layout/TopBar';

interface OsogboLandingViewProps {
  mode: 'food' | 'pharmacy' | 'area';
  areaSlug?: string | null;
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
  onSelectBusiness: (slug: string) => void;
}

export function OsogboLandingView({
  mode,
  areaSlug,
  onNavigate,
  onSelectBusiness,
}: OsogboLandingViewProps) {
  const areaConfig = mode === 'area' && areaSlug ? findOsogboAreaBySlug(areaSlug) : null;

  const { data, isLoading } = useQuery({
    queryKey: ['seo-landing-businesses', mode, areaConfig?.areaName ?? 'ALL'],
    queryFn: () => {
      const qs = new URLSearchParams({ verifiedOnly: 'true', limit: '20' });
      if (mode === 'food') qs.set('type', 'RESTAURANT');
      if (mode === 'pharmacy') qs.set('type', 'PHARMACY');
      if (mode === 'area' && areaConfig) qs.set('area', areaConfig.areaName);
      return apiFetch<PaginatedBusinessesResponse>(`/api/businesses?${qs.toString()}`);
    },
  });

  // Also load town-wide verified partners when an area corridor is served from nearby Osogbo hubs
  const { data: allTownData } = useQuery({
    queryKey: ['seo-landing-all-osogbo'],
    enabled: mode === 'area',
    queryFn: () => apiFetch<PaginatedBusinessesResponse>('/api/businesses?verifiedOnly=true&limit=20'),
  });

  const { data: guidesData } = useQuery({
    queryKey: ['seo-landing-guides'],
    queryFn: () => apiFetch<{ articles: EditorialArticle[] }>('/api/guides'),
  });

  const directAreaBusinesses = data?.businesses ?? [];
  const displayBusinesses =
    mode === 'area' && directAreaBusinesses.length === 0
      ? allTownData?.businesses ?? []
      : directAreaBusinesses;

  const pageContent = useMemo(() => {
    if (mode === 'food') {
      const meta = PUBLIC_STATIC_PAGE_SEO['/osogbo/food-delivery'];
      const faqs: SeoFaqItem[] = [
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
        {
          question: 'Can I pick up food at the restaurant counter instead?',
          answer:
            'Yes. Select Collection during checkout to pick up your meal directly once the kitchen marks it ready.',
        },
      ];
      return {
        notFound: false,
        canonicalPath: '/osogbo/food-delivery',
        title: meta.title,
        description: meta.description,
        eyebrow: meta.eyebrow,
        h1: meta.h1,
        intro:
          'Order freshly prepared Nigerian dishes—smoky firewood Jollof, pounded yam with egusi, Ofada herb rice, charred suya, and chilled house drinks—from verified kitchens across Osogbo with Paystack and Flutterwave.',
        ogImagePath: '/images/menu_jollof_goat.jpg',
        breadcrumbName: 'Osogbo Food Delivery',
        highlights: [
          'Live Open Now indicators synced with Osogbo WAT kitchen hours',
          'Transparent Naira menu pricing, delivery fees, and itemized receipts',
          'Real-time order updates and Osogbo dispatch tracking',
        ],
        faqs,
      };
    }

    if (mode === 'pharmacy') {
      const meta = PUBLIC_STATIC_PAGE_SEO['/osogbo/pharmacy-delivery'];
      const faqs: SeoFaqItem[] = [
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
        {
          question: 'Are controlled substances available for online purchase?',
          answer:
            'No. Controlled drugs remain strictly blocked from online checkout and delivery under Nigerian regulations.',
        },
      ];
      return {
        notFound: false,
        canonicalPath: '/osogbo/pharmacy-delivery',
        title: meta.title,
        description: meta.description,
        eyebrow: meta.eyebrow,
        h1: meta.h1,
        intro:
          'Find PCN-checked pharmacies across Oke-Fia, Olaiya, and wider Osogbo. Order eligible over-the-counter essentials or send a direct availability enquiry to check cold-chain and prescription items before travelling.',
        ogImagePath: '/images/pharm_oluyole_store.jpg',
        breadcrumbName: 'Osogbo Pharmacy Care',
        highlights: [
          'Verified physical premises photos and superintendent pharmacist records',
          'Direct availability enquiries (ENQ) for specific formulations or strengths',
          'Strict separation of OTC wellness essentials and prescription-verified items',
        ],
        faqs,
      };
    }

    if (!areaConfig) {
      return {
        notFound: true,
        canonicalPath: `/osogbo/area/${areaSlug || 'unknown'}`,
        title: 'Osogbo Delivery Area Not Found | Nítòsí',
        description: 'Explore verified Osogbo delivery corridors on Nítòsí.',
        eyebrow: 'Osogbo Neighbourhoods',
        h1: 'Osogbo area guide not found',
        intro: 'Select one of our active Osogbo corridors below to view verified pharmacies and restaurants.',
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        breadcrumbName: 'Osogbo Areas',
        highlights: [],
        faqs: [],
      };
    }

    return {
      notFound: false,
      canonicalPath: `/osogbo/area/${areaConfig.slug}`,
      title: areaConfig.title,
      description: areaConfig.metaDescription,
      eyebrow: `Osogbo Delivery Corridor · ${areaConfig.areaName}`,
      h1: areaConfig.headline,
      intro: areaConfig.corridorSummary,
      ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
      breadcrumbName: areaConfig.areaName,
      highlights: [
        `Key landmarks covered: ${areaConfig.landmarks.join(', ')}`,
        areaConfig.deliveryNotes,
        'Direct customer support and live dispatch coordination across Osogbo',
      ],
      faqs: areaConfig.faqs,
    };
  }, [areaConfig, areaSlug, mode]);

  const originForSchema =
    (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : NITOSI_DEFAULT_CANONICAL_ORIGIN);

  const schemas = useMemo(() => {
    if (pageContent.notFound) return [];
    const list: Record<string, unknown>[] = [
      buildOrganizationSchema(originForSchema),
      buildCollectionPageSchema(originForSchema, {
        path: pageContent.canonicalPath,
        name: pageContent.title,
        description: pageContent.description,
        businesses: displayBusinesses,
      }),
      buildBreadcrumbSchema(originForSchema, [
        { name: 'Home', path: '/' },
        { name: pageContent.breadcrumbName, path: pageContent.canonicalPath },
      ]),
    ];
    const faqSchema = buildFaqSchema(pageContent.faqs);
    if (faqSchema) list.push(faqSchema);
    return list;
  }, [displayBusinesses, originForSchema, pageContent]);

  useSeoHead({
    title: pageContent.title,
    description: pageContent.description,
    canonicalPath: pageContent.canonicalPath,
    noindex: pageContent.notFound,
    ogImagePath: pageContent.ogImagePath,
    schemas,
  });

  const relevantGuides = (guidesData?.articles ?? []).slice(0, 3);

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-14">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
        <AppLink
          href="/"
          onNavigate={() => onNavigate('home')}
          className="inline-flex items-center gap-1.5 hover:text-[#22221F]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Home</span>
        </AppLink>
        <span aria-hidden="true">/</span>
        <span className="font-medium text-[#22221F]">{pageContent.breadcrumbName}</span>
      </nav>

      <header className="grid grid-cols-1 lg:grid-cols-12 gap-8 border-b border-[#22221F]/12 pb-10">
        <div className="lg:col-span-7 space-y-4">
          <div className="text-xs font-medium text-[#B86B49]">{pageContent.eyebrow}</div>
          <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F] leading-[1.06]">
            {pageContent.h1}
          </h1>
          <p className="text-sm sm:text-base leading-relaxed text-[#45443F] max-w-[60ch]">
            {pageContent.intro}
          </p>

          {pageContent.highlights.length > 0 && (
            <ul className="space-y-2 pt-2 text-xs text-[#22221F]">
              {pageContent.highlights.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 bg-[#B86B49] shrink-0" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-4 pt-3">
            <AppLink
              href={mode === 'food' ? '/restaurants' : '/pharmacies'}
              onNavigate={() => onNavigate(mode === 'food' ? 'restaurants' : 'pharmacies')}
              className="bg-[#22221F] px-5 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors"
            >
              {mode === 'food' ? 'Browse All Kitchens' : 'Browse Verified Pharmacies'}
            </AppLink>
            <AppLink
              href="/guides"
              onNavigate={() => onNavigate('guides')}
              className="border border-[#22221F]/30 px-5 py-3 text-xs font-medium text-[#22221F] hover:border-[#22221F] transition-colors"
            >
              Read Osogbo Delivery Guides
            </AppLink>
          </div>
        </div>

        <div className="lg:col-span-5">
          <ProgressiveImage
            src={pageContent.ogImagePath}
            alt={pageContent.h1}
            aspectClass="aspect-[4/3]"
            priority
          />
        </div>
      </header>

      {(mode === 'pharmacy' || mode === 'area') && (
        <section className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 flex items-start gap-3 text-xs text-[#45443F]">
          <ShieldCheck className="h-4 w-4 text-[#2C4A2B] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            Pharmacy &amp; safety notice: Nítòsí displays verified premises and stock availability
            confirmations from licensed Osogbo pharmacies. Controlled substances remain excluded, and
            Nítòsí does not provide medical diagnoses or replace professional clinical consultation.
          </p>
        </section>
      )}

      {/* Live verified merchants from PostgreSQL */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#22221F]/12 pb-4">
          <div>
            <div className="text-xs font-medium text-[#B86B49]">Live Verified Storefronts</div>
            <h2 className="mt-1 font-editorial text-3xl text-[#22221F]">
              {mode === 'area' && directAreaBusinesses.length === 0 && areaConfig
                ? `Osogbo merchants delivering to ${areaConfig.areaName}`
                : 'Verified Osogbo merchants'}
            </h2>
          </div>
          <AppLink
            href="/businesses"
            onNavigate={() => onNavigate('businesses')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#22221F] hover:text-[#B86B49]"
          >
            <span>Open Full Directory</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </AppLink>
        </div>

        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="h-64 bg-[#E4DFD3] animate-pulse" />
            <div className="h-64 bg-[#E4DFD3] animate-pulse" />
            <div className="h-64 bg-[#E4DFD3] animate-pulse" />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {displayBusinesses.map((biz) => (
              <article key={biz.id} className="flex flex-col border border-[#22221F]/15 bg-[#F5F2EA]">
                <ProgressiveImage
                  src={biz.heroImageUrl}
                  alt={`${biz.name} — ${biz.categoryLabel} in ${biz.area}, Osogbo`}
                  aspectClass="aspect-[4/3]"
                />
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <VerificationLabel
                      status={biz.verificationStatus}
                      hoursVerified={biz.hoursVerified}
                      isOpenNow={biz.isOpenNow}
                    />
                    <div className="text-xs text-[#45443F]">
                      {biz.categoryLabel} · {biz.area}
                    </div>
                    <h3 className="font-editorial text-2xl text-[#22221F]">
                      <AppLink
                        href={`/business/${encodeURIComponent(biz.slug)}`}
                        onNavigate={() => onSelectBusiness(biz.slug)}
                        className="hover:text-[#B86B49]"
                      >
                        {biz.name}
                      </AppLink>
                    </h3>
                    <p className="text-xs text-[#45443F] leading-relaxed">{biz.tagline}</p>
                  </div>
                  <div className="space-y-2 border-t border-[#22221F]/10 pt-3 text-xs text-[#45443F]">
                    <div className="flex items-start gap-2">
                      <MapPin className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#B86B49]" aria-hidden="true" />
                      <span>{biz.address}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="font-mono tabular-nums">{biz.phone}</span>
                    </div>
                    <AppLink
                      href={`/business/${encodeURIComponent(biz.slug)}`}
                      onNavigate={() => onSelectBusiness(biz.slug)}
                      className="mt-2 block w-full text-center bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] transition-colors"
                    >
                      View Storefront
                    </AppLink>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Other Osogbo Corridors */}
      <section className="border-t border-[#22221F]/12 pt-10 space-y-5">
        <h2 className="font-editorial text-2xl text-[#22221F]">Other Osogbo Neighbourhoods</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {OSOGBO_AREA_PAGES.filter((a) => a.slug !== areaConfig?.slug).map((area) => (
            <AppLink
              key={area.slug}
              href={`/osogbo/area/${area.slug}`}
              onNavigate={() => onNavigate('osogbo-area', { slug: area.slug })}
              className="border border-[#22221F]/15 bg-[#F5F2EA] px-4 py-3 text-xs font-medium text-[#22221F] hover:border-[#B86B49] transition-colors"
            >
              {area.areaName}, Osogbo
            </AppLink>
          ))}
        </div>
      </section>

      {/* Visible FAQs matching FAQPage Schema verbatim */}
      {pageContent.faqs.length > 0 && (
        <section className="border-t border-[#22221F]/12 pt-10 space-y-5">
          <h2 className="font-editorial text-3xl text-[#22221F]">Frequently Asked Questions</h2>
          <dl className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
            {pageContent.faqs.map((faq) => (
              <div key={faq.question} className="p-5 space-y-2">
                <dt className="text-sm font-semibold text-[#22221F]">{faq.question}</dt>
                <dd className="text-xs sm:text-sm text-[#45443F] leading-relaxed">{faq.answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {relevantGuides.length > 0 && (
        <section className="border-t border-[#22221F]/12 pt-10 space-y-4">
          <h2 className="font-editorial text-2xl text-[#22221F]">Helpful Osogbo Guides</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {relevantGuides.map((g) => (
              <article key={g.id} className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 space-y-2">
                <div className="text-[11px] font-medium text-[#B86B49]">{g.category}</div>
                <h3 className="font-editorial text-xl text-[#22221F]">
                  <AppLink
                    href={`/guides/${encodeURIComponent(g.slug)}`}
                    onNavigate={() => onNavigate('guide-detail', { slug: g.slug })}
                    className="hover:text-[#B86B49]"
                  >
                    {g.title}
                  </AppLink>
                </h3>
                <p className="text-xs text-[#45443F] line-clamp-2">{g.excerpt}</p>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
