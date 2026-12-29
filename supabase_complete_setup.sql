-- ====================================================================
-- SUPABASE COMPLETE UNIFIED SQL BOOTSTRAP
-- Placement Readiness Copilot / Hireable
--
-- Authoritative migration chain: frontend-core/supabase/migrations/
-- Prefer `supabase db push` when using the Supabase CLI.
-- Use this single idempotent SQL file when bootstrapping or repairing
-- a database directly in the Supabase SQL Editor (PG17-compatible).
--
-- Deprecated alternate files (do not use):
--   - frontend-core/src/db/schema.sql
--   - automation-and-job-discovery/src/db/schema.sql
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ────────────────────────────────────────────────────────────────────
-- 1. PROFILES TABLE (Student & Admin/Faculty Roles)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  display_name text NOT NULL,
  name text,
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  target_role text,
  target_locations text[] NOT NULL DEFAULT '{}',
  skills text[] NOT NULL DEFAULT '{}',
  projects jsonb NOT NULL DEFAULT '[]'::jsonb,
  co_curricular jsonb,
  github_username text,
  github_handle text,
  leetcode_url text,
  coding_profile_url text,
  linkedin_url text,
  linkedin_text text,
  resume_pdf_path text,
  linkedin_pdf_path text,
  scores jsonb DEFAULT '{}'::jsonb,
  interview_credits integer NOT NULL DEFAULT 3 CHECK (interview_credits >= 0),
  is_premium boolean NOT NULL DEFAULT false,
  onboarding_completed_at timestamptz,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS target_role text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS target_locations text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS skills text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS projects jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS co_curricular jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS github_username text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS github_handle text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS leetcode_url text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS coding_profile_url text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS linkedin_url text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS linkedin_text text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS resume_pdf_path text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS linkedin_pdf_path text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS scores jsonb DEFAULT '{}'::jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS interview_credits integer DEFAULT 3;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_premium boolean DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.profiles SET interview_credits = 3 WHERE interview_credits IS NULL;
UPDATE public.profiles SET is_premium = false WHERE is_premium IS NULL;

ALTER TABLE public.profiles
  ALTER COLUMN interview_credits SET DEFAULT 3,
  ALTER COLUMN interview_credits SET NOT NULL,
  ALTER COLUMN is_premium SET DEFAULT false,
  ALTER COLUMN is_premium SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_projects_array_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_projects_array_check
      CHECK (jsonb_typeof(projects) = 'array');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_co_curricular_object_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_co_curricular_object_check
      CHECK (co_curricular IS NULL OR jsonb_typeof(co_curricular) = 'object');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_interview_credits_nonnegative'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_interview_credits_nonnegative
      CHECK (interview_credits >= 0);
  END IF;
END $$;

UPDATE public.profiles
SET
  name = COALESCE(name, display_name),
  github_handle = COALESCE(github_handle, github_username)
WHERE name IS NULL OR github_handle IS NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_leetcode_url ON public.profiles(leetcode_url) WHERE leetcode_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_github_username ON public.profiles(github_username) WHERE github_username IS NOT NULL;

-- Profile provisioning & safety triggers
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, display_name, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.email, ''),
    COALESCE(NULLIF(NEW.raw_user_meta_data->>'display_name', ''), split_part(COALESCE(NEW.email, ''), '@', 1), 'Student'),
    'student'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

CREATE OR REPLACE FUNCTION public.prevent_client_role_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Only the service role may change profile roles';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_profile_role_change ON public.profiles;
CREATE TRIGGER prevent_profile_role_change
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_client_role_change();

CREATE OR REPLACE FUNCTION public.sync_profile_name_and_github_handle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.name IS NULL OR NEW.name = '' THEN
    NEW.name := NEW.display_name;
  END IF;
  IF NEW.display_name IS NULL OR NEW.display_name = '' THEN
    NEW.display_name := COALESCE(NEW.name, split_part(NEW.email, '@', 1));
  END IF;
  IF NEW.github_handle IS NULL OR NEW.github_handle = '' THEN
    NEW.github_handle := NEW.github_username;
  END IF;
  IF NEW.github_username IS NULL OR NEW.github_username = '' THEN
    NEW.github_username := NEW.github_handle;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_profile_name_and_github_handle ON public.profiles;
CREATE TRIGGER trg_sync_profile_name_and_github_handle
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.sync_profile_name_and_github_handle();

CREATE OR REPLACE FUNCTION public.protect_profile_entitlements()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.role() <> 'service_role'
    AND (
      NEW.interview_credits IS DISTINCT FROM OLD.interview_credits
      OR NEW.is_premium IS DISTINCT FROM OLD.is_premium
    )
  THEN
    RAISE EXCEPTION 'Interview entitlements may only be changed by the service role'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_entitlements ON public.profiles;
CREATE TRIGGER trg_protect_profile_entitlements
  BEFORE UPDATE OF interview_credits, is_premium ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_entitlements();

CREATE OR REPLACE FUNCTION public.is_msot_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_msot_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_msot_admin() TO authenticated;

-- ────────────────────────────────────────────────────────────────────
-- 2. CANDIDATE PROFILE REVIEWS
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.candidate_profile_reviews (
  student_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  result jsonb,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_candidate_profile_reviews_status
  ON public.candidate_profile_reviews(status, updated_at DESC);

-- ────────────────────────────────────────────────────────────────────
-- 3. READINESS SCORES
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.readiness_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id text NOT NULL UNIQUE,
  total_score numeric(5, 2) NOT NULL CHECK (total_score BETWEEN 0 AND 100),
  readiness_level text NOT NULL CHECK (
    readiness_level IN ('Not ready', 'Almost ready', 'Placement ready')
  ),
  breakdown jsonb NOT NULL,
  top_actions jsonb NOT NULL,
  raw_inputs jsonb NOT NULL DEFAULT '{}'::jsonb,
  algorithm_version text NOT NULL DEFAULT 'v1.0.0',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.readiness_scores ADD COLUMN IF NOT EXISTS algorithm_version text NOT NULL DEFAULT 'v1.0.0';

CREATE INDEX IF NOT EXISTS idx_readiness_student ON public.readiness_scores(student_id);
CREATE INDEX IF NOT EXISTS idx_readiness_level ON public.readiness_scores(readiness_level);

-- ────────────────────────────────────────────────────────────────────
-- 4. INTERVIEW SESSIONS (LiveKit Mock Interviews, Evidence & Audits)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.interview_sessions (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_id text NOT NULL DEFAULT auth.uid()::text,
  livekit_room_name text NOT NULL,
  target_role text NOT NULL,
  job_id text,
  resume_id text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  room_metadata jsonb,
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN ('created', 'in_progress', 'completed', 'abandoned', 'error')
  ),
  result jsonb,
  transcript jsonb NOT NULL DEFAULT '[]'::jsonb,
  code_history text,
  viva_scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  contract_version text GENERATED ALWAYS AS (result->>'contract_version') STORED,
  interview_score numeric(5, 2) GENERATED ALWAYS AS (NULLIF(result->>'interview_score', '')::numeric) STORED,
  audio_url text,
  original_ai_score numeric(5, 2),
  score_override_reason text,
  score_overridden_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  score_overridden_by_name text,
  score_overridden_at timestamptz,
  admin_score numeric(5, 2),
  admin_feedback text,
  admin_scored_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  admin_scored_by_name text,
  admin_scored_at timestamptz,
  credit_consumed_at timestamptz,
  credit_committed_at timestamptz,
  credit_released_at timestamptz,
  parent_interview_id text REFERENCES public.interview_sessions(id) ON DELETE SET NULL,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS student_id text DEFAULT auth.uid()::text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS transcript jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS code_history text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS viva_scores jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS contract_version text GENERATED ALWAYS AS (result->>'contract_version') STORED;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS interview_score numeric(5, 2) GENERATED ALWAYS AS (NULLIF(result->>'interview_score', '')::numeric) STORED;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS audio_url text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS original_ai_score numeric(5, 2);
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS score_override_reason text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS score_overridden_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS score_overridden_by_name text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS score_overridden_at timestamptz;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS admin_score numeric(5, 2);
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS admin_feedback text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS admin_scored_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS admin_scored_by_name text;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS admin_scored_at timestamptz;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS credit_consumed_at timestamptz;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS credit_committed_at timestamptz;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS credit_released_at timestamptz;
ALTER TABLE public.interview_sessions ADD COLUMN IF NOT EXISTS parent_interview_id text REFERENCES public.interview_sessions(id) ON DELETE SET NULL;

UPDATE public.interview_sessions SET student_id = user_id::text WHERE student_id IS NULL AND user_id IS NOT NULL;
UPDATE public.interview_sessions SET status = 'in_progress' WHERE status = 'active';
UPDATE public.interview_sessions SET status = 'error' WHERE status IN ('failed', 'cancelled');

ALTER TABLE public.interview_sessions ALTER COLUMN student_id SET NOT NULL;

ALTER TABLE public.interview_sessions
  DROP CONSTRAINT IF EXISTS interview_sessions_transcript_array_check,
  DROP CONSTRAINT IF EXISTS interview_sessions_viva_scores_object_check,
  DROP CONSTRAINT IF EXISTS interview_sessions_status_check,
  DROP CONSTRAINT IF EXISTS interview_sessions_admin_score_range_check,
  DROP CONSTRAINT IF EXISTS interview_sessions_admin_feedback_required_check;

ALTER TABLE public.interview_sessions
  ADD CONSTRAINT interview_sessions_transcript_array_check
    CHECK (jsonb_typeof(transcript) = 'array'),
  ADD CONSTRAINT interview_sessions_viva_scores_object_check
    CHECK (jsonb_typeof(viva_scores) = 'object'),
  ADD CONSTRAINT interview_sessions_status_check
    CHECK (status IN ('created', 'in_progress', 'completed', 'abandoned', 'error')),
  ADD CONSTRAINT interview_sessions_admin_score_range_check
    CHECK (admin_score IS NULL OR admin_score BETWEEN 0 AND 100),
  ADD CONSTRAINT interview_sessions_admin_feedback_required_check
    CHECK (admin_score IS NULL OR length(trim(COALESCE(admin_feedback, ''))) > 0);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_interview_sessions_user_profile'
      AND conrelid = 'public.interview_sessions'::regclass
  ) THEN
    ALTER TABLE public.interview_sessions
      ADD CONSTRAINT fk_interview_sessions_user_profile
      FOREIGN KEY (user_id) REFERENCES public.profiles(id)
      ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_interview_sessions_user_id ON public.interview_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_student_created ON public.interview_sessions(student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_status ON public.interview_sessions(status);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_admin_scored_at
  ON public.interview_sessions(admin_scored_at DESC)
  WHERE admin_score IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_interview_sessions_parent_interview_id
  ON public.interview_sessions(parent_interview_id)
  WHERE parent_interview_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_interview_sessions_open_reservations
  ON public.interview_sessions(status, credit_consumed_at)
  WHERE credit_consumed_at IS NOT NULL
    AND credit_committed_at IS NULL
    AND credit_released_at IS NULL;

-- Protect interview evidence, faculty audit fields, and credit lifecycle fields from client writes.
CREATE OR REPLACE FUNCTION public.check_interview_session_client_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin')
     OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.result IS DISTINCT FROM OLD.result
     OR NEW.transcript IS DISTINCT FROM OLD.transcript
     OR NEW.code_history IS DISTINCT FROM OLD.code_history
     OR NEW.viva_scores IS DISTINCT FROM OLD.viva_scores THEN
    RAISE EXCEPTION 'Clients cannot modify interview evidence directly.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.admin_score IS DISTINCT FROM OLD.admin_score
     OR NEW.admin_feedback IS DISTINCT FROM OLD.admin_feedback
     OR NEW.admin_scored_by IS DISTINCT FROM OLD.admin_scored_by
     OR NEW.admin_scored_by_name IS DISTINCT FROM OLD.admin_scored_by_name
     OR NEW.admin_scored_at IS DISTINCT FROM OLD.admin_scored_at
     OR NEW.original_ai_score IS DISTINCT FROM OLD.original_ai_score
     OR NEW.score_override_reason IS DISTINCT FROM OLD.score_override_reason
     OR NEW.score_overridden_by IS DISTINCT FROM OLD.score_overridden_by
     OR NEW.score_overridden_by_name IS DISTINCT FROM OLD.score_overridden_by_name
     OR NEW.score_overridden_at IS DISTINCT FROM OLD.score_overridden_at THEN
    RAISE EXCEPTION 'Clients cannot modify faculty audit fields directly.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.credit_consumed_at IS DISTINCT FROM OLD.credit_consumed_at
     OR NEW.credit_committed_at IS DISTINCT FROM OLD.credit_committed_at
     OR NEW.credit_released_at IS DISTINCT FROM OLD.credit_released_at
     OR NEW.parent_interview_id IS DISTINCT FROM OLD.parent_interview_id THEN
    RAISE EXCEPTION 'Clients cannot modify interview credit lifecycle fields directly.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Only the interview backend may complete a session.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'Clients cannot modify completed_at directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_interview_session_result ON public.interview_sessions;
CREATE TRIGGER trg_protect_interview_session_result
  BEFORE UPDATE ON public.interview_sessions
  FOR EACH ROW EXECUTE FUNCTION public.check_interview_session_client_update();

-- ────────────────────────────────────────────────────────────────────
-- 5. INTERVIEW SCORE OVERRIDES (Faculty Audit Log)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.interview_score_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  interview_id text NOT NULL REFERENCES public.interview_sessions(id) ON DELETE CASCADE,
  previous_score numeric(5, 2) NOT NULL CHECK (previous_score BETWEEN 0 AND 100),
  override_score numeric(5, 2) NOT NULL CHECK (override_score BETWEEN 0 AND 100),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  faculty_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  faculty_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_interview_score_overrides_interview
  ON public.interview_score_overrides(interview_id, created_at DESC);

-- ────────────────────────────────────────────────────────────────────
-- 6. PROJECT LIVE CHECKS
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.project_live_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id text NOT NULL,
  project_name text,
  project_url text NOT NULL,
  status_code integer,
  is_live boolean NOT NULL DEFAULT false,
  load_time_ms integer,
  mobile_friendly boolean DEFAULT false,
  screenshot_url text,
  console_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  network_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  content_evaluation jsonb NOT NULL DEFAULT '{}'::jsonb,
  quality_score numeric(5, 2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_live_checks_student
  ON public.project_live_checks(student_id, created_at DESC);

-- ────────────────────────────────────────────────────────────────────
-- 7. DISCOVERED JOBS (Structured Metadata, Freshness & MSOT Posts)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.discovered_jobs (
  id text PRIMARY KEY,
  student_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  company text NOT NULL,
  location text,
  url text NOT NULL UNIQUE,
  source text NOT NULL,
  description text,
  required_skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  matched_skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  relevance_score numeric(5, 2) NOT NULL DEFAULT 0,
  match_reason text,
  is_remote boolean NOT NULL DEFAULT false,
  job_type text NOT NULL DEFAULT 'internship/entry-level',
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (
    employment_type IN ('full_time', 'part_time', 'contract', 'internship')
  ),
  compensation_type text NOT NULL DEFAULT 'undisclosed' CHECK (
    compensation_type IN ('monthly_stipend', 'annual_salary', 'unpaid', 'undisclosed')
  ),
  compensation_currency text,
  compensation_min numeric(12, 2),
  compensation_max numeric(12, 2),
  application_deadline timestamptz,
  experience_level text,
  field text,
  work_mode text CHECK (work_mode IS NULL OR work_mode IN ('remote', 'hybrid', 'onsite')),
  remote_eligibility text,
  source_publisher text,
  source_attribution_url text,
  publication_status text NOT NULL DEFAULT 'unpublished' CHECK (
    publication_status IN ('published', 'unpublished', 'closed', 'retired')
  ),
  boolean_matched boolean DEFAULT false,
  is_msot_post boolean NOT NULL DEFAULT false,
  is_sample boolean NOT NULL DEFAULT false,
  posted_at timestamptz,
  last_checked_at timestamptz,
  closed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS student_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS required_skills jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS employment_type text NOT NULL DEFAULT 'full_time';
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS compensation_type text NOT NULL DEFAULT 'undisclosed';
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS compensation_currency text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS compensation_min numeric(12, 2);
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS compensation_max numeric(12, 2);
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS application_deadline timestamptz;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS experience_level text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS field text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS work_mode text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS remote_eligibility text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS source_publisher text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS source_attribution_url text;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS publication_status text NOT NULL DEFAULT 'unpublished';
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS boolean_matched boolean DEFAULT false;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS is_msot_post boolean NOT NULL DEFAULT false;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS is_sample boolean NOT NULL DEFAULT false;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.discovered_jobs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.discovered_jobs
  ALTER COLUMN posted_at DROP DEFAULT,
  ALTER COLUMN publication_status SET DEFAULT 'unpublished';

ALTER TABLE public.discovered_jobs
  DROP CONSTRAINT IF EXISTS discovered_jobs_employment_type_check,
  DROP CONSTRAINT IF EXISTS discovered_jobs_compensation_type_check,
  DROP CONSTRAINT IF EXISTS discovered_jobs_work_mode_check,
  DROP CONSTRAINT IF EXISTS discovered_jobs_publication_status_check;

ALTER TABLE public.discovered_jobs
  ADD CONSTRAINT discovered_jobs_employment_type_check
    CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'internship')),
  ADD CONSTRAINT discovered_jobs_compensation_type_check
    CHECK (compensation_type IN ('monthly_stipend', 'annual_salary', 'unpaid', 'undisclosed')),
  ADD CONSTRAINT discovered_jobs_work_mode_check
    CHECK (work_mode IS NULL OR work_mode IN ('remote', 'hybrid', 'onsite')),
  ADD CONSTRAINT discovered_jobs_publication_status_check
    CHECK (publication_status IN ('published', 'unpublished', 'closed', 'retired'));

CREATE INDEX IF NOT EXISTS idx_discovered_jobs_student_id ON public.discovered_jobs(student_id);
CREATE INDEX IF NOT EXISTS idx_jobs_relevance ON public.discovered_jobs(relevance_score DESC);
CREATE INDEX IF NOT EXISTS idx_discovered_jobs_freshness
  ON public.discovered_jobs(publication_status, is_sample, last_checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_discovered_jobs_expires_at
  ON public.discovered_jobs(expires_at)
  WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_application_deadline
  ON public.discovered_jobs(application_deadline)
  WHERE application_deadline IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_work_mode
  ON public.discovered_jobs(work_mode)
  WHERE work_mode IS NOT NULL;

-- ────────────────────────────────────────────────────────────────────
-- 8. APPLICATION TRACKER (Mixed Case Statuses + Partial Unique Indexes)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.application_tracker (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id text NOT NULL,
  job_id text REFERENCES public.discovered_jobs(id) ON DELETE SET NULL,
  company text NOT NULL,
  role text NOT NULL,
  url text,
  status text NOT NULL DEFAULT 'Saved' CHECK (
    status IN (
      'Saved', 'Applied', 'Shortlisted', 'Interview', 'Offer', 'Rejected',
      'saved', 'applied', 'shortlisted', 'interview', 'interviewing', 'offer', 'rejected'
    )
  ),
  applied_at timestamptz,
  follow_up_date timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.application_tracker ADD COLUMN IF NOT EXISTS follow_up_date timestamptz;

ALTER TABLE public.application_tracker
  DROP CONSTRAINT IF EXISTS application_tracker_status_check;

ALTER TABLE public.application_tracker
  ADD CONSTRAINT application_tracker_status_check CHECK (
    status IN (
      'Saved', 'Applied', 'Shortlisted', 'Interview', 'Offer', 'Rejected',
      'saved', 'applied', 'shortlisted', 'interview', 'interviewing', 'offer', 'rejected'
    )
  );

CREATE INDEX IF NOT EXISTS idx_app_tracker_student ON public.application_tracker(student_id, status);
CREATE INDEX IF NOT EXISTS idx_app_tracker_follow_up ON public.application_tracker(follow_up_date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_tracker_student_job_unique
  ON public.application_tracker(student_id, job_id)
  WHERE job_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_tracker_student_manual_unique
  ON public.application_tracker(
    student_id,
    lower(regexp_replace(btrim(company), '\s+', ' ', 'g')),
    lower(regexp_replace(btrim(role), '\s+', ' ', 'g'))
  )
  WHERE job_id IS NULL;

-- ────────────────────────────────────────────────────────────────────
-- 9. MSOT JOB AUDIT LOGS & STUDENT NOTIFICATIONS
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.msot_job_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id text NOT NULL,
  action text NOT NULL CHECK (
    action IN ('created', 'updated', 'published', 'unpublished', 'retired', 'restored', 'deleted')
  ),
  previous_status text,
  next_status text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  summary text NOT NULL,
  changes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_msot_job_audit_logs_created_at
  ON public.msot_job_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msot_job_audit_logs_job_id
  ON public.msot_job_audit_logs(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.student_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  job_id text REFERENCES public.discovered_jobs(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (
    kind IN (
      'msot_job_published',
      'msot_job_updated',
      'msot_job_unpublished',
      'msot_job_retired',
      'msot_job_restored',
      'msot_job_deleted'
    )
  ),
  title text NOT NULL,
  message text NOT NULL,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_notifications_student_created
  ON public.student_notifications(student_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.check_student_notification_client_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role', 'supabase_admin')
     OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.job_id IS DISTINCT FROM OLD.job_id
     OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.message IS DISTINCT FROM OLD.message
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Students may only mark notifications as read.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_student_notification_update ON public.student_notifications;
CREATE TRIGGER enforce_student_notification_update
  BEFORE UPDATE ON public.student_notifications
  FOR EACH ROW EXECUTE FUNCTION public.check_student_notification_client_update();

-- ────────────────────────────────────────────────────────────────────
-- 10. OPTIONAL LEGACY COMPATIBILITY OBJECTS (Automation Worker Fallback)
-- ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.mock_interview_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id text NOT NULL,
  attempt_number integer NOT NULL DEFAULT 1,
  interview_score numeric(5, 2) NOT NULL CHECK (interview_score >= 0.0 AND interview_score <= 100.0),
  technical_score numeric(5, 2) DEFAULT 0.0,
  communication_score numeric(5, 2) DEFAULT 0.0,
  behavioral_score numeric(5, 2) DEFAULT 0.0,
  strengths jsonb DEFAULT '[]'::jsonb,
  weak_areas jsonb DEFAULT '[]'::jsonb,
  feedback_notes text,
  transcript jsonb NOT NULL DEFAULT '[]'::jsonb,
  mode text DEFAULT 'hosted_api' CHECK (mode IN ('hosted_api', 'ollama_local')),
  duration_minutes integer DEFAULT 30,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mock_interview_student ON public.mock_interview_results(student_id);
CREATE INDEX IF NOT EXISTS idx_mock_interview_student_created ON public.mock_interview_results(student_id, created_at DESC);

-- ────────────────────────────────────────────────────────────────────
-- 11. ROW LEVEL SECURITY (RLS) POLICIES
-- ────────────────────────────────────────────────────────────────────
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.candidate_profile_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.readiness_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interview_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interview_score_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_live_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovered_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.application_tracker ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.msot_job_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mock_interview_results ENABLE ROW LEVEL SECURITY;

-- Profiles
DROP POLICY IF EXISTS "select_own_profile" ON public.profiles;
CREATE POLICY "select_own_profile" ON public.profiles FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "insert_own_profile" ON public.profiles;
CREATE POLICY "insert_own_profile" ON public.profiles FOR INSERT TO authenticated WITH CHECK (auth.uid() = id AND role = 'student');

DROP POLICY IF EXISTS "update_own_profile" ON public.profiles;
CREATE POLICY "update_own_profile" ON public.profiles FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "delete_own_profile" ON public.profiles;
CREATE POLICY "delete_own_profile" ON public.profiles FOR DELETE TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "service_role_manage_profiles" ON public.profiles;
DROP POLICY IF EXISTS "Service role full access profiles" ON public.profiles;
CREATE POLICY "Service role full access profiles" ON public.profiles FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Candidate profile reviews
DROP POLICY IF EXISTS "Students can read own profile review" ON public.candidate_profile_reviews;
CREATE POLICY "Students can read own profile review" ON public.candidate_profile_reviews FOR SELECT TO authenticated USING (auth.uid() = student_id);

DROP POLICY IF EXISTS "Students can delete own candidate profile reviews" ON public.candidate_profile_reviews;
CREATE POLICY "Students can delete own candidate profile reviews" ON public.candidate_profile_reviews FOR DELETE TO authenticated USING (auth.uid() = student_id);

DROP POLICY IF EXISTS "Service role manages profile reviews" ON public.candidate_profile_reviews;
CREATE POLICY "Service role manages profile reviews" ON public.candidate_profile_reviews FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Readiness scores
DROP POLICY IF EXISTS "Students can read own readiness scores" ON public.readiness_scores;
CREATE POLICY "Students can read own readiness scores" ON public.readiness_scores FOR SELECT TO authenticated USING (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Students can delete own readiness scores" ON public.readiness_scores;
CREATE POLICY "Students can delete own readiness scores" ON public.readiness_scores FOR DELETE TO authenticated USING (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Service role full access readiness_scores" ON public.readiness_scores;
CREATE POLICY "Service role full access readiness_scores" ON public.readiness_scores FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Interview sessions (explicit text casts to avoid uuid = text on PG17)
DROP POLICY IF EXISTS "Students can only view their own interviews" ON public.interview_sessions;
DROP POLICY IF EXISTS "Students can read own interview sessions" ON public.interview_sessions;
DROP POLICY IF EXISTS "select_own_interview_sessions" ON public.interview_sessions;
CREATE POLICY "select_own_interview_sessions" ON public.interview_sessions FOR SELECT TO authenticated USING (auth.uid() = user_id OR auth.uid()::text = student_id::text);

DROP POLICY IF EXISTS "MSOT admins can read interview sessions" ON public.interview_sessions;
CREATE POLICY "MSOT admins can read interview sessions" ON public.interview_sessions FOR SELECT TO authenticated USING (public.is_msot_admin());

DROP POLICY IF EXISTS "Students can insert own interview sessions" ON public.interview_sessions;
DROP POLICY IF EXISTS "insert_own_interview_sessions" ON public.interview_sessions;
CREATE POLICY "insert_own_interview_sessions" ON public.interview_sessions FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Students can update own interview sessions" ON public.interview_sessions;
DROP POLICY IF EXISTS "update_own_interview_sessions" ON public.interview_sessions;
CREATE POLICY "update_own_interview_sessions" ON public.interview_sessions FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id AND status IN ('created', 'in_progress', 'completed', 'abandoned', 'error'));

DROP POLICY IF EXISTS "Students can delete own interview sessions" ON public.interview_sessions;
CREATE POLICY "Students can delete own interview sessions" ON public.interview_sessions FOR DELETE TO authenticated USING (auth.uid()::text = student_id::text OR auth.uid() = user_id);

DROP POLICY IF EXISTS "Service role full access interview_sessions" ON public.interview_sessions;
CREATE POLICY "Service role full access interview_sessions" ON public.interview_sessions FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Interview score overrides
DROP POLICY IF EXISTS "MSOT admins can read score overrides" ON public.interview_score_overrides;
CREATE POLICY "MSOT admins can read score overrides" ON public.interview_score_overrides FOR SELECT TO authenticated USING (public.is_msot_admin());

DROP POLICY IF EXISTS "Service role full access interview_score_overrides" ON public.interview_score_overrides;
CREATE POLICY "Service role full access interview_score_overrides" ON public.interview_score_overrides FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Project live checks
DROP POLICY IF EXISTS "Students can read own live checks" ON public.project_live_checks;
CREATE POLICY "Students can read own live checks" ON public.project_live_checks FOR SELECT TO authenticated USING (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Students can delete own live checks" ON public.project_live_checks;
CREATE POLICY "Students can delete own live checks" ON public.project_live_checks FOR DELETE TO authenticated USING (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Service role full access project_live_checks" ON public.project_live_checks;
CREATE POLICY "Service role full access project_live_checks" ON public.project_live_checks FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Discovered jobs
DROP POLICY IF EXISTS "Users can view their own matched jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Authenticated users can read discovered jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Students can manage own discovered jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Students view personal matches and MSOT posts" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Students view published matches and MSOT posts" ON public.discovered_jobs;
CREATE POLICY "Students view published matches and MSOT posts" ON public.discovered_jobs FOR SELECT TO authenticated
  USING (
    (publication_status = 'published' AND (student_id::text = auth.uid()::text OR student_id IS NULL OR is_msot_post = true))
    OR public.is_msot_admin()
  );

DROP POLICY IF EXISTS "MSOT admins can insert jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "MSOT admins can update jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "MSOT admins can delete jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "MSOT admins can manage discovered jobs" ON public.discovered_jobs;
CREATE POLICY "MSOT admins can manage discovered jobs" ON public.discovered_jobs FOR ALL TO authenticated
  USING (public.is_msot_admin())
  WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Service role full access discovered_jobs" ON public.discovered_jobs;
CREATE POLICY "Service role full access discovered_jobs" ON public.discovered_jobs FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Application tracker
DROP POLICY IF EXISTS "Students can manage own applications" ON public.application_tracker;
CREATE POLICY "Students can manage own applications" ON public.application_tracker FOR ALL TO authenticated
  USING (auth.uid()::text = student_id)
  WITH CHECK (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Students can delete own applications" ON public.application_tracker;
CREATE POLICY "Students can delete own applications" ON public.application_tracker FOR DELETE TO authenticated
  USING (auth.uid()::text = student_id);

DROP POLICY IF EXISTS "Service role full access application_tracker" ON public.application_tracker;
CREATE POLICY "Service role full access application_tracker" ON public.application_tracker FOR ALL TO service_role USING (true) WITH CHECK (true);

-- MSOT job audit logs
DROP POLICY IF EXISTS "MSOT admins can read job audit logs" ON public.msot_job_audit_logs;
CREATE POLICY "MSOT admins can read job audit logs" ON public.msot_job_audit_logs FOR SELECT TO authenticated USING (public.is_msot_admin());

DROP POLICY IF EXISTS "MSOT admins can insert job audit logs" ON public.msot_job_audit_logs;
CREATE POLICY "MSOT admins can insert job audit logs" ON public.msot_job_audit_logs FOR INSERT TO authenticated WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Service role full access msot_job_audit_logs" ON public.msot_job_audit_logs;
CREATE POLICY "Service role full access msot_job_audit_logs" ON public.msot_job_audit_logs FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Student notifications
DROP POLICY IF EXISTS "Students can read own notifications" ON public.student_notifications;
CREATE POLICY "Students can read own notifications" ON public.student_notifications FOR SELECT TO authenticated
  USING (student_id = auth.uid() OR public.is_msot_admin());

DROP POLICY IF EXISTS "MSOT admins can insert student notifications" ON public.student_notifications;
CREATE POLICY "MSOT admins can insert student notifications" ON public.student_notifications FOR INSERT TO authenticated
  WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Students can mark own notifications read" ON public.student_notifications;
CREATE POLICY "Students can mark own notifications read" ON public.student_notifications FOR UPDATE TO authenticated
  USING (student_id = auth.uid())
  WITH CHECK (student_id = auth.uid());

DROP POLICY IF EXISTS "Service role full access student_notifications" ON public.student_notifications;
CREATE POLICY "Service role full access student_notifications" ON public.student_notifications FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Optional legacy mock_interview_results
DROP POLICY IF EXISTS "Students can delete own mock results" ON public.mock_interview_results;
CREATE POLICY "Students can delete own mock results" ON public.mock_interview_results FOR DELETE TO authenticated
  USING (auth.uid()::text = student_id::text);

DROP POLICY IF EXISTS "Service role full access mock_interview_results" ON public.mock_interview_results;
CREATE POLICY "Service role full access mock_interview_results" ON public.mock_interview_results FOR ALL TO service_role USING (true) WITH CHECK (true);

-- ────────────────────────────────────────────────────────────────────
-- 12. RPC FUNCTIONS
-- ────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_user_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  calling_user_id uuid;
BEGIN
  calling_user_id := auth.uid();
  IF calling_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Storage objects are purged through the Storage API by DELETE /api/profile/delete
  -- before calling this RPC (Supabase blocks direct SQL deletes on storage.objects).
  DELETE FROM public.readiness_scores WHERE student_id = calling_user_id::text;
  DELETE FROM public.project_live_checks WHERE student_id = calling_user_id::text;
  DELETE FROM public.application_tracker WHERE student_id = calling_user_id::text;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'mock_interview_results'
  ) THEN
    EXECUTE 'DELETE FROM public.mock_interview_results WHERE student_id::text = $1'
    USING calling_user_id::text;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'candidate_profile_reviews'
  ) THEN
    DELETE FROM public.candidate_profile_reviews WHERE student_id = calling_user_id;
  END IF;

  DELETE FROM public.interview_sessions
  WHERE user_id = calling_user_id OR student_id::text = calling_user_id::text;

  DELETE FROM public.profiles WHERE id = calling_user_id;
  DELETE FROM auth.users WHERE id = calling_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;

CREATE OR REPLACE FUNCTION public.override_interview_score(
  p_interview_id text,
  p_override_score numeric,
  p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ai_score numeric(5, 2);
  v_previous_effective_score numeric(5, 2);
  v_faculty_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_msot_admin() THEN
    RAISE EXCEPTION 'Administrative permission required' USING ERRCODE = '42501';
  END IF;

  IF p_override_score IS NULL OR p_override_score < 0 OR p_override_score > 100 THEN
    RAISE EXCEPTION 'Override score must be between 0 and 100' USING ERRCODE = '22023';
  END IF;

  IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'Faculty feedback is required' USING ERRCODE = '22023';
  END IF;

  SELECT interview_score, COALESCE(admin_score, interview_score)
  INTO v_ai_score, v_previous_effective_score
  FROM public.interview_sessions
  WHERE id = p_interview_id AND status = 'completed'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Completed interview not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_ai_score IS NULL THEN
    RAISE EXCEPTION 'AI interview score not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(NULLIF(display_name, ''), NULLIF(email, ''), 'MSOT Staff')
  INTO v_faculty_name
  FROM public.profiles
  WHERE id = auth.uid();

  UPDATE public.interview_sessions
  SET
    admin_score = round(p_override_score, 2),
    admin_feedback = trim(p_reason),
    admin_scored_by = auth.uid(),
    admin_scored_by_name = COALESCE(v_faculty_name, 'MSOT Staff'),
    admin_scored_at = now(),
    original_ai_score = COALESCE(original_ai_score, v_ai_score),
    score_override_reason = trim(p_reason),
    score_overridden_by = auth.uid(),
    score_overridden_by_name = COALESCE(v_faculty_name, 'MSOT Staff'),
    score_overridden_at = now()
  WHERE id = p_interview_id;

  INSERT INTO public.interview_score_overrides (
    interview_id,
    previous_score,
    override_score,
    reason,
    faculty_id,
    faculty_name
  ) VALUES (
    p_interview_id,
    v_previous_effective_score,
    round(p_override_score, 2),
    trim(p_reason),
    auth.uid(),
    COALESCE(v_faculty_name, 'MSOT Staff')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.override_interview_score(text, numeric, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.override_interview_score(text, numeric, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.override_interview_score(text, numeric, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_countable_logical_interview(
  p_status text,
  p_config jsonb,
  p_result jsonb,
  p_parent_interview_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT
    COALESCE(lower(btrim(p_status)), '') = 'completed'
    AND COALESCE(lower(btrim(p_result->>'session_status')), '') NOT IN ('abandoned', 'cancelled', 'canceled', 'failed')
    AND COALESCE(lower(btrim(p_result->>'is_abandoned')), 'false') <> 'true'
    AND NULLIF(btrim(COALESCE(p_parent_interview_id, p_config->>'parent_interview_id', '')), '') IS NULL
    AND (
      COALESCE(lower(btrim(p_config->>'standalone')), 'false') = 'true'
      OR (
        COALESCE(lower(btrim(p_config->>'type')), '') <> 'coding'
        AND COALESCE(btrim(p_config->>'round'), '') <> '2'
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.count_completed_logical_interviews(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  completed_count integer;
BEGIN
  IF auth.role() <> 'service_role' AND auth.uid() IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'Not authorized to count interviews for another user' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*)::integer
  INTO completed_count
  FROM public.interview_sessions
  WHERE (user_id = p_user_id OR student_id::text = p_user_id::text)
    AND public.is_countable_logical_interview(status, config, result, parent_interview_id);

  RETURN COALESCE(completed_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.count_completed_logical_interviews(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.count_completed_logical_interviews(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.count_completed_logical_interviews(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.count_completed_logical_interviews(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.consume_interview_credit(
  p_user_id uuid,
  p_interview_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  remaining_credits integer;
  consumed_at timestamptz;
  session_status text;
  released_at timestamptz;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT credit_consumed_at, status, credit_released_at
  INTO consumed_at, session_status, released_at
  FROM public.interview_sessions
  WHERE id = p_interview_id
    AND (user_id = p_user_id OR student_id::text = p_user_id::text)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(lower(btrim(session_status)), '') IN ('error', 'abandoned', 'cancelled', 'canceled', 'failed')
     OR released_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot reserve a credit for an inactive interview session' USING ERRCODE = 'P0003';
  END IF;

  IF consumed_at IS NOT NULL THEN
    SELECT interview_credits INTO remaining_credits FROM public.profiles WHERE id = p_user_id;
    RETURN remaining_credits;
  END IF;

  UPDATE public.profiles
  SET interview_credits = interview_credits - 1
  WHERE id = p_user_id
    AND is_premium = false
    AND interview_credits > 0
  RETURNING interview_credits INTO remaining_credits;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No interview credits available' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.interview_sessions SET credit_consumed_at = now() WHERE id = p_interview_id;
  RETURN remaining_credits;
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_interview_credit(
  p_user_id uuid,
  p_interview_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  session_row public.interview_sessions%ROWTYPE;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO session_row
  FROM public.interview_sessions
  WHERE id = p_interview_id
    AND (user_id = p_user_id OR student_id::text = p_user_id::text)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.is_countable_logical_interview(
    session_row.status,
    session_row.config,
    session_row.result,
    session_row.parent_interview_id
  ) THEN
    RETURN false;
  END IF;

  IF session_row.credit_committed_at IS NOT NULL
     OR session_row.credit_released_at IS NOT NULL
     OR session_row.credit_consumed_at IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.interview_sessions SET credit_committed_at = now() WHERE id = p_interview_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_interview_credit(
  p_user_id uuid,
  p_interview_id text,
  p_reason text DEFAULT 'error'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  session_row public.interview_sessions%ROWTYPE;
  remaining_credits integer;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO session_row
  FROM public.interview_sessions
  WHERE id = p_interview_id
    AND (user_id = p_user_id OR student_id::text = p_user_id::text)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT interview_credits INTO remaining_credits FROM public.profiles WHERE id = p_user_id;

  IF session_row.credit_consumed_at IS NULL
     OR session_row.credit_committed_at IS NOT NULL
     OR session_row.credit_released_at IS NOT NULL THEN
    RETURN remaining_credits;
  END IF;

  IF public.is_countable_logical_interview(
    session_row.status,
    session_row.config,
    session_row.result,
    session_row.parent_interview_id
  ) THEN
    RETURN remaining_credits;
  END IF;

  IF COALESCE(lower(btrim(p_reason)), '') NOT IN ('error', 'abandoned', 'expired', 'rollback')
     AND COALESCE(lower(btrim(session_row.status)), '') NOT IN ('error', 'abandoned', 'cancelled', 'canceled', 'failed') THEN
    RETURN remaining_credits;
  END IF;

  UPDATE public.interview_sessions SET credit_released_at = now() WHERE id = p_interview_id;

  UPDATE public.profiles
  SET interview_credits = interview_credits + 1
  WHERE id = p_user_id AND is_premium = false
  RETURNING interview_credits INTO remaining_credits;

  IF NOT FOUND THEN
    SELECT interview_credits INTO remaining_credits FROM public.profiles WHERE id = p_user_id;
  END IF;

  RETURN remaining_credits;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_abandoned_interview_reservations(
  p_max_age_minutes integer DEFAULT 60
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  expired_record record;
  released_count integer := 0;
  effective_age integer := GREATEST(15, COALESCE(p_max_age_minutes, 60));
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  FOR expired_record IN
    SELECT id, user_id AS owner_id
    FROM public.interview_sessions
    WHERE status IN ('created', 'in_progress')
      AND credit_consumed_at IS NOT NULL
      AND credit_committed_at IS NULL
      AND credit_released_at IS NULL
      AND COALESCE(started_at, created_at) < now() - make_interval(mins => effective_age)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.interview_sessions
    SET status = 'abandoned',
        credit_released_at = now()
    WHERE id = expired_record.id;

    UPDATE public.profiles
    SET interview_credits = interview_credits + 1
    WHERE id = expired_record.owner_id AND is_premium = false;

    released_count := released_count + 1;
  END LOOP;

  RETURN released_count;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_interview_credit(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.commit_interview_credit(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.commit_interview_credit(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.commit_interview_credit(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.commit_interview_credit(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.release_interview_credit(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_interview_credit(uuid, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.release_interview_credit(uuid, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.release_interview_credit(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.expire_abandoned_interview_reservations(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.expire_abandoned_interview_reservations(integer) FROM anon;
REVOKE ALL ON FUNCTION public.expire_abandoned_interview_reservations(integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.expire_abandoned_interview_reservations(integer) TO service_role;

-- ────────────────────────────────────────────────────────────────────
-- 13. STORAGE BUCKETS & POLICIES
-- ────────────────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'candidate-documents',
  'candidate-documents',
  false,
  10485760,
  ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]::text[]
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY[
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ]::text[];

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'interview_recordings',
  'interview_recordings',
  false,
  104857600,
  ARRAY['audio/webm']::text[]
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 104857600,
    allowed_mime_types = ARRAY['audio/webm']::text[];

DROP POLICY IF EXISTS "candidate_documents_select_own" ON storage.objects;
CREATE POLICY "candidate_documents_select_own"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'candidate-documents' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "candidate_documents_insert_own" ON storage.objects;
CREATE POLICY "candidate_documents_insert_own"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'candidate-documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) IN ('pdf', 'docx')
  );

DROP POLICY IF EXISTS "candidate_documents_update_own" ON storage.objects;
CREATE POLICY "candidate_documents_update_own"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'candidate-documents' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (
    bucket_id = 'candidate-documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) IN ('pdf', 'docx')
  );

DROP POLICY IF EXISTS "candidate_documents_delete_own" ON storage.objects;
CREATE POLICY "candidate_documents_delete_own"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'candidate-documents' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "interview_recordings_select_own_or_admin" ON storage.objects;
CREATE POLICY "interview_recordings_select_own_or_admin"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'interview_recordings'
    AND ((storage.foldername(name))[1] = auth.uid()::text OR public.is_msot_admin())
  );

DROP POLICY IF EXISTS "interview_recordings_insert_own" ON storage.objects;
CREATE POLICY "interview_recordings_insert_own"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'interview_recordings'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) = 'webm'
  );

DROP POLICY IF EXISTS "interview_recordings_update_own" ON storage.objects;
CREATE POLICY "interview_recordings_update_own"
  ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'interview_recordings' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (
    bucket_id = 'interview_recordings'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND lower(storage.extension(name)) = 'webm'
  );

DROP POLICY IF EXISTS "interview_recordings_delete_own" ON storage.objects;
CREATE POLICY "interview_recordings_delete_own"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'interview_recordings' AND (storage.foldername(name))[1] = auth.uid()::text);

NOTIFY pgrst, 'reload schema';
