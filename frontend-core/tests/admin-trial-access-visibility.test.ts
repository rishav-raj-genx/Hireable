import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  ADMIN_STUDENT_ACCESS_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_COLUMNS,
  buildStudentDirectoryHref,
  computeStudentEntitlement,
  formatCurrentAccessLabel,
  formatFreeRemainingLabel,
  formatFreeUsedLabel,
  formatPaymentEvidenceLabel,
  formatTrialExhaustedLabel,
  matchesStudentAccessFilter,
  normalizeStudentDirectoryRows,
  parseStudentDirectoryAccessFilter,
  resolveAdminStudentBackLink,
  summarizeStudentEntitlements,
  type StudentAccessFilter,
} from '@/lib/admin-students';
import {
  fetchInterviewsForStudentIds,
  loadStudentEntitlementOverview,
} from '@/lib/admin-entitlements-server';
import type { createSupabaseServiceClient } from '@/lib/supabase-service-server';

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

import AdminDashboardPage from '@/app/(admin)/admin-dashboard/page';
import AdminStudentsPage from '@/app/(admin)/admin-students/page';
import AdminStudentProfilePage from '@/app/(admin)/admin-students/[studentId]/page';
import { AdminStudentsDirectory } from '@/components/admin/AdminStudentsDirectory';

const VERIFIED_AT = '2026-12-29T10:30:00.000Z';
const S_FREE = '11111111-1111-4111-8111-111111111111';
const S_EXHAUSTED = '22222222-2222-4222-8222-222222222222';
const S_PREMIUM_FLAG = '33333333-3333-4333-8333-333333333333';
const S_UNKNOWN_CREDITS = '44444444-4444-4444-8444-444444444444';
const S_UNKNOWN_FLAG = '55555555-5555-4555-8555-555555555555';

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
  hoisted.sessionFrom.mockImplementation((table: string) => {
    if (table === 'profiles') return makeChain({ data: { role: 'admin' }, error: null });
    return makeChain({ data: [], error: null });
  });
}

function makeDataset() {
  const profiles = [
    {
      id: S_FREE,
      display_name: 'Asha Free',
      email: 'asha.free@example.com',
      target_role: 'Backend Engineer',
      interview_credits: 2,
      is_premium: false,
      updated_at: '2026-12-20T10:00:00.000Z',
    },
    {
      id: S_EXHAUSTED,
      display_name: 'Bala Exhausted',
      email: 'bala.exhausted@example.com',
      target_role: 'Data Engineer',
      interview_credits: 0,
      is_premium: false,
      updated_at: '2026-12-21T10:00:00.000Z',
    },
    {
      id: S_PREMIUM_FLAG,
      display_name: 'Chitra FlagOnly',
      email: 'chitra.flag@example.com',
      target_role: 'Frontend Engineer',
      interview_credits: 0,
      is_premium: true,
      updated_at: '2026-12-22T10:00:00.000Z',
    },
    {
      id: S_UNKNOWN_CREDITS,
      display_name: 'Dev MissingCredits',
      email: 'dev.null@example.com',
      target_role: 'SWE',
      interview_credits: null,
      is_premium: false,
      updated_at: '2026-12-23T10:00:00.000Z',
    },
    {
      id: S_UNKNOWN_FLAG,
      display_name: 'Esha MissingFlag',
      email: 'esha.unknown@example.com',
      target_role: 'ML Engineer',
      interview_credits: 3,
      is_premium: null,
      updated_at: '2026-12-24T10:00:00.000Z',
    },
  ];

  const interviews = [
    {
      id: 'i-free-1',
      student_id: S_FREE,
      status: 'completed',
      interview_score: 70,
      completed_at: '2026-12-10T10:00:00.000Z',
    },
    {
      id: 'i-free-r2',
      student_id: S_FREE,
      status: 'completed',
      config: { round: 2, type: 'coding' },
      parent_interview_id: 'i-free-1',
      interview_score: 80,
      completed_at: '2026-12-10T11:00:00.000Z',
    },
    {
      id: 'i-free-abandoned',
      student_id: S_FREE,
      status: 'completed',
      abandoned: 'true',
      completed_at: '2026-12-11T10:00:00.000Z',
    },
    {
      id: 'i-ex-1',
      student_id: S_EXHAUSTED,
      status: 'completed',
      completed_at: '2026-12-12T10:00:00.000Z',
    },
    {
      id: 'i-ex-2',
      student_id: S_EXHAUSTED,
      status: 'completed',
      completed_at: '2026-12-13T10:00:00.000Z',
    },
    {
      id: 'i-ex-3',
      student_id: S_EXHAUSTED,
      status: 'completed',
      completed_at: '2026-12-14T10:00:00.000Z',
    },
    {
      id: 'i-ex-4',
      student_id: S_EXHAUSTED,
      status: 'completed',
      completed_at: '2026-12-15T10:00:00.000Z',
    },
    {
      id: 'i-ex-5',
      student_id: S_EXHAUSTED,
      status: 'completed',
      completed_at: '2026-12-16T10:00:00.000Z',
    },
    {
      id: 'i-prem-1',
      student_id: S_PREMIUM_FLAG,
      status: 'completed',
      completed_at: '2026-12-17T10:00:00.000Z',
    },
    {
      id: 'i-prem-2',
      student_id: S_PREMIUM_FLAG,
      status: 'completed',
      completed_at: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'i-prem-3',
      student_id: S_PREMIUM_FLAG,
      status: 'completed',
      completed_at: '2026-12-19T10:00:00.000Z',
    },
  ];

  return { profiles, interviews };
}

describe('Issue #75: entitlement computation and payment-evidence honesty', () => {
  it('keeps projections compact and excludes raw blobs', () => {
    for (const cols of [ADMIN_STUDENT_ACCESS_COLUMNS, ADMIN_STUDENT_DIRECTORY_COLUMNS]) {
      expect(cols).toContain('interview_credits');
      expect(cols).toContain('is_premium');
      expect(cols).not.toMatch(/\btranscript\b|\bcode_history\b|\bviva_scores\b|\bresult\b|\bprojects\b/);
    }
  });

  it('caps freeUsed at 3 of 3 while keeping lifetimeCompleted uncapped', () => {
    const exhausted = computeStudentEntitlement({
      isPremium: false,
      rawCredits: 0,
      completedSessions: 5,
      countableLogicalInterviews: 5,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });

    expect(exhausted).toEqual({
      lifetimeCompleted: 5,
      freeLimit: 3,
      freeUsed: 3,
      freeRemaining: 0,
      trialExhausted: true,
      currentAccess: 'exhausted',
      paymentEvidence: 'none',
      paymentVerifiedAt: null,
      lastVerifiedAt: VERIFIED_AT,
      rawCredits: 0,
      isPremium: false,
    });
    expect(formatFreeUsedLabel(exhausted.freeUsed, exhausted.freeLimit)).toBe('3 of 3');
    expect(formatFreeRemainingLabel(exhausted)).toBe('0');
    expect(formatTrialExhaustedLabel(exhausted.trialExhausted)).toBe('Yes');
    expect(formatCurrentAccessLabel(exhausted.currentAccess)).toBe('Exhausted');
    expect(formatPaymentEvidenceLabel(exhausted.paymentEvidence)).toBe('No payment record');
  });

  it('handles zero-credit drift, legacy credit drift, and manual grants above 3 honestly', () => {
    const zeroCreditsEarly = computeStudentEntitlement({
      isPremium: false,
      rawCredits: 0,
      completedSessions: 1,
      countableLogicalInterviews: 1,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(zeroCreditsEarly.freeUsed).toBe(1);
    expect(zeroCreditsEarly.freeRemaining).toBe(0);
    expect(zeroCreditsEarly.trialExhausted).toBe(true);
    expect(zeroCreditsEarly.currentAccess).toBe('exhausted');

    const legacyDrift = computeStudentEntitlement({
      isPremium: false,
      rawCredits: 3,
      completedSessions: 3,
      countableLogicalInterviews: 3,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(legacyDrift.freeRemaining).toBe(0);
    expect(legacyDrift.trialExhausted).toBe(true);
    expect(legacyDrift.currentAccess).toBe('exhausted');

    const manualExtraCredits = computeStudentEntitlement({
      isPremium: false,
      rawCredits: 5,
      completedSessions: 0,
      countableLogicalInterviews: 0,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(manualExtraCredits.rawCredits).toBe(5);
    expect(manualExtraCredits.freeRemaining).toBe(3);
    expect(manualExtraCredits.currentAccess).toBe('active_free');
    expect(manualExtraCredits.paymentEvidence).toBe('none');
  });

  it('never infers verified payment from is_premium alone and requires a valid payment timestamp', () => {
    const flagOnly = computeStudentEntitlement({
      isPremium: true,
      rawCredits: 0,
      completedSessions: 3,
      countableLogicalInterviews: 3,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(flagOnly.currentAccess).toBe('active_premium_flag');
    expect(flagOnly.paymentEvidence).toBe('unverified_flag');
    expect(flagOnly.paymentVerifiedAt).toBeNull();
    expect(flagOnly.freeRemaining).toBeNull();
    expect(flagOnly.trialExhausted).toBe(true);
    expect(formatFreeRemainingLabel(flagOnly)).toBe('Unlimited (is_premium)');
    expect(formatCurrentAccessLabel(flagOnly.currentAccess)).toBe('Active (is_premium flag)');
    expect(formatPaymentEvidenceLabel(flagOnly.paymentEvidence)).toBe(
      'Unverified (is_premium flag only)',
    );

    const invalidPaymentRecord = computeStudentEntitlement({
      isPremium: true,
      rawCredits: 0,
      completedSessions: 1,
      countableLogicalInterviews: 1,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
      paymentRecord: { status: 'verified', verifiedAt: 'not-a-date' },
    });
    expect(invalidPaymentRecord.paymentEvidence).toBe('unverified_flag');
    expect(invalidPaymentRecord.paymentVerifiedAt).toBeNull();

    const verifiedPayment = computeStudentEntitlement({
      isPremium: true,
      rawCredits: 0,
      completedSessions: 1,
      countableLogicalInterviews: 1,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
      paymentRecord: { status: 'verified', verifiedAt: '2026-12-28T09:00:00.000Z' },
    });
    expect(verifiedPayment.paymentEvidence).toBe('verified');
    expect(verifiedPayment.paymentVerifiedAt).toBe('2026-12-28T09:00:00.000Z');
  });

  it('returns unknown states cleanly when credits, flags, or interview history are unavailable', () => {
    const dbErrorFree = computeStudentEntitlement({
      isPremium: false,
      rawCredits: 3,
      completedSessions: 1,
      countableLogicalInterviews: 1,
      interviewsError: 'Interview counts could not be loaded.',
      verifiedAt: VERIFIED_AT,
    });
    expect(dbErrorFree).toMatchObject({
      lifetimeCompleted: null,
      freeUsed: null,
      freeRemaining: null,
      trialExhausted: null,
      currentAccess: 'unknown',
      paymentEvidence: 'none',
      lastVerifiedAt: null,
    });

    const dbErrorPremium = computeStudentEntitlement({
      isPremium: true,
      rawCredits: 0,
      completedSessions: 1,
      countableLogicalInterviews: 1,
      interviewsError: 'Interview counts could not be loaded.',
      verifiedAt: VERIFIED_AT,
    });
    expect(dbErrorPremium).toMatchObject({
      lifetimeCompleted: null,
      freeUsed: null,
      freeRemaining: null,
      trialExhausted: null,
      currentAccess: 'active_premium_flag',
      paymentEvidence: 'unverified_flag',
      lastVerifiedAt: null,
    });

    const nullCredits = computeStudentEntitlement({
      isPremium: false,
      rawCredits: null,
      completedSessions: 0,
      countableLogicalInterviews: 0,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(nullCredits).toMatchObject({
      freeRemaining: null,
      trialExhausted: null,
      currentAccess: 'unknown',
      lastVerifiedAt: null,
    });

    const nullFlag = computeStudentEntitlement({
      isPremium: null,
      rawCredits: 3,
      completedSessions: 0,
      countableLogicalInterviews: 0,
      interviewsError: null,
      verifiedAt: VERIFIED_AT,
    });
    expect(nullFlag).toMatchObject({
      currentAccess: 'unknown',
      paymentEvidence: 'unknown',
      lastVerifiedAt: null,
    });
  });

  it('produces distinct dashboard counts matching directory filters with zero double counting', () => {
    const { profiles, interviews } = makeDataset();
    const rows = normalizeStudentDirectoryRows(profiles, [], interviews, {
      verifiedAt: VERIFIED_AT,
    });
    const counts = summarizeStudentEntitlements(
      rows.map((row) => row.entitlement),
      VERIFIED_AT,
    );

    expect(counts).toEqual({
      totalStudents: 5,
      freeRemaining: 1,
      exhausted: 1,
      activeAccess: 2,
      verifiedPayment: 0,
      unknown: 2,
      premiumFlagOnly: 1,
      verifiedAt: VERIFIED_AT,
    });
    expect(counts.activeAccess + counts.exhausted + counts.unknown).toBe(counts.totalStudents);

    const filterCases: Array<[StudentAccessFilter, number]> = [
      ['free_remaining', counts.freeRemaining],
      ['exhausted', counts.exhausted],
      ['active_access', counts.activeAccess],
      ['verified_payment', counts.verifiedPayment],
      ['unknown', counts.unknown],
    ];
    for (const [filter, expected] of filterCases) {
      const matched = rows.filter((row) => matchesStudentAccessFilter(row.entitlement, filter));
      expect(matched).toHaveLength(expected);
    }

    const freeRow = rows.find((row) => row.id === S_FREE);
    expect(freeRow?.entitlement).toMatchObject({
      lifetimeCompleted: 2,
      freeUsed: 1,
      freeRemaining: 2,
      trialExhausted: false,
      currentAccess: 'active_free',
    });
  });

  it('parses access filter query params and preserves them in directory/back URLs', () => {
    expect(parseStudentDirectoryAccessFilter(undefined)).toBe('all');
    expect(parseStudentDirectoryAccessFilter('paid')).toBe('all');
    expect(parseStudentDirectoryAccessFilter('exhausted')).toBe('exhausted');
    expect(parseStudentDirectoryAccessFilter(['verified_payment', 'unknown'])).toBe(
      'verified_payment',
    );
    expect(buildStudentDirectoryHref({ access: 'all' })).toBe('/admin-students');
    const filteredHref = buildStudentDirectoryHref({
      query: 'bala',
      access: 'exhausted',
      sort: 'updated',
      page: 2,
    });
    expect(filteredHref).toBe('/admin-students?q=bala&access=exhausted&sort=updated&page=2');
    expect(resolveAdminStudentBackLink(filteredHref)).toEqual({
      href: filteredHref,
      label: 'Back to students',
    });
  });
});

describe('Issue #75: chunked server loader deduplication and failure safety', () => {
  it('chunks >50 student IDs, deduplicates overlapping rows, and surfaces DB errors', async () => {
    const ids = Array.from({ length: 65 }, (_, index) => `student-${index + 1}`);
    const orCalls: string[] = [];
    const mockClient = {
      from: vi.fn(() => {
        const callIndex = orCalls.length;
        interface MockQueryChain {
          select: ReturnType<typeof vi.fn>;
          or: ReturnType<typeof vi.fn>;
          order: ReturnType<typeof vi.fn>;
          range: ReturnType<typeof vi.fn>;
        }
        const chain: MockQueryChain = {
          select: vi.fn(() => chain),
          or: vi.fn((expr: string) => {
            orCalls.push(expr);
            return chain;
          }),
          order: vi.fn(() => chain),
          range: vi.fn(async () => ({
            data:
              callIndex === 0
                ? [{ id: 'dup-1', student_id: 'student-1', user_id: 'student-2', status: 'completed' }]
                : [{ id: 'dup-1', student_id: 'student-1', user_id: 'student-55', status: 'completed' }],
            error: null,
          })),
        };
        return chain;
      }),
    } as unknown as ReturnType<typeof createSupabaseServiceClient>;

    const result = await fetchInterviewsForStudentIds(mockClient, ids);
    expect(orCalls).toHaveLength(2);
    expect(result.error).toBeNull();
    expect(result.rows).toHaveLength(1);

    const failingClient = {
      from: vi.fn(() => makeChain({ data: null, error: { message: 'boom' } })),
    } as unknown as ReturnType<typeof createSupabaseServiceClient>;
    const overview = await loadStudentEntitlementOverview(failingClient, VERIFIED_AT);
    expect(overview.counts).toBeNull();
    expect(overview.error).toBe('Trial and access summary could not be loaded.');
  });
});

describe('Issue #75: admin dashboard, directory, and detail UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows distinct trial and access counts on AdminDashboardPage linking to matching filters', async () => {
    setupAdminAuth();
    const { profiles, interviews } = makeDataset();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return makeChain({ data: profiles, error: null });
      if (table === 'interview_sessions') return makeChain({ data: interviews, error: null });
      return makeChain({ data: [], error: null });
    });

    const view = await AdminDashboardPage();
    render(view);

    const section = screen.getByRole('region', { name: 'Trial and access summary counts' });
    expect(within(section).getByRole('link', { name: /free remaining/i })).toHaveAttribute(
      'href',
      '/admin-students?access=free_remaining',
    );
    expect(within(section).getByRole('link', { name: /free remaining/i })).toHaveTextContent('1');
    expect(within(section).getByRole('link', { name: /trial exhausted/i })).toHaveAttribute(
      'href',
      '/admin-students?access=exhausted',
    );
    expect(within(section).getByRole('link', { name: /trial exhausted/i })).toHaveTextContent('1');
    expect(within(section).getByRole('link', { name: /active access/i })).toHaveTextContent('2');
    expect(within(section).getByText('1 is_premium flag only')).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: /verified payment/i })).toHaveTextContent('0');
    expect(within(section).getByRole('link', { name: /unknown/i })).toHaveTextContent('2');
    expect(within(section).getByText(/Last verified:/)).toBeInTheDocument();
  });

  it('fails honestly on AdminDashboardPage when interview counts fail to load', async () => {
    setupAdminAuth();
    const { profiles } = makeDataset();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return makeChain({ data: profiles, error: null });
      if (table === 'interview_sessions') {
        return makeChain({ data: null, error: { message: 'timeout' } });
      }
      return makeChain({ data: [], error: null });
    });

    const view = await AdminDashboardPage();
    render(view);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Interview usage could not be loaded. Trial counts are unavailable.',
    );
    const section = screen.getByRole('region', { name: 'Trial and access summary counts' });
    expect(within(section).getAllByText('—')).toHaveLength(5);
    expect(within(section).getByText('Last verified: Not verified')).toBeInTheDocument();
  });

  it('filters AdminStudentsPage across all matching rows and explains zero verified payments', async () => {
    setupAdminAuth();
    const { profiles, interviews } = makeDataset();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return makeChain({ data: profiles, error: null, count: profiles.length });
      if (table === 'interview_sessions') return makeChain({ data: interviews, error: null });
      return makeChain({ data: [], error: null });
    });

    const exhaustedView = await AdminStudentsPage({ searchParams: { access: 'exhausted' } });
    render(exhaustedView);

    expect(screen.getByText('Bala Exhausted')).toBeInTheDocument();
    expect(screen.queryByText('Asha Free')).not.toBeInTheDocument();
    expect(screen.queryByText('Chitra FlagOnly')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Lifetime completed' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Free used' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Free remaining' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Trial exhausted' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Right to practise' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Payment evidence' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Last verified' })).toBeInTheDocument();
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    expect(screen.getByText('No payment record')).toBeInTheDocument();

    cleanup();
    const verifiedView = await AdminStudentsPage({ searchParams: { access: 'verified_payment' } });
    render(verifiedView);
    expect(screen.getByText('No students have verified payment records')).toBeInTheDocument();
    expect(
      screen.getByText(/is_premium alone never counts as verified payment/i),
    ).toBeInTheDocument();
  });

  it('surfaces honest unverified-filter state when interviews fail during filtering and pushes access changes', async () => {
    setupAdminAuth();
    const { profiles } = makeDataset();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') return makeChain({ data: profiles, error: null });
      if (table === 'interview_sessions') {
        return makeChain({ data: null, error: { message: 'db down' } });
      }
      return makeChain({ data: [], error: null });
    });

    const view = await AdminStudentsPage({ searchParams: { access: 'exhausted' } });
    render(view);
    expect(screen.getByText('Filter results could not be verified')).toBeInTheDocument();

    cleanup();
    render(
      React.createElement(AdminStudentsDirectory, {
        students: [],
        query: 'asha',
        sort: 'updated',
        accessFilter: 'free_remaining',
        accessCounts: null,
        accessCountsError: null,
        page: 1,
        pageSize: 25,
        totalCount: 0,
        loadError: null,
        readinessError: null,
        interviewsError: null,
      }),
    );
    fireEvent.change(screen.getByLabelText('Access filter'), { target: { value: 'unknown' } });
    expect(hoisted.push).toHaveBeenCalledWith('/admin-students?q=asha&access=unknown&sort=updated');
  });

  it('displays separate read-only entitlement and unverified-payment fields on AdminStudentProfilePage', async () => {
    setupAdminAuth();
    hoisted.serviceFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return makeChain({
          data: {
            id: S_PREMIUM_FLAG,
            display_name: 'Chitra FlagOnly',
            email: 'chitra.flag@example.com',
            role: 'student',
            target_role: 'Frontend Engineer',
            interview_credits: 0,
            is_premium: true,
            updated_at: '2026-12-22T10:00:00.000Z',
          },
          error: null,
        });
      }
      if (table === 'interview_sessions') {
        return makeChain({
          data: [
            { id: 'p-1', status: 'completed', completed_at: '2026-12-17T10:00:00.000Z' },
            { id: 'p-2', status: 'completed', completed_at: '2026-12-18T10:00:00.000Z' },
            { id: 'p-3', status: 'completed', completed_at: '2026-12-19T10:00:00.000Z' },
            { id: 'p-4', status: 'completed', completed_at: '2026-12-20T10:00:00.000Z' },
          ],
          error: null,
        });
      }
      return makeChain({ data: null, error: null });
    });
    hoisted.storageFrom.mockImplementation(() => ({
      list: async () => ({ data: [], error: null }),
      createSignedUrl: async () => ({ data: null, error: { message: 'Object not found', statusCode: '404' } }),
    }));

    const view = await AdminStudentProfilePage({ params: { studentId: S_PREMIUM_FLAG } });
    render(view);

    expect(screen.getByText('Lifetime completed')).toBeInTheDocument();
    expect(screen.getByText('Free used')).toBeInTheDocument();
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    expect(screen.getByText('Unlimited (is_premium)')).toBeInTheDocument();
    expect(screen.getByText('Trial exhausted')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    expect(screen.getByText('Active (is_premium flag)')).toBeInTheDocument();
    expect(screen.getByText('Unverified (is_premium flag only)')).toBeInTheDocument();
    expect(screen.getByText('Not verified')).toBeInTheDocument();
    expect(screen.getByText(/is_premium never proves paid status or revenue/i)).toBeInTheDocument();
  });
});
