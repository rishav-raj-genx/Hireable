import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  READINESS_ALGORITHM_VERSION,
  buildSynchronizedReadinessUpdate,
  calculateReadinessLocally,
  computeWeightedReadiness,
  getReadinessLevel,
  roundHalfUpToInt,
} from '@/lib/readiness-calculator';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  readinessUpdates: [] as Array<Record<string, unknown>>,
  profileUpdates: [] as Array<Record<string, unknown>>,
  existingReadiness: null as Record<string, unknown> | null,
  profileScores: {} as Record<string, unknown>,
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
    from: (table: string) => ({
      select: () => {
        if (table === 'interview_sessions') {
          const chain = {
            eq: () => chain,
            or: () => chain,
            order: () => chain,
            limit: async () => ({ data: [], error: null }),
            maybeSingle: async () => ({
              data: {
                id: 'sess-50',
                user_id: 'student-50',
                student_id: 'student-50',
                status: 'in_progress',
                config: { type: 'technical', round: 1 },
                viva_scores: { overall_score: 70 },
                result: { interview_score: 70 },
              },
              error: null,
            }),
            single: async () => ({
              data: {
                id: 'sess-50',
                user_id: 'student-50',
                student_id: 'student-50',
                status: 'in_progress',
                config: { type: 'technical', round: 1 },
                viva_scores: { overall_score: 70 },
                result: { interview_score: 70 },
              },
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'profiles') {
          return {
            eq: () => ({
              maybeSingle: async () => ({ data: { scores: hoisted.profileScores }, error: null }),
              single: async () => ({ data: { id: 'student-50', target_role: 'Backend Engineer' }, error: null }),
            }),
          };
        }
        if (table === 'readiness_scores') {
          return {
            eq: () => ({
              maybeSingle: async () => ({ data: hoisted.existingReadiness, error: null }),
            }),
          };
        }
        return {
          eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        };
      },
      update: (payload: Record<string, unknown>) => ({
        eq: () => {
          if (table === 'interview_sessions') {
            return {
              in: () => ({
                select: async () => ({ data: [{ id: 'sess-50' }], error: null }),
              }),
            };
          }
          if (table === 'readiness_scores') hoisted.readinessUpdates.push(payload);
          if (table === 'profiles') hoisted.profileUpdates.push(payload);
          return Promise.resolve({ error: null });
        },
      }),
      upsert: async () => ({ error: null }),
    }),
  }),
}));

vi.mock('@/lib/backend-services', () => ({
  getOptionalInterviewBaseUrl: () => 'http://127.0.0.1:8002',
  serviceRequest: vi.fn(),
}));

describe('Issue #50: authoritative v2.1.0 readiness scoring helper', () => {
  it('uses deterministic ROUND_HALF_UP and canonical 7-pillar weights across boundaries', () => {
    expect(roundHalfUpToInt(74.5)).toBe(75);
    expect(roundHalfUpToInt(73.5)).toBe(74);
    expect(roundHalfUpToInt(49.5)).toBe(50);
    expect(roundHalfUpToInt(49.49)).toBe(49);

    expect(getReadinessLevel(74.5)).toBe('Placement ready');
    expect(getReadinessLevel(73.5)).toBe('Almost ready');
    expect(getReadinessLevel(49.5)).toBe('Almost ready');
    expect(getReadinessLevel(49.49)).toBe('Not ready');

    // Exact 74.5 weighted score rounds half-up to 75 ('Placement ready')
    const boundary = computeWeightedReadiness({
      resume: 70,
      projects: 74,
      mock_interview: 75,
      github: 75,
      coding_practice: 80,
      linkedin: 80,
      co_curricular: 80,
    });
    expect(boundary.total_score).toBe(75);
    expect(boundary.readiness_level).toBe('Placement ready');
    expect(boundary.algorithm_version).toBe(READINESS_ALGORITHM_VERSION);

    // F1 single-pillar check: resume=80 alone is 80 * 0.25 = 20, not unweighted 80
    const singlePillar = computeWeightedReadiness({ resume: 80 });
    expect(singlePillar.total_score).toBe(20);
    expect(singlePillar.readiness_level).toBe('Not ready');

    // Cross-service parity vector shared with Python tests
    const parity = computeWeightedReadiness({
      resume: 80,
      projects: 82,
      mock_interview: 85,
      github: 75,
      coding_practice: 85,
      linkedin: 90,
      co_curricular: 60,
    });
    expect(parity.total_score).toBe(81);
    expect(parity.category_scores.resume.weighted_points).toBe(20);
    expect(parity.category_scores.projects.weighted_points).toBe(20.5);
    expect(parity.category_scores.mock_interview.weighted_points).toBe(17);
    expect(parity.category_scores.github.weighted_points).toBe(7.5);
    expect(parity.category_scores.coding_practice.weighted_points).toBe(8.5);
    expect(parity.category_scores.linkedin.weighted_points).toBe(4.5);
    expect(parity.category_scores.co_curricular.weighted_points).toBe(3);

    const local = calculateReadinessLocally({
      student_id: 's-1',
      resume: { score: 80 },
      projects: [{ live_link_score: 90, code_quality_score: 80, documentation_score: 70 }],
      interview_session_result: { contract_version: 'v0', interview_score: 85 },
      github: { score: 75 },
      coding_practice: { score: 85 },
      linkedin: { score: 90 },
      co_curricular: { score: 60 },
    });
    expect(local.total_score).toBe(parity.total_score);
    expect(local.readiness_level).toBe(parity.readiness_level);
    expect(local.algorithm_version).toBe(READINESS_ALGORITHM_VERSION);
  });

  it('recomputes canonical v2.1.0 breakdown without dropping co_curricular or shifting weights', () => {
    const synced = buildSynchronizedReadinessUpdate(
      {
        resume: 85,
        projects: 90,
        mock_interview: 70,
        github: 60,
        linkedin: 50,
        leetcode: 80,
      },
      {
        raw_inputs: {
          scores: { co_curricular: 80 },
          last_succeeded_at: { resume: '2026-12-01T00:00:00.000Z' },
        },
        breakdown: {
          resume: { raw_score: 85, weight: 0.25, weighted_points: 21.25, present: true, last_succeeded_at: '2026-12-01T00:00:00.000Z', status: 'partial', preserved: true, error: 'temp' },
          co_curricular: { raw_score: 80, weight: 0.05, weighted_points: 4, present: true },
        },
      },
      70,
      '2026-12-29T12:00:00.000Z',
    );

    // 85*0.25 + 90*0.25 + 70*0.20 + 60*0.10 + 80*0.10 + 50*0.05 + 80*0.05 = 78.25 -> 78
    // Legacy 6-pillar formula would have dropped this to 75.25 -> 75 (-3 pts!).
    expect(synced.total_score).toBe(78);
    expect(synced.readiness_level).toBe('Placement ready');
    expect(synced.algorithm_version).toBe(READINESS_ALGORITHM_VERSION);
    expect(synced.breakdown.projects).toMatchObject({ weight: 0.25, raw_score: 90, weighted_points: 22.5 });
    expect(synced.breakdown.github).toMatchObject({ weight: 0.1, raw_score: 60, weighted_points: 6 });
    expect(synced.breakdown.linkedin).toMatchObject({ weight: 0.05, raw_score: 50, weighted_points: 2.5 });
    expect(synced.breakdown.co_curricular).toMatchObject({ weight: 0.05, raw_score: 80, weighted_points: 4 });
    expect(synced.breakdown.resume).toMatchObject({
      last_succeeded_at: '2026-12-01T00:00:00.000Z',
      status: 'partial',
      preserved: true,
      error: 'temp',
    });
  });
});

describe('Issue #50: POST /api/interview/complete uses canonical v2.1.0 formula', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.readinessUpdates.length = 0;
    hoisted.profileUpdates.length = 0;
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'student-50' } }, error: null });
    hoisted.profileScores = {
      resume: 85,
      projects: 90,
      mock_interview: 70,
      github: 60,
      linkedin: 50,
      leetcode: 80,
      co_curricular: 80,
    };
    hoisted.existingReadiness = {
      total_score: 78,
      readiness_level: 'Placement ready',
      breakdown: {
        resume: { raw_score: 85, weight: 0.25, weighted_points: 21.25, present: true },
        projects: { raw_score: 90, weight: 0.25, weighted_points: 22.5, present: true },
        mock_interview: { raw_score: 70, weight: 0.2, weighted_points: 14, present: true },
        github: { raw_score: 60, weight: 0.1, weighted_points: 6, present: true },
        linkedin: { raw_score: 50, weight: 0.05, weighted_points: 2.5, present: true },
        coding_practice: { raw_score: 80, weight: 0.1, weighted_points: 8, present: true },
        co_curricular: { raw_score: 80, weight: 0.05, weighted_points: 4, present: true },
      },
      raw_inputs: { scores: hoisted.profileScores },
    };
  });

  it('does not drop v2.1.0 total_score when completing an interview with the same mock score', async () => {
    const { POST } = await import('@/app/api/interview/complete/route');
    const req = new NextRequest('http://localhost:3000/api/interview/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interviewId: 'sess-50',
        vivaScores: { overall_score: 70 },
        result: { interview_score: 70 },
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(hoisted.readinessUpdates).toHaveLength(1);
    const update = hoisted.readinessUpdates[0];
    expect(update.total_score).toBe(78);
    expect(update.readiness_level).toBe('Placement ready');
    expect(update.algorithm_version).toBe(READINESS_ALGORITHM_VERSION);
    const breakdown = update.breakdown as Record<string, Record<string, unknown>>;
    expect(breakdown.projects.weight).toBe(0.25);
    expect(breakdown.github.weight).toBe(0.1);
    expect(breakdown.linkedin.weight).toBe(0.05);
    expect(breakdown.co_curricular.weight).toBe(0.05);
  });
});
