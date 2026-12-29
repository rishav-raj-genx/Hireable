-- Structured metadata columns for discovered_jobs (Issue #35 / H-038):
-- separates monthly stipends, annual salaries, unpaid, and undisclosed compensation,
-- and preserves deadline, experience level, field, work mode, and remote eligibility.

ALTER TABLE public.discovered_jobs
  ADD COLUMN IF NOT EXISTS compensation_type text NOT NULL DEFAULT 'undisclosed',
  ADD COLUMN IF NOT EXISTS compensation_currency text,
  ADD COLUMN IF NOT EXISTS compensation_min numeric(12, 2),
  ADD COLUMN IF NOT EXISTS compensation_max numeric(12, 2),
  ADD COLUMN IF NOT EXISTS application_deadline timestamptz,
  ADD COLUMN IF NOT EXISTS experience_level text,
  ADD COLUMN IF NOT EXISTS field text,
  ADD COLUMN IF NOT EXISTS work_mode text,
  ADD COLUMN IF NOT EXISTS remote_eligibility text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'discovered_jobs_compensation_type_check'
      AND conrelid = 'public.discovered_jobs'::regclass
  ) THEN
    ALTER TABLE public.discovered_jobs
      ADD CONSTRAINT discovered_jobs_compensation_type_check
      CHECK (compensation_type IN ('monthly_stipend', 'annual_salary', 'unpaid', 'undisclosed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'discovered_jobs_work_mode_check'
      AND conrelid = 'public.discovered_jobs'::regclass
  ) THEN
    ALTER TABLE public.discovered_jobs
      ADD CONSTRAINT discovered_jobs_work_mode_check
      CHECK (work_mode IS NULL OR work_mode IN ('remote', 'hybrid', 'onsite'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_jobs_application_deadline
  ON public.discovered_jobs(application_deadline)
  WHERE application_deadline IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_jobs_work_mode
  ON public.discovered_jobs(work_mode)
  WHERE work_mode IS NOT NULL;
