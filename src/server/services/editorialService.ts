import crypto from 'node:crypto';
import { getDb, toInt, toIso, toIsoOrNull } from '../db/client';
import type {
  AuthUser,
  EditorialArticle,
  EditorialArticleCategory,
  EditorialArticleSection,
  EditorialArticleStatus,
  SeoFaqItem,
} from '../../shared/types';
import { ConflictError, NotFoundError } from '../middleware/errorHandler';
import { recordAuditLog } from './adminService';

function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function mapEditorialRow(row: Record<string, unknown>): EditorialArticle {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    metaDescription: String(row.meta_description),
    excerpt: String(row.excerpt),
    category: row.category as EditorialArticleCategory,
    tags: parseJsonArray<string>(row.tags_json),
    keywords: parseJsonArray<string>(row.keywords_json),
    sections: parseJsonArray<EditorialArticleSection>(row.sections_json),
    faqs: parseJsonArray<SeoFaqItem>(row.faq_json),
    relatedSlugs: parseJsonArray<string>(row.related_slugs_json),
    featuredImageUrl: String(row.featured_image_url),
    featuredImageAlt: String(row.featured_image_alt),
    authorName: String(row.author_name),
    authorRole: String(row.author_role),
    readingTimeMinutes: toInt(row.reading_time_minutes, 4),
    status: row.status as EditorialArticleStatus,
    publishedAt: toIsoOrNull(row.published_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listEditorialArticles(options?: {
  category?: EditorialArticleCategory | 'ALL';
  includeDrafts?: boolean;
  limit?: number;
}): Promise<EditorialArticle[]> {
  const db = getDb();
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (!options?.includeDrafts) {
    clauses.push("status = 'PUBLISHED'");
  }
  if (options?.category && options.category !== 'ALL') {
    params.push(options.category);
    clauses.push(`category = $${params.length}`);
  }

  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
  params.push(limit);

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db.query(
    `SELECT *
     FROM editorial_articles
     ${whereSql}
     ORDER BY COALESCE(published_at, created_at) DESC, updated_at DESC
     LIMIT $${params.length}`,
    params,
  );

  return res.rows.map((r) => mapEditorialRow(r));
}

export async function getEditorialArticleBySlug(
  slug: string,
  options?: { includeDrafts?: boolean },
): Promise<EditorialArticle | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;

  const db = getDb();
  const row = await db.queryOne(
    `SELECT * FROM editorial_articles WHERE LOWER(slug) = $1 LIMIT 1`,
    [cleanSlug],
  );
  if (!row) return null;

  const article = mapEditorialRow(row);
  if (!options?.includeDrafts && article.status !== 'PUBLISHED') {
    return null;
  }
  return article;
}

export async function getRelatedEditorialArticles(
  article: EditorialArticle,
  limit = 3,
): Promise<EditorialArticle[]> {
  const allPublished = await listEditorialArticles({ includeDrafts: false, limit: 40 });
  const others = allPublished.filter((a) => a.slug !== article.slug);
  const bySlug = new Map(others.map((a) => [a.slug, a]));
  const picked: EditorialArticle[] = [];

  for (const rel of article.relatedSlugs) {
    const match = bySlug.get(rel);
    if (match && !picked.some((p) => p.slug === match.slug)) {
      picked.push(match);
    }
  }

  for (const candidate of others) {
    if (picked.length >= limit) break;
    if (candidate.category === article.category && !picked.some((p) => p.slug === candidate.slug)) {
      picked.push(candidate);
    }
  }

  for (const candidate of others) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => p.slug === candidate.slug)) {
      picked.push(candidate);
    }
  }

  return picked.slice(0, limit);
}

export async function upsertEditorialArticle(
  actor: AuthUser,
  input: {
    slug: string;
    title: string;
    metaDescription: string;
    excerpt: string;
    category: EditorialArticleCategory;
    tags: string[];
    keywords: string[];
    sections: EditorialArticleSection[];
    faqs: SeoFaqItem[];
    relatedSlugs: string[];
    featuredImageUrl: string;
    featuredImageAlt: string;
    authorName: string;
    authorRole: string;
    readingTimeMinutes: number;
    status: EditorialArticleStatus;
  },
  existingId?: string,
  requestId?: string | null,
): Promise<EditorialArticle> {
  const db = getDb();
  const cleanSlug = input.slug.trim().toLowerCase();
  const now = new Date().toISOString();

  const conflictRow = await db.queryOne<{ id: string }>(
    'SELECT id FROM editorial_articles WHERE LOWER(slug) = $1 LIMIT 1',
    [cleanSlug],
  );
  if (conflictRow && conflictRow.id !== existingId) {
    throw new ConflictError(`An article with slug "${cleanSlug}" already exists.`);
  }

  const targetId = existingId || crypto.randomUUID();
  const existingRow = existingId
    ? await db.queryOne('SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1', [existingId])
    : null;
  if (existingId && !existingRow) {
    throw new NotFoundError('Editorial article not found.');
  }

  const existingPublishedAt = existingRow ? toIsoOrNull(existingRow.published_at) : null;
  const publishedAt =
    input.status === 'PUBLISHED' ? existingPublishedAt || now : existingPublishedAt;

  if (existingRow) {
    await db.execute(
      `UPDATE editorial_articles
       SET slug = $1,
           title = $2,
           meta_description = $3,
           excerpt = $4,
           category = $5,
           tags_json = $6::jsonb,
           keywords_json = $7::jsonb,
           sections_json = $8::jsonb,
           faq_json = $9::jsonb,
           related_slugs_json = $10::jsonb,
           featured_image_url = $11,
           featured_image_alt = $12,
           author_name = $13,
           author_role = $14,
           reading_time_minutes = $15,
           status = $16,
           published_at = $17,
           updated_at = $18
       WHERE id = $19`,
      [
        cleanSlug,
        input.title,
        input.metaDescription,
        input.excerpt,
        input.category,
        JSON.stringify(input.tags),
        JSON.stringify(input.keywords),
        JSON.stringify(input.sections),
        JSON.stringify(input.faqs),
        JSON.stringify(input.relatedSlugs),
        input.featuredImageUrl,
        input.featuredImageAlt,
        input.authorName,
        input.authorRole,
        input.readingTimeMinutes,
        input.status,
        publishedAt,
        now,
        targetId,
      ],
    );
  } else {
    await db.execute(
      `INSERT INTO editorial_articles (
        id, slug, title, meta_description, excerpt, category,
        tags_json, keywords_json, sections_json, faq_json, related_slugs_json,
        featured_image_url, featured_image_alt, author_name, author_role,
        reading_time_minutes, status, published_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb,
        $12, $13, $14, $15,
        $16, $17, $18, $19, $20
      )`,
      [
        targetId,
        cleanSlug,
        input.title,
        input.metaDescription,
        input.excerpt,
        input.category,
        JSON.stringify(input.tags),
        JSON.stringify(input.keywords),
        JSON.stringify(input.sections),
        JSON.stringify(input.faqs),
        JSON.stringify(input.relatedSlugs),
        input.featuredImageUrl,
        input.featuredImageAlt,
        input.authorName,
        input.authorRole,
        input.readingTimeMinutes,
        input.status,
        publishedAt,
        now,
        now,
      ],
    );
  }

  await recordAuditLog({
    actor,
    action: existingRow ? 'ADMIN_EDITORIAL_UPDATED' : 'ADMIN_EDITORIAL_CREATED',
    entityType: 'EDITORIAL_ARTICLE',
    entityId: targetId,
    requestId,
    details: `${existingRow ? 'Updated' : 'Created'} guide "${cleanSlug}" (${input.status}).`,
  });

  const saved = await db.queryOne('SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1', [targetId]);
  return mapEditorialRow(saved!);
}

export async function updateEditorialArticleStatus(
  actor: AuthUser,
  id: string,
  status: EditorialArticleStatus,
  requestId?: string | null,
): Promise<EditorialArticle> {
  const db = getDb();
  const existing = await db.queryOne('SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1', [id]);
  if (!existing) {
    throw new NotFoundError('Editorial article not found.');
  }
  const now = new Date().toISOString();
  const publishedAt =
    status === 'PUBLISHED' ? toIsoOrNull(existing.published_at) || now : toIsoOrNull(existing.published_at);

  await db.execute(
    `UPDATE editorial_articles
     SET status = $1, published_at = $2, updated_at = $3
     WHERE id = $4`,
    [status, publishedAt, now, id],
  );

  await recordAuditLog({
    actor,
    action: 'ADMIN_EDITORIAL_STATUS_CHANGED',
    entityType: 'EDITORIAL_ARTICLE',
    entityId: id,
    requestId,
    details: `Set guide "${String(existing.slug)}" status to ${status}.`,
  });

  const updated = await db.queryOne('SELECT * FROM editorial_articles WHERE id = $1 LIMIT 1', [id]);
  return mapEditorialRow(updated!);
}
