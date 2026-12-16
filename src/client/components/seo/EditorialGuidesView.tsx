import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { EDITORIAL_ARTICLE_CATEGORIES } from '../../../shared/validation';
import {
  buildArticleSchemas,
  buildBreadcrumbSchema,
  buildCollectionPageSchema,
  buildOrganizationSchema,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
  PUBLIC_STATIC_PAGE_SEO,
} from '../../../shared/seo';
import { useSeoHead } from '../../lib/seoHead';
import type { EditorialArticle, EditorialArticleCategory } from '../../../shared/types';
import { ProgressiveImage } from '../ui/ProgressiveImage';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from '../layout/TopBar';

interface EditorialGuidesViewProps {
  slug?: string | null;
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
}

export function EditorialGuidesView({ slug, onNavigate }: EditorialGuidesViewProps) {
  const [selectedCategory, setSelectedCategory] = useState<EditorialArticleCategory | 'ALL'>('ALL');
  const isDetail = Boolean(slug);

  const listQuery = useQuery({
    queryKey: ['editorial-guides-list'],
    enabled: !isDetail,
    queryFn: () => apiFetch<{ articles: EditorialArticle[] }>('/api/guides'),
  });

  const detailQuery = useQuery({
    queryKey: ['editorial-guide-detail', slug],
    enabled: isDetail,
    queryFn: () =>
      apiFetch<{ article: EditorialArticle; relatedArticles: EditorialArticle[] }>(
        `/api/guides/${encodeURIComponent(slug!)}`,
      ),
  });

  const originForSchema =
    (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : NITOSI_DEFAULT_CANONICAL_ORIGIN);

  const seoConfig = useMemo(() => {
    if (!isDetail) {
      const meta = PUBLIC_STATIC_PAGE_SEO['/guides'];
      return {
        title: meta.title,
        description: meta.description,
        canonicalPath: '/guides',
        noindex: false,
        ogType: 'website' as const,
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [
          buildOrganizationSchema(originForSchema),
          buildCollectionPageSchema(originForSchema, {
            path: '/guides',
            name: meta.title,
            description: meta.description,
          }),
          buildBreadcrumbSchema(originForSchema, [
            { name: 'Home', path: '/' },
            { name: 'Guides', path: '/guides' },
          ]),
        ],
      };
    }

    const article = detailQuery.data?.article;
    if (!article) {
      return {
        title: detailQuery.isError ? 'Guide Not Found | Nítòsí' : 'Loading Guide | Nítòsí',
        description: PUBLIC_STATIC_PAGE_SEO['/guides'].description,
        canonicalPath: `/guides/${encodeURIComponent(slug!)}`,
        noindex: detailQuery.isError,
        ogType: 'article' as const,
        ogImagePath: NITOSI_DEFAULT_OG_IMAGE,
        schemas: [],
      };
    }

    return {
      title: `${article.title} | Nítòsí Guides`,
      description: article.metaDescription,
      canonicalPath: `/guides/${encodeURIComponent(article.slug)}`,
      noindex: false,
      ogType: 'article' as const,
      ogImagePath: article.featuredImageUrl,
      schemas: buildArticleSchemas(originForSchema, article),
    };
  }, [detailQuery.data?.article, detailQuery.isError, isDetail, originForSchema, slug]);

  useSeoHead(seoConfig);

  if (!isDetail) {
    const allArticles = listQuery.data?.articles ?? [];
    const filtered =
      selectedCategory === 'ALL'
        ? allArticles
        : allArticles.filter((a) => a.category === selectedCategory);

    const indexMeta = PUBLIC_STATIC_PAGE_SEO['/guides'];

    return (
      <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-10">
        <div className="space-y-4 border-b border-[#22221F]/12 pb-8">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-[#45443F]">
            <AppLink href="/" onNavigate={() => onNavigate('home')} className="hover:text-[#22221F]">
              Home
            </AppLink>
            <span aria-hidden="true">/</span>
            <span className="font-medium text-[#22221F]">Guides</span>
          </nav>

          <div className="text-xs font-medium text-[#B86B49]">{indexMeta.eyebrow}</div>
          <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F]">{indexMeta.h1}</h1>
          <p className="text-sm text-[#45443F] max-w-[60ch]">{indexMeta.description}</p>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={() => setSelectedCategory('ALL')}
              className={`border px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                selectedCategory === 'ALL'
                  ? 'border-[#22221F] bg-[#22221F] text-[#EDE9DF]'
                  : 'border-[#22221F]/20 bg-[#F5F2EA] text-[#45443F] hover:text-[#22221F]'
              }`}
            >
              All Guides
            </button>
            {EDITORIAL_ARTICLE_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`border px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  selectedCategory === cat
                    ? 'border-[#22221F] bg-[#22221F] text-[#EDE9DF]'
                    : 'border-[#22221F]/20 bg-[#F5F2EA] text-[#45443F] hover:text-[#22221F]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {listQuery.isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="h-72 bg-[#E4DFD3] animate-pulse" />
            <div className="h-72 bg-[#E4DFD3] animate-pulse" />
            <div className="h-72 bg-[#E4DFD3] animate-pulse" />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {filtered.map((article) => (
              <article key={article.id} className="border border-[#22221F]/15 bg-[#F5F2EA] flex flex-col">
                <ProgressiveImage
                  src={article.featuredImageUrl}
                  alt={article.featuredImageAlt}
                  aspectClass="aspect-[4/3]"
                />
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div className="space-y-2">
                    <div className="text-[11px] font-medium text-[#B86B49]">
                      {article.category} · {article.readingTimeMinutes} min read
                    </div>
                    <h2 className="font-editorial text-2xl text-[#22221F] leading-snug">
                      <AppLink
                        href={`/guides/${encodeURIComponent(article.slug)}`}
                        onNavigate={() => onNavigate('guide-detail', { slug: article.slug })}
                        className="hover:text-[#B86B49]"
                      >
                        {article.title}
                      </AppLink>
                    </h2>
                    <p className="text-xs text-[#45443F] leading-relaxed">{article.excerpt}</p>
                  </div>
                  <div className="pt-3 border-t border-[#22221F]/10 flex items-center justify-between text-xs">
                    <span className="text-[#45443F]">{article.authorName}</span>
                    <AppLink
                      href={`/guides/${encodeURIComponent(article.slug)}`}
                      onNavigate={() => onNavigate('guide-detail', { slug: article.slug })}
                      className="inline-flex items-center gap-1 font-semibold text-[#22221F] hover:text-[#B86B49]"
                    >
                      <span>Read</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </AppLink>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <div className="mx-auto max-w-[960px] px-5 py-12 sm:px-8 space-y-6">
        <div className="h-10 w-3/4 bg-[#E4DFD3] animate-pulse" />
        <div className="h-72 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data?.article) {
    return (
      <div className="mx-auto max-w-[960px] px-5 py-16 sm:px-8 space-y-4">
        <h1 className="font-editorial text-4xl text-[#22221F]">Editorial guide not found</h1>
        <p className="text-sm text-[#45443F]">
          This article may have moved or is still in editorial review. Browse all published Osogbo guides below.
        </p>
        <AppLink
          href="/guides"
          onNavigate={() => onNavigate('guides')}
          className="inline-flex items-center gap-2 bg-[#22221F] px-5 py-2.5 text-xs font-medium text-[#EDE9DF]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to all guides</span>
        </AppLink>
      </div>
    );
  }

  const { article, relatedArticles } = detailQuery.data;
  const formattedUpdatedDate = new Date(article.updatedAt || article.createdAt).toLocaleDateString('en-NG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return (
    <article className="mx-auto max-w-[960px] px-5 py-10 sm:px-8 space-y-10">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
        <AppLink href="/" onNavigate={() => onNavigate('home')} className="hover:text-[#22221F]">
          Home
        </AppLink>
        <span aria-hidden="true">/</span>
        <AppLink href="/guides" onNavigate={() => onNavigate('guides')} className="hover:text-[#22221F]">
          Guides
        </AppLink>
        <span aria-hidden="true">/</span>
        <span className="font-medium text-[#22221F]">{article.title}</span>
      </nav>

      <header className="space-y-4 border-b border-[#22221F]/12 pb-8">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#B86B49]">
          <span>{article.category}</span>
          <span aria-hidden="true">·</span>
          <span>{article.readingTimeMinutes} min read</span>
          <span aria-hidden="true">·</span>
          <span>Updated {formattedUpdatedDate}</span>
        </div>

        <h1 className="font-editorial text-4xl sm:text-5xl text-[#22221F] leading-[1.06]">
          {article.title}
        </h1>

        <p className="text-base leading-relaxed text-[#45443F]">{article.excerpt}</p>

        <div className="text-xs text-[#45443F] pt-1">
          By <span className="font-semibold text-[#22221F]">{article.authorName}</span> · {article.authorRole}
        </div>
      </header>

      <ProgressiveImage
        src={article.featuredImageUrl}
        alt={article.featuredImageAlt}
        aspectClass="aspect-[16/9]"
        priority
      />

      {article.category === 'Pharmacy and medicine delivery' && (
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 flex items-start gap-3 text-xs text-[#45443F]">
          <ShieldCheck className="h-4 w-4 text-[#2C4A2B] shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            Safety note: This guide explains how Nítòsí coordinates pharmacy stock verification in Osogbo.
            It is not medical advice. Always consult a licensed pharmacist or doctor before starting or changing medication.
          </p>
        </div>
      )}

      <div className="space-y-8">
        {article.sections.map((section) => (
          <section key={section.heading} className="space-y-3">
            <h2 className="font-editorial text-3xl text-[#22221F]">{section.heading}</h2>
            {section.paragraphs.map((p, idx) => (
              <p key={idx} className="text-sm sm:text-base leading-relaxed text-[#22221F]/90">
                {p}
              </p>
            ))}
            {section.bullets && section.bullets.length > 0 && (
              <ul className="space-y-2 pt-1 text-sm text-[#45443F]">
                {section.bullets.map((b) => (
                  <li key={b} className="flex items-start gap-2.5">
                    <span className="mt-2 h-1.5 w-1.5 bg-[#B86B49] shrink-0" aria-hidden="true" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      {article.faqs.length > 0 && (
        <section className="border-t border-[#22221F]/12 pt-8 space-y-4">
          <h2 className="font-editorial text-2xl text-[#22221F]">Common Questions</h2>
          <dl className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA]">
            {article.faqs.map((f) => (
              <div key={f.question} className="p-4 space-y-1.5">
                <dt className="text-sm font-semibold text-[#22221F]">{f.question}</dt>
                <dd className="text-xs sm:text-sm text-[#45443F] leading-relaxed">{f.answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {/* Actionable Conversion Links */}
      <section className="border border-[#22221F]/15 bg-[#22221F] text-[#EDE9DF] p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-editorial text-2xl">Ready to browse verified Osogbo storefronts?</h2>
          <p className="text-xs text-[#EDE9DF]/75">
            Explore verified pharmacies or fresh local kitchens active in Osogbo today.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <AppLink
            href="/pharmacies"
            onNavigate={() => onNavigate('pharmacies')}
            className="bg-[#B86B49] px-4 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#9E5739]"
          >
            Browse Pharmacies
          </AppLink>
          <AppLink
            href="/restaurants"
            onNavigate={() => onNavigate('restaurants')}
            className="border border-[#EDE9DF]/30 px-4 py-2.5 text-xs font-medium text-[#EDE9DF] hover:border-[#EDE9DF]"
          >
            Browse Restaurants
          </AppLink>
        </div>
      </section>

      {relatedArticles.length > 0 && (
        <section className="border-t border-[#22221F]/12 pt-8 space-y-4">
          <h2 className="font-editorial text-2xl text-[#22221F]">Related Osogbo Guides</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {relatedArticles.map((rel) => (
              <article key={rel.id} className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 space-y-2">
                <div className="text-[11px] font-medium text-[#B86B49]">{rel.category}</div>
                <h3 className="font-editorial text-xl text-[#22221F]">
                  <AppLink
                    href={`/guides/${encodeURIComponent(rel.slug)}`}
                    onNavigate={() => onNavigate('guide-detail', { slug: rel.slug })}
                    className="hover:text-[#B86B49]"
                  >
                    {rel.title}
                  </AppLink>
                </h3>
                <p className="text-xs text-[#45443F] line-clamp-2">{rel.excerpt}</p>
              </article>
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
