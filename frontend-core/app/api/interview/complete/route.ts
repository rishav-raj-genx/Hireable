import { NextRequest, NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { normalizeInterviewTranscript } from '@/lib/interview-history';
import { buildSynchronizedReadinessUpdate } from '@/lib/readiness-calculator';

export const runtime = 'nodejs';

const COMPLETABLE_STATUSES = ['created', 'active', 'in_progress'] as const;
const FAILED_OR_CANCELLED_STATUSES: ReadonlySet<string> = new Set([
  'cancelled',
  'canceled',
  'failed',
]);

interface CompleteSessionPayload {
  interviewId?: string;
  transcript?: unknown;
  codeHistory?: string;
  code_history?: string;
  vivaScores?: Record<string, unknown>;
  viva_scores?: Record<string, unknown>;
  result?: Record<string, unknown>;
  status?: string;
}

interface PersistedTranscriptTurn {
  speaker: 'ai' | 'student';
  text: string;
  timestamp_sec: number | null;
  turn_id: number;
}

interface ScoreRecalcSummary {
  vivaScore: number;
  ideScore: number | null;
  newMockScore: number;
}

type AdminServiceClient = ReturnType<typeof createSupabaseServiceClient>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readNonEmptyStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const cleaned = value.filter(
    (item): item is string => typeof item === 'string' && Boolean(item.trim()),
  );
  return cleaned.length > 0 ? cleaned : null;
}

function readBoundedScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function isCompletableStatus(status: string): boolean {
  return (COMPLETABLE_STATUSES as readonly string[]).includes(status);
}

async function recalculateMockAndReadinessScores(
  adminClient: AdminServiceClient,
  studentId: string,
  finalScore: number,
): Promise<ScoreRecalcSummary> {
  const vivaScore = Math.round(finalScore);
  let ideScore: number | null = null;
  let newMockScore = vivaScore;

  try {
    const { data: recentSessions } = await adminClient
      .from('interview_sessions')
      .select('interview_score, viva_scores, result, config')
      .or(`user_id.eq.${studentId},student_id.eq.${studentId}`)
      .eq('status', 'completed')
      .order('completed_at', { ascending: false })
      .limit(10);

    if (Array.isArray(recentSessions)) {
      const codingSession = recentSessions.find((s) => {
        const cfg = isRecord(s.config) ? s.config : {};
        return cfg.type === 'coding' || cfg.round === 2;
      });

      if (codingSession) {
        const vivaRec = isRecord(codingSession.viva_scores) ? codingSession.viva_scores : {};
        const resultRec = isRecord(codingSession.result) ? codingSession.result : {};
        const codingRec = isRecord(resultRec.coding_result) ? resultRec.coding_result : {};

        const rawIde =
          codingSession.interview_score ??
          vivaRec.overall_score ??
          vivaRec.ide_score ??
          codingRec.overall_score ??
          resultRec.interview_score;

        if (typeof rawIde === 'number' && Number.isFinite(rawIde)) {
          ideScore = Math.round(rawIde);
        }
      }
    }

    newMockScore = ideScore !== null ? Math.round((vivaScore + ideScore) / 2) : vivaScore;

    const { data: profileData } = await adminClient
      .from('profiles')
      .select('scores')
      .eq('id', studentId)
      .maybeSingle();

    const rawProfileScores: unknown = profileData?.scores;
    const currentScores: Record<string, unknown> = isRecord(rawProfileScores)
      ? rawProfileScores
      : {};

    const updatedScores: Record<string, unknown> = {
      ...currentScores,
      mock_interview: newMockScore,
    };

    const updatedAt = new Date().toISOString();

    const { data: existingReadiness } = await adminClient
      .from('readiness_scores')
      .select('*')
      .eq('student_id', studentId)
      .maybeSingle();

    const syncedReadiness = existingReadiness
      ? buildSynchronizedReadinessUpdate(
          updatedScores,
          existingReadiness as Record<string, unknown>,
          newMockScore,
          updatedAt,
        )
      : null;

    await adminClient
      .from('profiles')
      .update({
        scores: syncedReadiness ? syncedReadiness.scores : updatedScores,
        updated_at: updatedAt,
      })
      .eq('id', studentId);

    // Synchronize readiness_scores table using canonical v2.1.0 weights if present
    if (existingReadiness && syncedReadiness) {
      await adminClient
        .from('readiness_scores')
        .update({
          total_score: syncedReadiness.total_score,
          readiness_level: syncedReadiness.readiness_level,
          breakdown: syncedReadiness.breakdown,
          raw_inputs: syncedReadiness.raw_inputs,
          algorithm_version: syncedReadiness.algorithm_version,
          updated_at: syncedReadiness.updated_at,
        })
        .eq('student_id', studentId);
    }
  } catch (scoreRecalcErr) {
    console.warn('[Session Complete] Master score recalculation notice:', scoreRecalcErr);
  }

  return { vivaScore, ideScore, newMockScore };
}

async function releaseReservedCredit(
  adminClient: AdminServiceClient,
  userId: string,
  interviewId: string,
  reason: string,
): Promise<{ creditReleased: boolean; remainingCredits?: number }> {
  let creditReleased = false;
  let remainingCredits: number | undefined;
  try {
    const { data: releasedBalance, error: releaseError } = await adminClient.rpc(
      'release_interview_credit',
      {
        p_user_id: userId,
        p_interview_id: interviewId,
        p_reason: reason,
      },
    );
    if (releaseError) {
      console.warn('[Session Complete] Failed to release reserved interview credit:', releaseError);
    } else if (typeof releasedBalance === 'number') {
      creditReleased = true;
      remainingCredits = releasedBalance;
    }
  } catch (releaseErr) {
    console.warn('[Session Complete] Unexpected error releasing interview credit:', releaseErr);
  }

  return remainingCredits !== undefined ? { creditReleased, remainingCredits } : { creditReleased };
}

async function commitReservedCredit(
  adminClient: AdminServiceClient,
  userId: string,
  interviewId: string,
): Promise<boolean> {
  try {
    const { data: committed, error: commitError } = await adminClient.rpc(
      'commit_interview_credit',
      {
        p_user_id: userId,
        p_interview_id: interviewId,
      },
    );
    if (commitError) {
      console.warn('[Session Complete] Failed to commit interview credit:', commitError);
      return false;
    }
    return committed === true;
  } catch (commitErr) {
    console.warn('[Session Complete] Unexpected error committing interview credit:', commitErr);
    return false;
  }
}

function normalizePersistedTranscript(value: unknown): PersistedTranscriptTurn[] {
  const source = typeof value === 'string' && value.trim() && !value.trim().startsWith('[')
    ? [{ speaker: 'student', text: value }]
    : value;
  return normalizeInterviewTranscript(source).map((turn, index) => ({
    speaker: turn.speaker === 'student' ? 'student' : 'ai',
    text: turn.text,
    timestamp_sec: turn.timestampSeconds,
    turn_id: index + 1,
  }));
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

    const payload: unknown = await request.json().catch(() => null);
    const body: CompleteSessionPayload = isRecord(payload) ? (payload as CompleteSessionPayload) : {};

    const interviewId = typeof body.interviewId === 'string' ? body.interviewId.trim() : '';
    if (!interviewId) {
      return NextResponse.json({ error: 'interviewId is required.' }, { status: 400 });
    }

    const adminClient = createSupabaseServiceClient();

    // Verify session belongs to authenticated user
    const { data: existingSession, error: fetchError } = await adminClient
      .from('interview_sessions')
      .select('id, user_id, student_id, target_role, config, code_history, transcript, interview_score, viva_scores, result, status, completed_at')
      .eq('id', interviewId)
      .maybeSingle();

    if (fetchError) {
      console.error('[Session Complete] Database fetch failed:', fetchError);
      return NextResponse.json({ error: 'Failed to load interview session.' }, { status: 500 });
    }

    if (!existingSession) {
      return NextResponse.json({ error: 'Interview session not found.' }, { status: 404 });
    }

    const sessionOwner = existingSession.user_id || existingSession.student_id;
    if (sessionOwner !== user.id) {
      return NextResponse.json({ error: 'Unauthorized to modify this session.' }, { status: 403 });
    }

    // Granular viva scores extracted exclusively from database session record (anti-tampering)
    const sessionVivaScores = isRecord(existingSession.viva_scores) ? existingSession.viva_scores : {};
    const sessionResult = isRecord(existingSession.result) ? existingSession.result : {};
    const serverScore = readBoundedScore(
      existingSession.interview_score ??
        sessionVivaScores.interview_score ??
        sessionResult.interview_score ??
        sessionResult.finalScore,
    );

    const existingStatus = typeof existingSession.status === 'string'
      ? existingSession.status.trim().toLowerCase()
      : '';

    if (!isCompletableStatus(existingStatus)) {
      if (existingStatus === 'completed') {
        const creditCommitted = await commitReservedCredit(adminClient, user.id, interviewId);
        // Only recalculate if this call performed the initial free-tier credit commit
        // (i.e., worker transitioned status to completed before the first browser POST).
        const scoreSummary = creditCommitted && serverScore !== null
          ? await recalculateMockAndReadinessScores(adminClient, user.id, serverScore)
          : null;

        return NextResponse.json({
          success: true,
          interviewId,
          status: 'completed',
          finalScore: serverScore,
          alreadyFinalized: true,
          creditCommitted,
          ...(scoreSummary ?? {}),
        });
      }

      const releaseReason = existingStatus === 'error' ? 'error' : 'abandoned';
      const releaseOutcome = await releaseReservedCredit(adminClient, user.id, interviewId, releaseReason);
      return NextResponse.json({
        success: true,
        interviewId,
        status: existingStatus || 'abandoned',
        finalScore: serverScore,
        alreadyFinalized: true,
        ...releaseOutcome,
      });
    }

    if (serverScore === null) {
      return NextResponse.json(
        { error: 'The server evaluation is not ready. Wait for final scoring before completing the interview.' },
        { status: 409 },
      );
    }

    // Canonical JSONB transcript array. Prefer worker-persisted transcript, then
    // submitted final STT turns, without allowing an empty browser payload to erase it.
    const submittedTranscript = normalizePersistedTranscript(body.transcript);
    const existingTranscript = normalizePersistedTranscript(existingSession.transcript);
    const normalizedTranscript = existingTranscript.length > 0
      ? existingTranscript
      : submittedTranscript;

    // Code snapshot from Round 2
    const codeHistory = body.codeHistory?.trim() || body.code_history?.trim() || existingSession.code_history || null;

    const resultSessionStatus = typeof sessionResult.session_status === 'string'
      ? sessionResult.session_status.trim().toLowerCase()
      : '';
    const isAbandoned =
      resultSessionStatus === 'abandoned'
      || sessionResult.is_abandoned === true;
    const isFailedOrCancelled = FAILED_OR_CANCELLED_STATUSES.has(resultSessionStatus);
    const finalStatus = isAbandoned ? 'abandoned' : isFailedOrCancelled ? 'error' : 'completed';

    const finalScore = serverScore;

    const summary =
      readNonEmptyString(sessionVivaScores.summary) ??
      readNonEmptyString(sessionResult.summary);

    const strengths =
      readNonEmptyStringArray(sessionVivaScores.strengths) ??
      readNonEmptyStringArray(sessionResult.strengths) ??
      [];

    const improvementAreas =
      readNonEmptyStringArray(sessionVivaScores.improvement_areas) ??
      readNonEmptyStringArray(sessionResult.improvement_areas) ??
      [];

    const dimensions =
      (isRecord(sessionVivaScores.dimensions) && Object.keys(sessionVivaScores.dimensions).length > 0
        ? sessionVivaScores.dimensions
        : null) ??
      (isRecord(sessionResult.dimensions) && Object.keys(sessionResult.dimensions).length > 0
        ? sessionResult.dimensions
        : null);

    const vivaScores = {
      ...sessionVivaScores,
      interview_score: finalScore,
      summary,
      strengths,
      improvement_areas: improvementAreas,
      dimensions,
    };

    const finalResult = {
      ...sessionResult,
      contract_version: '2.0.0',
      interview_score: finalScore,
      summary,
      strengths,
      improvement_areas: improvementAreas,
      transcript: normalizedTranscript,
      dimensions,
      code_history: codeHistory,
      is_abandoned: finalStatus === 'abandoned',
      session_status: finalStatus,
    };

    // Guard transition to active/in-progress states so repeat POSTs or stale workers
    // cannot overwrite completed_at or finalized evaluation evidence.
    const { data: updatedRows, error: updateError } = await adminClient
      .from('interview_sessions')
      .update({
        status: finalStatus,
        transcript: normalizedTranscript,
        code_history: codeHistory,
        viva_scores: vivaScores,
        result: finalResult,
        completed_at: finalStatus === 'completed' ? new Date().toISOString() : null,
      })
      .eq('id', interviewId)
      .in('status', [...COMPLETABLE_STATUSES])
      .select('id');

    if (updateError) {
      console.error('[Session Complete] Database update failed:', updateError);
      return NextResponse.json({ error: 'Failed to update interview session.' }, { status: 500 });
    }

    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      const { data: currentSession, error: reReadError } = await adminClient
        .from('interview_sessions')
        .select('status, interview_score, completed_at')
        .eq('id', interviewId)
        .maybeSingle();

      if (reReadError) {
        console.error('[Session Complete] Failed to verify interview session status:', reReadError);
        return NextResponse.json({ error: 'Failed to verify interview session status.' }, { status: 500 });
      }
      if (!currentSession) {
        return NextResponse.json({ error: 'Interview session not found.' }, { status: 404 });
      }

      const currentStatus = typeof currentSession.status === 'string'
        ? currentSession.status.trim().toLowerCase()
        : finalStatus;
      const currentScore = readBoundedScore(currentSession.interview_score) ?? finalScore;
      return NextResponse.json({
        success: true,
        interviewId,
        status: currentStatus,
        finalScore: currentScore,
        alreadyFinalized: true,
        creditCommitted: false,
      });
    }

    if (finalStatus !== 'completed') {
      const releaseOutcome = await releaseReservedCredit(adminClient, user.id, interviewId, finalStatus);
      return NextResponse.json({
        success: true,
        interviewId,
        status: finalStatus,
        finalScore,
        ...releaseOutcome,
      });
    }

    const creditCommitted = await commitReservedCredit(adminClient, user.id, interviewId);
    const { vivaScore, ideScore, newMockScore } = await recalculateMockAndReadinessScores(
      adminClient,
      user.id,
      finalScore,
    );

    return NextResponse.json({
      success: true,
      interviewId,
      status: finalStatus,
      finalScore,
      vivaScore,
      ideScore,
      newMockScore,
      creditCommitted,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error completing session';
    console.error('[Session Complete] Error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
