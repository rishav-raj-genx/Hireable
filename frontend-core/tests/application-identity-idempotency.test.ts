import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobApplication } from '@/types';
import {
  findMatchingApplication,
  getApplicationIdentityKey,
  mergeExistingApplicationUpdates,
} from '@/lib/applications';

const hoisted = vi.hoisted(() => ({
  isSupabaseConfigured: true,
  insert: vi.fn(),
  update: vi.fn(),
  deleteRow: vi.fn(),
  selectByUser: vi.fn(),
  selectByJob: vi.fn(),
  selectManual: vi.fn(),
}));

vi.mock('@/lib/supabase-client', () => ({
  get isSupabaseConfigured() {
    return hoisted.isSupabaseConfigured;
  },
  supabase: {
    from: (table: string) => {
      if (table !== 'application_tracker') {
        throw new Error(`Unexpected table ${table}`);
      }
      return {
        select: () => ({
          eq: (_column: string, userId: string) => ({
            order: () => hoisted.selectByUser(userId),
            eq: (jobColumn: string, jobId: string) => ({
              limit: () => hoisted.selectByJob(userId, jobColumn, jobId),
            }),
            is: (jobColumn: string, value: null) => hoisted.selectManual(userId, jobColumn, value),
          }),
        }),
        insert: (payload: Record<string, unknown>) => ({
          select: () => ({
            single: () => hoisted.insert(payload),
          }),
        }),
        update: (payload: Record<string, unknown>) => ({
          eq: (_column: string, id: string) => hoisted.update(id, payload),
        }),
        delete: () => ({
          eq: (_column: string, id: string) => hoisted.deleteRow(id),
        }),
      };
    },
  },
}));

import { useApplicationStore } from '@/stores/application-store';

function makeApp(overrides: Partial<JobApplication> = {}): JobApplication {
  return {
    id: 'app-1',
    userId: 'user-a',
    jobId: 'job-1',
    company: 'Acme Corp',
    jobTitle: 'Software Engineer',
    status: 'applied',
    applicationDate: '2026-10-01',
    jobPostingUrl: 'https://acme.example/jobs/1',
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Issue #43: application identity, idempotency, and localStorage isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    hoisted.isSupabaseConfigured = true;
    useApplicationStore.setState({
      applications: [],
      isHydrated: true,
      error: null,
    });
    hoisted.update.mockResolvedValue({ error: null });
    hoisted.deleteRow.mockResolvedValue({ error: null });
  });

  it('scopes jobId matches strictly by userId and keeps distinct jobIds with same company/title separate', () => {
    const existing = [
      makeApp({ id: 'a1', userId: 'user-a', jobId: 'job-1', company: 'Acme Corp', jobTitle: 'SWE' }),
      makeApp({ id: 'a2', userId: 'user-b', jobId: 'job-2', company: 'Acme Corp', jobTitle: 'SWE' }),
      makeApp({ id: 'a3', userId: 'user-a', jobId: undefined, company: '  Acme   Corp ', jobTitle: 'Software Engineer' }),
    ];

    expect(
      findMatchingApplication(existing, { userId: 'user-b', jobId: 'job-1', company: 'Acme Corp', jobTitle: 'SWE' }),
    ).toBeUndefined();

    expect(
      findMatchingApplication(existing, { userId: 'user-a', jobId: 'job-999', company: 'Acme Corp', jobTitle: 'SWE' }),
    ).toBeUndefined();

    expect(
      findMatchingApplication(existing, { userId: 'user-a', jobId: '  job-1  ', company: 'Renamed', jobTitle: 'Other' })?.id,
    ).toBe('a1');

    expect(
      findMatchingApplication(existing, { userId: 'user-a', company: 'acme corp', jobTitle: '  software   engineer  ' })?.id,
    ).toBe('a3');

    expect(
      findMatchingApplication(existing, { userId: 'user-a', company: 'Acme Corp', jobTitle: 'SWE' }),
    ).toBeUndefined();

    expect(
      getApplicationIdentityKey({ userId: 'user-a', company: '  Acme   Corp ', jobTitle: 'SWE' }),
    ).toBe(
      getApplicationIdentityKey({ userId: 'user-a', company: 'acme corp', jobTitle: 'swe' }),
    );
  });

  it('merges duplicate confirms non-destructively without regressing status or overwriting date/url/notes', () => {
    const progressed = makeApp({
      status: 'interview',
      applicationDate: '2026-10-01',
      jobPostingUrl: 'https://acme.example/canonical',
      notes: 'Panel scheduled',
      followUpDate: '2026-10-15T00:00:00.000Z',
    });

    expect(
      mergeExistingApplicationUpdates(progressed, {
        userId: 'user-a',
        jobId: 'job-1',
        company: 'Acme Corp',
        jobTitle: 'Software Engineer',
        status: 'applied',
        applicationDate: '2026-12-29',
        jobPostingUrl: 'https://mirror.example/job',
        notes: 'Should not replace',
        followUpDate: '2026-12-31T00:00:00.000Z',
      }),
    ).toEqual({});

    const saved = makeApp({
      status: 'saved',
      applicationDate: '2026-10-01',
      jobPostingUrl: undefined,
      notes: undefined,
    });

    expect(
      mergeExistingApplicationUpdates(saved, {
        userId: 'user-a',
        jobId: 'job-1',
        company: 'Acme Corp',
        jobTitle: 'Software Engineer',
        status: 'applied',
        applicationDate: '2026-12-29',
        jobPostingUrl: 'https://acme.example/real',
        notes: 'Applied directly',
      }),
    ).toEqual({
      status: 'applied',
      applicationDate: '2026-12-29',
      jobPostingUrl: 'https://acme.example/real',
      notes: 'Applied directly',
    });

    const rejected = makeApp({ status: 'rejected' });
    expect(
      mergeExistingApplicationUpdates(rejected, {
        userId: 'user-a',
        jobId: 'job-1',
        company: 'Acme Corp',
        jobTitle: 'Software Engineer',
        status: 'applied',
        applicationDate: '2026-12-29',
      }),
    ).toEqual({});
  });

  it('deduplicates concurrent confirms so only one INSERT hits Supabase', async () => {
    let resolveInsert!: (value: { data: Record<string, unknown>; error: null }) => void;
    const insertPromise = new Promise<{ data: Record<string, unknown>; error: null }>((resolve) => {
      resolveInsert = resolve;
    });
    hoisted.insert.mockReturnValue(insertPromise);

    const payload = {
      userId: 'user-a',
      jobId: 'job-concurrent',
      company: 'Acme',
      jobTitle: 'Engineer',
      status: 'applied' as const,
      applicationDate: '2026-12-29',
      jobPostingUrl: 'https://acme.example/job-concurrent',
    };

    const first = useApplicationStore.getState().addApplication(payload);
    const second = useApplicationStore.getState().addApplication(payload);

    expect(hoisted.insert).toHaveBeenCalledTimes(1);
    const sent = hoisted.insert.mock.calls[0]?.[0] as Record<string, unknown>;
    resolveInsert({ data: sent, error: null });

    await Promise.all([first, second]);
    expect(useApplicationStore.getState().applications).toHaveLength(1);
    expect(useApplicationStore.getState().applications[0]?.id).toBe(sent.id);
  });

  it('reuses the same UUID on post-commit network retry and reconciles 23505 to the committed row', async () => {
    const payload = {
      userId: 'user-a',
      jobId: 'job-retry',
      company: 'Stripe',
      jobTitle: 'Backend Engineer',
      status: 'applied' as const,
      applicationDate: '2026-12-29',
      jobPostingUrl: 'https://stripe.example/jobs/retry',
    };

    hoisted.insert.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(useApplicationStore.getState().addApplication(payload)).rejects.toThrow('Failed to fetch');
    const firstId = (hoisted.insert.mock.calls[0]?.[0] as Record<string, unknown>).id;

    hoisted.insert.mockResolvedValueOnce({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint' },
    });
    hoisted.selectByJob.mockResolvedValueOnce({
      data: [{
        id: firstId,
        student_id: 'user-a',
        job_id: 'job-retry',
        company: 'Stripe',
        role: 'Backend Engineer',
        url: 'https://stripe.example/jobs/retry',
        status: 'applied',
        applied_at: '2026-12-29T00:00:00.000Z',
        created_at: '2026-12-29T00:00:00.000Z',
        updated_at: '2026-12-29T00:00:00.000Z',
      }],
      error: null,
    });

    await useApplicationStore.getState().addApplication(payload);
    const secondId = (hoisted.insert.mock.calls[1]?.[0] as Record<string, unknown>).id;

    expect(secondId).toBe(firstId);
    expect(hoisted.selectByJob).toHaveBeenCalledWith('user-a', 'job_id', 'job-retry');
    expect(hoisted.update).not.toHaveBeenCalled();
    expect(useApplicationStore.getState().applications).toHaveLength(1);
    expect(useApplicationStore.getState().applications[0]?.id).toBe(firstId);
  });

  it('reconciles manual 23505 duplicates scoped to student_id and job_id IS NULL', async () => {
    const payload = {
      userId: 'user-a',
      company: '  Acme   Corp ',
      jobTitle: 'Product Engineer',
      status: 'applied' as const,
      applicationDate: '2026-12-29',
      jobPostingUrl: 'https://acme.example/manual',
    };

    hoisted.insert.mockResolvedValueOnce({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint' },
    });
    hoisted.selectManual.mockResolvedValueOnce({
      data: [{
        id: 'manual-existing',
        student_id: 'user-a',
        job_id: null,
        company: 'acme corp',
        role: 'product engineer',
        url: null,
        status: 'saved',
        applied_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      }],
      error: null,
    });

    await useApplicationStore.getState().addApplication(payload);
    expect(hoisted.selectManual).toHaveBeenCalledWith('user-a', 'job_id', null);
    expect(hoisted.update).toHaveBeenCalledWith(
      'manual-existing',
      expect.objectContaining({
        status: 'applied',
        url: 'https://acme.example/manual',
      }),
    );
    expect(useApplicationStore.getState().applications).toHaveLength(1);
    expect(useApplicationStore.getState().applications[0]?.status).toBe('applied');
  });

  it('surfaces an honest error if 23505 cannot be reconciled to a matching row', async () => {
    hoisted.insert.mockResolvedValueOnce({
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint' },
    });
    hoisted.selectByJob.mockResolvedValueOnce({ data: [], error: null });

    await expect(
      useApplicationStore.getState().addApplication({
        userId: 'user-a',
        jobId: 'job-missing',
        company: 'Acme',
        jobTitle: 'Engineer',
        status: 'applied',
        applicationDate: '2026-12-29',
      }),
    ).rejects.toThrow('duplicate key value violates unique constraint');
  });

  it('preserves existing status, date, and URL on repeated addApplication instead of overwriting', async () => {
    const existing = makeApp({
      id: 'existing-1',
      status: 'interview',
      applicationDate: '2026-10-05',
      jobPostingUrl: 'https://acme.example/original',
      notes: 'Great intro call',
    });
    useApplicationStore.setState({ applications: [existing] });

    await useApplicationStore.getState().addApplication({
      userId: 'user-a',
      jobId: 'job-1',
      company: 'Acme Corp',
      jobTitle: 'Software Engineer',
      status: 'applied',
      applicationDate: '2026-12-29',
      jobPostingUrl: 'https://aggregator.example/copy',
    });

    expect(hoisted.insert).not.toHaveBeenCalled();
    expect(hoisted.update).not.toHaveBeenCalled();
    expect(useApplicationStore.getState().applications[0]).toEqual(existing);
  });

  it('preserves other accounts in localStorage across add, update, delete, and signed-out hydrate', async () => {
    hoisted.isSupabaseConfigured = false;
    const userBApp = makeApp({ id: 'b-1', userId: 'user-b', jobId: 'job-shared' });
    window.localStorage.setItem('msot-v1-applications', JSON.stringify([userBApp]));

    await useApplicationStore.getState().hydrate(undefined);
    expect(useApplicationStore.getState().applications).toEqual([]);

    await useApplicationStore.getState().hydrate('user-a');
    expect(useApplicationStore.getState().applications).toEqual([]);

    await useApplicationStore.getState().addApplication({
      userId: 'user-a',
      jobId: 'job-shared',
      company: 'Acme Corp',
      jobTitle: 'Software Engineer',
      status: 'saved',
      applicationDate: '2026-12-29',
    });

    const afterAdd = JSON.parse(window.localStorage.getItem('msot-v1-applications') ?? '[]') as JobApplication[];
    expect(afterAdd.map((item) => item.userId).sort()).toEqual(['user-a', 'user-b']);

    const userAId = useApplicationStore.getState().applications[0]?.id ?? '';
    await useApplicationStore.getState().updateApplication(userAId, { status: 'applied' });
    const afterUpdate = JSON.parse(window.localStorage.getItem('msot-v1-applications') ?? '[]') as JobApplication[];
    expect(afterUpdate.find((item) => item.id === 'b-1')).toEqual(userBApp);
    expect(afterUpdate.find((item) => item.id === userAId)?.status).toBe('applied');

    await useApplicationStore.getState().deleteApplication(userAId);
    const afterDelete = JSON.parse(window.localStorage.getItem('msot-v1-applications') ?? '[]') as JobApplication[];
    expect(afterDelete).toEqual([userBApp]);
  });
});
