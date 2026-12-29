import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNdjsonLines, type ProfileAnalysisStreamEvent } from '@/lib/profile-analysis-stream';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceRequest: vi.fn(),
  createAdminClient: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: hoisted.createAdminClient,
}));

vi.mock('@/lib/backend-services', () => ({
  getAutomationBaseUrl: () => 'http://127.0.0.1:8001',
  getProfileReviewBaseUrl: () => 'http://127.0.0.1:8000',
  serviceRequest: hoisted.serviceRequest,
}));

const PRIOR_TS = {
  resume: '2026-12-01T10:00:00.000Z',
  projects: '2026-12-02T10:00:00.000Z',
  github: '2026-12-03T10:00:00.000Z',
  linkedin: '2026-12-04T10:00:00.000Z',
  leetcode: '2026-12-05T10:00:00.000Z',
  coding_practice: '2026-12-05T10:00:00.000Z',
  mock_interview: '2026-12-06T10:00:00.000Z',
};

function buildProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'student-49',
    email: 'student49@example.com',
    display_name: 'Student Forty Nine',
    role: 'student',
    github_username: 'octocat',
    leetcode_url: 'https://leetcode.com/u/octocat',
    linkedin_url: 'https://linkedin.com/in/octocat',
    linkedin_pdf_path: 'student-49/linkedin.pdf',
    resume_pdf_path: 'student-49/resume.pdf',
    onboarding_completed_at: '2026-10-01T00:00:00.000Z',
    created_at: '2026-10-01T00:00:00.000Z',
    projects: [],
    ...overrides,
  };
}

function buildSeededReadinessRow(): Record<string, unknown> {
  return {
    total_score: 76,
    updated_at: '2026-12-06T12:00:00.000Z',
    breakdown: {
      resume: { raw_score: 85, weight: 0.25, weighted_points: 21.3, max_points: 25, present: true, last_succeeded_at: PRIOR_TS.resume },
      projects: { raw_score: 78, weight: 0.25, weighted_points: 19.5, max_points: 25, present: true, last_succeeded_at: PRIOR_TS.projects },
      mock_interview: { raw_score: 72, weight: 0.20, weighted_points: 14.4, max_points: 20, present: true, last_succeeded_at: PRIOR_TS.mock_interview },
      github: { raw_score: 92, weight: 0.10, weighted_points: 9.2, max_points: 10, present: true, last_succeeded_at: PRIOR_TS.github },
      linkedin: { raw_score: 75, weight: 0.05, weighted_points: 3.8, max_points: 5, present: true, last_succeeded_at: PRIOR_TS.linkedin },
      leetcode: { raw_score: 80, weight: 0.10, weighted_points: 8.0, max_points: 10, present: true, last_succeeded_at: PRIOR_TS.leetcode },
      coding_practice: { raw_score: 80, weight: 0.10, weighted_points: 8.0, max_points: 10, present: true, last_succeeded_at: PRIOR_TS.coding_practice },
    },
    raw_inputs: {
      scores: {
        resume: 85,
        projects: 78,
        mock_interview: 72,
        github: 92,
        linkedin: 75,
        leetcode: 80,
        coding_practice: 80,
      },
      last_succeeded_at: PRIOR_TS,
    },
  };
}

interface CapturedWrites {
  readinessUpserts: Array<Record<string, unknown>>;
  reviewUpserts: Array<Record<string, unknown>>;
}

function buildAdminMock(options: {
  profile?: Record<string, unknown>;
  readiness?: Record<string, unknown> | null;
  resumeDownloadError?: string | null;
} = {}): { admin: Record<string, unknown>; writes: CapturedWrites } {
  const writes: CapturedWrites = { readinessUpserts: [], reviewUpserts: [] };
  const profile = options.profile ?? buildProfile();
  const readiness = options.readiness === undefined ? buildSeededReadinessRow() : options.readiness;

  const admin = {
    from: (table: string) => ({
      select: () => {
        if (table === 'profiles') {
          return { eq: () => ({ single: async () => ({ data: profile, error: null }) }) };
        }
        if (table === 'readiness_scores') {
          return { eq: () => ({ maybeSingle: async () => ({ data: readiness, error: null }) }) };
        }
        if (table === 'candidate_profile_reviews') {
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        }
        if (table === 'interview_sessions') {
          const chain = {
            or: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: async () => ({ data: [], error: null }),
          };
          return chain;
        }
        if (table === 'project_live_checks') {
          const chain = {
            eq: () => chain,
            order: () => chain,
            limit: async () => ({ data: [], error: null }),
          };
          return chain;
        }
        return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
      },
      update: () => ({ eq: async () => ({ error: null }) }),
      upsert: async (payload: Record<string, unknown>) => {
        if (table === 'readiness_scores') writes.readinessUpserts.push(payload);
        if (table === 'candidate_profile_reviews') writes.reviewUpserts.push(payload);
        return { error: null };
      },
    }),
    storage: {
      from: () => ({
        download: async (path: string) => {
          if (path.includes('resume') && options.resumeDownloadError) {
            return { data: null, error: { message: options.resumeDownloadError } };
          }
          return { data: new Blob(['%PDF-1.4']), error: null };
        },
      }),
    },
  };

  return { admin, writes };
}

interface AnalyzeResponseBody {
  scores: Record<string, number>;
  projectsScore: number;
  totalReadiness: number;
  readiness: {
    breakdown: Record<string, {
      raw_score: number;
      present: boolean;
      status: string;
      preserved: boolean;
      last_succeeded_at: string | null;
      error: string | null;
    }>;
    preserved_pillars: string[];
    last_succeeded_at: Record<string, string | null>;
  };
  review: Record<string, unknown>;
}

describe('Issue #49: partial upstream outage preserves prior valid pillar scores and timestamps', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'test-secret-49';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'student-49', email: 'student49@example.com' } },
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('preserves resume, projects, github, and leetcode scores and timestamps on partial outage without writing fabricated 70s or partial GitHub heuristics', async () => {
    const { admin, writes } = buildAdminMock();
    hoisted.createAdminClient.mockReturnValue(admin);

    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 0, has_project_stack_and_impact: false },
          resume_error: 'Resume parser timeout',
          github_review: { score: 70 },
          github_error: 'GitHub upstream rate limit exceeded',
          linkedin_review: { score: 75 },
          leetcode_review: { exists: false, score: 0, error: 'LeetCode upstream unavailable' },
          extracted_projects: [],
        };
      }
      if (url.includes('/review/github/')) {
        throw new Error('GitHub service unavailable');
      }
      if (url.includes('/review/leetcode/')) {
        return { exists: false, score: 0, error: 'LeetCode rate limited' };
      }
      throw new Error(`Unexpected call: ${url}`);
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.github.com')) {
        // Even if REST API responds 200, it must NOT downgrade earned 92 to a capped heuristic!
        return new Response(JSON.stringify({ public_repos: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Service Unavailable', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-49' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;

    // Prior valid earned scores preserved intact (no drop from 76 -> 43 and no fabricated 70s)
    expect(body.scores.resume).toBe(85);
    expect(body.scores.projects).toBe(78);
    expect(body.projectsScore).toBe(78);
    expect(body.scores.github).toBe(92);
    expect(body.scores.linkedin).toBe(75);
    expect(body.scores.leetcode).toBe(80);
    expect(body.scores.coding_practice).toBe(80);
    expect(body.scores.mock_interview).toBe(72);
    expect(body.totalReadiness).toBe(76);

    // GitHub REST heuristic fallback was skipped to protect the verified 92 score
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('api.github.com'))).toBe(false);

    // Last-succeeded timestamps preserved for errored pillars and updated for healthy linkedin
    expect(body.readiness.breakdown.resume).toMatchObject({
      raw_score: 85,
      status: 'partial',
      preserved: true,
      last_succeeded_at: PRIOR_TS.resume,
      error: 'Resume parser timeout',
    });
    expect(body.readiness.breakdown.projects).toMatchObject({
      raw_score: 78,
      status: 'partial',
      preserved: true,
      last_succeeded_at: PRIOR_TS.projects,
    });
    expect(body.readiness.breakdown.github).toMatchObject({
      raw_score: 92,
      status: 'partial',
      preserved: true,
      last_succeeded_at: PRIOR_TS.github,
      error: 'GitHub service unavailable',
    });
    expect(body.readiness.breakdown.leetcode).toMatchObject({
      raw_score: 80,
      status: 'partial',
      preserved: true,
      last_succeeded_at: PRIOR_TS.leetcode,
    });
    expect(body.readiness.breakdown.linkedin.preserved).toBe(false);
    expect(body.readiness.breakdown.linkedin.status).toBe('available');
    expect(body.readiness.breakdown.linkedin.last_succeeded_at).not.toBe(PRIOR_TS.linkedin);

    // Persisted review clears errored stubs and keeps honest error strings
    expect(writes.reviewUpserts).toHaveLength(1);
    const savedReview = writes.reviewUpserts[0].result as Record<string, unknown>;
    expect(savedReview.resume_review).toBeNull();
    expect(savedReview.github_review).toBeNull();
    expect(savedReview.leetcode_review).toBeNull();
    expect(savedReview.resume_error).toBe('Resume parser timeout');
    expect(savedReview.github_error).toBe('GitHub service unavailable');
    expect(savedReview.leetcode_error).toBeTruthy();

    expect(writes.readinessUpserts).toHaveLength(1);
    const savedRawInputs = writes.readinessUpserts[0].raw_inputs as Record<string, unknown>;
    expect(savedRawInputs.preserved_pillars).toEqual(
      expect.arrayContaining(['resume', 'projects', 'github', 'leetcode', 'coding_practice']),
    );
  });

  it('preserves prior resume and projects scores when storage download fails temporarily', async () => {
    const { admin } = buildAdminMock({
      resumeDownloadError: 'Storage gateway timeout',
      profile: buildProfile({ github_username: null, leetcode_url: null, linkedin_pdf_path: null, linkedin_url: null }),
    });
    hoisted.createAdminClient.mockReturnValue(admin);
    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: null,
      extracted_projects: [],
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-49' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;
    expect(body.scores.resume).toBe(85);
    expect(body.scores.projects).toBe(78);
    expect(body.readiness.breakdown.resume.last_succeeded_at).toBe(PRIOR_TS.resume);
    expect(body.readiness.breakdown.projects.last_succeeded_at).toBe(PRIOR_TS.projects);
    expect(body.readiness.breakdown.resume.preserved).toBe(true);
    expect(body.readiness.breakdown.projects.preserved).toBe(true);
  });

  it('ignores truthy { exists: false, score: 0 } LeetCode stub even without leetcode_error string', async () => {
    const { admin } = buildAdminMock({
      profile: buildProfile({ github_username: null, linkedin_pdf_path: null, linkedin_url: null }),
    });
    hoisted.createAdminClient.mockReturnValue(admin);
    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 86, has_project_stack_and_impact: true },
          leetcode_review: { exists: false, score: 0 },
          extracted_projects: [],
        };
      }
      return { exists: false, score: 0 };
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-49' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;
    expect(body.scores.leetcode).toBe(80);
    expect(body.scores.coding_practice).toBe(80);
    expect(body.readiness.breakdown.leetcode.preserved).toBe(true);
    expect(body.readiness.breakdown.leetcode.last_succeeded_at).toBe(PRIOR_TS.leetcode);
    expect(body.review.leetcode_review).toBeNull();
    expect(body.review.leetcode_error).toBeTruthy();
  });

  it('preserves prior scores and timestamps during streaming partial outages', async () => {
    const { admin, writes } = buildAdminMock();
    hoisted.createAdminClient.mockReturnValue(admin);

    const encoder = new TextEncoder();
    const ndjson = [
      { type: 'started', pillars: { resume: 'running', github: 'running', leetcode: 'running', linkedin: 'running' } },
      { type: 'pillar', pillar: 'resume', status: 'error', error: 'Resume timeout', data: { score: 0 } },
      { type: 'pillar', pillar: 'github', status: 'error', error: 'GitHub rate limit', data: { score: 70 } },
      { type: 'pillar', pillar: 'leetcode', status: 'error', error: 'LeetCode timeout', data: { exists: false, score: 0 } },
      { type: 'pillar', pillar: 'linkedin', status: 'completed', data: { score: 79 } },
      {
        type: 'complete',
        result: {
          resume_error: 'Resume timeout',
          github_error: 'GitHub rate limit',
          leetcode_error: 'LeetCode timeout',
          linkedin_review: { score: 79 },
          extracted_projects: [],
        },
      },
    ].map((e) => `${JSON.stringify(e)}\n`).join('');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(ndjson));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
    )));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify({ userId: 'student-49', stream: true }),
      }),
    );

    const text = await res.text();
    const { events } = parseNdjsonLines(text);
    const completeEvent = events.find(
      (event): event is Extract<ProfileAnalysisStreamEvent, { type: 'complete' }> => event.type === 'complete',
    );
    expect(completeEvent).toBeTruthy();
    const payload = completeEvent!.payload as unknown as AnalyzeResponseBody;

    expect(payload.scores.resume).toBe(85);
    expect(payload.scores.projects).toBe(78);
    expect(payload.scores.github).toBe(92);
    expect(payload.scores.leetcode).toBe(80);
    expect(payload.scores.linkedin).toBe(79);
    expect(payload.readiness.breakdown.resume.last_succeeded_at).toBe(PRIOR_TS.resume);
    expect(payload.readiness.breakdown.projects.last_succeeded_at).toBe(PRIOR_TS.projects);
    expect(payload.readiness.breakdown.github.last_succeeded_at).toBe(PRIOR_TS.github);
    expect(payload.readiness.breakdown.leetcode.last_succeeded_at).toBe(PRIOR_TS.leetcode);
    expect(payload.readiness.breakdown.linkedin.preserved).toBe(false);
    expect(payload.readiness.breakdown.linkedin.last_succeeded_at).not.toBe(PRIOR_TS.linkedin);

    const savedReadiness = writes.readinessUpserts[0];
    expect(savedReadiness.total_score).toBe(payload.totalReadiness);
  });

  it('updates scores and advances last_succeeded_at when upstream succeeds cleanly', async () => {
    const { admin } = buildAdminMock();
    hoisted.createAdminClient.mockReturnValue(admin);
    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: { score: 91, has_project_stack_and_impact: true },
      github_review: { score: 94 },
      linkedin_review: { score: 82 },
      leetcode_review: { exists: true, total_solved: 140, score: 88, error: null },
      extracted_projects: [],
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-49' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;
    expect(body.scores.resume).toBe(91);
    expect(body.scores.projects).toBe(91);
    expect(body.scores.github).toBe(94);
    expect(body.scores.linkedin).toBe(82);
    expect(body.scores.leetcode).toBe(88);
    expect(body.readiness.preserved_pillars).toEqual([]);
    expect(body.readiness.breakdown.resume.last_succeeded_at).not.toBe(PRIOR_TS.resume);
    expect(body.readiness.breakdown.github.last_succeeded_at).not.toBe(PRIOR_TS.github);
    expect(body.readiness.breakdown.leetcode.last_succeeded_at).not.toBe(PRIOR_TS.leetcode);
  });
});
