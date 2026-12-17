-- Migration 038: Create chess studies and study chapters schema (Issue #852)
--
-- Supports player-authored studies, opening repertoires, and annotated
-- multi-chapter lessons with fast full-text/tag search and cascading deletes.

-- UP
CREATE TABLE IF NOT EXISTS public.chess_studies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug VARCHAR(160) NOT NULL UNIQUE DEFAULT ('study-' || replace(gen_random_uuid()::text, '-', '')),
  owner_wallet VARCHAR(255) NOT NULL,
  title VARCHAR(160) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility VARCHAR(16) NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'unlisted', 'public')),
  tags TEXT[] NOT NULL DEFAULT '{}',
  chapter_count INTEGER NOT NULL DEFAULT 0 CHECK (chapter_count >= 0),
  views_count INTEGER NOT NULL DEFAULT 0 CHECK (views_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chess_studies_owner_wallet
  ON public.chess_studies (owner_wallet);

CREATE INDEX IF NOT EXISTS idx_chess_studies_visibility_updated_at
  ON public.chess_studies (visibility, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_chess_studies_search_gin
  ON public.chess_studies
  USING GIN (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(description, '')));

CREATE INDEX IF NOT EXISTS idx_chess_studies_tags_gin
  ON public.chess_studies
  USING GIN (tags);

CREATE TABLE IF NOT EXISTS public.study_chapters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  study_id UUID NOT NULL REFERENCES public.chess_studies(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  title VARCHAR(160) NOT NULL,
  initial_fen TEXT NOT NULL DEFAULT 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  orientation VARCHAR(10) NOT NULL DEFAULT 'white'
    CHECK (orientation IN ('white', 'black')),
  move_tree JSONB NOT NULL DEFAULT '{}'::jsonb,
  annotations JSONB NOT NULL DEFAULT '{}'::jsonb,
  pgn TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (study_id, position)
);

CREATE INDEX IF NOT EXISTS idx_study_chapters_study_id
  ON public.study_chapters (study_id);

-- Row-Level Security: private studies and their chapters stay private at the
-- database layer while public/unlisted studies remain discoverable. Supabase
-- exposes auth.jwt() / auth.role() which read the same request.jwt.* settings
-- used below, so these policies behave identically in Supabase and plain
-- PostgreSQL.
ALTER TABLE public.chess_studies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_chapters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chess_studies_select_policy ON public.chess_studies;
DROP POLICY IF EXISTS chess_studies_insert_policy ON public.chess_studies;
DROP POLICY IF EXISTS chess_studies_update_policy ON public.chess_studies;
DROP POLICY IF EXISTS chess_studies_delete_policy ON public.chess_studies;
DROP POLICY IF EXISTS study_chapters_select_policy ON public.study_chapters;
DROP POLICY IF EXISTS study_chapters_write_policy ON public.study_chapters;

CREATE POLICY chess_studies_select_policy ON public.chess_studies
  FOR SELECT
  USING (
    visibility IN ('public', 'unlisted')
    OR owner_wallet = COALESCE(
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
      NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
    )
    OR COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ) = 'service_role'
  );

CREATE POLICY chess_studies_insert_policy ON public.chess_studies
  FOR INSERT
  WITH CHECK (
    owner_wallet = COALESCE(
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
      NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
    )
    OR COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ) = 'service_role'
  );

CREATE POLICY chess_studies_update_policy ON public.chess_studies
  FOR UPDATE
  USING (
    owner_wallet = COALESCE(
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
      NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
    )
    OR COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ) = 'service_role'
  )
  WITH CHECK (
    owner_wallet = COALESCE(
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
      NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
    )
    OR COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ) = 'service_role'
  );

CREATE POLICY chess_studies_delete_policy ON public.chess_studies
  FOR DELETE
  USING (
    owner_wallet = COALESCE(
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
      NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
    )
    OR COALESCE(
      NULLIF(current_setting('request.jwt.claim.role', true), ''),
      NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
    ) = 'service_role'
  );

CREATE POLICY study_chapters_select_policy ON public.study_chapters
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.chess_studies s
      WHERE s.id = study_chapters.study_id
        AND (
          s.visibility IN ('public', 'unlisted')
          OR s.owner_wallet = COALESCE(
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
            NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
          )
          OR COALESCE(
            NULLIF(current_setting('request.jwt.claim.role', true), ''),
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
          ) = 'service_role'
        )
    )
  );

CREATE POLICY study_chapters_write_policy ON public.study_chapters
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.chess_studies s
      WHERE s.id = study_chapters.study_id
        AND (
          s.owner_wallet = COALESCE(
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
            NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
          )
          OR COALESCE(
            NULLIF(current_setting('request.jwt.claim.role', true), ''),
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
          ) = 'service_role'
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.chess_studies s
      WHERE s.id = study_chapters.study_id
        AND (
          s.owner_wallet = COALESCE(
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'wallet_address',
            NULLIF(current_setting('request.jwt.claim.wallet_address', true), '')
          )
          OR COALESCE(
            NULLIF(current_setting('request.jwt.claim.role', true), ''),
            NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
          ) = 'service_role'
        )
    )
  );

-- DOWN
DROP TABLE IF EXISTS public.study_chapters;
DROP TABLE IF EXISTS public.chess_studies;
