import { Router } from 'express';
import type { BusinessType } from '../../shared/types';
import {
  DEFAULT_DISCOVERY_LIMIT,
  getBusinessBySlugOrId,
  listBusinessesPaginated,
  universalSearch,
} from '../services/searchService';
import { NotFoundError } from '../middleware/errorHandler';

export const publicRouter = Router();

publicRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'nitosi-monolith', market: 'Osogbo, Osun State' });
});

publicRouter.get('/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const area = typeof req.query.area === 'string' ? req.query.area : 'All Osogbo';
  const category = typeof req.query.category === 'string' ? (req.query.category as BusinessType | 'ALL') : 'ALL';
  const verifiedOnly = req.query.verifiedOnly === 'true';
  const openNowOnly = req.query.openNowOnly === 'true';

  const results = universalSearch({
    query: q,
    area,
    category,
    verifiedOnly,
    openNowOnly,
    actorRole: req.authUser?.role ?? null,
  });

  res.json(results);
});

const VALID_BUSINESS_TYPES = new Set<BusinessType>(['PHARMACY', 'RESTAURANT', 'LOCAL_BUSINESS']);

publicRouter.get('/businesses', (req, res, next) => {
  try {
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

    const result = listBusinessesPaginated({
      type,
      area,
      verifiedOnly,
      openNowOnly,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_DISCOVERY_LIMIT,
      cursor,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

publicRouter.get('/businesses/:slugOrId', (req, res, next) => {
  const details = getBusinessBySlugOrId(req.params.slugOrId);
  if (!details) {
    next(new NotFoundError('Business profile not found.'));
    return;
  }
  res.json(details);
});
