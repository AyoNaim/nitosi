import { Router } from 'express';
import type { BusinessType } from '../../shared/types';
import { getBusinessBySlugOrId, listBusinesses, universalSearch } from '../services/searchService';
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

publicRouter.get('/businesses', (req, res) => {
  const type = typeof req.query.type === 'string' ? (req.query.type as BusinessType) : undefined;
  const area = typeof req.query.area === 'string' ? req.query.area : undefined;
  const verifiedOnly = req.query.verifiedOnly === 'true';
  const openNowOnly = req.query.openNowOnly === 'true';

  const businesses = listBusinesses({ type, area, verifiedOnly, openNowOnly });
  res.json({ businesses });
});

publicRouter.get('/businesses/:slugOrId', (req, res, next) => {
  const details = getBusinessBySlugOrId(req.params.slugOrId);
  if (!details) {
    next(new NotFoundError('Business profile not found.'));
    return;
  }
  res.json(details);
});
