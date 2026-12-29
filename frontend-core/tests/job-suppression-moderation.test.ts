import React from 'react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DISCOVERED_JOB_COLUMNS,
  normalizeDiscoveredJobs,
} from '@/lib/discovered-jobs';
import {
  discoverAndCacheJobs,
  isSuppressedOrHiddenJob,
  mergeJobRowPreservingOwnership,
} from '@/lib/jsearch-service';
import type { DiscoveredJob } from '@/types';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceFrom: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateJobsCache: vi.fn().mockResolvedValue({ success: true }),
  refresh: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: hoisted.revalidatePath,
}));

vi.mock('@/app/actions/revalidate-jobs', () => ({
  revalidateJobsCache: hoisted.revalidateJobsCache,
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.serviceFrom,
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: hoisted.refresh, push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/lib/supabase-client', () => ({
  supabase: {
    from: () => ({
      insert: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    }),
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { POST as moderatePost } from '@/app/api/admin/jobs/moderate/route';
import { AdminJobsWorkspace } from '@/components/admin/AdminJobsWorkspace';

describe('Issue #77: suppression metadata, JSearch refresh guard, and moderation API', () => {
  const savedJSearchKey = process.env.JSEARCH_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.JSEARCH_API_KEY;
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    if (savedJSearchKey === undefined) delete process.env.JSEARCH_API_KEY;
    else process.env.JSEARCH_API_KEY = savedJSearchKey;
  });

  it('includes suppression columns in DISCOVERED_JOB_COLUMNS and normalizes them', () => {
    for (const col of ['hidden_reason', 'hidden_by', 'hidden_at', 'suppressed_from_refresh']) {
      expect(DISCOVERED_JOB_COLUMNS).toContain(col);
    }

    const [job] = normalizeDiscoveredJobs([
      {
        id: 'susp-1',
        title: 'Suspicious Role',
        company: 'BadCo',
        location: 'Remote',
        url: 'https://bad.example/jobs/1',
        description: 'Suspicious posting',
        is_remote: true,
        job_type: 'full_time',
        employment_type: 'full_time',
        publication_status: 'unpublished',
        is_msot_post: false,
        hidden_reason: 'Phishing form',
        hidden_by: 'admin-1',
        hidden_at: '2026-12-28T10:00:00.000Z',
        suppressed_from_refresh: true,
      },
    ]);

    expect(job).toMatchObject({
      hidden_reason: 'Phishing form',
      hidden_by: 'admin-1',
      hidden_at: '2026-12-28T10:00:00.000Z',
      suppressed_from_refresh: true,
    });
  });

  it('preserves suppression metadata and is_msot_post during merge and skips suppressed jobs on refresh', async () => {
    const incoming: DiscoveredJob = {
      id: 'incoming-1',
      title: 'Backend Engineer',
      company: 'Cisco',
      location: 'Remote',
      url: 'https://cisco.com/jobs/openings/101-backend-engineer',
      source: 'jsearch_api',
      description: 'API engineering',
      required_skills: ['TypeScript'],
      matched_skills: ['TypeScript'],
      relevance_score: 90,
      match_reason: 'Live match',
      is_remote: true,
      job_type: 'full_time',
      employment_type: 'full_time',
      publication_status: 'published',
      is_msot_post: false,
      posted_at: '2026-12-20T00:00:00.000Z',
    };

    const existing = {
      id: 'susp-cisco',
      url: incoming.url,
      student_id: null,
      publication_status: 'unpublished',
      is_msot_post: true,
      hidden_reason: 'Suspicious link',
      hidden_by: 'admin-1',
      hidden_at: '2026-12-28T10:00:00.000Z',
      suppressed_from_refresh: true,
    };

    expect(isSuppressedOrHiddenJob(existing)).toBe(true);
    const merged = mergeJobRowPreservingOwnership(incoming, existing);
    expect(merged).toMatchObject({
      id: 'susp-cisco',
      is_msot_post: true,
      publication_status: 'unpublished',
      hidden_reason: 'Suspicious link',
      hidden_by: 'admin-1',
      hidden_at: '2026-12-28T10:00:00.000Z',
      suppressed_from_refresh: true,
    });

    const upsertSpy = vi.fn().mockResolvedValue({ error: null });
    const mockSupabase = {
      from: () => ({
        select: () => ({
          in: async () => ({
            data: [existing],
            error: null,
          }),
        }),
        upsert: upsertSpy,
      }),
    } as unknown as Parameters<typeof discoverAndCacheJobs>[0]['supabase'];

    const returned = await discoverAndCacheJobs({
      supabase: mockSupabase,
      targetRole: 'Backend Engineer',
      skills: ['TypeScript'],
    });

    expect(returned.some((job) => job.url === incoming.url)).toBe(false);
    const upsertedUrls = upsertSpy.mock.calls.flatMap((call) =>
      (call[0] as Array<{ url: string }>).map((row) => row.url),
    );
    expect(upsertedUrls).not.toContain(incoming.url);
  });

  it('skips upsert completely if querying existing jobs fails so hidden jobs cannot resurrect', async () => {
    const upsertSpy = vi.fn();
    const mockSupabase = {
      from: () => ({
        select: () => ({
          in: async () => ({
            data: null,
            error: { message: 'db timeout' },
          }),
        }),
        upsert: upsertSpy,
      }),
    } as unknown as Parameters<typeof discoverAndCacheJobs>[0]['supabase'];

    await discoverAndCacheJobs({
      supabase: mockSupabase,
      targetRole: 'Backend Engineer',
      skills: ['TypeScript'],
    });

    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('hides with reason/actor/timestamp, revalidates caches, logs audit, and restores via POST /api/admin/jobs/moderate', async () => {
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    const updatePayloads: Array<Record<string, unknown>> = [];
    const auditPayloads: Array<Record<string, unknown>> = [];

    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'admin-1', role: 'admin', display_name: 'Placement Admin', email: 'a@msot.edu' },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'discovered_jobs') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'ext-1',
                  title: 'Suspicious Intern',
                  company: 'BadCo',
                  publication_status: 'published',
                  is_msot_post: false,
                },
                error: null,
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            updatePayloads.push(payload);
            return {
              eq: () => ({
                select: () => ({
                  maybeSingle: async () => ({
                    data: { id: 'ext-1', ...payload },
                    error: null,
                  }),
                }),
              }),
            };
          },
        };
      }
      if (table === 'msot_job_audit_logs') {
        return {
          insert: async (payload: Record<string, unknown>) => {
            auditPayloads.push(payload);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const missingReasonRes = await moderatePost(
      new NextRequest('http://localhost:3000/api/admin/jobs/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: 'ext-1', action: 'hide', reason: '   ' }),
      }),
    );
    expect(missingReasonRes.status).toBe(400);

    const hideRes = await moderatePost(
      new NextRequest('http://localhost:3000/api/admin/jobs/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: 'ext-1', action: 'hide', reason: 'Phishing form' }),
      }),
    );
    expect(hideRes.status).toBe(200);
    expect(updatePayloads[0]).toMatchObject({
      publication_status: 'unpublished',
      hidden_reason: 'Phishing form',
      hidden_by: 'admin-1',
      suppressed_from_refresh: true,
    });
    expect(typeof updatePayloads[0].hidden_at).toBe('string');
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/dashboard/jobs');
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/jobs');
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/admin-jobs');
    expect(auditPayloads[0]).toMatchObject({ action: 'unpublished', actor_id: 'admin-1' });

    const restoreRes = await moderatePost(
      new NextRequest('http://localhost:3000/api/admin/jobs/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: 'ext-1', action: 'restore' }),
      }),
    );
    expect(restoreRes.status).toBe(200);
    expect(updatePayloads[1]).toMatchObject({
      publication_status: 'published',
      hidden_reason: null,
      hidden_by: null,
      hidden_at: null,
      suppressed_from_refresh: false,
    });
    expect(auditPayloads[1]).toMatchObject({ action: 'restored', actor_id: 'admin-1' });
  });

  it('rejects non-admin callers on POST /api/admin/jobs/moderate', async () => {
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'student-1' } }, error: null });
    hoisted.serviceFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { id: 'student-1', role: 'student' }, error: null }),
        }),
      }),
    });

    const res = await moderatePost(
      new NextRequest('http://localhost:3000/api/admin/jobs/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: 'ext-1', action: 'hide', reason: 'spam' }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it('renders hide & restore controls for imported jobs in AdminJobsWorkspace and calls moderate API + revalidateJobsCache', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        job: {
          id: 'ext-1',
          publication_status: 'unpublished',
          hidden_reason: 'Duplicate scam listing',
          hidden_by: 'admin-1',
          hidden_at: '2026-12-29T10:00:00.000Z',
          suppressed_from_refresh: true,
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      React.createElement(AdminJobsWorkspace, {
        jobs: [],
        loadError: null,
        importedJobs: [
          {
            id: 'ext-1',
            title: 'Suspicious Intern',
            company: 'BadCo',
            location: 'Remote',
            url: 'https://bad.example/jobs/1',
            source: 'jsearch_api',
            description: 'Role',
            required_skills: [],
            matched_skills: [],
            relevance_score: 70,
            match_reason: 'Match',
            is_remote: true,
            job_type: 'internship',
            employment_type: 'internship',
            publication_status: 'published',
            is_msot_post: false,
            posted_at: '2026-12-20T00:00:00.000Z',
            suppressed_from_refresh: false,
          },
        ],
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide & suppress' }));
    const reasonBox = screen.getByLabelText('Moderation reason *');
    fireEvent.change(reasonBox, { target: { value: 'Duplicate scam listing' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide & suppress' }).slice(-1)[0]);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/jobs/moderate',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            jobId: 'ext-1',
            action: 'hide',
            reason: 'Duplicate scam listing',
          }),
        }),
      );
    });
    expect(hoisted.revalidateJobsCache).toHaveBeenCalled();
    expect(await screen.findByText('Suppressed from refresh')).toBeInTheDocument();
    expect(screen.getByText(/Duplicate scam listing/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });
});
