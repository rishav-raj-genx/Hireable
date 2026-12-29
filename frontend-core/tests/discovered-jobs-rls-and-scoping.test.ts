import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceClient: { __role: 'service_role', from: vi.fn() },
  discoverAndCacheJobs: vi.fn(),
  browserFrom: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
    from: hoisted.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => hoisted.serviceClient,
}));

vi.mock('@/lib/backend-services', () => ({
  getOptionalAutomationBaseUrl: () => null,
  serviceRequest: vi.fn(),
}));

vi.mock('@/lib/jsearch-service', () => ({
  discoverAndCacheJobs: hoisted.discoverAndCacheJobs,
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: hoisted.browserFrom,
  },
}));

describe('Issue #20: discovered_jobs RLS writes, cache scoping, and global jobs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'student-uuid-1' } } });
  });

  it('passes the service-role client to discoverAndCacheJobs and scopes tertiary fallback read', async () => {
    const fallbackOr = vi.fn().mockReturnThis();
    const fallbackEq = vi.fn().mockReturnThis();
    const fallbackOrder = vi.fn().mockReturnThis();
    const fallbackLimit = vi.fn().mockResolvedValue({
      data: [{ id: 'global-1', student_id: null, is_msot_post: false, title: 'Global SWE' }],
      error: null,
    });

    hoisted.sessionFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  target_role: 'Backend Engineer',
                  target_locations: ['India'],
                  skills: ['TypeScript'],
                  onboarding_completed_at: '2026-10-01T00:00:00.000Z',
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: fallbackEq,
          or: fallbackOr,
          order: fallbackOrder,
          limit: fallbackLimit,
        }),
      };
    });

    hoisted.discoverAndCacheJobs.mockResolvedValueOnce([]);

    const { POST } = await import('@/app/api/jobs/discover/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/jobs/discover', { method: 'POST' }),
    );

    expect(res.status).toBe(200);
    expect(hoisted.discoverAndCacheJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        supabase: hoisted.serviceClient,
        studentId: 'student-uuid-1',
      }),
    );
    expect(fallbackEq).toHaveBeenCalledWith('publication_status', 'published');
    expect(fallbackOr).toHaveBeenCalledWith(
      'student_id.eq.student-uuid-1,student_id.is.null,is_msot_post.eq.true',
    );
  });

  it('surfaces HTTP 502 honestly when tertiary discovered_jobs fallback query fails', async () => {
    hoisted.sessionFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { target_role: 'SWE', target_locations: [], skills: [] },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: vi.fn().mockReturnThis(),
          or: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue({ data: null, error: { message: 'RLS denied' } }),
        }),
      };
    });
    hoisted.discoverAndCacheJobs.mockResolvedValueOnce([]);

    const { POST } = await import('@/app/api/jobs/discover/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/jobs/discover', { method: 'POST' }),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('RLS denied');
  });

  it('includes student_id.is.null global jobs in job-store hydrate main and match queries', async () => {
    const orFilters: string[] = [];
    const globalJob = {
      id: 'global-job-1',
      student_id: null,
      title: 'Backend Engineer',
      company: 'Acme',
      location: 'Remote',
      url: 'https://example.com/jobs/global-1',
      source: 'jsearch_api',
      required_skills: ['TypeScript'],
      matched_skills: ['TypeScript'],
      relevance_score: 85,
      match_reason: 'Match',
      is_remote: true,
      job_type: 'full_time',
      employment_type: 'full_time',
      publication_status: 'published',
      is_msot_post: false,
      posted_at: '2026-10-20T00:00:00.000Z',
    };

    hoisted.browserFrom.mockImplementation(() => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        or: (filter: string) => {
          orFilters.push(filter);
          return chain;
        },
        contains: () => chain,
        order: () => chain,
        then: (resolve: (val: { data: unknown[]; error: null }) => unknown) =>
          Promise.resolve({ data: [globalJob], error: null }).then(resolve),
      };
      return chain;
    });

    const { useJobStore } = await import('@/stores/job-store');
    await useJobStore.getState().hydrate({
      id: 'student-uuid-1',
      targetRole: 'Backend Engineer',
      skills: ['TypeScript'],
    });

    expect(orFilters.length).toBeGreaterThanOrEqual(2);
    expect(
      orFilters.every((f) => f === 'student_id.eq.student-uuid-1,student_id.is.null,is_msot_post.eq.true'),
    ).toBe(true);
    expect(useJobStore.getState().jobs.map((j) => j.id)).toEqual(['global-job-1']);
  });

  it('aligns migration RLS policy to scope global reads and restrict client writes to MSOT admins', () => {
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261229120000_align_discovered_jobs_rls.sql'),
      'utf8',
    );
    expect(sql).toContain('student_id::text = auth.uid()::text');
    expect(sql).toContain('OR student_id IS NULL');
    expect(sql).toContain('OR is_msot_post = true');
    expect(sql).toContain('CREATE POLICY "MSOT admins can manage discovered jobs"');
    expect(sql).toContain('DROP POLICY IF EXISTS "Students can manage own discovered jobs"');
  });
});
