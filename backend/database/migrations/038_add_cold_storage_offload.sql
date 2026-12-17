-- Track cold-storage offload state for archived games.
ALTER TABLE public.games
  ADD COLUMN IF NOT EXISTS archival_status VARCHAR(20) NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archive_object_key TEXT;

ALTER TABLE public.games
  DROP CONSTRAINT IF EXISTS games_archival_status_check;

ALTER TABLE public.games
  ADD CONSTRAINT games_archival_status_check
  CHECK (archival_status IN ('active', 'archived', 'pending_delete', 'offloaded'));

CREATE INDEX IF NOT EXISTS idx_games_cold_storage_candidates
  ON public.games (archived_at)
  WHERE is_archived = TRUE AND archival_status = 'archived';

COMMENT ON COLUMN public.games.archive_object_key IS
  'S3/R2 object key containing the gzipped NDJSON cold-storage archive for an offloaded game';

-- DOWN
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.games WHERE archival_status = 'offloaded') THEN
    RAISE EXCEPTION 'Restore offloaded games before rolling back cold-storage tracking';
  END IF;
END $$;

DROP INDEX IF EXISTS idx_games_cold_storage_candidates;
ALTER TABLE public.games
  DROP CONSTRAINT IF EXISTS games_archival_status_check;
ALTER TABLE public.games
  ADD CONSTRAINT games_archival_status_check
  CHECK (archival_status IN ('active', 'archived', 'pending_delete'));
ALTER TABLE public.games
  DROP COLUMN IF EXISTS archive_object_key;
