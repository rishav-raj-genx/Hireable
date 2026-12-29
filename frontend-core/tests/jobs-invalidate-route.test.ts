import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  revalidatePath: vi.fn(),
  selectJobs: vi.fn(),
  selectTracker: vi.fn(),
  deleteJobs: vi.fn(),
  jobSelectFilters: [] as Array<{ column: string; value: unknown }>,
  jobDeleteFilters: [] as Array<{ column: string; value: unknown }>,
}));

vi.mock('next/cache', () => ({
  revalidatePath: hoisted.revalidatePath,
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: (table: string) => {
      if (table === 'discovered_jobs') {
        return {
          select: () => ({
            eq: (col1: string, val1: unknown) => {
              hoisted.jobSelectFilters.push({ column: col1, value: val1 });
              return {
                eq: (col2: string, val2: unknown) => {
                  hoisted.jobSelectFilters.push({ column: col2, value: val2 });
                  return hoisted.selectJobs();
                },
              };
            },
          }),
          delete: () => ({
            eq: (col1: string, val1: unknown) => {
              hoisted.jobDeleteFilters.push({ column: col1, value: val1 });
              return {
                eq: (col2: string, val2: unknown) => {
                  hoisted.jobDeleteFilters.push({ column: col2, value: val2 });
                  return {
                    in: (col3: string, ids: string[]) => {
                      hoisted.jobDeleteFilters.push({ column: col3, value: ids });
                      return hoisted.deleteJobs(ids);
                    },
                  };
                },
              };
            },
          }),
        };
      }

      if (table === 'application_tracker') {
        return {
          select: () => ({
            in: (_col: string, ids: string[]) => hoisted.selectTracker(ids),
          }),
        };
      }

      throw new Error(`Unexpected table ${table}`);
    },
  }),
}));

import { POST } from '@/app/api/jobs/invalidate/route';

describe('Issue #31: POST /api/jobs/invalidate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.jobSelectFilters.length = 0;
    hoisted.jobDeleteFilters.length = 0;
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'student-1' } }, error: null });
    hoisted.selectJobs.mockResolvedValue({
      data: [{ id: 'job-stale' }, { id: 'job-tracked' }],
      error: null,
    });
    hoisted.selectTracker.mockResolvedValue({
      data: [{ job_id: 'job-tracked' }],
      error: null,
    });
    hoisted.deleteJobs.mockResolvedValue({ error: null });
  });

  it('returns 401 when unauthenticated', async () => {
    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const res = await POST();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, error: 'Unauthorized' });
    expect(hoisted.revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves MSOT posts and application_tracker-referenced jobs while revalidating paths', async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      studentId: 'student-1',
      deletedCount: 1,
      preservedCount: 1,
    });

    expect(hoisted.jobSelectFilters).toEqual([
      { column: 'student_id', value: 'student-1' },
      { column: 'is_msot_post', value: false },
    ]);
    expect(hoisted.selectTracker).toHaveBeenCalledWith(['job-stale', 'job-tracked']);
    expect(hoisted.jobDeleteFilters).toEqual([
      { column: 'student_id', value: 'student-1' },
      { column: 'is_msot_post', value: false },
      { column: 'id', value: ['job-stale'] },
    ]);
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/dashboard/jobs');
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/jobs');
  });

  it('returns 500 with success: false and skips revalidation when delete fails', async () => {
    hoisted.deleteJobs.mockResolvedValueOnce({ error: { message: 'boom' } });
    const res = await POST();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'boom' });
    expect(hoisted.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns 500 with success: false when reading jobs or tracker references fails', async () => {
    hoisted.selectJobs.mockResolvedValueOnce({ data: null, error: { message: 'jobs down' } });
    const jobsRes = await POST();
    expect(jobsRes.status).toBe(500);
    expect(await jobsRes.json()).toEqual({ success: false, error: 'jobs down' });
    expect(hoisted.deleteJobs).not.toHaveBeenCalled();
    expect(hoisted.revalidatePath).not.toHaveBeenCalled();

    hoisted.selectTracker.mockResolvedValueOnce({ data: null, error: { message: 'tracker down' } });
    const trackerRes = await POST();
    expect(trackerRes.status).toBe(500);
    expect(await trackerRes.json()).toEqual({ success: false, error: 'tracker down' });
    expect(hoisted.deleteJobs).not.toHaveBeenCalled();
    expect(hoisted.revalidatePath).not.toHaveBeenCalled();
  });

  it('skips delete and still revalidates when all cached jobs are referenced or none exist', async () => {
    hoisted.selectJobs.mockResolvedValueOnce({ data: [{ id: 'job-tracked' }], error: null });
    hoisted.selectTracker.mockResolvedValueOnce({ data: [{ job_id: 'job-tracked' }], error: null });

    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      studentId: 'student-1',
      deletedCount: 0,
      preservedCount: 1,
    });
    expect(hoisted.deleteJobs).not.toHaveBeenCalled();
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/dashboard/jobs');
    expect(hoisted.revalidatePath).toHaveBeenCalledWith('/jobs');
  });
});
