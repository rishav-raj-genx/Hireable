import { NextRequest, NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';

export const runtime = 'nodejs';

interface OverrideRequestBody {
  interviewId?: string;
  score?: number;
  reason?: string;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readNestedScore(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return readFiniteNumber((value as Record<string, unknown>).interview_score);
}

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Your session is invalid or expired.' }, { status: 401 });
    }

    const adminClient = createSupabaseServiceClient();

    // Verify admin role
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('id, role, display_name, email')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError || !profile || profile.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized: Faculty admin access required.' }, { status: 403 });
    }

    const payload: unknown = await request.json().catch(() => null);
    const body: OverrideRequestBody =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as OverrideRequestBody)
        : {};

    const interviewId = typeof body.interviewId === 'string' ? body.interviewId.trim() : '';
    const score = readFiniteNumber(body.score);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!interviewId) {
      return NextResponse.json({ error: 'interviewId is required.' }, { status: 400 });
    }
    if (score === null || score < 0 || score > 100) {
      return NextResponse.json({ error: 'Score must be a number between 0 and 100.' }, { status: 400 });
    }
    if (!reason) {
      return NextResponse.json({ error: 'Reason for override is required.' }, { status: 400 });
    }

    const facultyName = profile.display_name || profile.email?.split('@')[0] || 'MSOT Staff';

    const { data: existingSession, error: fetchSessionError } = await adminClient
      .from('interview_sessions')
      .select('id, status, interview_score, original_ai_score, admin_score, viva_scores, result')
      .eq('id', interviewId)
      .maybeSingle();

    if (fetchSessionError) {
      console.error('[Admin Override] Failed to load session:', fetchSessionError);
      return NextResponse.json({ error: 'Failed to load interview session.' }, { status: 500 });
    }
    if (!existingSession) {
      return NextResponse.json({ error: 'Interview session not found.' }, { status: 404 });
    }
    if (existingSession.status !== 'completed') {
      return NextResponse.json(
        { error: 'Only completed interview sessions can be overridden.' },
        { status: 409 },
      );
    }

    const aiScore = readFiniteNumber(existingSession.interview_score)
      ?? readNestedScore(existingSession.result)
      ?? readNestedScore(existingSession.viva_scores);
    const originalAiScore = readFiniteNumber(existingSession.original_ai_score) ?? aiScore;
    const previousScore = readFiniteNumber(existingSession.admin_score) ?? aiScore;

    if (previousScore === null || originalAiScore === null) {
      return NextResponse.json(
        { error: 'Cannot override an interview without an existing AI score.' },
        { status: 409 },
      );
    }

    const roundedScore = Math.round(score * 100) / 100;
    const boundedOriginalAiScore = Math.min(100, Math.max(0, Math.round(originalAiScore * 100) / 100));
    const boundedPreviousScore = Math.min(100, Math.max(0, Math.round(previousScore * 100) / 100));
    const now = new Date().toISOString();

    const { error: updateError } = await adminClient
      .from('interview_sessions')
      .update({
        admin_score: roundedScore,
        admin_feedback: reason,
        admin_scored_by: user.id,
        admin_scored_by_name: facultyName,
        admin_scored_at: now,
        original_ai_score: boundedOriginalAiScore,
        score_override_reason: reason,
        score_overridden_by: user.id,
        score_overridden_by_name: facultyName,
        score_overridden_at: now,
      })
      .eq('id', interviewId);

    if (updateError) {
      console.error('[Admin Override] Failed to update session:', updateError);
      return NextResponse.json({ error: 'Failed to update interview score.' }, { status: 500 });
    }

    const { error: historyError } = await adminClient
      .from('interview_score_overrides')
      .insert({
        interview_id: interviewId,
        previous_score: boundedPreviousScore,
        override_score: roundedScore,
        reason,
        faculty_id: user.id,
        faculty_name: facultyName,
        created_at: now,
      });

    if (historyError) {
      console.error('[Admin Override] Failed to insert override history:', historyError);
      return NextResponse.json({ error: 'Score updated, but override audit history could not be recorded.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      interviewId,
      originalAiScore: boundedOriginalAiScore,
      previousScore: boundedPreviousScore,
      adminScore: roundedScore,
      adminFeedback: reason,
      facultyName,
      overriddenAt: now,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown override error';
    console.error('[Admin Override] Error:', message);
    return NextResponse.json({ error: 'Unable to override interview score.' }, { status: 500 });
  }
}
