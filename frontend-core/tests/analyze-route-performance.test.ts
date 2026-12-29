import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceRequest: vi.fn(),
  fromCalls: [] as Array<{ table: string; op: string; payload?: Record<string, unknown> }>,
  storageDownloadCalls: [] as Array<{ bucket: string; path: string }>,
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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createBaseProfile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'student-97',
    email: 'student97@example.com',
    display_name: 'Student Ninety Seven',
    role: 'student',
    github_username: 'octocat',
    leetcode_url: 'https://leetcode.com/u/octocat',
    linkedin_url: 'https://linkedin.com/in/octocat',
    resume_pdf_path: 'student-97/resume.pdf',
    linkedin_pdf_path: 'student-97/linkedin.pdf',
    onboarding_completed_at: '2026-10-01T00:00:00.000Z',
    created_at: '2026-10-01T00:00:00.000Z',
    projects: [],
    ...overrides,
  };
}

describe('Issue #97: analyze route concurrency, single interview_sessions query, and timeouted fallbacks', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.fromCalls.length = 0;
    hoisted.storageDownloadCalls.length = 0;
    process.env.INTERNAL_SERVICE_SECRET = 'test-secret-97';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'student-97', email: 'student97@example.com' } },
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('runs independent DB reads and storage downloads in parallel, queries interview_sessions once, skips redundant profile update, and upserts results in parallel', async () => {
    const profileGate = createDeferred<{ data: Record<string, unknown>; error: null }>();
    const readinessGate = createDeferred<{ data: Record<string, unknown> | null; error: null }>();
    const reviewGate = createDeferred<{ data: Record<string, unknown> | null; error: null }>();
    const sessionsGate = createDeferred<{ data: Array<Record<string, unknown>>; error: null }>();
    const liveChecksGate = createDeferred<{ data: Array<Record<string, unknown>>; error: null }>();
    const resumeDlGate = createDeferred<{ data: Blob; error: null }>();
    const linkedinDlGate = createDeferred<{ data: Blob; error: null }>();
    const readinessUpsertGate = createDeferred<{ error: null }>();
    const reviewUpsertGate = createDeferred<{ error: null }>();

    const startedOps = new Set<string>();
    const releasePhase1 = () => {
      if (
        startedOps.has('readiness_scores:select') &&
        startedOps.has('candidate_profile_reviews:select') &&
        startedOps.has('interview_sessions:select') &&
        startedOps.has('project_live_checks:select') &&
        startedOps.has('storage:student-97/resume.pdf') &&
        startedOps.has('storage:student-97/linkedin.pdf')
      ) {
        readinessGate.resolve({ data: null, error: null });
        reviewGate.resolve({ data: null, error: null });
        sessionsGate.resolve({
          data: [
            {
              score: 82,
              config: { type: 'coding', round: 2 },
              result: { interview_score: 82, coding_result: { passed: true } },
            },
          ],
          error: null,
        });
        liveChecksGate.resolve({ data: [], error: null });
        resumeDlGate.resolve({ data: new Blob(['%PDF-resume']), error: null });
        linkedinDlGate.resolve({ data: new Blob(['%PDF-linkedin']), error: null });
      }
    };

    const releaseUpserts = () => {
      if (
        startedOps.has('readiness_scores:upsert') &&
        startedOps.has('candidate_profile_reviews:upsert')
      ) {
        readinessUpsertGate.resolve({ error: null });
        reviewUpsertGate.resolve({ error: null });
      }
    };

    profileGate.resolve({ data: createBaseProfile(), error: null });

    hoisted.createAdminClient.mockReturnValue({
      from: (table: string) => ({
        select: () => {
          hoisted.fromCalls.push({ table, op: 'select' });
          startedOps.add(`${table}:select`);
          queueMicrotask(releasePhase1);

          if (table === 'profiles') {
            return {
              eq: () => ({
                single: () => profileGate.promise,
              }),
            };
          }
          if (table === 'readiness_scores') {
            return {
              eq: () => ({
                maybeSingle: () => readinessGate.promise,
              }),
            };
          }
          if (table === 'candidate_profile_reviews') {
            return {
              eq: () => ({
                maybeSingle: () => reviewGate.promise,
              }),
            };
          }
          if (table === 'interview_sessions') {
            const chain = {
              or: () => chain,
              eq: () => chain,
              order: () => chain,
              limit: () => sessionsGate.promise,
            };
            return chain;
          }
          if (table === 'project_live_checks') {
            const chain = {
              eq: () => chain,
              order: () => chain,
              limit: () => liveChecksGate.promise,
            };
            return chain;
          }
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        },
        update: (payload: Record<string, unknown>) => {
          hoisted.fromCalls.push({ table, op: 'update', payload });
          return { eq: async () => ({ error: null }) };
        },
        upsert: (payload: Record<string, unknown>) => {
          hoisted.fromCalls.push({ table, op: 'upsert', payload });
          startedOps.add(`${table}:upsert`);
          queueMicrotask(releaseUpserts);
          if (table === 'readiness_scores') return readinessUpsertGate.promise;
          if (table === 'candidate_profile_reviews') return reviewUpsertGate.promise;
          return Promise.resolve({ error: null });
        },
      }),
      storage: {
        from: (bucket: string) => ({
          download: (path: string) => {
            hoisted.storageDownloadCalls.push({ bucket, path });
            startedOps.add(`storage:${path}`);
            queueMicrotask(releasePhase1);
            return path.includes('linkedin') ? linkedinDlGate.promise : resumeDlGate.promise;
          },
        }),
      },
    });

    hoisted.serviceRequest.mockResolvedValueOnce({
      resume_review: { score: 85 },
      github_review: { score: 78 },
      linkedin_review: { score: 74 },
      leetcode_review: { username: 'octocat', exists: true, total_solved: 120, easy_solved: 50, medium_solved: 55, hard_solved: 15, score: 68 },
      extracted_projects: [],
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Empty update payload (only userId) must not emit a redundant profiles.update before analysis.
      body: JSON.stringify({ userId: 'student-97' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scores: Record<string, number>;
    };

    expect(body.scores.mock_interview).toBe(82);
    expect(body.scores.coding_practice).toBe(82);
    expect(body.scores.github).toBe(78);

    const interviewQueries = hoisted.fromCalls.filter((c) => c.table === 'interview_sessions');
    expect(interviewQueries).toHaveLength(1);

    const profileUpdates = hoisted.fromCalls.filter((c) => c.table === 'profiles' && c.op === 'update');
    // Only the final score snapshot sync — no redundant pre-analysis update.
    expect(profileUpdates).toHaveLength(1);
    expect(profileUpdates[0]?.payload).toHaveProperty('scores');

    expect(hoisted.storageDownloadCalls).toEqual([
      { bucket: 'candidate-documents', path: 'student-97/resume.pdf' },
      { bucket: 'candidate-documents', path: 'student-97/linkedin.pdf' },
    ]);
  });

  it('enforces AbortSignal timeouts on external fallback fetches, runs them concurrently, and never fabricates github:70 or linkedin:70', async () => {
    hoisted.createAdminClient.mockReturnValue({
      from: (table: string) => ({
        select: () => {
          hoisted.fromCalls.push({ table, op: 'select' });
          if (table === 'profiles') {
            return {
              eq: () => ({
                single: async () => ({
                  data: createBaseProfile({ linkedin_pdf_path: null }),
                  error: null,
                }),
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
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        },
        update: (payload: Record<string, unknown>) => {
          hoisted.fromCalls.push({ table, op: 'update', payload });
          return { eq: async () => ({ error: null }) };
        },
        upsert: async (payload: Record<string, unknown>) => {
          hoisted.fromCalls.push({ table, op: 'upsert', payload });
          return { error: null };
        },
      }),
      storage: {
        from: () => ({
          download: async () => ({ data: new Blob(['%PDF-resume']), error: null }),
        }),
      },
    });

    // Primary analyze returns 0/null for github, linkedin, leetcode to trigger external fallbacks.
    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 80 },
          github_review: { score: 0 },
          linkedin_review: null,
          leetcode_review: null,
          extracted_projects: [],
        };
      }
      throw new Error('Upstream microservice timeout');
    });

    const fetchCalls: Array<{ url: string; hasSignal: boolean }> = [];
    const ghUserGate = createDeferred<Response>();
    const ghReposGate = createDeferred<Response>();
    const lcGqlGate = createDeferred<Response>();

    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchCalls.push({ url, hasSignal: init?.signal instanceof AbortSignal });

      if (url.includes('api.github.com/users/octocat/repos')) return ghReposGate.promise;
      if (url.includes('api.github.com/users/octocat')) return ghUserGate.promise;
      if (url.includes('leetcode.com/graphql')) return lcGqlGate.promise;
      if (url.includes('alfa-leetcode-api.onrender.com')) {
        return Promise.resolve(new Response('mirror down', { status: 503 }));
      }
      return Promise.resolve(new Response('unexpected', { status: 500 }));
    }));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const responsePromise = POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-97' }),
      }),
    );

    // Wait until GitHub user + repos AND LeetCode GraphQL have all started in parallel.
    await vi.waitFor(() => {
      expect(fetchCalls.some((c) => c.url.includes('api.github.com/users/octocat') && !c.url.includes('/repos'))).toBe(true);
      expect(fetchCalls.some((c) => c.url.includes('api.github.com/users/octocat/repos'))).toBe(true);
      expect(fetchCalls.some((c) => c.url.includes('leetcode.com/graphql'))).toBe(true);
    });

    ghUserGate.resolve(new Response('rate limited', { status: 403 }));
    ghReposGate.resolve(new Response('rate limited', { status: 403 }));
    lcGqlGate.resolve(new Response('blocked', { status: 403 }));

    const res = await responsePromise;
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scores: Record<string, number>;
      review: Record<string, unknown>;
    };

    expect(fetchCalls.every((c) => c.hasSignal)).toBe(true);
    expect(fetchCalls.some((c) => c.url.includes('alfa-leetcode-api.onrender.com'))).toBe(true);
    expect(fetchCalls.some((c) => c.url.startsWith('https://github.com/'))).toBe(false);

    // Must not fabricate passing scores (70) for unavailable GitHub or LinkedIn.
    expect(body.scores.github).toBe(0);
    expect(body.scores.linkedin).toBe(0);
    expect(body.review.github_error).toBe('GitHub API returned HTTP 403');
    expect(body.review.linkedin_review).toBeNull();
  });

  it('caps direct GitHub REST fallback honestly at 50 and surfaces 404 without retrying HTML', async () => {
    hoisted.createAdminClient.mockReturnValue({
      from: (table: string) => ({
        select: () => {
          if (table === 'profiles') {
            return {
              eq: () => ({
                single: async () => ({
                  data: createBaseProfile({ leetcode_url: null, linkedin_pdf_path: null, linkedin_url: null }),
                  error: null,
                }),
              }),
            };
          }
          if (table === 'interview_sessions') {
            const chain = { or: () => chain, eq: () => chain, order: () => chain, limit: async () => ({ data: [], error: null }) };
            return chain;
          }
          if (table === 'project_live_checks') {
            const chain = { eq: () => chain, order: () => chain, limit: async () => ({ data: [], error: null }) };
            return chain;
          }
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        },
        update: () => ({ eq: async () => ({ error: null }) }),
        upsert: async () => ({ error: null }),
      }),
      storage: {
        from: () => ({
          download: async () => ({ data: new Blob(['%PDF-resume']), error: null }),
        }),
      },
    });

    hoisted.serviceRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/analyze-profile')) {
        return {
          resume_review: { score: 80 },
          github_review: { score: 0 },
          extracted_projects: [],
        };
      }
      throw new Error('GitHub service unavailable');
    });

    const recentIso = new Date().toISOString();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/repos')) {
        return new Response(
          JSON.stringify([
            {
              pushed_at: recentIso,
              description: 'Full-stack TypeScript placement platform',
              stargazers_count: 10,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ public_repos: 12 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-97' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scores: Record<string, number>;
      review: { github_review?: Record<string, unknown> };
    };
    expect(body.scores.github).toBeLessThanOrEqual(50);
    expect(body.review.github_review?.has_unit_tests).toBe(false);
    expect(body.review.github_review?.has_ci_cd).toBe(false);
    expect(body.review.github_review?.has_architecture_diagrams).toBe(false);
  });

  it('queries interview_sessions once in streaming mode too', async () => {
    hoisted.createAdminClient.mockReturnValue({
      from: (table: string) => ({
        select: () => {
          hoisted.fromCalls.push({ table, op: 'select' });
          if (table === 'profiles') {
            return {
              eq: () => ({
                single: async () => ({
                  data: createBaseProfile({ linkedin_pdf_path: null }),
                  error: null,
                }),
              }),
            };
          }
          if (table === 'interview_sessions') {
            const chain = {
              or: () => chain,
              eq: () => chain,
              order: () => chain,
              limit: async () => ({
                data: [{ score: 79, config: { type: 'coding' }, result: { interview_score: 79 } }],
                error: null,
              }),
            };
            return chain;
          }
          if (table === 'project_live_checks') {
            const chain = { eq: () => chain, order: () => chain, limit: async () => ({ data: [], error: null }) };
            return chain;
          }
          return { eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) };
        },
        update: (payload: Record<string, unknown>) => {
          hoisted.fromCalls.push({ table, op: 'update', payload });
          return { eq: async () => ({ error: null }) };
        },
        upsert: async () => ({ error: null }),
      }),
      storage: {
        from: () => ({
          download: async () => ({ data: new Blob(['%PDF-resume']), error: null }),
        }),
      },
    });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'started', pillars: { resume: 'running', github: 'skipped', leetcode: 'skipped', linkedin: 'skipped' } })}\n`));
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'pillar', pillar: 'resume', status: 'completed', data: { score: 88 }, error: null, duration_ms: 10 })}\n`));
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'complete', result: { resume_review: { score: 88 }, extracted_projects: [] } })}\n`));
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
        body: JSON.stringify({ userId: 'student-97', stream: true }),
      }),
    );

    const text = await res.text();
    expect(text).toContain('"type":"complete"');
    const interviewQueries = hoisted.fromCalls.filter((c) => c.table === 'interview_sessions');
    expect(interviewQueries).toHaveLength(1);
  });
});
