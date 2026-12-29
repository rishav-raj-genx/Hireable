-- Migration: 20261229120000_align_discovered_jobs_rls.sql
-- Ensure discovered_jobs allows reading published student-owned, global (student_id IS NULL),
-- and official MSOT posts, while restricting client writes to explicit MSOT admins (plus service_role).

ALTER TABLE public.discovered_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Students view published matches and MSOT posts" ON public.discovered_jobs;
CREATE POLICY "Students view published matches and MSOT posts"
  ON public.discovered_jobs FOR SELECT
  TO authenticated
  USING (
    (
      publication_status = 'published'
      AND (
        student_id::text = auth.uid()::text
        OR student_id IS NULL
        OR is_msot_post = true
      )
    )
    OR public.is_msot_admin()
  );

DROP POLICY IF EXISTS "Students can manage own discovered jobs" ON public.discovered_jobs;
DROP POLICY IF EXISTS "MSOT admins can manage discovered jobs" ON public.discovered_jobs;
CREATE POLICY "MSOT admins can manage discovered jobs"
  ON public.discovered_jobs FOR ALL
  TO authenticated
  USING (public.is_msot_admin())
  WITH CHECK (public.is_msot_admin());

DROP POLICY IF EXISTS "Service role full access discovered_jobs" ON public.discovered_jobs;
CREATE POLICY "Service role full access discovered_jobs"
  ON public.discovered_jobs FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
