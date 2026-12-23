ALTER TABLE chess_studies ADD COLUMN IF NOT EXISTS forked_from_id UUID REFERENCES chess_studies(id) ON DELETE SET NULL;
ALTER TABLE chess_studies ADD COLUMN IF NOT EXISTS views_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chess_studies ADD COLUMN IF NOT EXISTS search_vector TSVECTOR GENERATED ALWAYS AS (
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(description, '')), 'B')
) STORED;
CREATE INDEX IF NOT EXISTS idx_chess_studies_public_search ON chess_studies USING GIN(search_vector) WHERE visibility = 'public';
CREATE INDEX IF NOT EXISTS idx_chess_studies_forked_from ON chess_studies(forked_from_id);
