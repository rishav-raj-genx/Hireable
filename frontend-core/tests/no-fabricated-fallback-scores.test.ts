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

function buildProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'student-46',
    email: 'student46@example.com',
    display_name: 'Student Forty Six',
    role: 'student',
    github_username: 'octocat',
    leetcode_url: null,
    linkedin_url: 'https://linkedin.com/in/octocat',
    linkedin_text: 'Built distributed systems in Go and TypeScript',
    linkedin_pdf_path: null,
    resume_pdf_path: 'student-46/resume.pdf',
    onboarding_completed_at: '2026-10-01T00:00:00.000Z',
    created_at: '2026-10-01T00:00:00.000Z',
    projects: [],
    ...overrides,
  };
}

function buildAdminMock(profile: Record<string, unknown>) {
  return {
    from: (table: string) => ({
      select: () => {
        if (table === 'profiles') {
          return {
            eq: () => ({
              single: async () => ({ data: profile, error: null }),
            }),
          };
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
        return {
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        };
      },
      update: () => ({ eq: async () => ({ error: null }) }),
      upsert: async () => ({ error: null }),
    }),
    storage: {
      from: () => ({
        download: async () => ({ data: new Blob(['%PDF-1.4']), error: null }),
      }),
    },
  };
}

interface AnalyzeResponseBody {
  scores: Record<string, number>;
  projectsScore: number;
  totalReadiness: number;
  readiness: {
    breakdown: Record<string, { raw_score: number; present: boolean; status?: string }>;
  };
  review: Record<string, unknown>;
}

describe('Issue #46: no fabricated fallback scores or capability flags on missing/failed evidence', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'test-secret-46';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'student-46', email: 'student46@example.com' } },
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('returns 0 projectsScore and unavailable statuses for unreadable resume (score=0), failed GitHub, and unverified LinkedIn URL/text', async () => {
    hoisted.createAdminClient.mockReturnValue(buildAdminMock(buildProfile()));
    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 0, has_project_stack_and_impact: false },
          github_review: {
            score: 70,
            has_unit_tests: true,
            has_ci_cd: true,
            has_architecture_diagrams: true,
            has_pinned_repos: true,
            has_recent_commit_activity: true,
          },
          github_error: 'GitHub upstream rate limited',
          linkedin_review: null,
          extracted_projects: [],
        };
      }
      throw new Error('GitHub review endpoint unavailable');
    });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Service Unavailable', { status: 503 })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-46' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;

    expect(body.scores.resume).toBe(0);
    expect(body.scores.projects).toBe(0);
    expect(body.projectsScore).toBe(0);
    expect(body.scores.github).toBe(0);
    expect(body.scores.linkedin).toBe(0);
    expect(body.totalReadiness).toBe(0);

    expect(body.review.github_review).toBeNull();
    expect(body.review.github_error).toBe('GitHub API returned HTTP 503');
    expect(body.review.linkedin_review).toBeNull();
    expect(typeof body.review.linkedin_error).toBe('string');
    expect(String(body.review.linkedin_error)).toContain('LinkedIn PDF');

    expect(body.readiness.breakdown.resume).toMatchObject({ raw_score: 0, present: false, status: 'unavailable' });
    expect(body.readiness.breakdown.projects).toMatchObject({ raw_score: 0, present: false, status: 'unavailable' });
    expect(body.readiness.breakdown.github).toMatchObject({ raw_score: 0, present: false, status: 'unavailable' });
    expect(body.readiness.breakdown.linkedin).toMatchObject({ raw_score: 0, present: false, status: 'unavailable' });
  });

  it('clears bogus resume_review and skips project score derivation when resume_error is present', async () => {
    hoisted.createAdminClient.mockReturnValue(
      buildAdminMock(buildProfile({ github_username: null, linkedin_url: null, linkedin_text: null })),
    );
    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: { score: 88, has_project_stack_and_impact: true },
      resume_error: 'Unable to extract text from corrupted PDF',
      extracted_projects: [],
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-46' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;
    expect(body.scores.resume).toBe(0);
    expect(body.projectsScore).toBe(0);
    expect(body.review.resume_review).toBeNull();
    expect(body.review.resume_error).toBe('Unable to extract text from corrupted PDF');
    expect(body.readiness.breakdown.resume.status).toBe('unavailable');
    expect(body.readiness.breakdown.projects.status).toBe('unavailable');
  });

  it('derives projectsScore honestly from valid resume impact without a 50/70 floor and returns 0 when impact flag is absent', async () => {
    hoisted.createAdminClient.mockReturnValue(
      buildAdminMock(buildProfile({ github_username: null, linkedin_url: null, linkedin_text: null })),
    );

    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: { score: 42, has_project_stack_and_impact: true },
      extracted_projects: [],
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const withImpactRes = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-46' }),
      }),
    );
    const withImpactBody = (await withImpactRes.json()) as AnalyzeResponseBody;
    expect(withImpactBody.projectsScore).toBe(42);
    expect(withImpactBody.readiness.breakdown.projects).toMatchObject({ present: true, status: 'available' });

    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: { score: 82, has_project_stack_and_impact: false },
      extracted_projects: [],
    });
    const noImpactRes = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-46' }),
      }),
    );
    const noImpactBody = (await noImpactRes.json()) as AnalyzeResponseBody;
    expect(noImpactBody.projectsScore).toBe(0);
    expect(noImpactBody.readiness.breakdown.projects).toMatchObject({ present: false, status: 'unavailable' });
  });

  it('marks GitHub REST fallback as partial with has_pinned_repos=false and records unverified checks when /repos fails', async () => {
    hoisted.createAdminClient.mockReturnValue(
      buildAdminMock(buildProfile({ linkedin_url: null, linkedin_text: null })),
    );
    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 75, has_project_stack_and_impact: false },
          github_review: null,
          extracted_projects: [],
        };
      }
      throw new Error('GitHub service unavailable');
    });

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/repos')) {
        return new Response('Forbidden', { status: 403 });
      }
      return new Response(JSON.stringify({ public_repos: 6 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-46' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as AnalyzeResponseBody;
    const ghReview = body.review.github_review as Record<string, unknown>;
    expect(body.scores.github).toBeLessThanOrEqual(50);
    expect(ghReview.inspection_status).toBe('partial');
    expect(ghReview.has_pinned_repos).toBe(false);
    expect(ghReview.has_recent_commit_activity).toBe(false);
    expect(ghReview.has_unit_tests).toBe(false);
    expect(ghReview.has_ci_cd).toBe(false);
    expect(ghReview.has_architecture_diagrams).toBe(false);
    expect(ghReview.unavailable_checks).toEqual([
      'pinned_repos',
      'unit_tests',
      'ci_cd',
      'architecture_diagrams',
      'secret_scan',
      'recent_commit_activity',
    ]);
    expect(body.readiness.breakdown.github.status).toBe('partial');
  });

  it('strips errored pillar review payloads and skips projects in streaming mode when resume score is 0', async () => {
    hoisted.createAdminClient.mockReturnValue(buildAdminMock(buildProfile()));

    const encoder = new TextEncoder();
    const lines = [
      { type: 'started', pillars: { resume: 'running', github: 'running', leetcode: 'skipped', linkedin: 'skipped' } },
      { type: 'pillar', pillar: 'resume', status: 'completed', data: { score: 0 }, error: null, duration_ms: 8 },
      {
        type: 'pillar',
        pillar: 'github',
        status: 'error',
        data: { score: 70, has_unit_tests: true, has_ci_cd: true, has_architecture_diagrams: true },
        error: 'GitHub rate limit exceeded',
        duration_ms: 15,
      },
      {
        type: 'complete',
        result: {
          resume_review: { score: 0 },
          github_review: { score: 70, has_unit_tests: true, has_ci_cd: true, has_architecture_diagrams: true },
          github_error: 'GitHub rate limit exceeded',
          linkedin_review: null,
          extracted_projects: [],
        },
      },
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const line of lines) {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        }
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/x-ndjson' },
    })));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify({ userId: 'student-46', stream: true }),
      }),
    );

    const { events, errors } = parseNdjsonLines(await res.text());
    expect(errors).toEqual([]);

    const ghEvent = events.find(
      (e): e is Extract<ProfileAnalysisStreamEvent, { type: 'pillar' }> =>
        e.type === 'pillar' && e.pillar === 'github' && e.status === 'error',
    );
    expect(ghEvent).toMatchObject({ status: 'error', score: null, review: null, error: 'GitHub rate limit exceeded' });

    const projectsEvent = events.find(
      (e): e is Extract<ProfileAnalysisStreamEvent, { type: 'pillar' }> =>
        e.type === 'pillar' && e.pillar === 'projects',
    );
    expect(projectsEvent).toMatchObject({ status: 'skipped', score: null });

    const completeEvent = events.find(
      (e): e is Extract<ProfileAnalysisStreamEvent, { type: 'complete' }> => e.type === 'complete',
    );
    expect(completeEvent).toBeDefined();
    const payload = completeEvent!.payload as unknown as AnalyzeResponseBody;
    expect(payload.scores.projects).toBe(0);
    expect(payload.scores.github).toBe(0);
    expect(payload.scores.linkedin).toBe(0);
    expect(payload.review.github_review).toBeNull();
    expect(payload.review.github_error).toBe('GitHub rate limit exceeded');
    expect(payload.review.linkedin_review).toBeNull();
    expect(String(payload.review.linkedin_error)).toContain('LinkedIn PDF');
    expect(payload.readiness.breakdown.projects).toMatchObject({ present: false, status: 'unavailable' });
    expect(payload.readiness.breakdown.github).toMatchObject({ present: false, status: 'unavailable' });
    expect(payload.readiness.breakdown.linkedin).toMatchObject({ present: false, status: 'unavailable' });
  });
});
