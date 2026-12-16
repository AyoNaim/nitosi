CREATE TABLE IF NOT EXISTS editorial_articles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  meta_description TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'Food delivery',
      'Local restaurants',
      'Pharmacy and medicine delivery',
      'Customer guides',
      'Local guides'
    )
  ),
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sections_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  faq_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_slugs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  featured_image_url TEXT NOT NULL,
  featured_image_alt TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL,
  reading_time_minutes INTEGER NOT NULL DEFAULT 4 CHECK (reading_time_minutes >= 1 AND reading_time_minutes <= 60),
  status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_editorial_articles_status_pub
  ON editorial_articles (status, published_at DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_editorial_articles_category
  ON editorial_articles (category, status);

ALTER TABLE editorial_articles ENABLE ROW LEVEL SECURITY;
