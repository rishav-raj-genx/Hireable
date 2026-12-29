import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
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

describe('Issue #13: atomic consume_interview_credit RPC, fail-closed handling, and 3rd-session reconnect', () => {
  const savedKey = process.env.LIVEKIT_API_KEY;
  const savedSecret = process.env.LIVEKIT_API_SECRET;
  const savedUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LIVEKIT_API_KEY = 'lk_key_123';
    process.env.LIVEKIT_API_SECRET = 'lk_secret_456';
    process.env.NEXT_PUBLIC_LIVEKIT_URL = 'wss://example.livekit.cloud';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: '00000000-0000-0000-0000-000000000013', email: 's13@example.com' } },
      error: null,
    });
    hoisted.toJwt.mockResolvedValue('jwt-valid-token');
    hoisted.createRoom.mockResolvedValue({});
    hoisted.createDispatch.mockResolvedValue({});
    hoisted.deleteRoom.mockResolvedValue({});
  });

  afterEach(() => {
    process.env.LIVEKIT_API_KEY = savedKey;
    process.env.LIVEKIT_API_SECRET = savedSecret;
    process.env.NEXT_PUBLIC_LIVEKIT_URL = savedUrl;
  });

  it('admits exactly 1 of 2 concurrent start requests when 1 credit remains and never writes profiles.interview_credits directly', async () => {
    let remainingCredits = 1;
    const profileUpdates: Array<Record<string, unknown>> = [];
    const sessionUpdates: Array<Record<string, unknown>> = [];
    const insertedIds: string[] = [];

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: '00000000-0000-0000-0000-000000000013',
                  email: 's13@example.com',
                  display_name: 'Student 13',
                  interview_credits: remainingCredits,
                  is_premium: false,
                  skills: [],
                },
                error: null,
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            profileUpdates.push(payload);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: async () => ({
              data: [
                { id: 'r1_1', status: 'completed', config: { type: 'voice', round: 1 } },
                { id: 'r1_2', status: 'completed', config: { type: 'voice', round: 1 } },
              ],
              error: null,
            }),
          }),
        }),
        insert: async (row: Record<string, unknown>) => {
          insertedIds.push(String(row.id));
          return { error: null };
        },
        update: (payload: Record<string, unknown>) => {
          sessionUpdates.push(payload);
          return { eq: async () => ({ error: null }) };
        },
      };
    });

    hoisted.adminRpc.mockImplementation(async (fnName: string) => {
      expect(fnName).toBe('consume_interview_credit');
      if (remainingCredits > 0) {
        remainingCredits -= 1;
        return { data: remainingCredits, error: null };
      }
      return { data: null, error: { code: 'P0001', message: 'No interview credits available' } };
    });

    const { POST } = await import('@/app/api/interview/start/route');
    const makeReq = () =>
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Backend Engineer', mode: 'voice' }),
      });

    const [res1, res2] = await Promise.all([POST(makeReq()), POST(makeReq())]);
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 403]);

    const rejected = res1.status === 403 ? res1 : res2;
    const rejectedBody = (await rejected.json()) as { code: string };
    expect(rejectedBody.code).toBe('LIMIT_EXCEEDED');

    expect(profileUpdates).toEqual([]);
    expect(insertedIds).toHaveLength(2);
    expect(sessionUpdates).toContainEqual({ status: 'error' });
    expect(remainingCredits).toBe(0);
  });

  it('fails closed on countError, RPC error, and empty/failed token without debiting credits', async () => {
    const insertSpy = vi.fn(async () => ({ error: null }));
    const profileUpdateSpy = vi.fn();
    const sessionUpdateSpy = vi.fn(() => ({ eq: async () => ({ error: null }) }));

    let countResult: { data: Array<Record<string, unknown>> | null; error: { message: string } | null } = {
      data: null,
      error: { message: 'connection reset' },
    };

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: '00000000-0000-0000-0000-000000000013',
                  email: 's13@example.com',
                  display_name: 'Student 13',
                  interview_credits: 3,
                  is_premium: false,
                  skills: [],
                },
                error: null,
              }),
            }),
          }),
          update: profileUpdateSpy,
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: async () => countResult,
          }),
        }),
        insert: insertSpy,
        update: sessionUpdateSpy,
      };
    });

    const { POST } = await import('@/app/api/interview/start/route');
    const makeReq = () =>
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Backend Engineer', mode: 'voice' }),
      });

    // 1. countError fails closed with 503 and does not insert a session or call RPC.
    const countFailRes = await POST(makeReq());
    expect(countFailRes.status).toBe(503);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(hoisted.adminRpc).not.toHaveBeenCalled();

    // 2. Empty LiveKit token fails closed with 502 and does not call RPC.
    countResult = { data: [], error: null };
    hoisted.toJwt.mockResolvedValueOnce('');
    const emptyTokenRes = await POST(makeReq());
    expect(emptyTokenRes.status).toBe(502);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
    expect(sessionUpdateSpy).toHaveBeenCalledWith({ status: 'error' });

    // 3. Thrown token creation fails closed with 502 and does not call RPC.
    hoisted.toJwt.mockRejectedValueOnce(new Error('signing failed'));
    const thrownTokenRes = await POST(makeReq());
    expect(thrownTokenRes.status).toBe(502);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();

    // 4. Unexpected RPC error fails closed with 503 and never writes profiles directly.
    hoisted.adminRpc.mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'timeout' } });
    const rpcFailRes = await POST(makeReq());
    expect(rpcFailRes.status).toBe(503);
    expect(profileUpdateSpy).not.toHaveBeenCalled();
    expect(hoisted.deleteRoom).toHaveBeenCalled();
  });

  it('allows reconnecting to an owned active 3rd interview without re-debiting credits', async () => {
    hoisted.sessionFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: 'intv_third',
              user_id: '00000000-0000-0000-0000-000000000013',
              student_id: '00000000-0000-0000-0000-000000000013',
              status: 'in_progress',
              livekit_room_name: 'interview_00000000-0000-0000-0000-000000000013_3rd',
              credit_consumed_at: '2026-12-29T10:00:00.000Z',
            },
            error: null,
          }),
        }),
      }),
    });

    const profileUpdateSpy = vi.fn();
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: '00000000-0000-0000-0000-000000000013',
                  interview_credits: 0,
                  is_premium: false,
                },
                error: null,
              }),
            }),
          }),
          update: profileUpdateSpy,
        };
      }
      return {
        select: () => ({
          or: () => ({
            eq: async () => ({
              data: [
                { id: 'r1_1', status: 'completed', config: { type: 'voice', round: 1 } },
                { id: 'r1_2', status: 'completed', config: { type: 'voice', round: 1 } },
                { id: 'r1_3', status: 'completed', config: { type: 'voice', round: 1 } },
              ],
              error: null,
            }),
          }),
        }),
      };
    });

    const { POST } = await import('@/app/api/livekit/token/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/livekit/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomName: 'interview_00000000-0000-0000-0000-000000000013_3rd' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; remainingCredits: number };
    expect(body.token).toBe('jwt-valid-token');
    expect(body.remainingCredits).toBe(0);
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
    expect(profileUpdateSpy).not.toHaveBeenCalled();
  });

  it('keeps RPC matching user_id OR student_id and removes non-atomic fallback from edge function', () => {
    const migrationSql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261229130000_update_consume_interview_credit_rpc.sql'),
      'utf8',
    );
    expect(migrationSql).toContain('(user_id = p_user_id OR student_id = p_user_id)');
    expect(migrationSql).toContain('FOR UPDATE');
    expect(migrationSql).toContain("auth.role() <> 'service_role'");

    const edgeSource = readFileSync(
      join(process.cwd(), 'supabase/functions/interview-session/index.ts'),
      'utf8',
    );
    expect(edgeSource).toContain('consume_interview_credit');
    expect(edgeSource).not.toContain('interview_credits: Math.max(0, interviewCredits - 1)');
    expect(edgeSource).toContain('COUNT_CHECK_FAILED');
    expect(edgeSource).toContain('TOKEN_EMPTY');
  });
});
