import { Router } from 'express';
import type { BusinessType, EditorialArticleCategory } from '../../shared/types';
import { EDITORIAL_ARTICLE_CATEGORIES } from '../../shared/validation';
import { checkDatabaseHealth } from '../db/client';
import {
  DEFAULT_DISCOVERY_LIMIT,
  getBusinessBySlugOrId,
  listBusinessesPaginated,
  universalSearch,
} from '../services/searchService';
import {
  getEditorialArticleBySlug,
  getRelatedEditorialArticles,
  listEditorialArticles,
} from '../services/editorialService';
import { asyncHandler, NotFoundError } from '../middleware/errorHandler';

export const publicRouter = Router();

publicRouter.get(
  '/health',
  asyncHandler(async (_req, res) => {
    const dbHealth = await checkDatabaseHealth();
    res.json({
      status: 'ok',
      ok: dbHealth.ok,
      database: 'postgresql',
      latencyMs: dbHealth.latencyMs,
      service: 'nitosi-monolith',
      market: 'Osogbo, Osun State',
    });
  }),
);

publicRouter.get(
  '/search',
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const area = typeof req.query.area === 'string' ? req.query.area : 'All Osogbo';
    const category = typeof req.query.category === 'string' ? (req.query.category as BusinessType | 'ALL') : 'ALL';
    const verifiedOnly = req.query.verifiedOnly === 'true';
    const openNowOnly = req.query.openNowOnly === 'true';

    const results = await universalSearch({
      query: q,
      area,
      category,
      verifiedOnly,
      openNowOnly,
      actorRole: req.authUser?.role ?? null,
    });

    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.json(results);
  }),
);

const VALID_BUSINESS_TYPES = new Set<BusinessType>(['PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS']);

publicRouter.get(
  '/businesses',
  asyncHandler(async (req, res) => {
    const rawType = typeof req.query.type === 'string' ? req.query.type : undefined;
    const type = rawType && VALID_BUSINESS_TYPES.has(rawType as BusinessType) ? (rawType as BusinessType) : undefined;
    const area = typeof req.query.area === 'string' ? req.query.area : undefined;
    const verifiedOnly = req.query.verifiedOnly === 'true';
    const openNowOnly = req.query.openNowOnly === 'true';
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor.trim() ? req.query.cursor.trim() : null;
    const parsedLimit =
      typeof req.query.limit === 'string' && req.query.limit.trim() !== ''
        ? Number.parseInt(req.query.limit, 10)
        : DEFAULT_DISCOVERY_LIMIT;

    const result = await listBusinessesPaginated({
      type,
      area,
      verifiedOnly,
      openNowOnly,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_DISCOVERY_LIMIT,
      cursor,
    });
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    res.json(result);
  }),
);

publicRouter.get(
  '/businesses/:slugOrId',
  asyncHandler(async (req, res) => {
    const details = await getBusinessBySlugOrId(String(req.params.slugOrId));
    if (!details) {
      throw new NotFoundError('Business profile not found.');
    }
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    res.json(details);
  }),
);

const VALID_EDITORIAL_CATEGORIES = new Set<string>(EDITORIAL_ARTICLE_CATEGORIES);

publicRouter.get(
  '/guides',
  asyncHandler(async (req, res) => {
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    const category =
      rawCategory && VALID_EDITORIAL_CATEGORIES.has(rawCategory)
        ? (rawCategory as EditorialArticleCategory)
        : 'ALL';
    const articles = await listEditorialArticles({ category, includeDrafts: false, limit: 50 });
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({ articles });
  }),
);

publicRouter.get(
  '/guides/:slug',
  asyncHandler(async (req, res) => {
    const article = await getEditorialArticleBySlug(String(req.params.slug), { includeDrafts: false });
    if (!article) {
      throw new NotFoundError('Editorial guide not found.');
    }
    const relatedArticles = await getRelatedEditorialArticles(article, 3);
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({ article, relatedArticles });
  }),
);
