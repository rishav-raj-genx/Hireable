import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type InterviewCreditSessionRow,
  computeEffectiveFreeCredits,
  countCompletedLogicalInterviews,
  isCountableLogicalInterview,
  isRound2CodingSubRow,
} from '@/lib/interview-credits';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
  clientFrom: vi.fn(),
  toJwt: vi.fn(),
  createRoom: vi.fn(),
  deleteRoom: vi.fn(),
  createDispatch: vi.fn(),
}));

vi.mock('livekit-server-sdk', () => ({
  AccessToken: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.addGrant = vi.fn();
    this.toJwt = hoisted.toJwt;
  }),
  RoomServiceClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.createRoom = hoisted.createRoom;
    this.deleteRoom = hoisted.deleteRoom;
  }),
  AgentDispatchClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.createDispatch = hoisted.createDispatch;
  }),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
    from: hoisted.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.adminFrom,
    rpc: hoisted.adminRpc,
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: hoisted.clientFrom,
  },
}));

const USER_ID = '00000000-0000-0000-0000-000000000012';
const OTHER_USER_ID = '00000000-0000-0000-0000-000000000099';

const MULTI_ROUND_MIXED_ROWS = [
  { id: 'r1_done', status: 'completed', config: { targetRole: 'SWE', round: 1 } },
  { id: 'r2_p1', status: 'completed', config: { type: 'coding', round: 2, problem_id: 'two_sum' } },
  { id: 'r2_p2', status: 'completed', config: { type: 'coding', round: 2, problem_id: 'lru_cache' } },
  { id: 'r2_linked', status: 'completed', parent_interview_id: 'r1_done', config: { type: 'coding', round: 2, standalone: true } },
  { id: 'err_1', status: 'error', config: { targetRole: 'SWE' } },
  { id: 'ab_1', status: 'abandoned', config: { targetRole: 'SWE' } },
  { id: 'ab_flag', status: 'completed', config: { targetRole: 'SWE' }, abandoned: 'true' },
  { id: 'ab_status', status: 'completed', config: { targetRole: 'SWE' }, result_status: 'abandoned' },
  { id: 'in_prog', status: 'in_progress', config: { targetRole: 'SWE' } },
  { id: 'created', status: 'created', config: { targetRole: 'SWE' } },
];

describe('Issue #12: shared logical interview counting predicate', () => {
  it('counts 1 Round 1 + N Round 2 coding problems as 1 and excludes error/abandoned/in-progress rows', () => {
    expect(countCompletedLogicalInterviews(MULTI_ROUND_MIXED_ROWS)).toBe(1);
    expect(computeEffectiveFreeCredits(2, countCompletedLogicalInterviews(MULTI_ROUND_MIXED_ROWS))).toBe(2);
    expect(computeEffectiveFreeCredits(0, 1)).toBe(0);
    expect(computeEffectiveFreeCredits(3, 3)).toBe(0);
    expect(computeEffectiveFreeCredits(undefined, 1)).toBe(2);
  });

  it('counts standalone coding rows only when completed and unattached to a parent interview', () => {
    const standaloneDone = { id: 'sc_1', status: 'completed', config: { type: 'coding', round: 2, standalone: true } };
    const standaloneErr = { id: 'sc_2', status: 'error', config: { type: 'coding', round: 2, standalone: true } };
    const standaloneAbandoned = { id: 'sc_3', status: 'completed', config: { type: 'coding', round: 2, standalone: true }, result: { is_abandoned: true } };
    const attachedCoding = { id: 'sc_4', status: 'completed', parent_interview_id: 'r1_1', config: { type: 'coding', round: 2, standalone: true } };
    const legacyCoding = { id: 'sc_5', status: 'completed', config: { type: 'coding', round: 2 } };

    expect(isCountableLogicalInterview(standaloneDone)).toBe(true);
    expect(isRound2CodingSubRow(standaloneDone)).toBe(false);
    expect(isCountableLogicalInterview(standaloneErr)).toBe(false);
    expect(isCountableLogicalInterview(standaloneAbandoned)).toBe(false);
    expect(isCountableLogicalInterview(attachedCoding)).toBe(false);
    expect(isRound2CodingSubRow(attachedCoding)).toBe(true);
    expect(isCountableLogicalInterview(legacyCoding)).toBe(false);
    expect(isRound2CodingSubRow(legacyCoding)).toBe(true);
    expect(countCompletedLogicalInterviews([standaloneDone, standaloneErr, standaloneAbandoned, attachedCoding, legacyCoding])).toBe(1);
  });
});

describe('Issue #12: consistent counting across start, token, edge function, and profile-store', () => {
  const savedKey = process.env.LIVEKIT_API_KEY;
  const savedSecret = process.env.LIVEKIT_API_SECRET;
  const savedUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LIVEKIT_API_KEY = 'lk_key_12';
    process.env.LIVEKIT_API_SECRET = 'lk_secret_12';
    process.env.NEXT_PUBLIC_LIVEKIT_URL = 'wss://example.livekit.cloud';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: USER_ID, email: 's12@example.com' } },
      error: null,
    });
    hoisted.toJwt.mockResolvedValue('jwt-token-12');
    hoisted.createRoom.mockResolvedValue({});
    hoisted.createDispatch.mockResolvedValue({});
    hoisted.deleteRoom.mockResolvedValue({});
  });

  afterEach(() => {
    process.env.LIVEKIT_API_KEY = savedKey;
    process.env.LIVEKIT_API_SECRET = savedSecret;
    process.env.NEXT_PUBLIC_LIVEKIT_URL = savedUrl;
  });

  it('allows starting a 2nd interview when 1 Round 1 + 2 Round 2 + error + abandoned rows exist', async () => {
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: USER_ID,
                  email: 's12@example.com',
                  display_name: 'Student 12',
                  interview_credits: 2,
                  is_premium: false,
                  skills: [],
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: async () => ({ data: MULTI_ROUND_MIXED_ROWS, error: null }),
          }),
        }),
        insert: async () => ({ error: null }),
        update: () => ({ eq: async () => ({ error: null }) }),
      };
    });
    hoisted.adminRpc.mockResolvedValue({ data: 1, error: null });

    const { POST } = await import('@/app/api/interview/start/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Backend Engineer', mode: 'voice' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { remainingCredits: number };
    expect(body.remainingCredits).toBe(1);
    expect(hoisted.adminRpc).toHaveBeenCalledWith(
      'consume_interview_credit',
      expect.objectContaining({ p_user_id: USER_ID }),
    );
  });

  it('allows LiveKit token issuance when 1 Round 1 + 2 Round 2 + error + abandoned rows exist and blocks at 3 logical completed', async () => {
    hoisted.sessionFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: 'intv_new',
              user_id: USER_ID,
              student_id: USER_ID,
              status: 'created',
              livekit_room_name: `interview_${USER_ID}_new`,
              credit_consumed_at: null,
            },
            error: null,
          }),
        }),
      }),
    });

    let rows: readonly InterviewCreditSessionRow[] = MULTI_ROUND_MIXED_ROWS;
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: USER_ID, interview_credits: 2, is_premium: false },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: async () => ({ data: rows, error: null }),
          }),
        }),
      };
    });
    hoisted.adminRpc.mockResolvedValue({ data: 1, error: null });

    const { POST } = await import('@/app/api/livekit/token/route');
    const makeReq = () =>
      new NextRequest('http://localhost:3000/api/livekit/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomName: `interview_${USER_ID}_new` }),
      });

    const allowedRes = await POST(makeReq());
    expect(allowedRes.status).toBe(200);

    rows = [
      { id: 'r1_1', status: 'completed', config: { type: 'voice', round: 1 } },
      { id: 'r1_2', status: 'completed', config: { type: 'voice', round: 1 } },
      { id: 'r1_3', status: 'completed', config: { type: 'coding', round: 2, standalone: true } },
    ];
    const blockedRes = await POST(makeReq());
    expect(blockedRes.status).toBe(403);
    const blockedBody = (await blockedRes.json()) as { code: string; count: number; limit: number };
    expect(blockedBody).toMatchObject({ code: 'LIMIT_EXCEEDED', count: 3, limit: 3 });
  });

  it('hydrates profile-store with logical completed count (1) and preserves 2 remaining credits', async () => {
    hoisted.clientFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: USER_ID,
                  email: 's12@example.com',
                  display_name: 'Student 12',
                  role: 'student',
                  interview_credits: 2,
                  is_premium: false,
                  created_at: '2026-12-29T00:00:00.000Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            or: () => ({
              eq: async () => ({ data: MULTI_ROUND_MIXED_ROWS, error: null }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    });

    const { useProfileStore } = await import('@/stores/profile-store');
    await useProfileStore.getState().hydrate(USER_ID);
    const hydrated = useProfileStore.getState().profile;
    expect(hydrated?.interviewCount).toBe(1);
    expect(hydrated?.interviewCredits).toBe(2);
  });

  it('keeps edge function and SQL migration aligned with the shared counting and lifecycle contract', () => {
    const edgeSource = readFileSync(
      join(process.cwd(), 'supabase/functions/interview-session/index.ts'),
      'utf8',
    );
    expect(edgeSource).toContain('COUNTABLE_INTERVIEW_SELECT');
    expect(edgeSource).toContain('isCountableLogicalInterview');
    expect(edgeSource).toContain('countCompletedLogicalInterviews');
    expect(edgeSource).toContain('.eq("status", "completed")');
    expect(edgeSource).toContain('release_interview_credit');

    const migrationSql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261229160000_interview_credit_lifecycle.sql'),
      'utf8',
    );
    expect(migrationSql).toContain('is_countable_logical_interview');
    expect(migrationSql).toContain('count_completed_logical_interviews');
    expect(migrationSql).toContain('commit_interview_credit');
    expect(migrationSql).toContain('release_interview_credit');
    expect(migrationSql).toContain('expire_abandoned_interview_reservations');
    expect(migrationSql).toContain('credit_committed_at');
    expect(migrationSql).toContain('credit_released_at');
    expect(migrationSql).toContain('parent_interview_id');
  });
});

describe('Issue #12: standalone coding entitlement gating & Round 2 parent attachment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: USER_ID, email: 's12@example.com' } },
      error: null,
    });
  });

  it('blocks direct POST /api/interview/coding with 403 when non-premium user has 0 credits and no Round 1', async () => {
    let completedRows: readonly InterviewCreditSessionRow[] = [];
    let availableCredits = 0;
    const upserts: Array<Record<string, unknown>> = [];
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: USER_ID, interview_credits: availableCredits, is_premium: false },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: () =>
              Object.assign(Promise.resolve({ data: completedRows, error: null }), {
                limit: async () => ({ data: completedRows, error: null }),
              }),
          }),
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        }),
        upsert: async (row: Record<string, unknown>) => {
          upserts.push(row);
          return { error: null };
        },
      };
    });

    const { POST } = await import('@/app/api/interview/coding/route');
    const res = await POST(
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          allow_direct: true,
          session_id: 'direct-zero-1234',
          problem_id: 'two_sum',
          language: 'javascript',
          code: 'function twoSum(nums, target) { return [0, 1]; }',
        }),
      }),
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('LIMIT_EXCEEDED');
    expect(upserts).toHaveLength(0);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();

    // Also blocks when 3 standalone coding interviews are already completed even if credits > 0
    availableCredits = 1;
    completedRows = [
      { id: 'sc_1', status: 'completed', config: { type: 'coding', round: 2, standalone: true } },
      { id: 'sc_2', status: 'completed', config: { type: 'coding', round: 2, standalone: true } },
      { id: 'sc_3', status: 'completed', config: { type: 'coding', round: 2, standalone: true } },
    ];
    const limitRes = await POST(
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          allow_direct: true,
          session_id: 'direct-limit-5678',
          problem_id: 'two_sum',
          language: 'javascript',
          code: 'function twoSum(nums, target) { return [0, 1]; }',
        }),
      }),
    );
    expect(limitRes.status).toBe(403);
    expect(((await limitRes.json()) as { code: string; count: number })).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      count: 3,
    });
    expect(upserts).toHaveLength(0);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
  });

  it('reserves and commits 1 credit for standalone direct coding, marks failure as error on P0001, and avoids double-charging the same session', async () => {
    const sessions = new Map<string, Record<string, unknown>>();
    let credits = 1;
    let forceExhaustOnRpc = false;

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: USER_ID, target_role: 'SWE', interview_credits: credits, is_premium: false, scores: {} },
                error: null,
              }),
            }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: () =>
              Object.assign(Promise.resolve({ data: [], error: null }), {
                limit: async () => ({ data: [], error: null }),
                order: () => ({ limit: async () => ({ data: [], error: null }) }),
              }),
          }),
          eq: (_col: string, id: string) => ({
            maybeSingle: async () => ({ data: sessions.get(id) ?? null, error: null }),
          }),
        }),
        upsert: async (row: Record<string, unknown>) => {
          const id = String(row.id);
          const prev = sessions.get(id) ?? {};
          sessions.set(id, { ...prev, ...row });
          return { error: null };
        },
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            const prev = sessions.get(id) ?? {};
            sessions.set(id, { ...prev, ...patch });
            return { error: null };
          },
        }),
      };
    });

    hoisted.adminRpc.mockImplementation(async (fnName: string, params: { p_interview_id: string }) => {
      if (fnName === 'consume_interview_credit') {
        if (forceExhaustOnRpc || credits <= 0) {
          return { data: null, error: { code: 'P0001', message: 'No interview credits available' } };
        }
        credits -= 1;
        const prev = sessions.get(params.p_interview_id) ?? {};
        sessions.set(params.p_interview_id, { ...prev, credit_consumed_at: '2026-12-29T12:00:00.000Z' });
        return { data: credits, error: null };
      }
      if (fnName === 'commit_interview_credit') {
        const prev = sessions.get(params.p_interview_id) ?? {};
        const firstCommit = !prev.credit_committed_at;
        sessions.set(params.p_interview_id, { ...prev, credit_committed_at: '2026-12-29T12:00:01.000Z' });
        return { data: firstCommit, error: null };
      }
      return { data: null, error: null };
    });

    const { POST } = await import('@/app/api/interview/coding/route');

    // 1. First standalone submission consumes and commits 1 credit and sets config.standalone = true
    const firstRes = await POST(
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          allow_direct: true,
          session_id: 'standalone-ok-1234',
          problem_id: 'two_sum',
          language: 'javascript',
          code: 'function twoSum(nums, target) { return [0, 1]; }',
        }),
      }),
    );
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as { interview_id: string };
    const saved = sessions.get(firstBody.interview_id);
    expect(saved?.status).toBe('completed');
    expect((saved?.config as Record<string, unknown>)?.standalone).toBe(true);
    expect(credits).toBe(0);
    expect(hoisted.adminRpc).toHaveBeenCalledWith('consume_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: firstBody.interview_id,
    });
    expect(hoisted.adminRpc).toHaveBeenCalledWith('commit_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: firstBody.interview_id,
    });

    // 2. Second problem in the same standalone session does NOT double-charge
    const rpcCallsBefore = hoisted.adminRpc.mock.calls.length;
    const secondRes = await POST(
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          allow_direct: true,
          session_id: 'standalone-ok-1234',
          problem_id: 'use_debounce',
          language: 'javascript',
          code: 'function debounce(fn, delay) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), delay); }; }',
        }),
      }),
    );
    expect(secondRes.status).toBe(200);
    expect(hoisted.adminRpc.mock.calls.length).toBe(rpcCallsBefore);

    // 3. New standalone session encountering race exhaustion (P0001) marks placeholder as error, never completed
    credits = 1;
    forceExhaustOnRpc = true;
    const raceRes = await POST(
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          allow_direct: true,
          session_id: 'standalone-race-9999',
          problem_id: 'two_sum',
          language: 'javascript',
          code: 'function twoSum(nums, target) { return [0, 1]; }',
        }),
      }),
    );
    expect(raceRes.status).toBe(403);
    const raceRow = Array.from(sessions.values()).find(
      (row) => (row.config as Record<string, unknown>)?.session_id === 'standalone-race-9999',
    );
    expect(raceRow?.status).toBe('error');
  });

  it('allows Round 2 attached to an owned active Round 1 without debiting and rejects foreign/coding/errored parents', async () => {
    const parentRows = new Map<string, Record<string, unknown>>([
      ['intv_active', { id: 'intv_active', user_id: USER_ID, student_id: USER_ID, status: 'in_progress', config: { type: 'voice', round: 1 } }],
      ['intv_foreign', { id: 'intv_foreign', user_id: OTHER_USER_ID, student_id: OTHER_USER_ID, status: 'in_progress', config: { type: 'voice', round: 1 } }],
      ['coding_other', { id: 'coding_other', user_id: USER_ID, student_id: USER_ID, status: 'completed', config: { type: 'coding', round: 2 } }],
      ['intv_error', { id: 'intv_error', user_id: USER_ID, student_id: USER_ID, status: 'error', config: { type: 'voice', round: 1 } }],
    ]);
    const savedRows: Array<Record<string, unknown>> = [];

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { target_role: 'SWE', scores: {} }, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      return {
        select: () => ({
          eq: (_col: string, id: string) => ({
            maybeSingle: async () => ({ data: parentRows.get(id) ?? null, error: null }),
          }),
          or: () => ({
            eq: () => ({
              order: () => ({ limit: async () => ({ data: [], error: null }) }),
            }),
          }),
        }),
        upsert: async (row: Record<string, unknown>) => {
          savedRows.push(row);
          return { error: null };
        },
      };
    });

    const { POST } = await import('@/app/api/interview/coding/route');
    const makeReq = (parentId: string) =>
      new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          parent_interview_id: parentId,
          session_id: 'attached-sess-1234',
          problem_id: 'two_sum',
          language: 'javascript',
          code: 'function twoSum(nums, target) { return [0, 1]; }',
        }),
      });

    const okRes = await POST(makeReq('intv_active'));
    expect(okRes.status).toBe(200);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
    expect(savedRows[0]?.parent_interview_id).toBe('intv_active');
    expect((savedRows[0]?.config as Record<string, unknown>)?.standalone).toBe(false);

    expect((await POST(makeReq('intv_foreign'))).status).toBe(403);
    expect((await POST(makeReq('coding_other'))).status).toBe(400);
    expect((await POST(makeReq('intv_error'))).status).toBe(409);
  });
});

describe('Issue #12: complete route commits at most once and releases abandoned reservations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: USER_ID, email: 's12@example.com' } },
      error: null,
    });
  });

  it('commits a completed interview at most once on repeated completion calls', async () => {
    let committedAt: string | null = null;
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'intv_repeat',
                  user_id: USER_ID,
                  student_id: USER_ID,
                  target_role: 'Backend Engineer',
                  config: { type: 'voice', round: 1 },
                  code_history: null,
                  transcript: [{ speaker: 'student', text: 'Used queues.', turn_id: 1 }],
                  interview_score: 82,
                  viva_scores: { interview_score: 82 },
                  result: { interview_score: 82 },
                  status: 'in_progress',
                  completed_at: null,
                },
                error: null,
              }),
            }),
            or: () => ({
              eq: () => ({
                order: () => ({ limit: async () => ({ data: [], error: null }) }),
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              in: () => ({
                select: async () => ({ data: [{ id: 'intv_repeat' }], error: null }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'profiles' ? { scores: {} } : null, error: null }) }) }),
        update: () => ({ eq: async () => ({ error: null }) }),
      };
    });

    hoisted.adminRpc.mockImplementation(async (fnName: string) => {
      expect(fnName).toBe('commit_interview_credit');
      if (committedAt) return { data: false, error: null };
      committedAt = '2026-12-29T12:00:00.000Z';
      return { data: true, error: null };
    });

    const { POST } = await import('@/app/api/interview/complete/route');
    const makeReq = () =>
      new NextRequest('http://localhost:3000/api/interview/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interviewId: 'intv_repeat' }),
      });

    const first = (await (await POST(makeReq())).json()) as { creditCommitted: boolean };
    const second = (await (await POST(makeReq())).json()) as { creditCommitted: boolean };
    expect(first.creditCommitted).toBe(true);
    expect(second.creditCommitted).toBe(false);
    expect(hoisted.adminRpc).toHaveBeenCalledTimes(2);
  });

  it('releases a reserved slot when completing an abandoned session', async () => {
    hoisted.adminFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: 'intv_abandoned',
              user_id: USER_ID,
              student_id: USER_ID,
              target_role: 'Backend Engineer',
              config: { type: 'voice', round: 1 },
              code_history: null,
              transcript: [],
              interview_score: 40,
              viva_scores: { interview_score: 40 },
              result: { interview_score: 40, is_abandoned: true, session_status: 'abandoned' },
              status: 'abandoned',
              completed_at: null,
            },
            error: null,
          }),
        }),
      }),
      update: () => ({
        eq: () => ({
          in: () => ({
            select: async () => ({ data: [{ id: 'intv_abandoned' }], error: null }),
          }),
        }),
      }),
    });
    hoisted.adminRpc.mockResolvedValue({ data: 3, error: null });

    const { POST } = await import('@/app/api/interview/complete/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/interview/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interviewId: 'intv_abandoned' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; creditReleased: boolean; remainingCredits: number };
    expect(body).toMatchObject({ status: 'abandoned', creditReleased: true, remainingCredits: 3 });
    expect(hoisted.adminRpc).toHaveBeenCalledWith('release_interview_credit', {
      p_user_id: USER_ID,
      p_interview_id: 'intv_abandoned',
      p_reason: 'abandoned',
    });
  });
});
