-- Migration: 20261229130000_update_consume_interview_credit_rpc.sql
-- Match interview_sessions by either user_id or student_id while keeping
-- atomic row-level locking, service_role restriction, and idempotency.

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
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT credit_consumed_at
  INTO consumed_at
  FROM public.interview_sessions
  WHERE id = p_interview_id
    AND (user_id = p_user_id OR student_id = p_user_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Interview session not found' USING ERRCODE = 'P0002';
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

REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.consume_interview_credit(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_interview_credit(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
