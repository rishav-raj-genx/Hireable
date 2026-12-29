-- Migration: 20261229180000_job_suppression_metadata.sql
-- Persist moderation suppression metadata on discovered_jobs so hiding a
-- suspicious or retired job records reason/actor/timestamp and prevents
-- refresh, JSearch, or seed upserts from re-publishing or overwriting is_msot_post.
-- Keeps application_tracker rows and notes intact when a job is deleted.

ALTER TABLE public.discovered_jobs
  ADD COLUMN IF NOT EXISTS hidden_reason text,
  ADD COLUMN IF NOT EXISTS hidden_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS hidden_at timestamptz,
  ADD COLUMN IF NOT EXISTS suppressed_from_refresh boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_discovered_jobs_suppressed_from_refresh
  ON public.discovered_jobs(url)
  WHERE suppressed_from_refresh = true;

-- Ensure deleting a discovered_jobs row preserves application_tracker notes/history.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_schema = 'public'
      AND table_name = 'application_tracker'
      AND constraint_name = 'application_tracker_job_id_fkey'
  ) THEN
    ALTER TABLE public.application_tracker
      DROP CONSTRAINT application_tracker_job_id_fkey;
  END IF;
  ALTER TABLE public.application_tracker
    ADD CONSTRAINT application_tracker_job_id_fkey
    FOREIGN KEY (job_id) REFERENCES public.discovered_jobs(id) ON DELETE SET NULL;
END $$;

NOTIFY pgrst, 'reload schema';
