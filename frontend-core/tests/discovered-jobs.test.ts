import { describe, expect, it } from 'vitest';
import {
  extractJobStructuredMetadata,
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJob,
  normalizeDiscoveredJobs,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';
import { normalizeDiscoveredJobs as normalizeJobPostings } from '@/lib/data-adapters';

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

  it('extracts and normalizes monthly stipend, annual salary, unpaid, undisclosed, deadline, work mode, remote eligibility, field, experience, and contract type', () => {
    const stipend = extractJobStructuredMetadata({
      job_title: 'Frontend Intern',
      job_description: 'Paid INR 12,000 per month stipend. Remote in India.',
      job_employment_types: ['INTERN'],
      job_is_remote: true,
      job_country: 'IN',
      job_salary_period: 'MONTH',
      job_salary_currency: 'INR',
      job_min_salary: 12000,
      job_max_salary: 15000,
      job_offer_expiration_datetime_utc: '2026-11-30T23:59:59.000Z',
    });
    expect(stipend).toMatchObject({
      employment_type: 'internship',
      compensation_type: 'monthly_stipend',
      compensation_currency: 'INR',
      compensation_min: 12000,
      compensation_max: 15000,
      application_deadline: '2026-11-30T23:59:59.000Z',
      experience_level: 'internship',
      field: 'engineering',
      work_mode: 'remote',
      remote_eligibility: 'India',
    });

    const annualSalary = extractJobStructuredMetadata({
      job_title: 'Software Engineer',
      job_description: 'Compensation INR 3,60,000 per annum.',
      job_employment_types: ['FULLTIME'],
      job_is_remote: false,
      job_city: 'Bengaluru',
      job_country: 'IN',
      job_salary_period: 'YEAR',
      job_salary_currency: 'inr',
      job_min_salary: 360000,
      job_max_salary: 450000,
    });
    expect(annualSalary).toMatchObject({
      employment_type: 'full_time',
      compensation_type: 'annual_salary',
      compensation_currency: 'INR',
      compensation_min: 360000,
      compensation_max: 450000,
      application_deadline: null,
      remote_eligibility: null,
    });

    const unpaid = extractJobStructuredMetadata({
      job_title: 'Biology Research Intern',
      job_description: 'Unpaid research internship in wet lab.',
      job_min_salary: 0,
      job_salary_currency: 'INR',
    });
    expect(unpaid).toMatchObject({
      employment_type: 'internship',
      compensation_type: 'unpaid',
      compensation_currency: null,
      compensation_min: null,
      compensation_max: null,
      field: 'biology',
    });

    const undisclosed = extractJobStructuredMetadata({
      job_title: 'Contract Backend Developer',
      job_description: 'Six-month engagement.',
      job_employment_types: ['CONTRACTOR'],
      job_is_remote: true,
      job_country: 'US',
      job_min_salary: 50000,
      job_offer_expiration_datetime_utc: 'not-a-date',
    });
    expect(undisclosed).toMatchObject({
      employment_type: 'contract',
      compensation_type: 'undisclosed',
      compensation_currency: null,
      compensation_min: null,
      compensation_max: null,
      application_deadline: null,
      work_mode: 'remote',
      remote_eligibility: 'US',
    });

    const usOnlyRemote = extractJobStructuredMetadata({
      job_title: 'Technical Writer',
      job_description: 'Remote role — candidates must reside in the US only.',
      job_is_remote: true,
      job_country: 'US',
      job_offer_expiration_datetime_utc: '2025-01-01T00:00:00.000Z',
    });
    expect(usOnlyRemote).toMatchObject({
      field: 'documentation',
      work_mode: 'remote',
      remote_eligibility: 'US-only',
      application_deadline: '2025-01-01T00:00:00.000Z',
    });

    const hybrid = extractJobStructuredMetadata({
      job_title: 'Data Analyst',
      location: 'Hybrid - Mumbai, India',
      job_is_remote: false,
      job_country: 'IN',
    });
    expect(hybrid.work_mode).toBe('hybrid');
    expect(hybrid.field).toBe('data');

    const normalized = normalizeDiscoveredJob({
      ...validJob,
      ...stipend,
    });
    expect(normalized).toMatchObject({
      employment_type: 'internship',
      compensation_type: 'monthly_stipend',
      compensation_currency: 'INR',
      compensation_min: 12000,
      compensation_max: 15000,
      application_deadline: '2026-11-30T23:59:59.000Z',
      experience_level: 'internship',
      field: 'engineering',
      work_mode: 'remote',
      remote_eligibility: 'India',
    });

    const [adapted] = normalizeJobPostings([{
      ...validJob,
      employment_type: 'contractor',
      compensation_type: 'annual_salary',
      compensation_currency: 'INR',
      compensation_min: 360000,
      compensation_max: 450000,
      application_deadline: '2026-11-30T23:59:59.000Z',
      experience_level: 'entry_level',
      field: 'engineering',
      work_mode: 'onsite',
      remote_eligibility: null,
    }]);
    expect(adapted).toMatchObject({
      employmentType: 'contract',
      compensationType: 'annual_salary',
      compensationCurrency: 'INR',
      compensationMin: 360000,
      compensationMax: 450000,
      applicationDeadline: '2026-11-30T23:59:59.000Z',
      experienceLevel: 'entry_level',
      field: 'engineering',
      workMode: 'onsite',
      remoteEligibility: null,
    });
  });
});
