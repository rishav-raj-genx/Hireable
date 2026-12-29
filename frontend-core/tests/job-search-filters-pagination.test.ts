import React from 'react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DiscoveredJob, JobPosting } from '@/types';
import {
  applyJobFiltersAndSort,
  DEFAULT_JOB_FILTER_STATE,
  discoveredJobToFilterable,
  formatCompensationLabel,
  parseJobFilterState,
  writeJobFilterStateToParams,
} from '@/lib/job-filters';

const nav = vi.hoisted(() => ({
  pathname: '/dashboard/jobs',
  search: '',
  replace: vi.fn(),
  refresh: vi.fn(),
}));

const discoverMocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceClient: { __role: 'service_role', from: vi.fn() },
  discoverAndCacheJobs: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, refresh: nav.refresh, push: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: discoverMocks.getUser },
    from: discoverMocks.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => discoverMocks.serviceClient,
}));

vi.mock('@/lib/backend-services', () => ({
  getOptionalAutomationBaseUrl: () => null,
  serviceRequest: vi.fn(),
}));

vi.mock('@/lib/jsearch-service', () => ({
  discoverAndCacheJobs: discoverMocks.discoverAndCacheJobs,
}));

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';
import { JobBoard } from '@/components/jobs/job-board';
import { POST as discoverPost } from '@/app/api/jobs/discover/route';

const FIXED_NOW = new Date('2026-10-25T12:00:00.000Z');

const FIXTURE_JOBS: DiscoveredJob[] = [
  {
    id: 'job-fe-india',
    title: 'Front-End Intern',
    company: 'Alpha Corp',
    location: 'Bengaluru, India',
    url: 'https://boards.greenhouse.io/alpha/1',
    source: 'greenhouse_ats',
    source_publisher: 'Greenhouse',
    description: 'Build React UI components.',
    required_skills: ['React', 'TypeScript'],
    matched_skills: ['React'],
    relevance_score: 92,
    match_reason: 'Matches React',
    is_remote: true,
    job_type: 'internship',
    employment_type: 'internship',
    compensation_type: 'monthly_stipend',
    compensation_currency: 'INR',
    compensation_min: 12000,
    compensation_max: 15000,
    application_deadline: '2026-10-30T00:00:00.000Z',
    experience_level: 'internship',
    field: 'engineering',
    work_mode: 'remote',
    remote_eligibility: 'India-only',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-24T00:00:00.000Z',
  },
  {
    id: 'job-us-remote',
    title: 'Technical Writer',
    company: 'Beta Docs',
    location: 'Remote - US',
    url: 'https://jobs.lever.co/beta/2',
    source: 'lever_ats',
    source_publisher: 'Lever',
    description: 'Write developer documentation and guides.',
    required_skills: ['Markdown', 'API Docs'],
    matched_skills: [],
    relevance_score: 55,
    match_reason: '',
    is_remote: true,
    job_type: 'contract',
    employment_type: 'contract',
    compensation_type: 'annual_salary',
    compensation_currency: 'USD',
    compensation_min: 80000,
    compensation_max: 95000,
    application_deadline: '2026-11-15T00:00:00.000Z',
    experience_level: 'mid_level',
    field: 'documentation',
    work_mode: 'remote',
    remote_eligibility: 'US-only',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-10T00:00:00.000Z',
  },
  {
    id: 'job-bio-unpaid',
    title: 'Biology Laboratory Associate',
    company: 'BioLab India',
    location: 'Hyderabad, India',
    url: 'https://example.com/biolab/3',
    source: 'jsearch_api',
    source_publisher: 'Indeed',
    description: 'Assist with wet lab assays and molecular biology research.',
    required_skills: ['PCR', 'Lab Safety'],
    matched_skills: [],
    relevance_score: 40,
    match_reason: '',
    is_remote: false,
    job_type: 'internship',
    employment_type: 'internship',
    compensation_type: 'unpaid',
    compensation_currency: null,
    compensation_min: null,
    compensation_max: null,
    application_deadline: '2026-10-01T00:00:00.000Z',
    experience_level: 'entry_level',
    field: 'biology',
    work_mode: 'onsite',
    remote_eligibility: null,
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-09-20T00:00:00.000Z',
  },
  {
    id: 'job-sde-annual',
    title: 'Software Engineer',
    company: 'Gamma Systems',
    location: 'Mumbai, India',
    url: 'https://example.com/gamma/4',
    source: 'msot',
    description: 'Full stack product engineering in hybrid setup.',
    required_skills: ['TypeScript', 'Node.js'],
    matched_skills: ['TypeScript'],
    relevance_score: 88,
    match_reason: 'Official MSOT role',
    is_remote: false,
    job_type: 'full_time',
    employment_type: 'full_time',
    compensation_type: 'annual_salary',
    compensation_currency: 'INR',
    compensation_min: 360000,
    compensation_max: 480000,
    application_deadline: null,
    experience_level: 'entry_level',
    field: 'engineering',
    work_mode: 'hybrid',
    remote_eligibility: 'Global',
    publication_status: 'published',
    is_msot_post: true,
    posted_at: '2026-10-22T00:00:00.000Z',
  },
  {
    id: 'job-undisclosed',
    title: 'Product Designer',
    company: 'Delta Studio',
    location: 'Pune, India',
    url: 'https://example.com/delta/5',
    source: 'jobicy_rss',
    description: 'UX research and Figma systems.',
    required_skills: ['Figma', 'UX'],
    matched_skills: [],
    relevance_score: 50,
    match_reason: '',
    is_remote: false,
    job_type: 'part_time',
    employment_type: 'part_time',
    compensation_type: 'undisclosed',
    compensation_currency: null,
    compensation_min: null,
    compensation_max: null,
    application_deadline: null,
    experience_level: 'senior',
    field: 'design',
    work_mode: null,
    remote_eligibility: null,
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-25T06:00:00.000Z',
  },
];

function makePosting(index: number): JobPosting {
  return {
    id: `post-${index}`,
    title: `Role ${String(index).padStart(2, '0')}`,
    company: `Company ${String(index).padStart(2, '0')}`,
    location: index % 2 === 0 ? 'Bengaluru' : 'Pune',
    employmentType: index % 3 === 0 ? 'contract' : 'full_time',
    description: `Job description ${index}`,
    requiredSkills: ['SQL'],
    applicationUrl: `https://example.com/jobs/${index}`,
    status: 'published',
    createdAt: '2026-10-20T00:00:00.000Z',
    updatedAt: '2026-10-20T00:00:00.000Z',
    source: 'greenhouse',
    field: index % 2 === 0 ? 'data' : 'operations',
    workMode: index % 2 === 0 ? 'remote' : 'onsite',
    remoteEligibility: index % 2 === 0 ? 'Global' : null,
    compensationType: index % 2 === 0 ? 'annual_salary' : 'undisclosed',
    compensationCurrency: index % 2 === 0 ? 'INR' : null,
    compensationMin: index % 2 === 0 ? 400000 + index * 10000 : null,
    compensationMax: index % 2 === 0 ? 500000 + index * 10000 : null,
  };
}

describe('Issue #37: job search, synonyms, faceted filters, sort, pagination, and discover cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = '/dashboard/jobs';
    nav.search = '';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('matches free-text searches with software and non-software synonyms', () => {
    const swe = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, q: 'SWE' },
      FIXED_NOW,
    );
    expect(swe.filteredItems.map((j) => j.id)).toEqual(['job-sde-annual']);

    const wetLab = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, q: 'wet lab' },
      FIXED_NOW,
    );
    expect(wetLab.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);

    const docs = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, q: 'documentation' },
      FIXED_NOW,
    );
    expect(docs.filteredItems.map((j) => j.id)).toEqual(['job-us-remote']);

    const none = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, q: 'nonexistentquantumrole' },
      FIXED_NOW,
    );
    expect(none.totalCount).toBe(0);
    expect(none.items).toEqual([]);
  });

  it('filters accurately by city, remote eligibility, work mode, field, experience, employment type, posted date, deadline, source, and pay', () => {
    const indiaEligible = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, remoteEligibility: 'india_eligible' },
      FIXED_NOW,
    );
    expect(indiaEligible.filteredItems.map((j) => j.id)).toEqual(['job-sde-annual', 'job-fe-india']);

    const usOnly = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, remoteEligibility: 'US-only' },
      FIXED_NOW,
    );
    expect(usOnly.filteredItems.map((j) => j.id)).toEqual(['job-us-remote']);

    const hybrid = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, workMode: 'hybrid' },
      FIXED_NOW,
    );
    expect(hybrid.filteredItems.map((j) => j.id)).toEqual(['job-sde-annual']);

    const onsiteStrict = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, workMode: 'onsite' },
      FIXED_NOW,
    );
    // Does not fabricate onsite for job-undisclosed whose work_mode is null
    expect(onsiteStrict.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);

    const biology = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, field: 'biology' },
      FIXED_NOW,
    );
    expect(biology.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);

    const contract = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, employmentType: 'contract' },
      FIXED_NOW,
    );
    expect(contract.filteredItems.map((j) => j.id)).toEqual(['job-us-remote']);

    const senior = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, experience: 'senior' },
      FIXED_NOW,
    );
    expect(senior.filteredItems.map((j) => j.id)).toEqual(['job-undisclosed']);

    const last7Days = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, postedWithin: '7' },
      FIXED_NOW,
    );
    expect(last7Days.filteredItems.map((j) => j.id)).toEqual(['job-sde-annual', 'job-fe-india', 'job-undisclosed']);

    const openDeadlines = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, deadline: 'open' },
      FIXED_NOW,
    );
    expect(openDeadlines.filteredItems.map((j) => j.id)).not.toContain('job-bio-unpaid');

    const closingSoon = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, deadline: 'closing_soon' },
      FIXED_NOW,
    );
    expect(closingSoon.filteredItems.map((j) => j.id)).toEqual(['job-fe-india']);

    const expired = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, deadline: 'expired' },
      FIXED_NOW,
    );
    expect(expired.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);

    const stipendRange = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      {
        ...DEFAULT_JOB_FILTER_STATE,
        compensationType: 'monthly_stipend',
        payCurrency: 'INR',
        payMin: '10000',
        payMax: '13000',
      },
      FIXED_NOW,
    );
    expect(stipendRange.filteredItems.map((j) => j.id)).toEqual(['job-fe-india']);

    const annualOnly = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      {
        ...DEFAULT_JOB_FILTER_STATE,
        compensationType: 'annual_salary',
        payCurrency: 'INR',
        payMin: '300000',
      },
      FIXED_NOW,
    );
    expect(annualOnly.filteredItems.map((j) => j.id)).toEqual(['job-sde-annual']);

    const unpaid = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, compensationType: 'unpaid' },
      FIXED_NOW,
    );
    expect(unpaid.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);

    const sourcePublisher = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, source: 'indeed' },
      FIXED_NOW,
    );
    expect(sourcePublisher.filteredItems.map((j) => j.id)).toEqual(['job-bio-unpaid']);
  });

  it('rejects invalid pay ranges honestly instead of silently swapping or returning bogus matches', () => {
    const inverted = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, payMin: '500000', payMax: '100000' },
      FIXED_NOW,
    );
    expect(inverted.validationError).toBe('Minimum pay cannot exceed maximum pay.');
    expect(inverted.totalCount).toBe(0);

    const negative = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, payMin: '-5' },
      FIXED_NOW,
    );
    expect(negative.validationError).toContain('valid non-negative numbers');
    expect(negative.totalCount).toBe(0);
  });

  it('sorts deterministically, separates annual salary vs monthly stipend, and formats pay labels cleanly', () => {
    const newest = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, sort: 'newest' },
      FIXED_NOW,
    );
    expect(newest.filteredItems[0].id).toBe('job-undisclosed');

    const deadlineSoon = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, sort: 'deadline_soon' },
      FIXED_NOW,
    );
    expect(deadlineSoon.filteredItems[0].id).toBe('job-fe-india');
    expect(deadlineSoon.filteredItems[1].id).toBe('job-us-remote');

    const payHigh = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, sort: 'pay_high' },
      FIXED_NOW,
    );
    expect(payHigh.filteredItems.slice(0, 3).map((j) => j.id)).toEqual([
      'job-sde-annual',
      'job-us-remote',
      'job-fe-india',
    ]);

    const companyAz = applyJobFiltersAndSort(
      FIXTURE_JOBS,
      discoveredJobToFilterable,
      { ...DEFAULT_JOB_FILTER_STATE, sort: 'company_az' },
      FIXED_NOW,
    );
    expect(companyAz.filteredItems.map((j) => j.company)).toEqual([
      'Alpha Corp',
      'Beta Docs',
      'BioLab India',
      'Delta Studio',
      'Gamma Systems',
    ]);

    expect(formatCompensationLabel(discoveredJobToFilterable(FIXTURE_JOBS[0]))).toBe('INR 12,000–15,000/mo stipend');
    expect(formatCompensationLabel(discoveredJobToFilterable(FIXTURE_JOBS[3]))).toBe('INR 3,60,000–4,80,000/yr');
    expect(formatCompensationLabel(discoveredJobToFilterable(FIXTURE_JOBS[2]))).toBe('Unpaid');
    expect(formatCompensationLabel(discoveredJobToFilterable(FIXTURE_JOBS[4]))).toBe('Pay undisclosed');
  });

  it('round-trips URL filter params and clamps out-of-range page numbers safely', () => {
    const initial = parseJobFilterState(
      new URLSearchParams('q=wet+lab&field=biology&workMode=onsite&sort=newest&page=99&pageSize=24'),
    );
    expect(initial).toMatchObject({
      q: 'wet lab',
      field: 'biology',
      workMode: 'onsite',
      sort: 'newest',
      page: 99,
      pageSize: 24,
    });

    const params = writeJobFilterStateToParams(new URLSearchParams('tab=official'), {
      ...DEFAULT_JOB_FILTER_STATE,
      field: 'data',
      sort: 'company_az',
      page: 2,
    });
    expect(params.toString()).toBe('tab=official&field=data&sort=company_az&page=2');

    const postings = Array.from({ length: 15 }, (_, idx) => makePosting(idx + 1));
    const clamped = applyJobFiltersAndSort(
      postings,
      (j) => ({
        id: j.id,
        title: j.title,
        company: j.company,
        location: j.location,
        description: j.description,
        source: j.source ?? '',
        sourcePublisher: null,
        requiredSkills: j.requiredSkills,
        isRemote: j.workMode === 'remote',
        isMsotPost: false,
        employmentType: j.employmentType,
        compensationType: j.compensationType ?? 'undisclosed',
        compensationCurrency: j.compensationCurrency ?? null,
        compensationMin: j.compensationMin ?? null,
        compensationMax: j.compensationMax ?? null,
        applicationDeadline: null,
        experienceLevel: null,
        field: j.field ?? null,
        workMode: j.workMode ?? null,
        remoteEligibility: j.remoteEligibility ?? null,
        postedAt: j.createdAt,
        matchScore: null,
      }),
      { ...DEFAULT_JOB_FILTER_STATE, page: 99, pageSize: 12 },
      FIXED_NOW,
    );
    expect(clamped.page).toBe(2);
    expect(clamped.totalPages).toBe(2);
    expect(clamped.items).toHaveLength(3);
  });

  it('renders search, facets, pagination, invalid-range alert, and clear-all in JobBoard and JobsFeedClient', () => {
    const postings = Array.from({ length: 15 }, (_, idx) => makePosting(idx + 1));
    render(
      React.createElement(JobBoard, {
        jobs: postings,
        onApply: async () => {},
        emptyMessage: 'No jobs.',
      }),
    );

    expect(screen.getByText('Showing 1–12 of 15')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Showing 13–15 of 15')).toBeInTheDocument();

    // Filter to zero results and clear back to page 1
    fireEvent.change(screen.getByLabelText('Search jobs by title, skill, or synonym'), {
      target: { value: 'doesnotexistxyz' },
    });
    expect(screen.getByText('No jobs match the current filters')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    expect(screen.getByText('Showing 1–12 of 15')).toBeInTheDocument();

    // Invalid pay range shows honest validation message
    fireEvent.change(screen.getByLabelText('Minimum pay'), { target: { value: '900000' } });
    fireEvent.change(screen.getByLabelText('Maximum pay'), { target: { value: '100000' } });
    expect(screen.getByText('Invalid filter criteria')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Minimum pay cannot exceed maximum pay.');

    cleanup();

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Frontend Engineer', skills: ['React'] },
        initialJobs: FIXTURE_JOBS,
        initialError: 'Upstream ATS temporarily unavailable',
      }),
    );

    // Honest error banner surfaced instead of silently masked
    expect(screen.getByRole('alert')).toHaveTextContent('Upstream ATS temporarily unavailable');
    expect(screen.getByText('INR 12,000–15,000/mo stipend')).toBeInTheDocument();
    expect(screen.getByText('INR 3,60,000–4,80,000/yr')).toBeInTheDocument();
    expect(screen.getByText('Biology Laboratory Associate').closest('article')).toHaveTextContent('Unpaid');

    fireEvent.change(screen.getByLabelText('Filter jobs by field'), { target: { value: 'biology' } });
    expect(screen.getByText('Biology Laboratory Associate')).toBeInTheDocument();
    expect(screen.queryByText('Front-End Intern')).not.toBeInTheDocument();
  });

  it('removes the hard cap of 20 in POST /api/jobs/discover and allows query override without altering profile', async () => {
    const limitSpy = vi.fn().mockResolvedValue({
      data: Array.from({ length: 30 }, (_, idx) => ({ id: `db-${idx}`, title: `Role ${idx}` })),
      error: null,
    });
    discoverMocks.getUser.mockResolvedValue({ data: { user: { id: 'student-1' } } });
    discoverMocks.sessionFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { target_role: 'Frontend Engineer', target_locations: ['Bengaluru'], skills: ['React'] },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: vi.fn().mockReturnThis(),
          or: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: limitSpy,
        }),
      };
    });
    discoverMocks.discoverAndCacheJobs.mockResolvedValueOnce([]);

    const res = await discoverPost(
      new NextRequest('http://localhost:3000/api/jobs/discover', {
        method: 'POST',
        body: JSON.stringify({ query: 'Biology Lab Associate', locations: ['Hyderabad'] }),
      }),
    );

    expect(res.status).toBe(200);
    expect(discoverMocks.discoverAndCacheJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        targetRole: 'Biology Lab Associate',
        locations: ['Hyderabad'],
      }),
    );
    expect(limitSpy).toHaveBeenCalledWith(100);
    const body = (await res.json()) as { count: number; total_available: number; max_results: number };
    expect(body.count).toBe(30);
    expect(body.total_available).toBe(30);
    expect(body.max_results).toBe(100);
  });
});
