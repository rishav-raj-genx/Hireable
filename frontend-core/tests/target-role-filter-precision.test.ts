import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { filterDiscoveredJobsForTargetRole } from '@/lib/discovered-jobs';
import { matchesJobProfile } from '@/lib/job-matching';
import { discoverAndCacheJobs } from '@/lib/jsearch-service';
import type { DiscoveredJob, JobPosting } from '@/types';

const nav = vi.hoisted(() => ({
  pathname: '/dashboard/jobs',
  search: '',
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, refresh: nav.refresh, push: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';

const FIXED_NOW = new Date('2026-10-25T12:00:00.000Z');

function makeJob(overrides: Partial<DiscoveredJob> & { id: string; title: string }): DiscoveredJob {
  return {
    company: 'Test Corp',
    location: 'India',
    url: `https://example.com/jobs/${overrides.id}`,
    source: 'greenhouse_ats',
    description: '',
    required_skills: [],
    matched_skills: [],
    relevance_score: 70,
    match_reason: '',
    is_remote: false,
    job_type: 'full_time',
    employment_type: 'full_time',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-20T00:00:00.000Z',
    application_deadline: null,
    experience_level: null,
    field: null,
    ...overrides,
  };
}

const CATALOG: DiscoveredJob[] = [
  makeJob({ id: 'J01', title: 'Accounts Intern', employment_type: 'internship', experience_level: 'internship', field: 'finance' }),
  makeJob({ id: 'J02', title: 'Accounting Trainee', employment_type: 'internship', experience_level: 'entry_level', field: 'finance' }),
  makeJob({ id: 'J04', title: 'Accounts Payable Intern', employment_type: 'internship', experience_level: 'internship', field: 'finance' }),
  makeJob({ id: 'J05', title: 'HR Trainee', employment_type: 'internship', is_msot_post: true, field: 'hr', required_skills: ['Communication'] }),
  makeJob({ id: 'J08', title: 'Technical Documentation Specialist', field: 'documentation', description: 'API guides for cloud developers.' }),
  makeJob({ id: 'J08-bio', title: 'Biology Lab Documentation Assistant', field: 'biology', description: 'Maintain wet lab SOP documentation.' }),
  makeJob({ id: 'J11', title: 'Accounts Assistant', application_deadline: '2026-10-01T00:00:00.000Z', field: 'finance' }),
  makeJob({ id: 'J12', title: 'Junior Software Developer', experience_level: 'entry_level', field: 'engineering' }),
  makeJob({ id: 'J13', title: 'Senior Software Developer', experience_level: 'senior', field: 'engineering' }),
  makeJob({ id: 'J13-acct', title: 'Senior Accountant', experience_level: 'senior', field: 'finance' }),
  makeJob({ id: 'J14', title: 'Frontend Engineer', is_msot_post: true, field: 'engineering', required_skills: ['React'] }),
  makeJob({ id: 'J15-sales', title: 'Account Executive', field: 'sales' }),
  makeJob({ id: 'msot-open', title: 'MSOT Graduate Hiring', is_msot_post: true, description: 'Open campus opportunity.', required_skills: [] }),
];

describe('Issue #38: target-role filter precision, expiry/seniority guards, and zero-results honesty', () => {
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

  it('Q01: Accounts Intern matches accounting synonyms, excludes HR/Frontend MSOT bypass, expired J11, senior, and sales Account Executive', () => {
    const matched = filterDiscoveredJobsForTargetRole(CATALOG, 'Accounts Intern', FIXED_NOW);
    const ids = matched.map((j) => j.id);
    expect(ids).toContain('J01');
    expect(ids).toContain('J02');
    expect(ids).toContain('J04');
    expect(ids).toContain('msot-open');
    expect(ids).not.toContain('J05');
    expect(ids).not.toContain('J11');
    expect(ids).not.toContain('J12');
    expect(ids).not.toContain('J14');
    expect(ids).not.toContain('J13-acct');
    expect(ids).not.toContain('J15-sales');
  });

  it('Q02: HR Trainee matches HR roles and excludes Accounting Trainee (J02)', () => {
    const matched = filterDiscoveredJobsForTargetRole(CATALOG, 'HR Trainee', FIXED_NOW);
    const ids = matched.map((j) => j.id);
    expect(ids).toContain('J05');
    expect(ids).not.toContain('J02');
    expect(ids).not.toContain('J01');
    expect(ids).not.toContain('J14');
  });

  it('Q03: Junior Software Developer matches junior/unspecified software roles and excludes Senior Software Developer (J13)', () => {
    const catalogWithSde = [
      ...CATALOG,
      makeJob({ id: 'sde-1', title: 'SDE I', field: 'engineering' }),
      makeJob({ id: 'staff-eng', title: 'Staff Software Engineer', field: 'engineering' }),
    ];
    const matched = filterDiscoveredJobsForTargetRole(catalogWithSde, 'Junior Software Developer', FIXED_NOW);
    const ids = matched.map((j) => j.id);
    expect(ids).toContain('J12');
    expect(ids).toContain('sde-1');
    expect(ids).not.toContain('J13');
    expect(ids).not.toContain('staff-eng');
    expect(ids).not.toContain('J08');
  });

  it('Q07: Biology Documentation Assistant excludes software Technical Documentation Specialist (J08)', () => {
    const matched = filterDiscoveredJobsForTargetRole(CATALOG, 'Biology Documentation Assistant', FIXED_NOW);
    const ids = matched.map((j) => j.id);
    expect(ids).toContain('J08-bio');
    expect(ids).not.toContain('J08');
  });

  it('Q22b: Aerospace Engineer excludes domain-specific HR (J05) and Frontend (J14) MSOT posts', () => {
    const withoutOpen = CATALOG.filter((j) => j.id !== 'msot-open');
    const matched = filterDiscoveredJobsForTargetRole(withoutOpen, 'Aerospace Engineer', FIXED_NOW);
    expect(matched).toEqual([]);
  });

  it('matchesJobProfile rejects senior roles for entry-level target roles and preserves compound domain checks', () => {
    const seniorDev: JobPosting = {
      id: 'J13',
      title: 'Senior Software Developer',
      company: 'Acme',
      location: 'Remote',
      employmentType: 'full_time',
      experienceLevel: 'senior',
      description: 'Lead architecture.',
      requiredSkills: ['TypeScript'],
      status: 'published',
      createdAt: '2026-10-20T00:00:00.000Z',
      updatedAt: '2026-10-20T00:00:00.000Z',
    };
    expect(matchesJobProfile(seniorDev, { targetRole: 'Junior Software Developer', skills: ['TypeScript'] })).toBe(false);
  });

  it('does not mask zero results in discoverAndCacheJobs when no roles match the requested targetRole', async () => {
    const originalKey = process.env.RAPIDAPI_KEY;
    process.env.RAPIDAPI_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({
        data: [
          {
            job_id: 'fe-1',
            job_title: 'Frontend Engineer',
            employer_name: 'Acme',
            job_apply_link: 'https://boards.greenhouse.io/acme/1',
            job_description: 'React apps.',
            job_employment_types: ['FULLTIME'],
          },
        ],
      }), { status: 200 })),
    );

    const mockSupabase = {
      from: () => ({
        select: () => ({ in: async () => ({ data: [], error: null }) }),
        upsert: async () => ({ error: null }),
      }),
    };

    try {
      const results = await discoverAndCacheJobs({
        supabase: mockSupabase as unknown as Parameters<typeof discoverAndCacheJobs>[0]['supabase'],
        targetRole: 'Aerospace Engineer',
        skills: ['Propulsion'],
        locations: ['Jaipur'],
      });
      expect(results).toEqual([]);
    } finally {
      if (originalKey === undefined) {
        delete process.env.RAPIDAPI_KEY;
      } else {
        process.env.RAPIDAPI_KEY = originalKey;
      }
    }
  });

  it('JobsFeedClient shows honest target-role empty state instead of dumping catalogJobs when 0 roles match', () => {
    const unrelatedCatalog = [CATALOG[3], CATALOG[10]]; // HR Trainee, Frontend Engineer
    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Aerospace Engineer', skills: ['Propulsion'] },
        initialJobs: [],
        allJobs: unrelatedCatalog,
        initialError: null,
      }),
    );

    expect(screen.getByText('No jobs match your target role')).toBeInTheDocument();
    expect(screen.queryByText('Frontend Engineer')).not.toBeInTheDocument();
    expect(screen.queryByText('HR Trainee')).not.toBeInTheDocument();

    // Free search still reaches non-target-role jobs without editing profile
    fireEvent.change(screen.getByLabelText('Search jobs by title, skill, or synonym'), {
      target: { value: 'Frontend' },
    });
    expect(screen.getByText('Frontend Engineer')).toBeInTheDocument();

    // Clearing returns to honest target-role zero-results state
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('No jobs match your target role')).toBeInTheDocument();

    // Explicit opt-in reveals the full published catalog
    fireEvent.click(screen.getByRole('button', { name: 'Browse all 2 published roles' }));
    expect(screen.getByText('Frontend Engineer')).toBeInTheDocument();
    expect(screen.getByText('HR Trainee')).toBeInTheDocument();
  });
});
