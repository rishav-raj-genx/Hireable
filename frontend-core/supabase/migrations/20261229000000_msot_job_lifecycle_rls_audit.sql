-- Migration: 20261229000000_msot_job_lifecycle_rls_audit.sql
-- Restore publication_status and admin scoping on discovered_jobs SELECT RLS,
-- support retired status, add append-only MSOT job audit logs, and add student job notifications.

-- ====================================================================
-- 1. Support 'retired' publication status on discovered_jobs
-- ====================================================================
ALTER TABLE public.discovered_jobs
  DROP CONSTRAINT IF EXISTS discovered_jobs_publication_status_check;

ALTER TABLE public.discovered_jobs
  ADD CONSTRAINT discovered_jobs_publication_status_check
  CHECK (publication_status IN ('published', 'unpublished', 'retired'));

-- ====================================================================
-- 2. Restore strict publication_status & admin RLS on discovered_jobs
-- ====================================================================
ALTER TABLE public.discovered_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own matched jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Authenticated users can read discovered jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Students view personal matches and MSOT posts" ON public.discovered_jobs;
DROP POLICY IF EXISTS "Students view published matches and MSOT posts" ON public.discovered_jobs;

CREATE POLICY "Students view published matches and MSOT posts"
  ON public.discovered_jobs FOR SELECT
  TO authenticated
  USING (
    (
      publication_status = 'published'
      AND (
        student_id::text = auth.uid()::text
        OR is_msot_post = true
      )
    )
    OR public.is_msot_admin()
  );

-- ====================================================================
-- 3. Append-only MSOT job lifecycle audit log
-- ====================================================================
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

ALTER TABLE public.msot_job_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "MSOT admins can read job audit logs" ON public.msot_job_audit_logs;
CREATE POLICY "MSOT admins can read job audit logs"
  ON public.msot_job_audit_logs FOR SELECT
  TO authenticated
  USING (public.is_msot_admin());

DROP POLICY IF EXISTS "MSOT admins can insert job audit logs" ON public.msot_job_audit_logs;
CREATE POLICY "MSOT admins can insert job audit logs"
  ON public.msot_job_audit_logs FOR INSERT
  TO authenticated
  WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Service role full access msot_job_audit_logs" ON public.msot_job_audit_logs;
CREATE POLICY "Service role full access msot_job_audit_logs"
  ON public.msot_job_audit_logs FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ====================================================================
-- 4. Persisted student notifications for MSOT job lifecycle events
-- ====================================================================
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

ALTER TABLE public.student_notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students can read own notifications" ON public.student_notifications;
CREATE POLICY "Students can read own notifications"
  ON public.student_notifications FOR SELECT
  TO authenticated
  USING (student_id = auth.uid() OR public.is_msot_admin());

DROP POLICY IF EXISTS "MSOT admins can insert student notifications" ON public.student_notifications;
CREATE POLICY "MSOT admins can insert student notifications"
  ON public.student_notifications FOR INSERT
  TO authenticated
  WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Students can mark own notifications read" ON public.student_notifications;
CREATE POLICY "Students can mark own notifications read"
  ON public.student_notifications FOR UPDATE
  TO authenticated
  USING (student_id = auth.uid())
  WITH CHECK (student_id = auth.uid());

DROP POLICY IF EXISTS "Service role full access student_notifications" ON public.student_notifications;
CREATE POLICY "Service role full access student_notifications"
  ON public.student_notifications FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
