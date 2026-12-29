-- Migration: 20261229030000_discovered_jobs_freshness_sample_closed.sql
-- Track job freshness, sample/fixture provenance, and closed/expiry states on discovered_jobs
-- without silently defaulting missing timestamps or publication status to live values.

ALTER TABLE public.discovered_jobs
  ADD COLUMN IF NOT EXISTS last_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_sample boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE public.discovered_jobs
  ALTER COLUMN posted_at DROP DEFAULT,
  ALTER COLUMN publication_status SET DEFAULT 'unpublished';

ALTER TABLE public.discovered_jobs
  DROP CONSTRAINT IF EXISTS discovered_jobs_publication_status_check;

ALTER TABLE public.discovered_jobs
  ADD CONSTRAINT discovered_jobs_publication_status_check
  CHECK (publication_status IN ('published', 'unpublished', 'closed', 'retired'));

CREATE INDEX IF NOT EXISTS idx_discovered_jobs_freshness
  ON public.discovered_jobs(publication_status, is_sample, last_checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_discovered_jobs_expires_at
  ON public.discovered_jobs(expires_at)
  WHERE expires_at IS NOT NULL;

NOTIFY pgrst, 'reload schema';
