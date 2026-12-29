import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';
import type { DiscoveredJob } from '@/types';

const nav = vi.hoisted(() => ({
  pathname: '/dashboard/jobs',
  search: '',
  replace: vi.fn(),
  refresh: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, refresh: nav.refresh, push: vi.fn() }),
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createMiddlewareSessionClient: () => ({
    auth: {
      getUser: nav.getUser,
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  }),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: { user: null }) => unknown) => selector({ user: null }),
}));

vi.mock('@/stores/job-store', () => ({
  useJobStore: () => ({
    jobs: [],
    matchedJobs: [],
    isHydrated: true,
    hydrate: vi.fn(async () => {}),
  }),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: () => ({
    applications: [],
    isHydrated: true,
    error: null,
    hydrate: vi.fn(async () => {}),
    addApplication: vi.fn(async () => {}),
    moveApplication: vi.fn(async () => {}),
  }),
}));

import { middleware } from '@/middleware';
import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';
import StudentJobsPage from '@/app/(student)/jobs/page';

const sampleJobs: DiscoveredJob[] = [
  {
    id: 'job-fe',
    title: 'Frontend Engineer',
    company: 'Alpha Corp',
    location: 'Bengaluru',
    url: 'https://example.com/jobs/fe',
    source: 'greenhouse',
    description: 'Build React UIs.',
    required_skills: ['React', 'TypeScript'],
    matched_skills: ['React'],
    relevance_score: 90,
    match_reason: 'Matches React',
    is_remote: false,
    job_type: 'full_time',
    employment_type: 'full_time',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-20T00:00:00.000Z',
  },
  {
    id: 'job-be',
    title: 'Backend Engineer',
    company: 'Beta Labs',
    location: 'Pune',
    url: 'https://example.com/jobs/be',
    source: 'lever',
    description: 'Build Go services.',
    required_skills: ['Go', 'Postgres'],
    matched_skills: [],
    relevance_score: 65,
    match_reason: '',
    is_remote: true,
    job_type: 'full_time',
    employment_type: 'full_time',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-10-19T00:00:00.000Z',
  },
];

describe('Issue #41: job route redirects, deep-link filters, and tab URL sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = '/dashboard/jobs';
    nav.search = '';
    nav.getUser.mockResolvedValue({ data: { user: null } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('redirects guests from /dashboard/job-matches to /dashboard/jobs preserving query parameters', async () => {
    const req = new NextRequest('http://localhost:3000/dashboard/job-matches?role=Backend&city=Pune');
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost:3000/dashboard/jobs?role=Backend&city=Pune');

    const nestedReq = new NextRequest('http://localhost:3000/dashboard/job-matches/saved?source=lever');
    const nestedRes = await middleware(nestedReq);
    expect(nestedRes.status).toBe(307);
    expect(nestedRes.headers.get('location')).toBe('http://localhost:3000/dashboard/jobs?source=lever');
  });

  it('applies ?role, ?city, and ?source filters in JobsFeedClient, shows honest empty state, and syncs URL updates', () => {
    nav.search = 'role=Frontend&city=Bengaluru&source=greenhouse';
    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Frontend Engineer', skills: ['React'] },
        initialJobs: sampleJobs,
        initialError: null,
        initialFilters: { role: 'Frontend', city: 'Bengaluru', source: 'greenhouse' },
      }),
    );

    expect(screen.getByText('Frontend Engineer')).toBeInTheDocument();
    expect(screen.queryByText('Backend Engineer')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter jobs by city'), { target: { value: 'Hyderabad' } });
    expect(nav.replace).toHaveBeenCalledWith(
      '/dashboard/jobs?role=Frontend&city=Hyderabad&source=greenhouse',
      { scroll: false },
    );
    expect(screen.getByText('No jobs match the current filters')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    expect(nav.replace).toHaveBeenLastCalledWith('/dashboard/jobs', { scroll: false });
    expect(screen.getByText('Frontend Engineer')).toBeInTheDocument();
    expect(screen.getByText('Backend Engineer')).toBeInTheDocument();
  });

  it('syncs /jobs tabs with ?tab= query parameter on initial load and tab switches', () => {
    nav.pathname = '/jobs';
    nav.search = 'tab=tracker';
    render(React.createElement(StudentJobsPage));

    expect(screen.getByRole('tab', { name: 'Application tracker' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: 'Official opportunities' }));
    expect(nav.replace).toHaveBeenCalledWith('/jobs?tab=official', { scroll: false });
    expect(screen.getByRole('tab', { name: 'Official opportunities' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: 'Matched jobs' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/jobs', { scroll: false });
    expect(screen.getByRole('tab', { name: 'Matched jobs' })).toHaveAttribute('aria-selected', 'true');
  });
});
