-- Replace UNIQUE(student_id, company, role) with partial identity indexes:
--   1. Job-linked rows: unique per (student_id, job_id) when job_id IS NOT NULL.
--   2. Manual rows: unique per (student_id, normalized company, normalized role) when job_id IS NULL.

UPDATE public.application_tracker
SET job_id = NULL
WHERE job_id IS NOT NULL AND btrim(job_id) = '';

-- Losslessly merge any pre-existing duplicate job-linked rows before adding the unique index.
WITH ranked AS (
  SELECT
    id,
    student_id,
    job_id,
    url,
    applied_at,
    follow_up_date,
    notes,
    ROW_NUMBER() OVER (
      PARTITION BY student_id, job_id
      ORDER BY
        CASE lower(status)
          WHEN 'rejected' THEN 5
          WHEN 'offer' THEN 4
          WHEN 'interview' THEN 3
          WHEN 'interviewing' THEN 3
          WHEN 'shortlisted' THEN 2
          WHEN 'applied' THEN 1
          ELSE 0
        END DESC,
        updated_at DESC NULLS LAST,
        created_at ASC NULLS LAST,
        id ASC
    ) AS rn
  FROM public.application_tracker
  WHERE job_id IS NOT NULL
),
merged AS (
  SELECT
    (array_agg(id ORDER BY rn))[1] AS keep_id,
    (array_agg(url ORDER BY rn) FILTER (WHERE url IS NOT NULL AND btrim(url) <> ''))[1] AS merged_url,
    MIN(applied_at) AS merged_applied_at,
    (array_agg(follow_up_date ORDER BY rn) FILTER (WHERE follow_up_date IS NOT NULL))[1] AS merged_follow_up_date,
    string_agg(DISTINCT btrim(notes), E'\n\n') FILTER (WHERE notes IS NOT NULL AND btrim(notes) <> '') AS merged_notes
  FROM ranked
  GROUP BY student_id, job_id
  HAVING COUNT(*) > 1
)
UPDATE public.application_tracker AS t
SET
  url = COALESCE(NULLIF(btrim(t.url), ''), m.merged_url),
  applied_at = COALESCE(t.applied_at, m.merged_applied_at),
  follow_up_date = COALESCE(t.follow_up_date, m.merged_follow_up_date),
  notes = COALESCE(m.merged_notes, t.notes)
FROM merged AS m
WHERE t.id = m.keep_id;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY student_id, job_id
      ORDER BY
        CASE lower(status)
          WHEN 'rejected' THEN 5
          WHEN 'offer' THEN 4
          WHEN 'interview' THEN 3
          WHEN 'interviewing' THEN 3
          WHEN 'shortlisted' THEN 2
          WHEN 'applied' THEN 1
          ELSE 0
        END DESC,
        updated_at DESC NULLS LAST,
        created_at ASC NULLS LAST,
        id ASC
    ) AS rn
  FROM public.application_tracker
  WHERE job_id IS NOT NULL
)
DELETE FROM public.application_tracker AS t
USING ranked AS r
WHERE t.id = r.id AND r.rn > 1;

-- Losslessly merge any pre-existing duplicate manual rows before adding the unique index.
WITH ranked AS (
  SELECT
    id,
    student_id,
    lower(regexp_replace(btrim(company), '\s+', ' ', 'g')) AS norm_company,
    lower(regexp_replace(btrim(role), '\s+', ' ', 'g')) AS norm_role,
    url,
    applied_at,
    follow_up_date,
    notes,
    ROW_NUMBER() OVER (
      PARTITION BY
        student_id,
        lower(regexp_replace(btrim(company), '\s+', ' ', 'g')),
        lower(regexp_replace(btrim(role), '\s+', ' ', 'g'))
      ORDER BY
        CASE lower(status)
          WHEN 'rejected' THEN 5
          WHEN 'offer' THEN 4
          WHEN 'interview' THEN 3
          WHEN 'interviewing' THEN 3
          WHEN 'shortlisted' THEN 2
          WHEN 'applied' THEN 1
          ELSE 0
        END DESC,
        updated_at DESC NULLS LAST,
        created_at ASC NULLS LAST,
        id ASC
    ) AS rn
  FROM public.application_tracker
  WHERE job_id IS NULL
),
merged AS (
  SELECT
    (array_agg(id ORDER BY rn))[1] AS keep_id,
    (array_agg(url ORDER BY rn) FILTER (WHERE url IS NOT NULL AND btrim(url) <> ''))[1] AS merged_url,
    MIN(applied_at) AS merged_applied_at,
    (array_agg(follow_up_date ORDER BY rn) FILTER (WHERE follow_up_date IS NOT NULL))[1] AS merged_follow_up_date,
    string_agg(DISTINCT btrim(notes), E'\n\n') FILTER (WHERE notes IS NOT NULL AND btrim(notes) <> '') AS merged_notes
  FROM ranked
  GROUP BY student_id, norm_company, norm_role
  HAVING COUNT(*) > 1
)
UPDATE public.application_tracker AS t
SET
  url = COALESCE(NULLIF(btrim(t.url), ''), m.merged_url),
  applied_at = COALESCE(t.applied_at, m.merged_applied_at),
  follow_up_date = COALESCE(t.follow_up_date, m.merged_follow_up_date),
  notes = COALESCE(m.merged_notes, t.notes)
FROM merged AS m
WHERE t.id = m.keep_id;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY
        student_id,
        lower(regexp_replace(btrim(company), '\s+', ' ', 'g')),
        lower(regexp_replace(btrim(role), '\s+', ' ', 'g'))
      ORDER BY
        CASE lower(status)
          WHEN 'rejected' THEN 5
          WHEN 'offer' THEN 4
          WHEN 'interview' THEN 3
          WHEN 'interviewing' THEN 3
          WHEN 'shortlisted' THEN 2
          WHEN 'applied' THEN 1
          ELSE 0
        END DESC,
        updated_at DESC NULLS LAST,
        created_at ASC NULLS LAST,
        id ASC
    ) AS rn
  FROM public.application_tracker
  WHERE job_id IS NULL
)
DELETE FROM public.application_tracker AS t
USING ranked AS r
WHERE t.id = r.id AND r.rn > 1;

-- Drop any UNIQUE(student_id, company, role) constraint regardless of generated name.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'application_tracker'
      AND c.contype = 'u'
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) = ARRAY['student_id', 'company', 'role']
  LOOP
    EXECUTE format('ALTER TABLE public.application_tracker DROP CONSTRAINT IF EXISTS %I', constraint_name);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_app_tracker_student_job_unique
  ON public.application_tracker (student_id, job_id)
  WHERE job_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_app_tracker_student_manual_unique
  ON public.application_tracker (
    student_id,
    lower(regexp_replace(btrim(company), '\s+', ' ', 'g')),
    lower(regexp_replace(btrim(role), '\s+', ' ', 'g'))
  )
  WHERE job_id IS NULL;

NOTIFY pgrst, 'reload schema';
