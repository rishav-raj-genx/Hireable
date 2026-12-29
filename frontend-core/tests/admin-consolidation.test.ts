import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import {
  hasAdminRole,
  summarizeMsotJobs,
  validateMsotJobInput,
} from '@/lib/admin-dashboard';
import {
  normalizeFacultyVivas,
  normalizeOverrideHistory,
} from '@/lib/admin-interviews';
import type { MsotJobWithApplicants } from '@/lib/msot-jobs';

const hoisted = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
  refresh: vi.fn(),
  revalidateJobsCache: vi.fn(async () => ({ success: true })),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  supabaseFrom: vi.fn(),
  supabaseRpc: vi.fn(),
  getUser: vi.fn(),
  serviceFrom: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: hoisted.redirect,
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
    warning: hoisted.toastWarning,
  },
}));

vi.mock('@/app/actions/revalidate-jobs', () => ({
  revalidateJobsCache: hoisted.revalidateJobsCache,
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: hoisted.supabaseFrom,
    rpc: hoisted.supabaseRpc,
  },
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

import AdminDashboardRedirectPage from '@/app/admin/dashboard/page';
import AdminJobsRedirectPage from '@/app/admin/jobs/page';
import { AdminDashboardOverview } from '@/components/admin/AdminDashboardOverview';
import { AdminJobsWorkspace } from '@/components/admin/AdminJobsWorkspace';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';
import { POST as overridePost } from '@/app/api/admin/interviews/override/route';

function makeJob(overrides: Partial<MsotJobWithApplicants> = {}): MsotJobWithApplicants {
  return {
    id: 'msot-1',
    title: 'Backend Engineer',
    company: 'Acme Corp',
    location: 'Remote · India',
    url: 'https://acme.example/jobs/1',
    source: 'msot',
    description: 'Build reliable backend APIs.',
    required_skills: ['TypeScript', 'PostgreSQL'],
    matched_skills: [],
    relevance_score: 0,
    match_reason: 'Official opportunity published by the MSOT placement team.',
    is_remote: true,
    job_type: 'full_time',
    employment_type: 'full_time',
    publication_status: 'published',
    is_msot_post: true,
    posted_at: '2026-10-20T09:00:00.000Z',
    applicants: [
      {
        userId: 'student-1',
        displayName: 'Asha Rao',
        email: 'asha@example.com',
        status: 'applied',
        appliedAt: '2026-10-20T10:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

describe('admin route consolidation and helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.revalidateJobsCache.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    cleanup();
  });

  it('redirects legacy /admin/dashboard and /admin/jobs to canonical routes', () => {
    expect(() => AdminDashboardRedirectPage()).toThrow('NEXT_REDIRECT:/admin-dashboard');
    expect(() => AdminJobsRedirectPage()).toThrow('NEXT_REDIRECT:/admin-jobs');
  });

  it('summarizes counts and validates job form inputs cleanly', () => {
    const jobs = [
      makeJob({ id: 'j1', posted_at: '2026-10-18T00:00:00.000Z', publication_status: 'published' }),
      makeJob({ id: 'j2', posted_at: '2026-10-22T00:00:00.000Z', publication_status: 'unpublished', applicants: [] }),
    ];
    const summary = summarizeMsotJobs(jobs, 5);
    expect(summary.total).toBe(2);
    expect(summary.published).toBe(1);
    expect(summary.unpublished).toBe(1);
    expect(summary.totalApplicants).toBe(1);
    expect(summary.recentJobs[0].id).toBe('j2');

    expect(hasAdminRole({ role: 'admin' })).toBe(true);
    expect(hasAdminRole({ role: 'student' })).toBe(false);
    expect(hasAdminRole(null)).toBe(false);

    expect(validateMsotJobInput({
      title: 'Role',
      company: 'Co',
      location: 'Remote',
      applicationUrl: 'javascript:alert(1)',
      employmentType: 'full_time',
      publicationStatus: 'published',
      requiredSkills: ['React'],
      description: 'Desc',
    }).valid).toBe(false);

    expect(validateMsotJobInput({
      title: 'Role',
      company: 'Co',
      location: 'Remote',
      applicationUrl: 'https://example.com/job',
      employmentType: 'full_time',
      publicationStatus: 'published',
      requiredSkills: [],
      description: 'Desc',
    }).valid).toBe(false);
  });

  it('renders summary counts and recent postings on AdminDashboardOverview without DemoLabel', () => {
    const jobs = [
      makeJob({ id: 'j1', title: 'Published Role', publication_status: 'published' }),
      makeJob({ id: 'j2', title: 'Draft Role', publication_status: 'unpublished', applicants: [] }),
    ];
    render(
      React.createElement(AdminDashboardOverview, {
        jobs,
        jobsError: null,
        applicantsError: null,
      }),
    );

    expect(screen.getByText('Published Role')).toBeInTheDocument();
    expect(screen.getByText('Draft Role')).toBeInTheDocument();
    expect(screen.queryByText(/demo/i)).not.toBeInTheDocument();
    const manageLinks = screen.getAllByRole('link', { name: 'Manage' });
    expect(manageLinks[0]).toHaveAttribute('href', '/admin-jobs');
  });

  it('surfaces honest error state instead of fake zero counts when dashboard loading fails', () => {
    render(
      React.createElement(AdminDashboardOverview, {
        jobs: [],
        jobsError: 'MSOT job summary could not be loaded.',
        applicantsError: null,
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('MSOT job summary could not be loaded.');
    expect(screen.getAllByText('—')).toHaveLength(4);
  });

  it('supports edit, publish/unpublish toggle, delete, applicants, SkillsCombobox, and cache revalidation in AdminJobsWorkspace', async () => {
    const updateSpy = vi.fn(() => ({
      eq: vi.fn(() => ({
        eq: vi.fn(() => ({
          select: vi.fn().mockResolvedValue({ data: [{ id: 'msot-1' }], error: null }),
        })),
      })),
    }));
    const deleteSpy = vi.fn(() => ({
      eq: vi.fn(() => ({
        eq: vi.fn(() => ({
          select: vi.fn().mockResolvedValue({ data: [{ id: 'msot-1' }], error: null }),
        })),
      })),
    }));
    hoisted.supabaseFrom.mockImplementation(() => ({
      update: updateSpy,
      delete: deleteSpy,
    }));

    render(
      React.createElement(AdminJobsWorkspace, {
        jobs: [makeJob()],
        loadError: null,
      }),
    );

    // Applicants are visible on the canonical board.
    expect(screen.getByText('Asha Rao')).toBeInTheDocument();

    // Edit flow pre-fills SkillsCombobox and saves updates.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Backend Engineer' }));
    expect(screen.getByText('Edit official role')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove TypeScript' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Staff Backend Engineer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(hoisted.revalidateJobsCache).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Staff Backend Engineer')).toBeInTheDocument();
    });

    // Unpublish toggle updates status and revalidates cache.
    fireEvent.click(screen.getByRole('button', { name: 'Unpublish Staff Backend Engineer' }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(2);
      expect(hoisted.revalidateJobsCache).toHaveBeenCalledTimes(2);
      expect(screen.getByText('unpublished')).toBeInTheDocument();
    });

    // Delete opens confirmation dialog and deletes on confirm.
    fireEvent.click(screen.getByRole('button', { name: 'Delete Staff Backend Engineer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(hoisted.revalidateJobsCache).toHaveBeenCalledTimes(3);
      expect(screen.getByText('No MSOT jobs yet')).toBeInTheDocument();
    });
  });

  it('surfaces error instead of claiming success when RLS blocks an update with 0 rows', async () => {
    hoisted.supabaseFrom.mockImplementation(() => ({
      update: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            select: vi.fn().mockResolvedValue({ data: [], error: null }),
          })),
        })),
      })),
    }));

    render(
      React.createElement(AdminJobsWorkspace, {
        jobs: [makeJob()],
        loadError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Unpublish Backend Engineer' }));
    await waitFor(() => {
      expect(hoisted.toastError).toHaveBeenCalledWith(
        'Publication status could not be updated. Check admin permissions or refresh the page.',
      );
      expect(hoisted.revalidateJobsCache).not.toHaveBeenCalled();
    });
  });
});

describe('interview score override history', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('normalizes and sorts interview_score_overrides newest-first per interview', () => {
    const history = normalizeOverrideHistory([
      {
        id: 'ov-1',
        interview_id: 'intv-1',
        previous_score: 70,
        override_score: 78,
        reason: 'Initial adjustment',
        faculty_id: 'fac-1',
        faculty_name: 'Dr A',
        created_at: '2026-10-20T10:00:00.000Z',
      },
      {
        id: 'ov-2',
        interview_id: 'intv-1',
        previous_score: 78,
        override_score: 85,
        reason: 'Strong system design trade-offs',
        faculty_id: 'fac-2',
        faculty_name: 'Dr B',
        created_at: '2026-10-21T10:00:00.000Z',
      },
    ]);
    expect(history.get('intv-1')?.map((item) => item.id)).toEqual(['ov-2', 'ov-1']);

    const [record] = normalizeFacultyVivas(
      [{ id: 'intv-1', student_id: 'student-1', interview_score: 70, target_role: 'SWE' }],
      [{ id: 'student-1', display_name: 'Asha Rao', email: 'asha@example.com' }],
      [
        {
          id: 'ov-2',
          interview_id: 'intv-1',
          previous_score: 78,
          override_score: 85,
          reason: 'Strong system design trade-offs',
          faculty_id: 'fac-2',
          faculty_name: 'Dr B',
          created_at: '2026-10-21T10:00:00.000Z',
        },
      ],
    );
    expect(record.overrideHistory).toHaveLength(1);
    expect(record.overrideHistory[0].overrideScore).toBe(85);
  });

  it('renders override history and error state in AdminInterviewsWorkspace drawer', () => {
    const [interview] = normalizeFacultyVivas(
      [{
        id: 'intv-1',
        student_id: 'student-1',
        interview_score: 85,
        original_ai_score: 70,
        target_role: 'Backend Engineer',
        completed_at: '2026-10-20T10:00:00.000Z',
      }],
      [{ id: 'student-1', display_name: 'Asha Rao', email: 'asha@example.com' }],
      [
        {
          id: 'ov-1',
          interview_id: 'intv-1',
          previous_score: 70,
          override_score: 85,
          reason: 'Clear complexity analysis in transcript.',
          faculty_id: 'fac-1',
          faculty_name: 'Dr Mehta',
          created_at: '2026-10-21T10:00:00.000Z',
        },
      ],
    );

    const { rerender } = render(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: [interview],
        loadError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: "Review Asha Rao's interview for Backend Engineer" }));
    expect(screen.getByText('Override history')).toBeInTheDocument();
    expect(screen.getByText('Dr Mehta')).toBeInTheDocument();
    expect(screen.getByText('70 → 85')).toBeInTheDocument();
    expect(screen.getByText('Clear complexity analysis in transcript.')).toBeInTheDocument();

    rerender(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: [interview],
        loadError: null,
        overrideHistoryError: 'Score override history could not be loaded.',
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Score override history could not be loaded.');
  });

  it('records override history and preserves original_ai_score on repeat overrides in POST /api/admin/interviews/override', async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const insertCalls: Array<Record<string, unknown>> = [];

    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { id: 'admin-1', role: 'admin', display_name: 'Prof Rao', email: 'rao@example.com' },
                error: null,
              }),
            })),
          })),
        };
      }
      if (table === 'interview_sessions') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: 'intv-1',
                  status: 'completed',
                  interview_score: 70,
                  original_ai_score: 70,
                  admin_score: 78,
                  viva_scores: null,
                  result: null,
                },
                error: null,
              }),
            })),
          })),
          update: vi.fn((payload: Record<string, unknown>) => {
            updateCalls.push(payload);
            return { eq: vi.fn().mockResolvedValue({ error: null }) };
          }),
        };
      }
      if (table === 'interview_score_overrides') {
        return {
          insert: vi.fn(async (payload: Record<string, unknown>) => {
            insertCalls.push(payload);
            return { error: null };
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const req = new NextRequest('http://localhost:3000/api/admin/interviews/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv-1', score: 85, reason: 'Rubric re-audit' }),
    });

    const res = await overridePost(req);
    expect(res.status).toBe(200);
    expect(updateCalls[0].original_ai_score).toBe(70);
    expect(insertCalls[0]).toMatchObject({
      interview_id: 'intv-1',
      previous_score: 78,
      override_score: 85,
      reason: 'Rubric re-audit',
      faculty_id: 'admin-1',
      faculty_name: 'Prof Rao',
    });
  });

  it('rejects overriding interviews without an AI score with 409', async () => {
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { id: 'admin-1', role: 'admin', display_name: 'Prof Rao', email: 'rao@example.com' },
                error: null,
              }),
            })),
          })),
        };
      }
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data: {
                id: 'intv-no-score',
                status: 'completed',
                interview_score: null,
                original_ai_score: null,
                admin_score: null,
                viva_scores: null,
                result: null,
              },
              error: null,
            }),
          })),
        })),
      };
    });

    const req = new NextRequest('http://localhost:3000/api/admin/interviews/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv-no-score', score: 80, reason: 'Test' }),
    });
    const res = await overridePost(req);
    expect(res.status).toBe(409);
  });
});
