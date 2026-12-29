import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  ADMIN_INTERVIEW_COLUMNS,
  buildAdminInterviewsHref,
  formatAdminDateTimeUtc,
  matchesAdminInterviewFilters,
  normalizeFacultyVivas,
  normalizeStudentInterviewHistory,
  parseAdminInterviewModeFilter,
  parseAdminInterviewReviewFilter,
  parseAdminInterviewStatusFilter,
  parseAdminInterviewStudentId,
  resolveInterviewAudioUrls,
  summarizeFacultyVivas,
} from '@/lib/admin-interviews';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceFrom: vi.fn(),
  storageFrom: vi.fn(),
  createSignedUrl: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: hoisted.redirect,
  notFound: hoisted.notFound,
  useRouter: () => ({
    push: hoisted.push,
    refresh: hoisted.refresh,
    replace: vi.fn(),
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: { rpc: vi.fn() },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
    from: hoisted.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.serviceFrom,
    storage: {
      from: (bucket: string) => {
        hoisted.storageFrom(bucket);
        return {
          createSignedUrl: hoisted.createSignedUrl,
          list: async () => ({ data: [], error: null }),
        };
      },
    },
  }),
}));

import AdminInterviewsPage from '@/app/(admin)/admin-interviews/page';
import AdminStudentProfilePage from '@/app/(admin)/admin-students/[studentId]/page';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';

const STUDENT_ID = '11111111-1111-4111-8111-111111111111';

interface MockResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
  count?: number | null;
}

function makeChain(response: MockResponse) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const chain: Record<string, unknown> = { __calls: calls };
  const record = (method: string) =>
    vi.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    });
  chain.select = record('select');
  chain.eq = record('eq');
  chain.in = record('in');
  chain.or = record('or');
  chain.order = record('order');
  chain.range = record('range');
  chain.maybeSingle = vi.fn(async () => response);
  chain.then = (resolve: (value: MockResponse) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(response).then(resolve, reject);
  return chain;
}

function setupAdminAuth() {
  hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
  hoisted.sessionFrom.mockReturnValue(makeChain({ data: { role: 'admin' }, error: null }));
}

function makeRichSessions() {
  return [
    {
      id: 'intv-completed',
      student_id: STUDENT_ID,
      user_id: STUDENT_ID,
      target_role: 'Backend Engineer',
      status: 'completed',
      config: {
        targetCompany: 'Acme Corp',
        mode: 'voice',
        durationMinutes: 20,
        roundFormat: 'viva_then_coding',
        recordingConsent: 'granted',
      },
      interview_score: 78,
      audio_url: 'https://media.example/completed.mp3',
      code_history: 'function solve() { return 42; }',
      completed_at: '2026-12-20T14:30:00.000Z',
      created_at: '2026-12-20T14:00:00.000Z',
      viva_scores: {
        ai_confidence: 0.52,
        viva_score: 74,
        coding_score: 82,
        submissions: {
          p1: { passed_tests: 4, total_tests: 5 },
          p2: { passed_tests: 2, total_tests: 2 },
        },
        summary: 'Solid distributed systems reasoning.',
        strengths: ['Clear trade-off framing'],
        improvement_areas: ['Quantify tail latency'],
        evidence: ['"I partitioned writes by tenant ID."'],
        dimensions: {
          system_design: {
            score: 80,
            feedback: 'Thoughtful partitioning.',
            strengths: ['Identified hot-key mitigation'],
            improvement_areas: ['Cover retry back-off'],
            evidence: ['"Exponential back-off with jitter prevents storms."'],
          },
        },
      },
      transcript: [
        { speaker: 'student', timestamp_sec: 5, text: 'I partitioned writes by tenant ID.' },
      ],
    },
    {
      id: 'intv-declined',
      student_id: STUDENT_ID,
      user_id: STUDENT_ID,
      target_role: 'Data Engineer',
      status: 'completed',
      config: {
        targetCompany: 'Beta Labs',
        mode: 'text',
        durationMinutes: 15,
        recording_consent: 'declined',
      },
      interview_score: 65,
      audio_url: `${STUDENT_ID}/should-not-sign.webm`,
      completed_at: '2026-12-19T12:00:00.000Z',
      created_at: '2026-12-19T11:45:00.000Z',
      result: {
        ai_confidence: 0.85,
        summary: 'Concise SQL responses.',
      },
    },
    {
      id: 'intv-abandoned',
      student_id: STUDENT_ID,
      user_id: STUDENT_ID,
      target_role: 'Frontend Engineer',
      status: 'completed',
      config: {
        targetCompany: 'Gamma Inc',
        mode: 'voice',
        durationMinutes: 15,
      },
      result: {
        is_abandoned: true,
        session_status: 'abandoned',
      },
      completed_at: '2026-12-18T10:00:00.000Z',
      created_at: '2026-12-18T09:50:00.000Z',
    },
    {
      id: 'intv-error',
      student_id: STUDENT_ID,
      user_id: STUDENT_ID,
      target_role: 'SRE',
      status: 'error',
      config: {
        targetCompany: 'Delta Cloud',
        type: 'coding',
        round: 2,
        durationMinutes: 20,
      },
      created_at: '2026-12-17T08:00:00.000Z',
    },
  ];
}

describe('Issue #76: metadata, status, consent, evidence, and UTC helpers', () => {
  it('formats dates deterministically with an explicit UTC timezone label', () => {
    expect(formatAdminDateTimeUtc('')).toBe('Date unavailable');
    expect(formatAdminDateTimeUtc('invalid')).toBe('Date unavailable');
    const formatted = formatAdminDateTimeUtc('2026-12-20T14:30:00.000Z');
    expect(formatted).toContain('UTC');
    expect(formatted).toContain('2026');
    expect(formatted).toContain('14:30');
  });

  it('includes config and parent_interview_id in ADMIN_INTERVIEW_COLUMNS', () => {
    expect(ADMIN_INTERVIEW_COLUMNS).toContain('config');
    expect(ADMIN_INTERVIEW_COLUMNS).toContain('parent_interview_id');
  });

  it('extracts company, mode, duration, round scores, coding tests, strengths, improvements, evidence, and consent', () => {
    const records = normalizeFacultyVivas(makeRichSessions(), [
      { id: STUDENT_ID, display_name: 'Asha Rao', email: 'asha@example.com' },
    ]);

    expect(records[0]).toMatchObject({
      company: 'Acme Corp',
      mode: 'Voice + Coding',
      modeKey: 'voice',
      durationMinutes: 20,
      sessionStatus: 'completed',
      roundScores: [
        { label: 'Viva (Round 1)', score: 74 },
        { label: 'Coding (Round 2)', score: 82 },
      ],
      codingTests: { passed: 6, total: 7 },
      strengths: ['Clear trade-off framing'],
      improvementAreas: ['Quantify tail latency'],
      evidence: ['"I partitioned writes by tenant ID."'],
      audioConsent: 'granted',
      audioStatus: 'available',
    });
    expect(records[0].rubric[0]).toMatchObject({
      strengths: ['Identified hot-key mitigation'],
      improvementAreas: ['Cover retry back-off'],
      evidence: ['"Exponential back-off with jitter prevents storms."'],
    });

    expect(records[1]).toMatchObject({
      company: 'Beta Labs',
      mode: 'Text',
      modeKey: 'text',
      audioConsent: 'declined',
      audioStatus: 'no_consent',
      audioUrl: null,
      audioPath: null,
    });

    expect(records[2].sessionStatus).toBe('abandoned');
    expect(records[3]).toMatchObject({
      sessionStatus: 'error',
      mode: 'Coding',
      modeKey: 'coding',
      isRoundTwo: true,
    });

    expect(summarizeFacultyVivas(records)).toEqual({
      completed: 2,
      active: 0,
      failedOrAbandoned: 2,
      needsReview: 1,
    });

    expect(matchesAdminInterviewFilters(records[0], { mode: 'voice', review: 'needs_review' })).toBe(true);
    expect(matchesAdminInterviewFilters(records[1], { mode: 'voice' })).toBe(false);
    expect(matchesAdminInterviewFilters(records[1], { review: 'standard' })).toBe(true);
    expect(matchesAdminInterviewFilters(records[2], { review: 'uncalibrated' })).toBe(true);
  });

  it('never signs audio URLs when recording consent was declined or withdrawn', async () => {
    const [declined] = normalizeFacultyVivas([makeRichSessions()[1]], []);
    const createSignedUrl = vi.fn();
    const resolved = await resolveInterviewAudioUrls([declined], { createSignedUrl });
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(resolved[0]).toMatchObject({
      audioUrl: null,
      audioStatus: 'no_consent',
      audioConsent: 'declined',
    });
  });

  it('parses filters safely, rejects invalid studentId, and builds URLs preserving filters', () => {
    expect(parseAdminInterviewStatusFilter(undefined)).toBe('completed');
    expect(parseAdminInterviewStatusFilter('all')).toBe('all');
    expect(parseAdminInterviewStatusFilter('abandoned')).toBe('abandoned');
    expect(parseAdminInterviewStatusFilter('bogus')).toBe('completed');
    expect(parseAdminInterviewModeFilter('coding')).toBe('coding');
    expect(parseAdminInterviewReviewFilter('needs_review')).toBe('needs_review');
    expect(parseAdminInterviewStudentId(STUDENT_ID)).toEqual({ studentId: STUDENT_ID, invalid: false });
    expect(parseAdminInterviewStudentId('bad,id.eq.1')).toEqual({ studentId: null, invalid: true });
    expect(
      buildAdminInterviewsHref({
        page: 2,
        status: 'all',
        mode: 'voice',
        review: 'needs_review',
        studentId: STUDENT_ID,
      }),
    ).toBe(
      `/admin-interviews?studentId=${STUDENT_ID}&status=all&mode=voice&review=needs_review&page=2`,
    );
  });

  it('sorts student chronological history newest-first across all statuses', () => {
    const history = normalizeStudentInterviewHistory(makeRichSessions());
    expect(history.map((item) => item.id)).toEqual([
      'intv-completed',
      'intv-declined',
      'intv-abandoned',
      'intv-error',
    ]);
    expect(history[0].codingTests).toEqual({ passed: 6, total: 7 });
    expect(history[2].status).toBe('abandoned');
    expect(history[3].status).toBe('error');
  });
});

describe('Issue #76: drawer evidence, focus trap/return, audio consent, and student links', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupAdminAuth();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders strengths, improvementAreas, evidence, round scores, coding tests, consent withholding, and traps/returns focus', async () => {
    const records = normalizeFacultyVivas(makeRichSessions(), [
      { id: STUDENT_ID, display_name: 'Asha Rao', email: 'asha@example.com' },
    ]);

    render(
      React.createElement(AdminInterviewsWorkspace, {
        interviews: records,
        loadError: null,
        statusFilter: 'all',
        studentIdFilter: STUDENT_ID,
      }),
    );

    const table = screen.getByRole('table');
    expect(within(table).getByText('Acme Corp')).toBeInTheDocument();
    expect(within(table).getByText('Voice + Coding')).toBeInTheDocument();
    expect(within(table).getAllByText('20 min')).toHaveLength(2);
    expect(within(table).getByText('Tests: 6/7')).toBeInTheDocument();
    expect(within(table).getByText('Abandoned')).toBeInTheDocument();
    expect(within(table).getByText('Failed / Error')).toBeInTheDocument();

    const triggerRow = screen.getByRole('button', {
      name: "Review Asha Rao's interview for Backend Engineer",
    });
    triggerRow.focus();
    fireEvent.click(triggerRow);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Clear trade-off framing')).toBeInTheDocument();
    expect(within(dialog).getByText('Quantify tail latency')).toBeInTheDocument();
    expect(within(dialog).getByText('"I partitioned writes by tenant ID."')).toBeInTheDocument();
    expect(within(dialog).getByText('Identified hot-key mitigation')).toBeInTheDocument();
    expect(within(dialog).getByText('Cover retry back-off')).toBeInTheDocument();
    expect(
      within(dialog).getByText('"Exponential back-off with jitter prevents storms."'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Tests passed: 6/7')).toBeInTheDocument();
    expect(within(dialog).getByText('Viva (Round 1): 74/100')).toBeInTheDocument();
    expect(within(dialog).getByText('Coding (Round 2): 82/100')).toBeInTheDocument();

    const closeButton = within(dialog).getByRole('button', { name: 'Close audit drawer' });
    expect(document.activeElement).toBe(closeButton);

    // Shift+Tab from first focusable wraps to last focusable inside dialog.
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    // Escape closes dialog and restores focus to triggering row.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(triggerRow);

    // Declined-consent session never renders <audio>.
    fireEvent.click(
      screen.getByRole('button', { name: "Review Asha Rao's interview for Data Engineer" }),
    );
    expect(screen.queryByLabelText('Interview audio recording')).not.toBeInTheDocument();
    expect(screen.getByText(/Recording withheld: candidate declined or withdrew audio consent/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh link' })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Non-completed row disables override form.
    fireEvent.click(
      screen.getByRole('button', { name: "Review Asha Rao's interview for Frontend Engineer" }),
    );
    expect(
      screen.getByText(/Overrides are available only for completed, AI-scored sessions/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit Override/i })).toBeDisabled();
  });

  it('pushes updated URL query params when filters change and rejects unsafe studentId server-side', async () => {
    hoisted.serviceFrom.mockImplementation(() => {
      throw new Error('should not query DB on invalid studentId');
    });
    const invalidView = await AdminInterviewsPage({
      searchParams: { studentId: 'bad,or.eq.1', status: 'all' },
    });
    render(invalidView);
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid student filter identifier.');

    cleanup();
    const sessionsChain = makeChain({ data: makeRichSessions(), error: null, count: 4 });
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') return sessionsChain;
      if (table === 'profiles') {
        return makeChain({
          data: [{ id: STUDENT_ID, display_name: 'Asha Rao', email: 'asha@example.com' }],
          error: null,
        });
      }
      return makeChain({ data: [], error: null });
    });

    const filteredView = await AdminInterviewsPage({
      searchParams: { studentId: STUDENT_ID, status: 'all', mode: 'voice', review: 'needs_review' },
    });
    render(filteredView);
    expect(screen.getByText('Backend Engineer')).toBeInTheDocument();
    expect(screen.queryByText('Data Engineer')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'abandoned' } });
    expect(hoisted.push).toHaveBeenCalledWith(
      `/admin-interviews?studentId=${STUDENT_ID}&status=abandoned&mode=voice&review=needs_review`,
    );
  });

  it('links AdminStudentProfilePage to full all-statuses history distinct from completed queue', async () => {
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({
          data: {
            id: STUDENT_ID,
            display_name: 'Asha Rao',
            email: 'asha@example.com',
            role: 'student',
            target_role: 'Backend Engineer',
            interview_credits: 2,
            is_premium: false,
          },
          error: null,
        });
      }
      if (table === 'interview_sessions') {
        return makeChain({ data: makeRichSessions(), error: null });
      }
      return makeChain({ data: null, error: null });
    });

    const view = await AdminStudentProfilePage({ params: { studentId: STUDENT_ID } });
    render(view);

    expect(screen.getByRole('link', { name: 'Full history (all statuses)' })).toHaveAttribute(
      'href',
      `/admin-interviews?studentId=${STUDENT_ID}&status=all`,
    );
    expect(screen.getByRole('link', { name: 'Completed review queue' })).toHaveAttribute(
      'href',
      '/admin-interviews',
    );
    const list = screen.getByRole('list', { name: 'Student interview history' });
    expect(within(list).getByText('Acme Corp · Voice + Coding · 20 min · Tests 6/7')).toBeInTheDocument();
    expect(within(list).getByText('Abandoned')).toBeInTheDocument();
    expect(within(list).getByText('Failed / Error')).toBeInTheDocument();
  });
});
