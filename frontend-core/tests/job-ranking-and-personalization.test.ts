import React from 'react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { personalizeAndRankDiscoveredJobs } from '@/lib/discovered-jobs';
import { applyJobFiltersAndSort, DEFAULT_JOB_FILTER_STATE, discoveredJobToFilterable } from '@/lib/job-filters';
import { discoverAndCacheJobs } from '@/lib/jsearch-service';
import type { DiscoveredJob } from '@/types';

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

vi.mock('@/lib/jsearch-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/jsearch-service')>();
  return {
    ...actual,
    discoverAndCacheJobs: discoverMocks.discoverAndCacheJobs,
  };
});

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';
import { POST as discoverPost } from '@/app/api/jobs/discover/route';

const FIXED_NOW = new Date('2026-10-25T12:00:00.000Z');

function makeJob(overrides: Partial<DiscoveredJob> & { id: string; title: string }): DiscoveredJob {
  return {
    company: 'Test Corp',
    location: 'Bengaluru',
    url: `https://example.com/jobs/${overrides.id}`,
    source: 'greenhouse_ats',
    description: '',
    required_skills: [],
    matched_skills: [],
    relevance_score: 70,
    match_reason: 'Cached stale reason.',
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

describe('Issue #40: job ranking, MSOT pinning, stale non-MSOT scores, missing skills, blank profiles, and tie determinism', () => {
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

  it('ranks relevant active Commerce and Biology roles above lower-match/0%-match MSOT and expired posts', () => {
    const j01 = makeJob({
      id: 'J01',
      title: 'Accounts Intern',
      employment_type: 'internship',
      experience_level: 'internship',
      required_skills: ['Excel', 'Tally', 'GST'],
      relevance_score: 70,
      matched_skills: ['Excel'],
    });
    const j05 = makeJob({
      id: 'J05',
      title: 'HR Trainee',
      is_msot_post: true,
      required_skills: ['Communication', 'Excel', 'HRIS', 'Recruiting'],
      relevance_score: 0,
    });
    const j07 = makeJob({
      id: 'J07',
      title: 'Biology Lab Assistant',
      required_skills: ['PCR', 'Lab Safety'],
      relevance_score: 40,
      matched_skills: [],
    });
    const j14 = makeJob({
      id: 'J14',
      title: 'Frontend Engineer',
      is_msot_post: true,
      required_skills: ['React', 'TypeScript'],
      relevance_score: 0,
    });
    const expiredMsot = makeJob({
      id: 'J-expired',
      title: 'Accounts Trainee',
      is_msot_post: true,
      required_skills: ['Excel', 'Tally', 'GST'],
      application_deadline: '2026-10-01T00:00:00.000Z',
    });

    const commerceRanked = personalizeAndRankDiscoveredJobs(
      [j14, j05, expiredMsot, j07, j01],
      ['Excel', 'Tally'],
      { targetRole: 'Accounts Intern', now: FIXED_NOW },
    );
    expect(commerceRanked.map((j) => j.id)).toEqual(['J01', 'J05', 'J14', 'J07', 'J-expired']);
    expect(commerceRanked[0].relevance_score).toBe(67);
    expect(commerceRanked[0].matched_skills).toEqual(['Excel', 'Tally']);
    expect(commerceRanked[0].match_reason).toContain('Missing: GST');

    const biologyRanked = personalizeAndRankDiscoveredJobs(
      [j14, j05, j01, j07],
      ['PCR', 'Lab Safety'],
      { targetRole: 'Biology Lab Assistant', now: FIXED_NOW },
    );
    expect(biologyRanked[0].id).toBe('J07');
    expect(biologyRanked[0].relevance_score).toBe(100);
    expect(biologyRanked[0].match_reason).not.toContain('Missing:');

    const recomputedJ01 = biologyRanked.find((j) => j.id === 'J01');
    expect(recomputedJ01).toBeDefined();
    expect(recomputedJ01?.relevance_score).toBe(0);
    expect(recomputedJ01?.matched_skills).toEqual([]);
    expect(recomputedJ01?.match_reason).toBe('Matches 0 of 3 required skills. Missing: Excel, Tally, GST.');
  });

  it('prefers target-role match over MSOT tie-break when skill percentages are equal', () => {
    const j01 = makeJob({
      id: 'J01',
      title: 'Accounts Intern',
      required_skills: ['Excel', 'Tally', 'GST', 'Audit'],
      is_msot_post: false,
    });
    const j05 = makeJob({
      id: 'J05',
      title: 'HR Trainee',
      required_skills: ['Excel', 'Communication', 'HRIS', 'Recruiting'],
      is_msot_post: true,
    });

    const ranked = personalizeAndRankDiscoveredJobs(
      [j05, j01],
      ['Excel'],
      { targetRole: 'Accounts Intern', now: FIXED_NOW },
    );
    expect(ranked.map((j) => j.id)).toEqual(['J01', 'J05']);
    expect(ranked[0].relevance_score).toBe(25);
    expect(ranked[1].relevance_score).toBe(25);

    const filtered = applyJobFiltersAndSort(
      [j05, j01],
      discoveredJobToFilterable,
      DEFAULT_JOB_FILTER_STATE,
      FIXED_NOW,
      { targetRole: 'Accounts Intern' },
    );
    expect(filtered.filteredItems.map((j) => j.id)).toEqual(['J01', 'J05']);
  });

  it('breaks ties deterministically regardless of input array order', () => {
    const a = makeJob({
      id: 'job-a',
      title: 'Analyst',
      company: 'Alpha',
      posted_at: '2026-10-20T00:00:00.000Z',
      required_skills: ['SQL'],
    });
    const b = makeJob({
      id: 'job-b',
      title: 'Analyst',
      company: 'Beta',
      posted_at: '2026-10-20T00:00:00.000Z',
      required_skills: ['SQL'],
    });
    const c = makeJob({
      id: 'job-c',
      title: 'Analyst',
      company: 'Alpha',
      posted_at: '2026-10-20T00:00:00.000Z',
      required_skills: ['SQL'],
    });

    const expected = ['job-a', 'job-c', 'job-b'];
    const permutations = [
      [a, b, c],
      [c, b, a],
      [b, c, a],
      [b, a, c],
    ];
    for (const perm of permutations) {
      expect(
        personalizeAndRankDiscoveredJobs(perm, ['SQL'], { now: FIXED_NOW }).map((j) => j.id),
      ).toEqual(expected);

      const filterResult = applyJobFiltersAndSort(
        perm,
        discoveredJobToFilterable,
        DEFAULT_JOB_FILTER_STATE,
        FIXED_NOW,
      );
      expect(filterResult.filteredItems.map((j) => j.id)).toEqual(expected);
    }
  });

  it('keeps blank profiles generic across personalizeAndRankDiscoveredJobs, discoverAndCacheJobs, and POST /api/jobs/discover', async () => {
    const staleJob = makeJob({
      id: 'stale-1',
      title: 'Accounts Intern',
      required_skills: ['Excel', 'Tally'],
      matched_skills: ['Excel'],
      relevance_score: 70,
    });
    const noSkillsJob = makeJob({
      id: 'open-1',
      title: 'Campus Graduate Program',
      required_skills: [],
      matched_skills: ['TypeScript'],
      relevance_score: 85,
      is_msot_post: true,
    });

    const ranked = personalizeAndRankDiscoveredJobs([staleJob, noSkillsJob], [], {
      targetRole: '',
      now: FIXED_NOW,
    });
    expect(ranked.map((j) => j.id)).toEqual(['open-1', 'stale-1']);
    expect(ranked[0].relevance_score).toBe(0);
    expect(ranked[0].matched_skills).toEqual([]);
    expect(ranked[0].match_reason).toContain('No required skills listed');
    expect(ranked[1].relevance_score).toBe(0);
    expect(ranked[1].matched_skills).toEqual([]);
    expect(ranked[1].match_reason).toBe('Add profile skills to score match. Missing: Excel, Tally.');

    // Real discoverAndCacheJobs must not fabricate Full-Stack Software Engineer jobs for blank targetRole
    const actualJSearch = await vi.importActual<typeof import('@/lib/jsearch-service')>('@/lib/jsearch-service');
    const prevKey = process.env.JSEARCH_API_KEY;
    const prevRapid = process.env.RAPIDAPI_KEY;
    delete process.env.JSEARCH_API_KEY;
    delete process.env.RAPIDAPI_KEY;
    const mockSupabase = {
      from: () => ({
        select: () => ({ in: async () => ({ data: [], error: null }) }),
        upsert: async () => ({ error: null }),
      }),
    };
    try {
      const discovered = await actualJSearch.discoverAndCacheJobs({
        supabase: mockSupabase as unknown as Parameters<typeof discoverAndCacheJobs>[0]['supabase'],
        targetRole: '',
        skills: [],
        locations: ['India'],
      });
      expect(discovered).toEqual([]);
    } finally {
      if (prevKey !== undefined) process.env.JSEARCH_API_KEY = prevKey;
      if (prevRapid !== undefined) process.env.RAPIDAPI_KEY = prevRapid;
    }

    // POST /api/jobs/discover must pass '' rather than 'Full-Stack Software Engineer'
    discoverMocks.getUser.mockResolvedValue({ data: { user: { id: 'blank-user-1' } } });
    discoverMocks.sessionFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { target_role: null, target_locations: [], skills: [] },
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
          limit: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
      };
    });
    discoverMocks.discoverAndCacheJobs.mockResolvedValueOnce([]);

    const res = await discoverPost(
      new NextRequest('http://localhost:3000/api/jobs/discover', { method: 'POST' }),
    );
    expect(res.status).toBe(200);
    expect(discoverMocks.discoverAndCacheJobs).toHaveBeenCalledWith(
      expect.objectContaining({ targetRole: '' }),
    );
  });

  it('renders missing skills explicitly without line-clamp truncation in JobsFeedClient', () => {
    const [jobWithReason] = personalizeAndRankDiscoveredJobs(
      [
        makeJob({
          id: 'r-1',
          title: 'Accounts Intern',
          required_skills: ['Excel', 'Tally', 'GST'],
        }),
      ],
      ['Excel'],
      { targetRole: 'Accounts Intern', now: FIXED_NOW },
    );
    const jobWithoutReason = makeJob({
      id: 'r-2',
      title: 'Lab Associate',
      required_skills: ['PCR', 'Biosafety'],
      matched_skills: ['PCR'],
      relevance_score: 50,
      match_reason: '',
    });

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Accounts Intern', skills: ['Excel'] },
        initialJobs: [jobWithReason, jobWithoutReason],
        initialError: null,
      }),
    );

    const accountsReason = screen.getByText(jobWithReason.match_reason);
    expect(accountsReason).toHaveTextContent('Missing: Tally, GST.');
    expect(accountsReason.className).not.toContain('line-clamp-2');

    const labCard = screen.getByText('Lab Associate').closest('article');
    expect(labCard).toHaveTextContent('Missing: Biosafety');
  });
});
