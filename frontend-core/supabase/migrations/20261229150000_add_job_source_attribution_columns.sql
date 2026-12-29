-- Add optional source attribution columns for discovered_jobs (Issue #17 / H-031).
ALTER TABLE public.discovered_jobs
  ADD COLUMN IF NOT EXISTS source_publisher text,
  ADD COLUMN IF NOT EXISTS source_attribution_url text;
