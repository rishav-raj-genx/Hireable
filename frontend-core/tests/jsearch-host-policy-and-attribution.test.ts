import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { isForbiddenJobHost, normalizeJSearchJobs } from '@/lib/jsearch-service';
import type { DiscoveredJob } from '@/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => '/dashboard/jobs',
  useSearchParams: () => new URLSearchParams(),
}));

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';

describe('Issue #17: JSearch host policy and source attribution', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('rejects LinkedIn hosts, subdomains, invalid URLs, and non-http schemes', () => {
    expect(isForbiddenJobHost('https://linkedin.com/jobs/view/1')).toBe(true);
    expect(isForbiddenJobHost('https://www.linkedin.com/jobs/view/1')).toBe(true);
    expect(isForbiddenJobHost('https://in.linkedin.com/jobs/view/1')).toBe(true);
    expect(isForbiddenJobHost('javascript:alert(1)')).toBe(true);
    expect(isForbiddenJobHost('')).toBe(true);
    expect(isForbiddenJobHost('not-a-url')).toBe(true);

    expect(isForbiddenJobHost('https://boards.greenhouse.io/acme/jobs/1')).toBe(false);
    expect(isForbiddenJobHost('https://jobs.lever.co/acme/1')).toBe(false);
    expect(isForbiddenJobHost('https://weworkremotely.com/remote-jobs/acme')).toBe(false);
    expect(isForbiddenJobHost('https://jobicy.com/jobs/1')).toBe(false);
  });

  it('filters LinkedIn listings, skips rows without valid apply/google links, and preserves publisher attribution', () => {
    const jobs = normalizeJSearchJobs(
      [
        {
          job_id: 'li-1',
          job_title: 'Frontend Engineer',
          employer_name: 'LinkedIn Co',
          job_apply_link: 'https://www.linkedin.com/jobs/view/12345',
          job_google_link: 'https://www.google.com/search?q=fe',
          job_publisher: 'LinkedIn',
        },
        {
          job_id: 'li-sub',
          job_title: 'Backend Engineer',
          employer_name: 'Subdomain Co',
          job_apply_link: 'https://in.linkedin.com/jobs/view/999',
          job_publisher: 'LinkedIn',
        },
        {
          job_id: 'li-google-only',
          job_title: 'Data Analyst',
          employer_name: 'Redirect Co',
          job_google_link: 'https://linkedin.com/jobs/view/555',
        },
        {
          job_id: 'missing-links',
          job_title: 'No Link Role',
          employer_name: 'Ghost Corp',
        },
        {
          job_id: 'valid-1',
          job_title: 'Frontend Engineer',
          employer_name: 'Acme Labs',
          job_apply_link: 'https://boards.greenhouse.io/acme/jobs/42',
          job_google_link: 'https://www.google.com/search?ibp=htl;jobs#fpstate=tldetail',
          job_publisher: 'Greenhouse',
          job_description: 'React and TypeScript.',
        },
        {
          job_id: 'valid-li-attr',
          job_title: 'Backend Engineer',
          employer_name: 'Beta Corp',
          job_apply_link: 'https://jobs.lever.co/beta/99',
          job_google_link: 'https://www.linkedin.com/jobs/view/99',
          job_publisher: 'Lever',
        },
      ],
      'Software Engineer',
      ['React'],
    );

    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      company: 'Acme Labs',
      url: 'https://boards.greenhouse.io/acme/jobs/42',
      source: 'jsearch_api',
      source_publisher: 'Greenhouse',
      source_attribution_url: 'https://www.google.com/search?ibp=htl;jobs#fpstate=tldetail',
    });
    expect(jobs[1]).toMatchObject({
      company: 'Beta Corp',
      url: 'https://jobs.lever.co/beta/99',
      source_publisher: 'Lever',
      source_attribution_url: null,
    });
  });

  it('renders clickable safe attribution links for JSearch, WeWorkRemotely, and Jobicy in JobsFeedClient', () => {
    const sampleJobs: DiscoveredJob[] = [
      {
        id: 'jsearch-1',
        title: 'Frontend Engineer',
        company: 'Acme Labs',
        location: 'Remote',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        source: 'jsearch_api',
        source_publisher: 'Indeed',
        source_attribution_url: 'https://www.google.com/search?q=acme',
        description: 'Build UIs.',
        required_skills: ['React'],
        matched_skills: ['React'],
        relevance_score: 90,
        match_reason: 'Matches React',
        is_remote: true,
        job_type: 'full_time',
        employment_type: 'full_time',
        publication_status: 'published',
        is_msot_post: false,
        posted_at: '2026-10-20T00:00:00.000Z',
      },
      {
        id: 'wwr-1',
        title: 'Platform Engineer',
        company: 'WWR Corp',
        location: 'Remote',
        url: 'https://weworkremotely.com/remote-jobs/platform',
        source: 'weworkremotely_rss',
        description: 'Cloud systems.',
        required_skills: ['Go'],
        matched_skills: [],
        relevance_score: 80,
        match_reason: '',
        is_remote: true,
        job_type: 'full_time',
        employment_type: 'full_time',
        publication_status: 'published',
        is_msot_post: false,
        posted_at: '2026-10-20T00:00:00.000Z',
      },
      {
        id: 'jobicy-1',
        title: 'API Engineer',
        company: 'Jobicy Inc',
        location: 'Remote',
        url: 'https://jobicy.com/jobs/api',
        source: 'jobicy_rss',
        source_attribution_url: 'https://www.linkedin.com/jobs/view/bad',
        description: 'Node APIs.',
        required_skills: ['Node.js'],
        matched_skills: [],
        relevance_score: 75,
        match_reason: '',
        is_remote: true,
        job_type: 'full_time',
        employment_type: 'full_time',
        publication_status: 'published',
        is_msot_post: false,
        posted_at: '2026-10-20T00:00:00.000Z',
      },
    ];

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Software Engineer', skills: ['React'] },
        initialJobs: sampleJobs,
        initialError: null,
      }),
    );

    const jsearchLink = screen.getByRole('link', { name: 'JSearch · Indeed' });
    expect(jsearchLink).toHaveAttribute('href', 'https://www.google.com/search?q=acme');
    expect(jsearchLink).toHaveAttribute('rel', 'noopener noreferrer');

    const wwrLink = screen.getByRole('link', { name: 'We Work Remotely' });
    expect(wwrLink).toHaveAttribute('href', 'https://weworkremotely.com');

    const jobicyLink = screen.getByRole('link', { name: 'Jobicy' });
    expect(jobicyLink).toHaveAttribute('href', 'https://jobicy.com');
  });
});
