import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeDiscoveredJobs as normalizeJobPostings } from '@/lib/data-adapters';
import {
  DISCOVERED_JOB_COLUMNS,
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJob,
  normalizeDiscoveredJobs,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';

const validJob = {
  id: 'greenhouse-123',
  title: 'Frontend Engineer',
  company: 'Example Labs',
  location: 'Bengaluru',
  url: 'https://boards.greenhouse.io/example/jobs/123',
  source: 'greenhouse',
  description: 'Build accessible product experiences.',
  required_skills: ['TypeScript', 'React'],
  matched_skills: ['typescript'],
  relevance_score: '87.50',
  match_reason: 'Strong TypeScript overlap.',
  is_remote: true,
  job_type: 'entry-level',
  employment_type: 'full_time',
  publication_status: 'published',
  is_msot_post: false,
  posted_at: '2026-10-20T08:00:00.000Z',
};

describe('discovered job normalization', () => {
  it('maps a valid Supabase row to the strict frontend contract', () => {
    expect(normalizeDiscoveredJob(validJob)).toEqual({
      ...validJob,
      relevance_score: 87.5,
      url: 'https://boards.greenhouse.io/example/jobs/123',
      last_checked_at: null,
      is_sample: false,
      closed_at: null,
      expires_at: null,
    });
  });

  it('rejects unsafe external URLs and unsupported enum values', () => {
    expect(normalizeDiscoveredJob({ ...validJob, url: 'javascript:alert(1)' })).toBeNull();
    expect(normalizeDiscoveredJob({ ...validJob, employment_type: 'temporary' })).toBeNull();
  });

  it('drops malformed rows without discarding valid jobs', () => {
    expect(normalizeDiscoveredJobs([validJob, null, { title: 'Missing identifiers' }])).toHaveLength(1);
  });

  it('pins official MSOT jobs and calculates their candidate-specific skill match', () => {
    const automatedJob = normalizeDiscoveredJob({ ...validJob, relevance_score: 99 });
    const officialJob = normalizeDiscoveredJob({
      ...validJob,
      id: 'msot-123',
      title: 'MSOT Graduate Engineer',
      is_msot_post: true,
      required_skills: ['TypeScript', 'SQL'],
      relevance_score: 0,
    });
    expect(automatedJob).not.toBeNull();
    expect(officialJob).not.toBeNull();
    if (!automatedJob || !officialJob) return;

    const [first, second] = personalizeAndRankDiscoveredJobs(
      [automatedJob, officialJob],
      ['typescript'],
    );

    expect(first.id).toBe('msot-123');
    expect(first.matched_skills).toEqual(['TypeScript']);
    expect(first.relevance_score).toBe(50);
    expect(second.id).toBe('greenhouse-123');
  });

  it('allows global admin posts to bypass student scoping without being filtered out', () => {
    const studentJob = normalizeDiscoveredJob({
      ...validJob,
      id: 'student-job-1',
      is_msot_post: false,
    });
    const adminMsotJob = normalizeDiscoveredJob({
      ...validJob,
      id: 'msot-global-1',
      is_msot_post: true,
      title: 'Global Campus Hiring 2026',
    });

    expect(studentJob).not.toBeNull();
    expect(adminMsotJob).not.toBeNull();

    const ranked = personalizeAndRankDiscoveredJobs(
      [studentJob!, adminMsotJob!],
      ['typescript'],
    );

    // Global admin MSOT job is pinned at top even if relevance was 0
    expect(ranked[0].id).toBe('msot-global-1');
    expect(ranked[0].is_msot_post).toBe(true);
    expect(ranked[1].id).toBe('student-job-1');
  });

  it('keeps official MSOT posts while filtering external jobs by target role', () => {
    const frontendJob = normalizeDiscoveredJob(validJob);
    const dataJob = normalizeDiscoveredJob({
      ...validJob,
      id: 'external-data-1',
      title: 'Data Analyst',
      description: 'Build dashboards and reporting pipelines.',
      required_skills: ['SQL', 'Power BI'],
    });
    const officialJob = normalizeDiscoveredJob({
      ...validJob,
      id: 'msot-general-1',
      title: 'MSOT Graduate Hiring',
      description: 'Open campus opportunity.',
      required_skills: [],
      is_msot_post: true,
    });

    expect(frontendJob).not.toBeNull();
    expect(dataJob).not.toBeNull();
    expect(officialJob).not.toBeNull();
    if (!frontendJob || !dataJob || !officialJob) return;

    const filtered = filterDiscoveredJobsForTargetRole(
      [dataJob, frontendJob, officialJob],
      'Frontend Engineer',
    );
    const ranked = personalizeAndRankDiscoveredJobs(filtered, ['TypeScript']);

    expect(ranked.map((job) => job.id)).toEqual(['msot-general-1', 'greenhouse-123']);
  });

  it('preserves zero relevance_score and keeps missing source, posted_at, and publication_status honest', () => {
    const normalized = normalizeDiscoveredJob({
      id: 'j1',
      title: 'Intern',
      company: 'Co',
      url: 'https://example.com/j1',
      employment_type: 'internship',
      relevance_score: 0,
    });

    expect(normalized).not.toBeNull();
    expect(normalized).toMatchObject({
      id: 'j1',
      source: null,
      relevance_score: 0,
      posted_at: null,
      publication_status: 'unpublished',
      last_checked_at: null,
      is_sample: false,
      closed_at: null,
      expires_at: null,
    });
  });

  it('keeps missing relevance_score distinct from 0 and ranks 0 above unscored rows', () => {
    const zeroScored = normalizeDiscoveredJob({
      id: 'zero-score',
      title: 'Frontend Intern',
      company: 'Co',
      url: 'https://example.com/zero',
      employment_type: 'internship',
      publication_status: 'published',
      relevance_score: 0,
      posted_at: null,
    });
    const unscored = normalizeDiscoveredJob({
      id: 'missing-score',
      title: 'Frontend Intern',
      company: 'Co',
      url: 'https://example.com/missing',
      employment_type: 'internship',
      publication_status: 'published',
      posted_at: '2026-10-20T08:00:00.000Z',
    });

    expect(zeroScored?.relevance_score).toBe(0);
    expect(unscored?.relevance_score).toBeNull();

    const ranked = personalizeAndRankDiscoveredJobs([unscored!, zeroScored!], ['TypeScript']);
    expect(ranked.map((job) => job.id)).toEqual(['zero-score', 'missing-score']);
  });

  it('preserves closed status and freshness/sample metadata across normalizers and column lists', () => {
    const row = {
      ...validJob,
      id: 'closed-sample-1',
      publication_status: 'closed',
      is_sample: true,
      last_checked_at: '2026-10-21T08:00:00.000Z',
      closed_at: '2026-10-21T09:00:00.000Z',
      expires_at: '2026-11-01T00:00:00.000Z',
    };

    const normalized = normalizeDiscoveredJob(row);
    expect(normalized).toMatchObject({
      publication_status: 'closed',
      is_sample: true,
      last_checked_at: '2026-10-21T08:00:00.000Z',
      closed_at: '2026-10-21T09:00:00.000Z',
      expires_at: '2026-11-01T00:00:00.000Z',
    });

    const [adapted] = normalizeJobPostings([row]);
    expect(adapted).toMatchObject({
      status: 'closed',
      isSample: true,
      lastCheckedAt: '2026-10-21T08:00:00.000Z',
      closedAt: '2026-10-21T09:00:00.000Z',
      expiresAt: '2026-11-01T00:00:00.000Z',
    });

    const [missingStatusAdapted] = normalizeJobPostings([
      { id: 'draft-1', title: 'Intern', company: 'Co', url: 'https://example.com/draft' },
    ]);
    expect(missingStatusAdapted.status).toBe('unpublished');

    for (const column of ['last_checked_at', 'is_sample', 'closed_at', 'expires_at']) {
      expect(DISCOVERED_JOB_COLUMNS).toContain(column);
    }
  });

  it('adds freshness, sample, and closed columns cleanly in migration and setup SQL without live defaults', () => {
    const migrationSql = readFileSync(
      join(process.cwd(), 'supabase/migrations/20261229030000_discovered_jobs_freshness_sample_closed.sql'),
      'utf8',
    );
    const completeSetupSql = readFileSync(
      join(process.cwd(), '../supabase_complete_setup.sql'),
      'utf8',
    );

    for (const sql of [migrationSql, completeSetupSql]) {
      expect(sql).toMatch(/last_checked_at\s+timestamptz/i);
      expect(sql).toMatch(/is_sample\s+boolean\s+NOT NULL\s+DEFAULT\s+false/i);
      expect(sql).toMatch(/closed_at\s+timestamptz/i);
      expect(sql).toMatch(/expires_at\s+timestamptz/i);
      expect(sql).toContain("CHECK (publication_status IN ('published', 'unpublished', 'closed', 'retired'))");
      expect(sql).toMatch(/ALTER COLUMN\s+posted_at\s+DROP DEFAULT/i);
      expect(sql).toMatch(/ALTER COLUMN\s+publication_status\s+SET DEFAULT\s+'unpublished'/i);
    }
  });
});
