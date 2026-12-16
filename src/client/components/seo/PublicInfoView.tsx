import { useMemo } from 'react';
import { ArrowLeft, Mail, MapPin, Phone, ShieldCheck } from 'lucide-react';
import {
  buildBreadcrumbSchema,
  buildOrganizationSchema,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
  NITOSI_HUB_ADDRESS,
  NITOSI_SUPPORT_EMAIL,
  NITOSI_SUPPORT_PHONE,
  PUBLIC_STATIC_PAGE_SEO,
} from '../../../shared/seo';
import { useSeoHead } from '../../lib/seoHead';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from '../layout/TopBar';

type PublicInfoTopic = 'about' | 'contact' | 'help' | 'privacy' | 'terms' | 'not-found';

interface PublicInfoViewProps {
  topic: PublicInfoTopic;
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
}

export function PublicInfoView({ topic, onNavigate }: PublicInfoViewProps) {
  const path = topic === 'not-found' ? '/404' : `/${topic}`;
  const originForSchema =
    (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : NITOSI_DEFAULT_CANONICAL_ORIGIN);

  const meta =
    topic === 'not-found'
      ? {
          path: '/404',
          title: 'Page Not Found (404) | Nítòsí',
          description:
            'The requested page could not be found on Nítòsí. Browse verified Osogbo pharmacies, local kitchens, and customer guides.',
          h1: 'We could not find that page.',
          eyebrow: '404 · Page Not Found',
        }
      : PUBLIC_STATIC_PAGE_SEO[path];

  const schemas = useMemo(() => {
    if (topic === 'not-found') return [];
    return [
      buildOrganizationSchema(originForSchema),
      buildBreadcrumbSchema(originForSchema, [
        { name: 'Home', path: '/' },
        { name: meta.h1, path: meta.path },
      ]),
    ];
  }, [meta.h1, meta.path, originForSchema, topic]);

  useSeoHead({
    title: meta.title,
    description: meta.description,
    canonicalPath: meta.path,
    noindex: topic === 'not-found',
    ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
    schemas,
  });

  return (
    <div className="mx-auto max-w-[960px] px-5 py-10 sm:px-8 space-y-10">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-[#45443F]">
        <AppLink
          href="/"
          onNavigate={() => onNavigate('home')}
          className="inline-flex items-center gap-1.5 hover:text-[#22221F]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Home</span>
        </AppLink>
        <span aria-hidden="true">/</span>
        <span className="font-medium text-[#22221F]">{meta.h1}</span>
      </nav>

      <header className="space-y-4 border-b border-[#22221F]/12 pb-8">
        <div className="text-xs font-medium text-[#B86B49]">{meta.eyebrow}</div>
        <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F] leading-[1.06]">
          {meta.h1}
        </h1>
        <p className="text-base leading-relaxed text-[#45443F] max-w-[60ch]">{meta.description}</p>
      </header>

      {topic === 'about' && (
        <div className="space-y-8 text-sm sm:text-base leading-relaxed text-[#22221F]/90">
          <section className="space-y-3">
            <h2 className="font-editorial text-3xl text-[#22221F]">Built specifically for Osogbo</h2>
            <p>
              Nítòsí is a local discovery, pharmacy verification, and neighbourhood delivery coordination
              platform serving households across Osogbo, Osun State—including Oke-Fia, Olaiya, Oja Oba,
              Alekuwodo, Dada Estate, Ring Road / Lameco, and Osunjela.
            </p>
            <p>
              Instead of listing unverified sellers, Nítòsí screens pharmacies, kitchens, and local shops
              using physical storefront photographs, street landmarks, verified operating hours, and—for
              pharmacies—Pharmacy Council of Nigeria (PCN) premises references.
            </p>
          </section>
          <section className="space-y-3 border-t border-[#22221F]/12 pt-6">
            <h2 className="font-editorial text-3xl text-[#22221F]">Two ways to access what you need</h2>
            <p>
              Order fresh meals and eligible everyday OTC wellness items online via Paystack, Flutterwave,
              or USSD, or submit a live pharmacy availability enquiry before leaving home so a licensed
              dispensary confirms shelf stock first.
            </p>
          </section>
        </div>
      )}

      {topic === 'contact' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4">
            <h2 className="font-editorial text-2xl text-[#22221F]">Osogbo Support &amp; Dispatch Desk</h2>
            <div className="space-y-3 text-xs sm:text-sm text-[#45443F]">
              <div className="flex items-start gap-2.5">
                <MapPin className="h-4 w-4 text-[#B86B49] shrink-0 mt-0.5" aria-hidden="true" />
                <span>{NITOSI_HUB_ADDRESS}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Mail className="h-4 w-4 text-[#22221F] shrink-0" aria-hidden="true" />
                <a href={`mailto:${NITOSI_SUPPORT_EMAIL}`} className="font-mono underline underline-offset-4">
                  {NITOSI_SUPPORT_EMAIL}
                </a>
              </div>
              <div className="flex items-center gap-2.5">
                <Phone className="h-4 w-4 text-[#22221F] shrink-0" aria-hidden="true" />
                <a href="tel:+2348006486740" className="font-mono underline underline-offset-4">
                  {NITOSI_SUPPORT_PHONE}
                </a>
              </div>
            </div>
            <p className="text-xs text-[#45443F] leading-relaxed">
              Note: Oke-Fia Operations Hub coordinates customer support, merchant verification reviews, and
              dispatch operations; customers collect orders directly from verified pharmacy or kitchen premises.
            </p>
          </div>

          <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4">
            <h2 className="font-editorial text-2xl text-[#22221F]">Onboard an Osogbo Pharmacy or Kitchen</h2>
            <p className="text-xs sm:text-sm text-[#45443F] leading-relaxed">
              Operate a licensed pharmacy, restaurant, or local retail shop in Osogbo? Create a merchant
              account and upload premises verification photos to appear in public discovery.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <AppLink
                href="/register-merchant"
                onNavigate={() => onNavigate('register-merchant')}
                className="bg-[#22221F] px-4 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49]"
              >
                Register a Business
              </AppLink>
              <AppLink
                href="/account"
                onNavigate={() => onNavigate('account')}
                className="border border-[#22221F]/25 px-4 py-2.5 text-xs font-medium text-[#22221F]"
              >
                Open Support Tickets
              </AppLink>
            </div>
          </div>
        </div>
      )}

      {topic === 'help' && (
        <div className="space-y-6 text-sm text-[#22221F]/90">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <section className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-2">
              <h2 className="font-editorial text-2xl">1. Ordering Food &amp; OTC Essentials</h2>
              <p className="text-xs sm:text-sm text-[#45443F] leading-relaxed">
                Select a verified kitchen or pharmacy, choose Delivery or Collection, add clear gate
                landmarks in Osogbo, and pay securely in Naira via Flutterwave or Paystack.
              </p>
            </section>
            <section className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-2">
              <h2 className="font-editorial text-2xl">2. Sending Pharmacy Enquiries</h2>
              <p className="text-xs sm:text-sm text-[#45443F] leading-relaxed">
                Use availability enquiries (ENQ) to verify medicine stock or cold-chain pens directly
                with a pharmacy before travelling. Enquiries stay active for 120 minutes.
              </p>
            </section>
          </div>
          <div>
            <AppLink
              href="/guides"
              onNavigate={() => onNavigate('guides')}
              className="inline-flex items-center gap-2 bg-[#22221F] px-5 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49]"
            >
              Read Full Customer &amp; Neighbourhood Guides
            </AppLink>
          </div>
        </div>
      )}

      {topic === 'privacy' && (
        <div className="space-y-4 text-sm leading-relaxed text-[#22221F]/90">
          <p>
            Nítòsí separates order delivery coordinates and customer contact details from analytics
            events. Pharmacy enquiry details are shared solely with your selected verified dispensary for
            fulfilment and regulatory audit logging.
          </p>
          <p>
            Platform analytics never log customer email addresses, street numbers, phone numbers, or
            sensitive medicine search queries.
          </p>
        </div>
      )}

      {topic === 'terms' && (
        <div className="space-y-4 text-sm leading-relaxed text-[#22221F]/90">
          <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 flex items-start gap-3 text-xs text-[#45443F]">
            <ShieldCheck className="h-4 w-4 text-[#2C4A2B] shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              Controlled substances and unapproved listings remain strictly excluded from checkout and
              local dispatch on Nítòsí in compliance with Nigerian pharmaceutical regulations.
            </p>
          </div>
          <p>
            All verified merchants are responsible for accurate Naira pricing, fresh stock confirmation,
            and valid dispensary supervision. Verified payments are confirmed server-side via gateway
            webhooks prior to order acceptance.
          </p>
        </div>
      )}

      {topic === 'not-found' && (
        <div className="flex flex-wrap gap-3">
          <AppLink
            href="/"
            onNavigate={() => onNavigate('home')}
            className="bg-[#22221F] px-5 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49]"
          >
            Go to Nítòsí Home
          </AppLink>
          <AppLink
            href="/pharmacies"
            onNavigate={() => onNavigate('pharmacies')}
            className="border border-[#22221F]/25 px-5 py-3 text-xs font-medium text-[#22221F]"
          >
            Browse Pharmacies
          </AppLink>
          <AppLink
            href="/restaurants"
            onNavigate={() => onNavigate('restaurants')}
            className="border border-[#22221F]/25 px-5 py-3 text-xs font-medium text-[#22221F]"
          >
            Browse Restaurants
          </AppLink>
        </div>
      )}
    </div>
  );
}
