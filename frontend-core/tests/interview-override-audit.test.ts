import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { normalizeFacultyVivas } from '@/lib/admin-interviews';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  clientGetUser: vi.fn(),
  serviceFrom: vi.fn(),
  clientFrom: vi.fn(),
  clientRpc: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  selectSpy: vi.fn(),
  authState: { user: { id: 'student-1' } },
  interviewStore: { getSession: () => null, isHydrated: true },
  liveKitStore: { currentInterview: null },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: hoisted.push,
    replace: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
    warning: vi.fn(),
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

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getUser: hoisted.clientGetUser },
    from: hoisted.clientFrom,
    rpc: hoisted.clientRpc,
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (state: { user: { id: string } }) => unknown) =>
    selector ? selector(hoisted.authState) : hoisted.authState,
}));

vi.mock('@/stores/interview-store', () => ({
  useInterviewStore: () => hoisted.interviewStore,
}));

vi.mock('@/stores/livekit-interview-store', () => ({
  useLiveKitInterviewStore: () => hoisted.liveKitStore,
}));

vi.mock('@/components/interview/interview-audit-player', () => ({
  InterviewAuditPlayer: () => React.createElement('div', { 'data-testid': 'audit-player' }),
}));

vi.mock('@/components/constructed/ResultsPracticeCard', () => ({
  default: () => React.createElement('div', { 'data-testid': 'practice-card' }),
}));

import { POST as overridePost } from '@/app/api/admin/interviews/override/route';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';
import InterviewHistoryPage from '@/app/(dashboard)/dashboard/interviews/page';
import ResultsPage from '@/app/(dashboard)/dashboard/interview/results/[id]/page';

function setupAdminProfile() {
  return {
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        maybeSingle: vi.fn().mockResolvedValue({
          data: { id: 'admin-1', role: 'admin', display_name: 'Dr Mehta', email: 'mehta@example.com' },
          error: null,
        }),
      })),
    })),
  };
}

describe('Issue #67: POST /api/admin/interviews/override audit & edge cases', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('rejects non-completed sessions with 409 and does not update or insert audit rows', async () => {
    const updateSpy = vi.fn();
    const insertSpy = vi.fn();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return setupAdminProfile();
      if (table === 'interview_sessions') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: 'intv-active',
                  status: 'in_progress',
                  interview_score: 50,
                  original_ai_score: null,
                  admin_score: null,
                  viva_scores: null,
                  result: null,
                },
                error: null,
              }),
            })),
          })),
          update: updateSpy,
        };
      }
      return { insert: insertSpy };
    });

    const req = new NextRequest('http://localhost:3000/api/admin/interviews/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv-active', score: 85, reason: 'Check status' }),
    });
    const res = await overridePost(req);
    expect(res.status).toBe(409);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('rejects null, empty, whitespace, and boolean scores instead of coercing to 0', async () => {
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return setupAdminProfile();
      throw new Error(`Should not query ${table}`);
    });

    for (const badScore of [null, '', '   ', false, true]) {
      const req = new NextRequest('http://localhost:3000/api/admin/interviews/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interviewId: 'intv-1', score: badScore, reason: 'Check score' }),
      });
      const res = await overridePost(req);
      expect(res.status).toBe(400);
    }
  });

  it('preserves original_ai_score = 0, logs rounded override score to interview_score_overrides, and returns rounded value', async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const insertCalls: Array<Record<string, unknown>> = [];

    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return setupAdminProfile();
      if (table === 'interview_sessions') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: 'intv-zero',
                  status: 'completed',
                  interview_score: 0,
                  original_ai_score: null,
                  admin_score: null,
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
      body: JSON.stringify({ interviewId: 'intv-zero', score: 88.126, reason: 'Verified audio' }),
    });
    const res = await overridePost(req);
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      originalAiScore: 0,
      previousScore: 0,
      adminScore: 88.13,
      adminFeedback: 'Verified audio',
      facultyName: 'Dr Mehta',
    });
    expect(updateCalls[0]).toMatchObject({
      original_ai_score: 0,
      admin_score: 88.13,
    });
    expect(insertCalls[0]).toMatchObject({
      interview_id: 'intv-zero',
      previous_score: 0,
      override_score: 88.13,
      reason: 'Verified audio',
    });
  });

  it('returns 500 on session DB fetch failure instead of masking it as 404', async () => {
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return setupAdminProfile();
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data: null,
              error: { message: 'connection reset' },
            }),
          })),
        })),
      };
    });

    const req = new NextRequest('http://localhost:3000/api/admin/interviews/override', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv-1', score: 75, reason: 'Test' }),
    });
    const res = await overridePost(req);
    expect(res.status).toBe(500);
  });
});

describe('Issue #67: admin client error surfacing and student override visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('surfaces real API 404 errors in AdminInterviewsWorkspace without silently falling back to RPC', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Interview session not found.' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const [interview] = normalizeFacultyVivas(
      [
        {
          id: 'intv-1',
          student_id: 'student-1',
          target_role: 'Backend Engineer',
          status: 'completed',
          interview_score: 70,
          completed_at: '2026-10-20T10:00:00.000Z',
          transcript: [],
        },
      ],
      [{ id: 'student-1', display_name: 'Asha Rao', email: 'asha@example.com' }],
      [],
    );

    render(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: [interview],
        loadError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: "Review Asha Rao's interview for Backend Engineer" }));
    fireEvent.change(screen.getByLabelText(/reason for override/i), { target: { value: 'Rubric check' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Override' }));

    await waitFor(() => {
      expect(hoisted.toastError).toHaveBeenCalledWith('Interview session not found.');
    });
    expect(hoisted.clientRpc).not.toHaveBeenCalled();
  });

  it('prefers admin_score (including 0) and renders faculty feedback in student history', async () => {
    hoisted.clientGetUser.mockResolvedValue({ data: { user: { id: 'student-1' } } });
    hoisted.clientFrom.mockImplementation(() => ({
      select: vi.fn(() => ({
        or: vi.fn(() => ({
          order: vi.fn().mockResolvedValue({
            data: [
              {
                id: 'intv-ov-zero',
                target_role: 'Backend Engineer',
                status: 'completed',
                interview_score: 72,
                original_ai_score: 72,
                admin_score: 0,
                admin_feedback: 'Plagiarized answers confirmed during audit.',
                admin_scored_by_name: 'Prof Rao',
                admin_scored_at: '2026-10-22T10:00:00.000Z',
                completed_at: '2026-10-21T10:00:00.000Z',
                created_at: '2026-10-21T09:00:00.000Z',
                config: { type: 'live_audio' },
                result: { summary: 'Original AI summary' },
                transcript: [],
              },
            ],
            error: null,
          }),
        })),
      })),
    }));

    render(React.createElement(InterviewHistoryPage));

    await waitFor(() => {
      expect(screen.getByText('Faculty score: 0/100')).toBeInTheDocument();
    });
    expect(screen.getByText('Original AI: 72/100')).toBeInTheDocument();
    expect(screen.getByText('Faculty review correction')).toBeInTheDocument();
    expect(screen.getByText('Plagiarized answers confirmed during audit.')).toBeInTheDocument();
    expect(screen.getByText(/Prof Rao/)).toBeInTheDocument();
  });

  it('selects and renders admin_score and admin_feedback on student interview results page', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    hoisted.clientFrom.mockImplementation(() => ({
      select: vi.fn((cols: string) => {
        hoisted.selectSpy(cols);
        return {
          eq: vi.fn(() => ({
            maybeSingle: vi.fn().mockResolvedValue({
              data: {
                target_role: 'Backend Engineer',
                completed_at: '2026-10-21T10:00:00.000Z',
                audio_url: null,
                transcript: [],
                code_history: null,
                config: { type: 'live_audio', roundFormat: 'viva_only' },
                job_id: null,
                interview_score: 42,
                original_ai_score: 42,
                admin_score: 88.13,
                admin_feedback: 'Strong system design explanation on replay.',
                admin_scored_by_name: 'Dr Mehta',
                admin_scored_at: '2026-10-22T12:00:00.000Z',
                result: {
                  interview_score: 42,
                  summary: 'AI summary',
                  dimensions: {
                    technical_depth: { score: 42, feedback: 'Needs depth' },
                  },
                },
              },
              error: null,
            }),
          })),
        };
      }),
    }));

    render(React.createElement(ResultsPage, { params: { id: 'intv_123' } }));

    await waitFor(() => {
      expect(screen.getByText('Faculty review override')).toBeInTheDocument();
    });

    const selectedCols = String(hoisted.selectSpy.mock.calls[0]?.[0] ?? '');
    expect(selectedCols).toContain('admin_score');
    expect(selectedCols).toContain('admin_feedback');
    expect(selectedCols).toContain('original_ai_score');
    expect(screen.getByText('88.13')).toBeInTheDocument();
    expect(screen.getByText('Faculty-reviewed score')).toBeInTheDocument();
    expect(screen.getByText('(Original AI: 42/100)')).toBeInTheDocument();
    expect(screen.getByText('Strong system design explanation on replay.')).toBeInTheDocument();
  });
});
