-- Remove direct DELETE FROM storage.objects from delete_user_account().
-- Supabase blocks direct SQL deletes on storage.objects via protect_objects_delete;
-- DELETE /api/profile/delete purges physical objects across candidate-documents, resumes,
-- and interview_recordings through the Storage API before calling this RPC.

CREATE OR REPLACE FUNCTION public.delete_user_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    calling_user_id UUID;
BEGIN
    calling_user_id := auth.uid();
    IF calling_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    -- Purge all related student-owned rows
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
      DELETE FROM public.candidate_profile_reviews
      WHERE student_id = calling_user_id;
    END IF;

    DELETE FROM public.interview_sessions
    WHERE user_id = calling_user_id OR student_id = calling_user_id::text;

    DELETE FROM public.profiles WHERE id = calling_user_id;

    -- Delete from auth.users (cascades any remaining foreign keys)
    DELETE FROM auth.users WHERE id = calling_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_user_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;

NOTIFY pgrst, 'reload schema';
