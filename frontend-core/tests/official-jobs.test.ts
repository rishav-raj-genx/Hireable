import { describe, expect, it } from 'vitest';
import { normalizeDiscoveredJobs } from '@/lib/data-adapters';
import { isOfficialJob } from '@/lib/jobs';
import type { JobPosting } from '@/types';

const base: JobPosting = {
  id: 'j1', title: 'Engineer', company: 'MSOT', location: 'Remote',
  employmentType: 'full_time', description: 'Role', requiredSkills: [],
  status: 'published', createdAt: '', updatedAt: '',
};

describe('official MSOT job visibility', () => {
  it('keeps is_msot_post through normalization so /admin-jobs rows are official', () => {
    const [job] = normalizeDiscoveredJobs([{
      id: 'a1', title: 'Engineer', company: 'MSOT', source: 'msot', is_msot_post: true,
    }]);
    expect(job.isMsotPost).toBe(true);
    expect(isOfficialJob(job)).toBe(true);
  });

  it('does not treat a non-boolean is_msot_post as official on its own', () => {
    const [job] = normalizeDiscoveredJobs([{
      id: 'a2', title: 'Engineer', company: 'Elsewhere', source: 'jsearch_api', is_msot_post: 'true',
    }]);
    expect(job.isMsotPost).toBe(false);
    expect(isOfficialJob(job)).toBe(false);
  });

  it('keeps legacy official sources working with exact matching', () => {
    expect(isOfficialJob({ ...base, source: 'MSOT Admin' })).toBe(true);
    expect(isOfficialJob({ ...base, source: 'Hireable Admin' })).toBe(true);
    expect(isOfficialJob({ ...base, source: ' msot ' })).toBe(true);
    expect(isOfficialJob({ ...base, source: 'MSOT Admin Partner' })).toBe(false);
  });

  it('keeps non-official sources hidden', () => {
    expect(isOfficialJob({ ...base, source: 'jsearch_api', isMsotPost: false })).toBe(false);
    expect(isOfficialJob({ ...base, source: 'greenhouse_ats', isMsotPost: false })).toBe(false);
  });
});
