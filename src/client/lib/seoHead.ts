import { useEffect } from 'react';
import {
  buildCanonicalUrl,
  NITOSI_DEFAULT_CANONICAL_ORIGIN,
  NITOSI_DEFAULT_OG_IMAGE,
} from '../../shared/seo';

export interface ClientSeoConfig {
  title: string;
  description: string;
  canonicalPath: string;
  noindex?: boolean;
  ogType?: 'website' | 'article';
  ogImagePath?: string;
  schemas?: Record<string, unknown>[];
}

function getClientCanonicalOrigin(): string {
  const configured = (import.meta.env.VITE_CANONICAL_SITE_URL as string | undefined)?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return NITOSI_DEFAULT_CANONICAL_ORIGIN;
}

function upsertMetaTag(attrName: 'name' | 'property', attrValue: string, content: string): void {
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string): void {
  let link = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

export function useSeoHead(config: ClientSeoConfig): void {
  const {
    title,
    description,
    canonicalPath,
    noindex = false,
    ogType = 'website',
    ogImagePath = NITOSI_DEFAULT_OG_IMAGE,
    schemas = [],
  } = config;

  const schemasJson = JSON.stringify(schemas);

  useEffect(() => {
    const origin = getClientCanonicalOrigin();
    const canonicalUrl = buildCanonicalUrl(origin, canonicalPath);
    const resolvedOgImage = ogImagePath.startsWith('http')
      ? ogImagePath
      : `${origin}${ogImagePath.startsWith('/') ? '' : '/'}${ogImagePath}`;

    document.title = title;
    upsertCanonicalLink(canonicalUrl);
    upsertMetaTag('name', 'description', description);
    upsertMetaTag(
      'name',
      'robots',
      noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large',
    );
    upsertMetaTag('property', 'og:title', title);
    upsertMetaTag('property', 'og:description', description);
    upsertMetaTag('property', 'og:type', ogType);
    upsertMetaTag('property', 'og:url', canonicalUrl);
    upsertMetaTag('property', 'og:image', resolvedOgImage);
    upsertMetaTag('name', 'twitter:title', title);
    upsertMetaTag('name', 'twitter:description', description);
    upsertMetaTag('name', 'twitter:image', resolvedOgImage);

    // Replace existing SSR or prior SPA schema tags so structured data always matches active route
    document.head
      .querySelectorAll('script[type="application/ld+json"][data-nitosi-schema]')
      .forEach((node) => node.remove());

    const parsedSchemas = JSON.parse(schemasJson) as Record<string, unknown>[];
    if (!noindex && parsedSchemas.length > 0) {
      for (const schema of parsedSchemas) {
        const script = document.createElement('script');
        script.type = 'application/ld+json';
        script.setAttribute('data-nitosi-schema', 'client');
        script.textContent = JSON.stringify(schema);
        document.head.appendChild(script);
      }
    }
  }, [title, description, canonicalPath, noindex, ogType, ogImagePath, schemasJson]);
}
