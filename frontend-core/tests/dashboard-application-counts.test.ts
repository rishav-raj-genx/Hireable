import { describe, expect, it } from 'vitest';
import { getDashboardApplicationCounts } from '@/lib/dashboard-application-counts';

describe('getDashboardApplicationCounts', () => {
  it('counts normalized interview statuses correctly', () => {
    const applications = [
      { status: 'interview' },
      { status: 'interview' },
      { status: 'applied' },
    ] as const;

    const result = getDashboardApplicationCounts(applications);

    expect(result.interviewing).toBe(2);
    expect(result.applied).toBe(1);
  });

  it('counts legacy interviewing status correctly', () => {
    const result = getDashboardApplicationCounts([
      { status: 'interviewing' },
    ]);

    expect(result.interviewing).toBe(1);
  });

  it('counts saved and rejected jobs separately', () => {
    const applications = [
      { status: 'saved' },
      { status: 'applied' },
      { status: 'shortlisted' },
      { status: 'interview' },
      { status: 'offer' },
      { status: 'rejected' },
    ] as const;

    expect(getDashboardApplicationCounts(applications)).toEqual({
      total: 6,
      saved: 1,
      applied: 1,
      shortlisted: 1,
      interviewing: 1,
      offer: 1,
      rejected: 1,
      withdrawn: 0,
      archived: 0,
    });
  });

  it('counts withdrawn and archived rows separately so totals stay consistent', () => {
    const applications = [
      { status: 'applied' },
      { status: 'withdrawn' },
      { status: 'archived' },
    ] as const;

    expect(getDashboardApplicationCounts(applications)).toEqual({
      total: 3,
      saved: 0,
      applied: 1,
      shortlisted: 0,
      interviewing: 0,
      offer: 0,
      rejected: 0,
      withdrawn: 1,
      archived: 1,
    });
  });

  it('returns zero counts for an empty array', () => {
    expect(getDashboardApplicationCounts([])).toEqual({
      total: 0,
      saved: 0,
      applied: 0,
      shortlisted: 0,
      interviewing: 0,
      offer: 0,
      rejected: 0,
      withdrawn: 0,
      archived: 0,
    });
  });
});
