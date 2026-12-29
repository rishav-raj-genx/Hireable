import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { READINESS_ALGORITHM_VERSION } from '@/lib/readiness-calculator';

interface SessionRow {
  id: string;
  user_id: string;
  student_id: string;
  target_role: string;
  config: Record<string, unknown>;
  code_history: string | null;
  transcript: unknown;
  interview_score: number | null;
  viva_scores: Record<string, unknown>;
  result: Record<string, unknown>;
  status: string;
  completed_at: string | null;
}

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  sessionRow: null as SessionRow | null,
  sessionFetchError: null as { message: string } | null,
  sessionUpdateError: null as { message: string } | null,
  sessionUpdateRows: null as Array<{ id: string }> | null,
  sessionUpdateCalls: [] as Array<{
    payload: Record<string, unknown>;
    idCol: string;
    idVal: string;
    statusCol: string;
    statusValues: string[];
  }>,
  profileUpdates: [] as Array<Record<string, unknown>>,
  readinessUpdates: [] as Array<Record<string, unknown>>,
  profileScores: {} as Record<string, unknown>,
  existingReadiness: null as Record<string, unknown> | null,
  reReadRow: null as { status: string; interview_score: number | null; completed_at: string | null } | null,
  reReadError: null as { message: string } | null,
  selectCount: 0,
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    rpc: (...args: unknown[]) => hoisted.rpc(...args),
    from: (table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => {
                hoisted.selectCount += 1;
                if (hoisted.selectCount > 1 && (hoisted.reReadRow !== null || hoisted.reReadError !== null)) {
                  return { data: hoisted.reReadRow, error: hoisted.reReadError };
                }
                return { data: hoisted.sessionRow, error: hoisted.sessionFetchError };
              },
            }),
            or: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            eq: (idCol: string, idVal: string) => ({
              in: (statusCol: string, statusValues: string[]) => ({
                select: async () => {
                  hoisted.sessionUpdateCalls.push({
                    payload,
                    idCol,
                    idVal,
                    statusCol,
                    statusValues,
                  });
                  if (hoisted.sessionUpdateError) {
                    return { data: null, error: hoisted.sessionUpdateError };
                  }
                  return {
                    data: hoisted.sessionUpdateRows ?? [{ id: idVal }],
                    error: null,
                  };
                },
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { scores: hoisted.profileScores }, error: null }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            eq: async () => {
              hoisted.profileUpdates.push(payload);
              return { error: null };
            },
          }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: hoisted.existingReadiness, error: null }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            eq: async () => {
              hoisted.readinessUpdates.push(payload);
              return { error: null };
            },
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

const USER_ID = 'user-64';

function makeRequest(interviewId = 'intv_64'): NextRequest {
  return new NextRequest('http://localhost:3000/api/interview/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ interviewId }),
  });
}

function makeSession(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 'intv_64',
    user_id: USER_ID,
    student_id: USER_ID,
    target_role: 'Backend Engineer',
    config: { type: 'voice', round: 1 },
    code_history: null,
    transcript: [{ speaker: 'student', text: 'Used queues with retries.', turn_id: 1 }],
    interview_score: 72,
    viva_scores: {},
    result: {},
    status: 'in_progress',
    completed_at: null,
    ...overrides,
  };
}

describe('Issue #64: POST /api/interview/complete integrity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
    hoisted.rpc.mockResolvedValue({ data: true, error: null });
    hoisted.sessionRow = makeSession();
    hoisted.sessionFetchError = null;
    hoisted.sessionUpdateError = null;
    hoisted.sessionUpdateRows = null;
    hoisted.sessionUpdateCalls = [];
    hoisted.profileUpdates = [];
    hoisted.readinessUpdates = [];
    hoisted.profileScores = {
      resume: 85,
      projects: 90,
      mock_interview: 60,
      github: 60,
      linkedin: 50,
      leetcode: 80,
      co_curricular: 80,
    };
    hoisted.existingReadiness = {
      total_score: 76,
      readiness_level: 'Placement ready',
      breakdown: {
        co_curricular: { raw_score: 80, weight: 0.05, weighted_points: 4, present: true },
      },
      raw_inputs: { scores: hoisted.profileScores },
    };
    hoisted.reReadRow = null;
    hoisted.reReadError = null;
    hoisted.selectCount = 0;
  });

  it('preserves missing summary, strengths, improvement_areas, and dimensions without fabricating praise or scores', async () => {
    hoisted.sessionRow = makeSession({
      interview_score: 58,
      viva_scores: { interview_score: 58 },
      result: { interview_score: 58 },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);

    expect(hoisted.sessionUpdateCalls).toHaveLength(1);
    const { payload, statusCol, statusValues } = hoisted.sessionUpdateCalls[0];
    expect(statusCol).toBe('status');
    expect(statusValues).toEqual(['created', 'active', 'in_progress']);
    expect(payload.status).toBe('completed');
    expect(typeof payload.completed_at).toBe('string');

    const vivaScores = payload.viva_scores as Record<string, unknown>;
    const result = payload.result as Record<string, unknown>;
    expect(vivaScores.summary).toBeNull();
    expect(vivaScores.strengths).toEqual([]);
    expect(vivaScores.improvement_areas).toEqual([]);
    expect(vivaScores.dimensions).toBeNull();
    expect(result.summary).toBeNull();
    expect(result.strengths).toEqual([]);
    expect(result.improvement_areas).toEqual([]);
    expect(result.dimensions).toBeNull();
  });

  it('preserves valid server-authored evaluation fields including score 0', async () => {
    hoisted.sessionRow = makeSession({
      interview_score: 0,
      viva_scores: {
        interview_score: 0,
        summary: 'No working answer provided.',
        strengths: ['Remained courteous'],
        improvement_areas: ['Review HTTP fundamentals'],
        dimensions: {
          technical_depth: { score: 0, feedback: 'Missed core concepts.' },
        },
      },
      result: {
        interview_score: 0,
      },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; finalScore: number };
    expect(body.status).toBe('completed');
    expect(body.finalScore).toBe(0);

    const vivaScores = hoisted.sessionUpdateCalls[0].payload.viva_scores as Record<string, unknown>;
    expect(vivaScores.summary).toBe('No working answer provided.');
    expect(vivaScores.strengths).toEqual(['Remained courteous']);
    expect(vivaScores.improvement_areas).toEqual(['Review HTTP fundamentals']);
    expect(vivaScores.dimensions).toEqual({
      technical_depth: { score: 0, feedback: 'Missed core concepts.' },
    });
  });

  it('keeps heuristic is_provisional=true sessions completed when not abandoned', async () => {
    hoisted.sessionRow = makeSession({
      interview_score: 64,
      result: {
        interview_score: 64,
        is_provisional: true,
        is_abandoned: false,
        session_status: 'completed',
        evaluation_mode: 'uncalibrated_heuristic_fallback',
      },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; creditCommitted: boolean };
    expect(body.status).toBe('completed');
    expect(body.creditCommitted).toBe(true);

    const update = hoisted.sessionUpdateCalls[0].payload;
    expect(update.status).toBe('completed');
    expect(typeof update.completed_at).toBe('string');
    const result = update.result as Record<string, unknown>;
    expect(result.is_provisional).toBe(true);
    expect(result.is_abandoned).toBe(false);
    expect(result.session_status).toBe('completed');
    expect(hoisted.rpc).toHaveBeenCalledWith('commit_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: 'intv_64',
    });
  });

  it('keeps is_provisional=true sessions completed when session_status is omitted', async () => {
    hoisted.sessionRow = makeSession({
      interview_score: 61,
      result: {
        interview_score: 61,
        is_provisional: true,
      },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('completed');
    expect(hoisted.sessionUpdateCalls[0].payload.status).toBe('completed');
  });

  it('marks explicitly abandoned or failed sessions non-completed with null completed_at and releases credits', async () => {
    hoisted.rpc.mockResolvedValue({ data: 2, error: null });
    hoisted.sessionRow = makeSession({
      interview_score: 30,
      result: { interview_score: 30, is_abandoned: true, session_status: 'abandoned' },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const abandonedRes = await POST(makeRequest());
    expect(abandonedRes.status).toBe(200);
    expect(hoisted.sessionUpdateCalls[0].payload.status).toBe('abandoned');
    expect(hoisted.sessionUpdateCalls[0].payload.completed_at).toBeNull();
    expect(hoisted.rpc).toHaveBeenCalledWith('release_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: 'intv_64',
      p_reason: 'abandoned',
    });

    hoisted.sessionUpdateCalls = [];
    hoisted.rpc.mockClear();
    hoisted.sessionRow = makeSession({
      interview_score: 25,
      result: { interview_score: 25, session_status: 'failed' },
    });

    const failedRes = await POST(makeRequest());
    expect(failedRes.status).toBe(200);
    expect(hoisted.sessionUpdateCalls[0].payload.status).toBe('error');
    expect(hoisted.sessionUpdateCalls[0].payload.completed_at).toBeNull();
    expect(hoisted.rpc).toHaveBeenCalledWith('release_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: 'intv_64',
      p_reason: 'error',
    });
  });

  it('does not overwrite completed_at or recalculate scores on repeat POST of an already-completed session', async () => {
    hoisted.rpc.mockResolvedValue({ data: false, error: null });
    hoisted.sessionRow = makeSession({
      status: 'completed',
      completed_at: '2026-12-20T10:00:00.000Z',
      interview_score: 82,
      result: { interview_score: 82, session_status: 'completed' },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      alreadyFinalized: boolean;
      creditCommitted: boolean;
      finalScore: number;
    };
    expect(body).toMatchObject({
      status: 'completed',
      alreadyFinalized: true,
      creditCommitted: false,
      finalScore: 82,
    });
    expect(hoisted.sessionUpdateCalls).toHaveLength(0);
    expect(hoisted.profileUpdates).toHaveLength(0);
    expect(hoisted.readinessUpdates).toHaveLength(0);
  });

  it('commits credit and updates canonical v2.1.0 readiness once when worker finalized status=completed first', async () => {
    hoisted.rpc.mockResolvedValue({ data: true, error: null });
    hoisted.sessionRow = makeSession({
      status: 'completed',
      completed_at: '2026-12-20T10:00:00.000Z',
      interview_score: 70,
      result: { interview_score: 70, session_status: 'completed' },
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      alreadyFinalized: boolean;
      creditCommitted: boolean;
      newMockScore: number;
    };
    expect(body.alreadyFinalized).toBe(true);
    expect(body.creditCommitted).toBe(true);
    expect(body.newMockScore).toBe(70);
    expect(hoisted.sessionUpdateCalls).toHaveLength(0);
    expect(hoisted.readinessUpdates).toHaveLength(1);
    expect(hoisted.readinessUpdates[0].algorithm_version).toBe(READINESS_ALGORITHM_VERSION);
    expect(hoisted.readinessUpdates[0].total_score).toBe(78);
  });

  it('skips credit commit and score recalculation when conditional update loses a race', async () => {
    hoisted.sessionUpdateRows = [];
    hoisted.reReadRow = {
      status: 'completed',
      interview_score: 79,
      completed_at: '2026-12-20T10:05:00.000Z',
    };

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      finalScore: number;
      alreadyFinalized: boolean;
      creditCommitted: boolean;
    };
    expect(body).toMatchObject({
      status: 'completed',
      finalScore: 79,
      alreadyFinalized: true,
      creditCommitted: false,
    });
    expect(hoisted.rpc).not.toHaveBeenCalled();
    expect(hoisted.profileUpdates).toHaveLength(0);
    expect(hoisted.readinessUpdates).toHaveLength(0);
  });

  it('returns 500 on session fetch or update DB errors without mutating scores or credits', async () => {
    hoisted.sessionFetchError = { message: 'database unavailable' };
    const { POST } = await import('@/app/api/interview/complete/route');
    const fetchRes = await POST(makeRequest());
    expect(fetchRes.status).toBe(500);
    expect(hoisted.sessionUpdateCalls).toHaveLength(0);
    expect(hoisted.rpc).not.toHaveBeenCalled();

    hoisted.sessionFetchError = null;
    hoisted.sessionUpdateError = { message: 'write failed' };
    const updateRes = await POST(makeRequest());
    expect(updateRes.status).toBe(500);
    expect(hoisted.rpc).not.toHaveBeenCalled();
    expect(hoisted.profileUpdates).toHaveLength(0);
    expect(hoisted.readinessUpdates).toHaveLength(0);
  });
});
