-- Migration: 20261229160000_interview_credit_lifecycle.sql
-- Shared counting predicate for logical completed free-tier interviews and
-- idempotent credit reserve/commit/release/expiry lifecycle RPCs.

ALTER TABLE public.interview_sessions
  ADD COLUMN IF NOT EXISTS credit_committed_at timestamptz,
  ADD COLUMN IF NOT EXISTS credit_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS parent_interview_id text REFERENCES public.interview_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_interview_sessions_parent_interview_id
  ON public.interview_sessions(parent_interview_id)
  WHERE parent_interview_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_interview_sessions_open_reservations
  ON public.interview_sessions(status, credit_consumed_at)
  WHERE credit_consumed_at IS NOT NULL
    AND credit_committed_at IS NULL
    AND credit_released_at IS NULL;

-- Protect credit lifecycle timestamps and parent link from direct client updates.
CREATE OR REPLACE FUNCTION public.check_interview_session_client_update()
RETURNS trigger
LANGUAGE plpgsql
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
    RAISE EXCEPTION 'Clients cannot modify interview evidence directly.';
  END IF;

  IF NEW.credit_consumed_at IS DISTINCT FROM OLD.credit_consumed_at
     OR NEW.credit_committed_at IS DISTINCT FROM OLD.credit_committed_at
     OR NEW.credit_released_at IS DISTINCT FROM OLD.credit_released_at
     OR NEW.parent_interview_id IS DISTINCT FROM OLD.parent_interview_id THEN
    RAISE EXCEPTION 'Clients cannot modify interview credit lifecycle fields directly.';
  END IF;

  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Only the interview backend may complete a session.';
  END IF;

  IF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'Clients cannot modify completed_at directly.';
  END IF;

  RETURN NEW;
END;
$$;

-- Canonical predicate: counts only completed logical Round 1 or standalone
-- interviews. Excludes error/abandoned/in-progress/created rows and Round 2
-- coding sub-rows tied to an interview (or legacy Round 2 coding rows without
-- explicit config.standalone = true).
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

CREATE OR REPLACE FUNCTION public.count_completed_logical_interviews(
  p_user_id uuid
)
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
  WHERE (user_id = p_user_id OR student_id = p_user_id)
    AND public.is_countable_logical_interview(status, config, result, parent_interview_id);

  RETURN COALESCE(completed_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.count_completed_logical_interviews(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.count_completed_logical_interviews(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.count_completed_logical_interviews(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.count_completed_logical_interviews(uuid) TO service_role;

-- Update consume_interview_credit to refuse reserving credits on errored or
-- abandoned sessions while keeping atomic locking, idempotency, and user_id/student_id matching.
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
    AND (user_id = p_user_id OR student_id = p_user_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(lower(btrim(session_status)), '') IN ('error', 'abandoned', 'cancelled', 'canceled', 'failed')
     OR released_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot reserve a credit for an inactive interview session' USING ERRCODE = 'P0003';
  END IF;

  IF consumed_at IS NOT NULL THEN
    SELECT interview_credits
    INTO remaining_credits
    FROM public.profiles
    WHERE id = p_user_id;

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

  UPDATE public.interview_sessions
  SET credit_consumed_at = now()
  WHERE id = p_interview_id;

  RETURN remaining_credits;
END;
$$;

-- Commit a reserved slot once when a usable completed report is saved.
-- Returns true only on the first commit transition; repeated calls return false.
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
    AND (user_id = p_user_id OR student_id = p_user_id)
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

  UPDATE public.interview_sessions
  SET credit_committed_at = now()
  WHERE id = p_interview_id;

  RETURN true;
END;
$$;

-- Release a reserved slot idempotently for failed or abandoned sessions.
-- Never refunds an already-committed completed interview.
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
    AND (user_id = p_user_id OR student_id = p_user_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT interview_credits
  INTO remaining_credits
  FROM public.profiles
  WHERE id = p_user_id;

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

  UPDATE public.interview_sessions
  SET credit_released_at = now()
  WHERE id = p_interview_id;

  UPDATE public.profiles
  SET interview_credits = interview_credits + 1
  WHERE id = p_user_id
    AND is_premium = false
  RETURNING interview_credits INTO remaining_credits;

  IF NOT FOUND THEN
    SELECT interview_credits
    INTO remaining_credits
    FROM public.profiles
    WHERE id = p_user_id;
  END IF;

  RETURN remaining_credits;
END;
$$;

-- Expire stale un-committed reservations safely and release each slot once.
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
    SELECT id, COALESCE(user_id, student_id) AS owner_id
    FROM public.interview_sessions
    WHERE status IN ('created', 'in_progress', 'active')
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
    WHERE id = expired_record.owner_id
      AND is_premium = false;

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

NOTIFY pgrst, 'reload schema';
