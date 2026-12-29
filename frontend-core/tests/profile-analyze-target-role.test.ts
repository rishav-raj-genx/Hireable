import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: vi.fn(),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: vi.fn(),
}));

vi.mock('@/lib/backend-services', () => ({
  getAutomationBaseUrl: vi.fn(() => 'http://127.0.0.1:8001'),
  getProfileReviewBaseUrl: vi.fn(() => 'http://127.0.0.1:8000'),
  serviceRequest: vi.fn(),
}));

function createAdminMock(targetRole: string | null) {
  return {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          single: vi.fn().mockResolvedValue({
            data: {
              id: 'student-47',
              email: 'priya@example.com',
              display_name: 'Priya Sharma',
              role: 'student',
              target_role: targetRole,
              github_username: null,
              leetcode_url: null,
              resume_pdf_path: 'student-47/resume.pdf',
              linkedin_pdf_path: 'student-47/linkedin.pdf',
              onboarding_completed_at: '2026-10-01T00:00:00.000Z',
              created_at: '2026-10-01T00:00:00.000Z',
              projects: [],
            },
            error: null,
          }),
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          eq: vi.fn(() => ({
            order: vi.fn(() => ({
              limit: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              })),
            })),
          })),
          order: vi.fn(() => ({
            limit: vi.fn().mockResolvedValue({ data: [], error: null }),
          })),
        })),
        or: vi.fn(() => ({
          eq: vi.fn(() => ({
            order: vi.fn(() => ({
              limit: vi.fn(() => ({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              })),
            })),
          })),
        })),
      })),
      update: vi.fn(() => ({
        eq: vi.fn().mockResolvedValue({ error: null }),
      })),
      upsert: vi.fn().mockResolvedValue({ error: null }),
    })),
    storage: {
      from: vi.fn(() => ({
        download: vi.fn().mockResolvedValue({
          data: new Blob(['%PDF-1.4 sample document']),
          error: null,
        }),
      })),
    },
  };
}

describe('POST /api/profile-review/analyze target_role forwarding', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'test-internal-secret-47';
    const { createServerSessionClient } = await import('@/lib/supabase-session-server');
    vi.mocked(createServerSessionClient).mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'student-47', email: 'priya@example.com' } },
          error: null,
        }),
      },
    } as unknown as ReturnType<typeof createServerSessionClient>);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('forwards profile target_role to /analyze-profile/stream and 404 /analyze-profile fallback', async () => {
    const { createAdminClient } = await import('@/lib/supabase-server');
    vi.mocked(createAdminClient).mockReturnValue(
      createAdminMock('B.Com Accounts Executive') as unknown as ReturnType<typeof createAdminClient>,
    );

    const capturedStreamForms: FormData[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body instanceof FormData) {
          capturedStreamForms.push(init.body);
        }
        return new Response('Not Found', { status: 404 });
      }),
    );

    const { serviceRequest } = await import('@/lib/backend-services');
    const capturedServiceForms: FormData[] = [];
    vi.mocked(serviceRequest).mockImplementation(async (_url, options) => {
      if (options?.body instanceof FormData) {
        capturedServiceForms.push(options.body);
      }
      return {
        resume_review: { score: 85, has_quantifiable_metrics: true },
        github_review: null,
        linkedin_review: { score: 70 },
        leetcode_review: null,
        extracted_projects: [],
      };
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
        },
        body: JSON.stringify({ userId: 'student-47', stream: true }),
      }),
    );

    expect(res.status).toBe(200);
    await res.text();
    expect(capturedStreamForms).toHaveLength(1);
    expect(capturedStreamForms[0].get('target_role')).toBe('B.Com Accounts Executive');
    expect(capturedServiceForms).toHaveLength(1);
    expect(capturedServiceForms[0].get('target_role')).toBe('B.Com Accounts Executive');
  });

  it('forwards target_role to /review/linkedin fallback and omits it when blank', async () => {
    const { createAdminClient } = await import('@/lib/supabase-server');
    const { serviceRequest } = await import('@/lib/backend-services');
    const { POST } = await import('@/app/api/profile-review/analyze/route');

    vi.mocked(createAdminClient).mockReturnValue(
      createAdminMock('HR Coordinator') as unknown as ReturnType<typeof createAdminClient>,
    );
    const capturedCalls: Array<{ url: string; targetRole: FormDataEntryValue | null }> = [];
    vi.mocked(serviceRequest).mockImplementation(async (url, options) => {
      const targetRole = options?.body instanceof FormData ? options.body.get('target_role') : null;
      capturedCalls.push({ url: String(url), targetRole });
      if (String(url).endsWith('/review/linkedin')) {
        return { score: 70 };
      }
      return {
        resume_review: { score: 80 },
        github_review: null,
        linkedin_review: null,
        leetcode_review: null,
        extracted_projects: [],
      };
    });

    const hrRes = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-47' }),
      }),
    );
    expect(hrRes.status).toBe(200);
    expect(capturedCalls).toEqual([
      { url: 'http://127.0.0.1:8000/analyze-profile', targetRole: 'HR Coordinator' },
      { url: 'http://127.0.0.1:8000/review/linkedin', targetRole: 'HR Coordinator' },
    ]);

    capturedCalls.length = 0;
    vi.mocked(createAdminClient).mockReturnValue(
      createAdminMock(null) as unknown as ReturnType<typeof createAdminClient>,
    );
    const blankRes = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-47' }),
      }),
    );
    expect(blankRes.status).toBe(200);
    expect(capturedCalls).toEqual([
      { url: 'http://127.0.0.1:8000/analyze-profile', targetRole: null },
      { url: 'http://127.0.0.1:8000/review/linkedin', targetRole: null },
    ]);
  });
});
