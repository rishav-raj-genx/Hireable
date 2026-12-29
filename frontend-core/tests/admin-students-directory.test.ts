import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ADMIN_STUDENTS_PAGE_SIZE,
  ADMIN_STUDENT_DIRECTORY_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS,
  buildStudentDetailHref,
  buildStudentDirectoryHref,
  buildStudentDirectorySearchFilter,
  getStudentDirectorySortOrder,
  normalizeStudentDirectoryRows,
  parseStudentDirectoryPage,
  parseStudentDirectoryQuery,
  parseStudentDirectorySort,
  resolveAdminStudentBackLink,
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
  usePathname: () => '/admin-students',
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

import { ADMIN_NAV_ITEMS } from '@/components/layout/admin-shell';
import { AdminDashboardOverview } from '@/components/admin/AdminDashboardOverview';
import { AdminStudentsDirectory } from '@/components/admin/AdminStudentsDirectory';
import AdminStudentsPage from '@/app/(admin)/admin-students/page';
import AdminStudentProfilePage from '@/app/(admin)/admin-students/[studentId]/page';

const STUDENT_A = '11111111-1111-4111-8111-111111111111';
const STUDENT_B = '22222222-2222-4222-8222-222222222222';
const STUDENT_C = '33333333-3333-4333-8333-333333333333';

interface MockQueryResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
  count?: number | null;
}

function makeChain(response: MockQueryResponse) {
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
  chain.then = (resolve: (value: MockQueryResponse) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(response).then(resolve, reject);
  return chain;
}

function setupAdminAuth(role = 'admin') {
  hoisted.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null });
  hoisted.sessionFrom.mockImplementation(() => makeChain({ data: { role }, error: null }));
}

describe('Issue #73: directory navigation and helpers', () => {
  afterEach(() => {
    cleanup();
  });

  it('exposes /admin-students from AdminShell nav and AdminDashboardOverview', () => {
    expect(ADMIN_NAV_ITEMS.some((item) => item.href === '/admin-students' && item.label === 'Students')).toBe(true);

    render(
      React.createElement(AdminDashboardOverview, {
        jobs: [],
        jobsError: null,
        applicantsError: null,
      }),
    );

    const directoryLink = screen.getByRole('link', { name: /student directory/i });
    expect(directoryLink).toHaveAttribute('href', '/admin-students');
  });

  it('uses compact column projections without transcripts or raw result blobs', () => {
    for (const cols of [
      ADMIN_STUDENT_DIRECTORY_COLUMNS,
      ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS,
      ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS,
    ]) {
      expect(cols).not.toMatch(/\btranscript\b|\bcode_history\b|\bviva_scores\b|\bprojects\b|\blinkedin_text\b|\bbreakdown\b/);
    }
    expect(ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS).not.toMatch(/(?:^|,)result(?:,|$)/);
  });

  it('parses directory query, page, sort, and search filters safely', () => {
    expect(parseStudentDirectoryPage(undefined)).toBe(1);
    expect(parseStudentDirectoryPage('0')).toBe(1);
    expect(parseStudentDirectoryPage('-2')).toBe(1);
    expect(parseStudentDirectoryPage('3')).toBe(3);
    expect(parseStudentDirectoryPage(['4', '9'])).toBe(4);
    expect(parseStudentDirectoryQuery('  asha@example.com  ')).toBe('asha@example.com');
    expect(parseStudentDirectorySort(undefined)).toBe('name_asc');
    expect(parseStudentDirectorySort('name_desc')).toBe('name_desc');
    expect(parseStudentDirectorySort('newest')).toBe('newest');
    expect(parseStudentDirectorySort('updated')).toBe('updated');
    expect(parseStudentDirectorySort('drop_table')).toBe('name_asc');
    expect(getStudentDirectorySortOrder('updated')).toEqual({ column: 'updated_at', ascending: false });

    expect(buildStudentDirectorySearchFilter('')).toMatchObject({ isEmpty: true, orFilter: null });
    expect(buildStudentDirectorySearchFilter(STUDENT_A).orFilter).toContain(`id.eq.${STUDENT_A}`);

    const textFilter = buildStudentDirectorySearchFilter('john_doe,(admin)%*');
    expect(textFilter.hasInvalidOnlyQuery).toBe(false);
    expect(textFilter.orFilter).not.toContain('id.eq.');
    expect(textFilter.orFilter).not.toContain('(');
    expect(textFilter.orFilter).not.toContain('*');
    expect(textFilter.orFilter).toContain('john\\_doe');

    expect(buildStudentDirectorySearchFilter(',,,***%')).toMatchObject({
      hasInvalidOnlyQuery: true,
      orFilter: null,
    });
  });

  it('builds and validates Back return links safely', () => {
    const dirHref = buildStudentDirectoryHref({ query: 'asha', page: 2, sort: 'updated' });
    expect(dirHref).toBe('/admin-students?q=asha&sort=updated&page=2');
    expect(buildStudentDetailHref(STUDENT_A, dirHref)).toBe(
      `/admin-students/${STUDENT_A}?returnTo=${encodeURIComponent(dirHref)}`,
    );
    expect(resolveAdminStudentBackLink(dirHref)).toEqual({
      href: dirHref,
      label: 'Back to students',
    });
    expect(resolveAdminStudentBackLink('/admin-interviews?page=2')).toEqual({
      href: '/admin-interviews?page=2',
      label: 'Back to viva reviews',
    });

    for (const unsafe of [
      '',
      'https://evil.example/admin-students',
      '//evil.example/admin-students',
      '/dashboard',
      `/admin-students/${STUDENT_A}`,
      '/admin-students\\..\\dashboard',
    ]) {
      expect(resolveAdminStudentBackLink(unsafe)).toEqual({
        href: '/admin-interviews',
        label: 'Back to viva reviews',
      });
    }
  });

  it('flags duplicate names, keeps zero-interview students, and keeps null distinct from 0', () => {
    const rows = normalizeStudentDirectoryRows(
      [
        {
          id: STUDENT_A,
          display_name: 'Asha Rao',
          name: 'Stale Name',
          email: 'asha.1@example.com',
          target_role: 'Backend Engineer',
          updated_at: '2026-10-20T10:00:00.000Z',
        },
        {
          id: STUDENT_B,
          display_name: 'asha rao',
          email: 'asha.2@example.com',
          target_role: 'Data Analyst',
          updated_at: '2026-10-19T10:00:00.000Z',
        },
        {
          id: STUDENT_C,
          display_name: 'Rohan Zero',
          email: 'rohan@example.com',
          target_role: 'Frontend Engineer',
          updated_at: '2026-10-18T10:00:00.000Z',
        },
      ],
      [
        { student_id: STUDENT_A, total_score: 0, readiness_level: 'Not ready' },
        { student_id: STUDENT_B, total_score: null, readiness_level: '' },
      ],
      [
        {
          id: 'intv-1',
          student_id: STUDENT_A,
          status: 'completed',
          interview_score: 64,
          admin_score: 78,
          completed_at: '2026-10-20T09:00:00.000Z',
        },
        {
          id: 'intv-2',
          student_id: STUDENT_A,
          status: 'completed',
          config: { round: 2, type: 'coding' },
          parent_interview_id: 'intv-1',
          interview_score: 90,
          completed_at: '2026-10-20T10:00:00.000Z',
        },
        {
          id: 'intv-abandoned',
          student_id: STUDENT_B,
          status: 'completed',
          abandoned: 'true',
          completed_at: '2026-10-21T10:00:00.000Z',
        },
      ],
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      displayName: 'Asha Rao',
      hasDuplicateName: true,
      readinessScore: 0,
      completedInterviews: 2,
      totalInterviews: 2,
      countableLogicalInterviews: 1,
      lastCompletedScore: 90,
    });
    expect(rows[1]).toMatchObject({
      displayName: 'asha rao',
      hasDuplicateName: true,
      readinessScore: null,
      completedInterviews: 0,
      totalInterviews: 1,
      lastCompletedScore: null,
    });
    expect(rows[2]).toMatchObject({
      displayName: 'Rohan Zero',
      hasDuplicateName: false,
      readinessScore: null,
      completedInterviews: 0,
      totalInterviews: 0,
      lastCompletedScore: null,
    });
  });
});

describe('Issue #73: AdminStudentsPage, directory controls, and Back state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('redirects unauthenticated users and non-admins', async () => {
    hoisted.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(AdminStudentsPage({ searchParams: { q: 'asha', page: '2' } })).rejects.toThrow(
      `NEXT_REDIRECT:/auth?redirectTo=${encodeURIComponent('/admin-students?q=asha&page=2')}`,
    );

    setupAdminAuth('student');
    await expect(AdminStudentsPage({})).rejects.toThrow('NEXT_REDIRECT:/dashboard');
  });

  it('lists students with bounded compact queries, duplicate disambiguation, pagination, and preserved returnTo', async () => {
    setupAdminAuth('admin');
    const profilesChain = makeChain({
      data: [
        {
          id: STUDENT_A,
          display_name: 'Asha Rao',
          email: 'asha.one@example.com',
          target_role: 'Backend Engineer',
          updated_at: '2026-10-20T10:00:00.000Z',
        },
        {
          id: STUDENT_B,
          display_name: 'Asha Rao',
          email: 'asha.two@example.com',
          target_role: 'Data Engineer',
          updated_at: '2026-10-19T10:00:00.000Z',
        },
      ],
      error: null,
      count: 60,
    });
    const readinessChain = makeChain({
      data: [{ student_id: STUDENT_A, total_score: 0, readiness_level: 'Not ready' }],
      error: null,
    });
    const interviewsChain = makeChain({ data: [], error: null });

    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return profilesChain;
      if (table === 'readiness_scores') return readinessChain;
      return interviewsChain;
    });

    const view = await AdminStudentsPage({ searchParams: { q: 'Asha', page: '2', sort: 'updated' } });
    render(view);

    const calls = profilesChain.__calls as Array<{ method: string; args: unknown[] }>;
    expect(calls.some((call) => call.method === 'range' && call.args[0] === ADMIN_STUDENTS_PAGE_SIZE && call.args[1] === 49)).toBe(true);
    expect(calls.some((call) => call.method === 'order' && call.args[0] === 'updated_at')).toBe(true);
    expect(calls.some((call) => call.method === 'order' && call.args[0] === 'id')).toBe(true);

    expect(screen.getAllByText('Duplicate name')).toHaveLength(2);
    expect(screen.getByText('asha.one@example.com')).toBeInTheDocument();
    expect(screen.getByText('asha.two@example.com')).toBeInTheDocument();
    expect(screen.getByText('0/100')).toBeInTheDocument();
    expect(screen.getByText('Not assessed')).toBeInTheDocument();
    expect(screen.getAllByText('0 / 0')).toHaveLength(2);

    const expectedReturn = '/admin-students?q=Asha&sort=updated&page=2';
    expect(
      screen.getByRole('link', { name: 'View profile for Asha Rao (asha.one@example.com)' }),
    ).toHaveAttribute('href', `/admin-students/${STUDENT_A}?returnTo=${encodeURIComponent(expectedReturn)}`);
    expect(screen.getByRole('link', { name: 'Previous' })).toHaveAttribute(
      'href',
      '/admin-students?q=Asha&sort=updated',
    );
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute(
      'href',
      '/admin-students?q=Asha&sort=updated&page=3',
    );
  });

  it('renders inline retry UI on primary DB error and masks auxiliary errors honestly', async () => {
    setupAdminAuth('admin');
    hoisted.serviceFrom.mockImplementation(() =>
      makeChain({ data: null, error: { message: 'db secret failure' } }),
    );
    const errorView = await AdminStudentsPage({});
    render(errorView);

    expect(screen.getByRole('alert')).toHaveTextContent('Student directory could not be loaded.');
    expect(screen.queryByText(/db secret failure/i)).not.toBeInTheDocument();
    expect(screen.queryByText('No student profiles yet')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hoisted.refresh).toHaveBeenCalledTimes(1);

    cleanup();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({
          data: [{ id: STUDENT_C, display_name: 'Rohan', email: 'rohan@example.com', target_role: 'SWE' }],
          error: null,
          count: 1,
        });
      }
      if (table === 'readiness_scores') return makeChain({ data: null, error: { message: 'readiness down' } });
      return makeChain({ data: null, error: { message: 'interviews down' } });
    });

    const partialView = await AdminStudentsPage({});
    render(partialView);
    expect(screen.getByText('Readiness summaries could not be loaded.')).toBeInTheDocument();
    expect(screen.getByText('Interview counts could not be loaded.')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(3);
  });

  it('handles search submit, sort change, empty state, and out-of-range page links', () => {
    render(
      React.createElement(AdminStudentsDirectory, {
        students: [],
        query: 'missing-user',
        sort: 'updated',
        page: 1,
        pageSize: 25,
        totalCount: 0,
        loadError: null,
        readinessError: null,
        interviewsError: null,
      }),
    );

    expect(screen.getByText('No students matched "missing-user"')).toBeInTheDocument();
    const input = screen.getByLabelText('Search by name, email, or exact student ID');
    fireEvent.change(input, { target: { value: 'asha' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(hoisted.push).toHaveBeenCalledWith('/admin-students?q=asha&sort=updated');

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'newest' } });
    expect(hoisted.push).toHaveBeenCalledWith('/admin-students?q=missing-user&sort=newest');

    cleanup();
    render(
      React.createElement(AdminStudentsDirectory, {
        students: [],
        query: '',
        sort: 'name_asc',
        page: 5,
        pageSize: 25,
        totalCount: 50,
        loadError: null,
        readinessError: null,
        interviewsError: null,
      }),
    );
    expect(screen.getByRole('link', { name: 'Go to page 2' })).toHaveAttribute(
      'href',
      '/admin-students?page=2',
    );
  });

  it('preserves validated Back link on student detail page and rejects unsafe returnTo', async () => {
    setupAdminAuth('admin');
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({
          data: { id: STUDENT_A, display_name: 'Asha Rao', email: 'asha@example.com', role: 'student' },
          error: null,
        });
      }
      return makeChain({ data: null, error: null });
    });
    hoisted.storageFrom.mockImplementation(() => ({
      list: async () => ({ data: [], error: null }),
      createSignedUrl: async () => ({ data: null, error: { message: 'Object not found', statusCode: '404' } }),
    }));

    const backHref = '/admin-students?q=asha&sort=updated&page=2';
    const view = await AdminStudentProfilePage({
      params: { studentId: STUDENT_A },
      searchParams: { returnTo: backHref },
    });
    render(view);
    expect(screen.getByRole('link', { name: 'Back to students' })).toHaveAttribute('href', backHref);

    cleanup();
    const unsafeView = await AdminStudentProfilePage({
      params: { studentId: STUDENT_A },
      searchParams: { returnTo: 'https://evil.example/admin-students' },
    });
    render(unsafeView);
    expect(screen.getByRole('link', { name: 'Back to viva reviews' })).toHaveAttribute(
      'href',
      '/admin-interviews',
    );
  });
});
