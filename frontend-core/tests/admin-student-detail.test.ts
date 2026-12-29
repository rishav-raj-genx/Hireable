import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  formatScoreValue,
  isSafeFilterStudentId,
  normalizeAccessStatus,
  normalizeCoCurricular,
  normalizeInterviewSummary,
  normalizeProfileReview,
  normalizeProjects,
  normalizeReadinessSummary,
  normalizeScores,
  normalizeStudentProfile,
  parseStrictScore,
  resolveStudentDocument,
  type DocumentStorageClientLike,
} from '@/lib/admin-students';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceFrom: vi.fn(),
  storageFrom: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  redirect: hoisted.redirect,
  notFound: hoisted.notFound,
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: vi.fn(),
    replace: vi.fn(),
  }),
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
      from: hoisted.storageFrom,
    },
  }),
}));

import AdminErrorBoundary from '@/app/(admin)/error';
import AdminStudentProfilePage from '@/app/(admin)/admin-students/[studentId]/page';

const STUDENT_ID = '11111111-1111-4111-8111-111111111111';

interface MockQueryResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
}

function makeChain(response: MockQueryResponse) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = vi.fn(self);
  chain.eq = vi.fn(self);
  chain.or = vi.fn(self);
  chain.order = vi.fn(self);
  chain.maybeSingle = vi.fn(async () => response);
  chain.then = (resolve: (value: MockQueryResponse) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(response).then(resolve, reject);
  return chain;
}

function setupAdminAuth(role = 'admin') {
  hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
  hoisted.sessionFrom.mockImplementation(() => makeChain({ data: { role }, error: null }));
}

function makeBaseProfile(overrides: Record<string, unknown> = {}) {
  return {
    id: STUDENT_ID,
    email: 'asha@example.com',
    display_name: 'Asha Renamed',
    name: 'Asha OldName',
    role: 'student',
    target_role: 'Backend Engineer',
    target_locations: ['Bengaluru'],
    skills: ['TypeScript'],
    github_handle: 'asha-dev',
    github_username: 'asha-old',
    linkedin_url: 'https://linkedin.com/in/asha',
    linkedin_text: 'Summary text',
    leetcode_url: null,
    coding_profile_url: null,
    projects: [{ title: 'Title Only Project' }],
    scores: {
      resume: null,
      github: '',
      linkedin: '   ',
      coding_practice: false,
      leetcode: true,
      projects: 0,
      mock_interview: '0',
      extra: 84,
    },
    co_curricular: {
      score: 75,
      hackathons_count: 2,
      club_leadership: true,
    },
    interview_credits: 3,
    is_premium: false,
    resume_pdf_path: `${STUDENT_ID}/resume.pdf`,
    linkedin_pdf_path: `${STUDENT_ID}/linkedin.pdf`,
    onboarding_completed_at: '2026-10-01T10:00:00.000Z',
    created_at: '2026-09-25T10:00:00.000Z',
    updated_at: '2026-10-20T10:00:00.000Z',
    ...overrides,
  };
}

describe('Issue #74: admin student helpers', () => {
  it('distinguishes missing/null/empty/boolean scores from numeric 0', () => {
    expect(parseStrictScore(null)).toBeNull();
    expect(parseStrictScore(undefined)).toBeNull();
    expect(parseStrictScore('')).toBeNull();
    expect(parseStrictScore('   ')).toBeNull();
    expect(parseStrictScore(false)).toBeNull();
    expect(parseStrictScore(true)).toBeNull();
    expect(parseStrictScore([])).toBeNull();
    expect(parseStrictScore({})).toBeNull();
    expect(parseStrictScore(Number.NaN)).toBeNull();
    expect(parseStrictScore('abc')).toBeNull();
    expect(parseStrictScore(0)).toBe(0);
    expect(parseStrictScore('0')).toBe(0);
    expect(parseStrictScore(' 72.4 ')).toBe(72.4);
    expect(parseStrictScore(140)).toBe(100);
    expect(parseStrictScore(-5)).toBe(0);

    const entries = normalizeScores({
      resume: null,
      github: '',
      linkedin: ' ',
      coding_practice: false,
      leetcode: true,
      projects: 0,
      mock_interview: '0',
      extra: 88,
    });

    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    expect(byKey.get('resume')?.score).toBeNull();
    expect(byKey.get('github')?.score).toBeNull();
    expect(byKey.get('linkedin')?.score).toBeNull();
    expect(byKey.get('coding_practice')?.score).toBeNull();
    expect(byKey.get('leetcode')?.score).toBeNull();
    expect(byKey.get('projects')?.score).toBe(0);
    expect(byKey.get('mock_interview')?.score).toBe(0);
    expect(byKey.get('extra')?.score).toBe(88);
    expect(formatScoreValue(null)).toBe('Not assessed');
    expect(formatScoreValue(0)).toBe('0/100');
  });

  it('prefers updated display_name over stale name', () => {
    const profile = normalizeStudentProfile(makeBaseProfile());
    expect(profile?.displayName).toBe('Asha Renamed');

    const fallback = normalizeStudentProfile(makeBaseProfile({ display_name: '   ', name: 'Legacy Name' }));
    expect(fallback?.displayName).toBe('Legacy Name');
  });

  it('keeps title-only and name-only projects while dropping empty objects', () => {
    const projects = normalizeProjects([
      { title: 'Title Only Project' },
      { name: 'Name Only Tool' },
      { description: 'No title desc only' },
      { title: '   ', description: '', repositoryUrl: 'javascript:alert(1)' },
      null,
      {},
    ]);

    expect(projects).toHaveLength(3);
    expect(projects[0]).toMatchObject({ title: 'Title Only Project', description: '', repositoryUrl: null, liveUrl: null });
    expect(projects[1]).toMatchObject({ title: 'Name Only Tool', description: '' });
    expect(projects[2]).toMatchObject({ title: 'Project 3', description: 'No title desc only' });
  });

  it('normalizes co-curricular, profile review education/experience, and readiness breakdown without fabricating 0', () => {
    const coCurricular = normalizeCoCurricular({
      score: null,
      hackathons_count: 2,
      club_leadership: true,
      certifications: ['AWS Cloud Practitioner'],
    });
    expect(coCurricular?.score).toBeNull();
    expect(coCurricular?.fields).toEqual([
      { key: 'hackathons_count', label: 'Hackathons Count', value: '2' },
      { key: 'club_leadership', label: 'Club Leadership', value: 'Yes' },
      { key: 'certifications', label: 'Certifications', value: 'AWS Cloud Practitioner' },
    ]);

    const review = normalizeProfileReview({
      status: 'failed',
      error_message: 'Resume PDF unreadable',
      updated_at: '2026-10-21T10:00:00.000Z',
      result: {
        resume_review: {
          education: [{ degree: 'B.Tech CSE', institution: 'MSOT', dates: '2022-2026' }],
          experience: [{ role: 'Backend Intern', company: 'Acme', duration: '3 months' }],
        },
      },
    });
    expect(review?.status).toBe('failed');
    expect(review?.errorMessage).toBe('Resume PDF unreadable');
    expect(review?.education[0]).toEqual({ title: 'B.Tech CSE', detail: 'MSOT · 2022-2026' });
    expect(review?.experience[0]).toEqual({ title: 'Backend Intern', detail: 'Acme · 3 months' });

    const readiness = normalizeReadinessSummary({
      total_score: null,
      readiness_level: 'Almost ready',
      algorithm_version: 'v2.1.0',
      raw_inputs: { is_provisional: true, missing_components: ['linkedin'] },
      breakdown: {
        resume: { raw_score: 0, present: true, weighted_points: 0, max_points: 25 },
        linkedin: { raw_score: 0, present: false, weighted_points: 0, max_points: 5 },
        github: { raw_score: '', present: undefined },
      },
      updated_at: '2026-10-21T12:00:00.000Z',
    });
    expect(readiness?.totalScore).toBeNull();
    expect(readiness?.isProvisional).toBe(true);
    expect(readiness?.missingComponents).toEqual(['LinkedIn']);
    expect(readiness?.breakdown.find((item) => item.key === 'resume')?.score).toBe(0);
    expect(readiness?.breakdown.find((item) => item.key === 'linkedin')?.score).toBeNull();
    expect(readiness?.breakdown.find((item) => item.key === 'github')?.score).toBeNull();
  });

  it('summarizes interviews and access status honestly including errors and overrides', () => {
    const summary = normalizeInterviewSummary([
      {
        id: 'intv-latest-abandoned',
        status: 'completed',
        result: { is_abandoned: true },
        completed_at: '2026-10-25T10:00:00.000Z',
      },
      {
        id: 'intv-round-2',
        status: 'completed',
        config: { round: 2, type: 'coding' },
        parent_interview_id: 'intv-1',
        interview_score: 90,
        completed_at: '2026-10-24T10:00:00.000Z',
      },
      {
        id: 'intv-1',
        target_role: 'Backend Engineer',
        status: 'completed',
        interview_score: 68,
        admin_score: 82,
        completed_at: '2026-10-23T10:00:00.000Z',
      },
      {
        id: 'intv-active',
        status: 'in_progress',
        created_at: '2026-10-22T10:00:00.000Z',
      },
    ]);

    expect(summary.totalSessions).toBe(4);
    expect(summary.completedSessions).toBe(2);
    expect(summary.countableLogicalInterviews).toBe(1);
    expect(summary.activeSessions).toBe(1);
    expect(summary.abandonedOrErrorSessions).toBe(1);
    expect(summary.lastCompleted?.effectiveScore).toBe(90);
    expect(summary.lastCompleted?.aiScore).toBe(90);

    expect(
      normalizeAccessStatus({ role: 'student', isPremium: false, rawCredits: 3 }, summary, null),
    ).toMatchObject({ tier: 'free', rawCredits: 3, effectiveFreeCredits: 2, creditsStatus: 'available' });
    expect(
      normalizeAccessStatus({ role: 'student', isPremium: false, rawCredits: 3 }, summary, 'DB error'),
    ).toMatchObject({ effectiveFreeCredits: null, creditsStatus: 'unavailable' });
    expect(
      normalizeAccessStatus({ role: 'student', isPremium: true, rawCredits: 0 }, summary, 'DB error'),
    ).toMatchObject({ tier: 'premium', effectiveFreeCredits: null, creditsStatus: 'unlimited' });
    expect(
      normalizeAccessStatus({ role: 'student', isPremium: false, rawCredits: null }, summary, null),
    ).toMatchObject({ rawCredits: null, effectiveFreeCredits: null, creditsStatus: 'not_set' });

    expect(isSafeFilterStudentId(STUDENT_ID)).toBe(true);
    expect(isSafeFilterStudentId('abc,user_id.neq.0')).toBe(false);
  });

  it('verifies storage object existence and guards invalid/missing/error paths', async () => {
    const mockStorage: DocumentStorageClientLike = {
      from: (bucket) => ({
        list: async (_folder, options) => {
          if (bucket === 'candidate-documents' && options?.search === 'resume.pdf') {
            return { data: [{ name: 'resume.pdf', id: 'obj-1' }], error: null };
          }
          if (bucket === 'resumes') {
            return { data: null, error: { message: 'Bucket not found', statusCode: '404' } };
          }
          return { data: [], error: null };
        },
        createSignedUrl: async (path) => ({
          data: { signedUrl: `https://storage.example/sign/${path}?token=abc` },
          error: null,
        }),
      }),
    };

    const available = await resolveStudentDocument(
      `${STUDENT_ID}/resume.pdf`,
      STUDENT_ID,
      'Resume',
      mockStorage,
    );
    expect(available).toMatchObject({
      status: 'available',
      bucket: 'candidate-documents',
      downloadUrl: `https://storage.example/sign/${STUDENT_ID}/resume.pdf?token=abc`,
    });

    const missing = await resolveStudentDocument(
      `${STUDENT_ID}/linkedin.pdf`,
      STUDENT_ID,
      'LinkedIn document',
      mockStorage,
    );
    expect(missing.status).toBe('missing');
    expect(missing.downloadUrl).toBeNull();

    const traversal = await resolveStudentDocument(
      `${STUDENT_ID}/../other/resume.pdf`,
      STUDENT_ID,
      'Resume',
      mockStorage,
    );
    expect(traversal.status).toBe('invalid_path');

    const crossOwner = await resolveStudentDocument(
      'other-student/resume.pdf',
      STUDENT_ID,
      'Resume',
      mockStorage,
    );
    expect(crossOwner.status).toBe('invalid_path');

    const notProvided = await resolveStudentDocument('   ', STUDENT_ID, 'Resume', mockStorage);
    expect(notProvided.status).toBe('not_provided');

    const failingStorage: DocumentStorageClientLike = {
      from: () => ({
        list: async () => ({ data: [{ name: 'resume.pdf', id: 'obj-1' }], error: null }),
        createSignedUrl: async () => ({ data: null, error: { message: 'Internal failure' } }),
      }),
    };
    const signError = await resolveStudentDocument(
      `${STUDENT_ID}/resume.pdf`,
      STUDENT_ID,
      'Resume',
      failingStorage,
    );
    expect(signError.status).toBe('error');
    expect(signError.downloadUrl).toBeNull();
  });
});

describe('Issue #74: admin student detail page & error boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders inline retry UI when the primary profile DB query fails instead of throwing', async () => {
    setupAdminAuth('admin');
    hoisted.serviceFrom.mockImplementation(() =>
      makeChain({ data: null, error: { message: 'connection reset', code: '08006' } }),
    );

    const view = await AdminStudentProfilePage({ params: { studentId: STUDENT_ID } });
    render(view);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Student profile could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText(/connection reset/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hoisted.refresh).toHaveBeenCalledTimes(1);
  });

  it('renders all separated read-only sections, keeps null distinct from 0, preserves title-only projects, verifies storage, and handles long unbroken text', async () => {
    setupAdminAuth('admin');
    const longToken = 'x'.repeat(120);
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({
          data: makeBaseProfile({
            display_name: `Asha Updated ${longToken}`,
            projects: [{ title: 'Title Only Capstone' }],
          }),
          error: null,
        });
      }
      if (table === 'candidate_profile_reviews') {
        return makeChain({
          data: {
            student_id: STUDENT_ID,
            status: 'completed',
            completed_at: '2026-10-21T10:00:00.000Z',
            updated_at: '2026-10-21T10:00:00.000Z',
            result: {
              education: [{ degree: 'B.Tech', institution: 'MSOT' }],
              experience: [{ role: 'Intern', company: 'Acme' }],
            },
          },
          error: null,
        });
      }
      if (table === 'readiness_scores') {
        return makeChain({
          data: {
            student_id: STUDENT_ID,
            total_score: 0,
            readiness_level: 'Not ready',
            algorithm_version: 'v2.1.0',
            raw_inputs: { is_provisional: true, missing_components: ['linkedin'] },
            breakdown: {
              resume: { raw_score: 0, present: true },
              linkedin: { raw_score: 0, present: false },
            },
            updated_at: '2026-10-21T12:00:00.000Z',
          },
          error: null,
        });
      }
      if (table === 'interview_sessions') {
        return makeChain({
          data: [
            {
              id: 'intv-1',
              target_role: 'Backend Engineer',
              status: 'completed',
              interview_score: 68,
              admin_score: 80,
              completed_at: '2026-10-22T10:00:00.000Z',
            },
          ],
          error: null,
        });
      }
      return makeChain({ data: null, error: null });
    });

    hoisted.storageFrom.mockImplementation((bucket: string) => ({
      list: async (_folder: string, options?: { search?: string }) => {
        if (bucket === 'candidate-documents' && options?.search === 'resume.pdf') {
          return { data: [{ name: 'resume.pdf', id: 'obj-1' }], error: null };
        }
        return { data: [], error: null };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://storage.example/sign/${path}?token=xyz` },
        error: null,
      }),
    }));

    const view = await AdminStudentProfilePage({ params: { studentId: STUDENT_ID } });
    render(view);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toContain('Asha Updated');
    expect(heading.className).toContain('break-words');
    expect(screen.queryByText('Asha OldName')).not.toBeInTheDocument();

    expect(screen.getByText('Title Only Capstone')).toBeInTheDocument();
    expect(screen.getByText('Profile status')).toBeInTheDocument();
    expect(screen.getByText('Readiness status')).toBeInTheDocument();
    expect(screen.getByText('Interview status')).toBeInTheDocument();
    expect(screen.getByText('Access status')).toBeInTheDocument();
    expect(screen.getByText('Co-curricular')).toBeInTheDocument();
    expect(screen.getByText('Education & experience')).toBeInTheDocument();
    expect(screen.getByText('B.Tech')).toBeInTheDocument();
    expect(screen.getByText('Intern')).toBeInTheDocument();

    expect(screen.getAllByText('Not assessed').length).toBeGreaterThanOrEqual(5);
    expect(screen.getAllByText('0/100').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('80/100')).toBeInTheDocument();
    expect(screen.getByText('68/100')).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();

    expect(screen.getByText('Verified in storage')).toBeInTheDocument();
    expect(screen.getByText('Missing from storage')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download Resume' })).toHaveAttribute(
      'href',
      `https://storage.example/sign/${STUDENT_ID}/resume.pdf?token=xyz`,
    );
  });

  it('isolates auxiliary query failures without crashing or fabricating remaining credits', async () => {
    setupAdminAuth('admin');
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({ data: makeBaseProfile(), error: null });
      }
      if (table === 'candidate_profile_reviews') {
        return makeChain({ data: null, error: { message: 'review boom' } });
      }
      if (table === 'readiness_scores') {
        return makeChain({ data: null, error: { message: 'readiness boom' } });
      }
      if (table === 'interview_sessions') {
        return makeChain({ data: null, error: { message: 'interview boom' } });
      }
      return makeChain({ data: null, error: null });
    });
    hoisted.storageFrom.mockImplementation(() => ({
      list: async () => ({ data: [], error: null }),
      createSignedUrl: async () => ({ data: null, error: { message: 'Object not found', statusCode: '404' } }),
    }));

    const view = await AdminStudentProfilePage({ params: { studentId: STUDENT_ID } });
    render(view);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Asha Renamed');
    expect(screen.getAllByText('Profile review status could not be loaded.').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Readiness summary could not be loaded.').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Interview status could not be loaded.')).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
  });

  it('renders admin error boundary with retry callback', () => {
    const reset = vi.fn();
    render(
      React.createElement(AdminErrorBoundary, {
        error: new Error('sensitive db secret'),
        reset,
      }),
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/sensitive db secret/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
