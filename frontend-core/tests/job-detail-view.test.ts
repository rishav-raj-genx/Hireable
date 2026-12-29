import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { DiscoveredJob } from '@/types';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  serviceFrom: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => React.createElement('a', { href, className }, children),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard/jobs',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/jobs/TrackedApplyLink', () => ({
  TrackedApplyLink: ({
    children,
    url,
    className,
  }: {
    children: React.ReactNode;
    url: string;
    className?: string;
  }) => React.createElement('a', { href: url, className }, children),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: mocks.serviceFrom,
  }),
}));

import JobDetailPage from '@/app/(dashboard)/dashboard/jobs/[id]/page';
import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';

interface QueryChainSpy {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  or: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
}

function makeQueryChain(result: { data: unknown; error: { message: string } | null }): QueryChainSpy {
  const chain: QueryChainSpy = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    or: vi.fn(),
    maybeSingle: vi.fn(async () => result),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  chain.in.mockReturnValue(chain);
  chain.or.mockReturnValue(chain);
  return chain;
}

const fullJobRow: DiscoveredJob & { student_id: string | null } = {
  id: 'job-detail-1',
  student_id: null,
  title: 'Frontend Engineering Intern',
  company: 'Acme Labs',
  location: 'Bengaluru',
  url: 'https://acme.example/jobs/frontend-intern',
  source: 'jsearch_api',
  source_publisher: 'Greenhouse Board',
  source_attribution_url: 'https://boards.greenhouse.io/acme',
  description:
    'Paragraph one: Build accessible React interfaces.\n\nParagraph two: Own automated tests and release quality.',
  required_skills: ['React', 'TypeScript', 'Vitest'],
  matched_skills: ['React'],
  relevance_score: 75,
  match_reason: 'Matches React.',
  is_remote: false,
  job_type: 'internship/entry-level',
  employment_type: 'internship',
  compensation_type: 'monthly_stipend',
  compensation_currency: 'INR',
  compensation_min: 20000,
  compensation_max: 25000,
  application_deadline: '2026-12-31T23:59:59.000Z',
  experience_level: 'internship',
  field: 'engineering',
  work_mode: 'hybrid',
  remote_eligibility: 'India',
  publication_status: 'published',
  is_msot_post: false,
  is_sample: false,
  posted_at: '2026-12-01T00:00:00.000Z',
  last_checked_at: '2026-12-10T00:00:00.000Z',
  closed_at: null,
  expires_at: null,
};

describe('Job detail view (/dashboard/jobs/[id]) (#142)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders the full job description, terms, deadline, skills, and apply action for an authenticated student', async () => {
    const chain = makeQueryChain({ data: fullJobRow, error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'student-123' } } });
    mocks.sessionFrom.mockReturnValue(chain);

    const element = await JobDetailPage({ params: { id: 'job-detail-1' } });
    render(element);

    expect(chain.or).toHaveBeenCalledWith('student_id.eq.student-123,student_id.is.null,is_msot_post.eq.true');
    expect(chain.in).toHaveBeenCalledWith('publication_status', ['published', 'closed']);

    expect(screen.getByRole('heading', { level: 1, name: 'Frontend Engineering Intern' })).toBeInTheDocument();
    expect(screen.getByText(/Paragraph one: Build accessible React interfaces\./)).toBeInTheDocument();
    expect(screen.getByText(/Paragraph two: Own automated tests and release quality\./)).toBeInTheDocument();
    expect(screen.getByText('INR 20,000–25,000/mo stipend')).toBeInTheDocument();
    expect(screen.getByText('Vitest')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /apply externally/i })).toHaveAttribute(
      'href',
      'https://acme.example/jobs/frontend-intern',
    );
    expect(screen.getByRole('link', { name: /back to job matches/i })).toHaveAttribute('href', '/dashboard/jobs');
  });

  it('handles missing description, unknown source/date, sample, and closed states honestly for guest-visible jobs', async () => {
    const chain = makeQueryChain({
      data: {
        ...fullJobRow,
        id: 'job-closed-sample',
        source: null,
        source_publisher: null,
        source_attribution_url: null,
        description: '',
        required_skills: [],
        posted_at: null,
        is_sample: true,
        publication_status: 'closed',
        closed_at: '2026-12-15T00:00:00.000Z',
      },
      error: null,
    });
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    mocks.serviceFrom.mockReturnValue(chain);

    const element = await JobDetailPage({ params: { id: 'job-closed-sample' } });
    render(element);

    expect(chain.or).toHaveBeenCalledWith('student_id.is.null,is_msot_post.eq.true');
    expect(screen.getByText('Unknown source')).toBeInTheDocument();
    expect(screen.getByText('Posted date unknown')).toBeInTheDocument();
    expect(screen.getByText('Sample listing')).toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/marked closed/i);
    expect(screen.getByText(/Full job description was not provided/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view external posting/i })).toBeInTheDocument();
  });

  it('surfaces an honest error alert when the database lookup fails', async () => {
    const chain = makeQueryChain({ data: null, error: { message: 'database timeout' } });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'student-123' } } });
    mocks.sessionFrom.mockReturnValue(chain);

    const element = await JobDetailPage({ params: { id: 'job-detail-1' } });
    render(element);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Unable to load job details');
    expect(alert).toHaveTextContent('database timeout');
    expect(screen.queryByText('Job listing not found')).not.toBeInTheDocument();
  });

  it('shows a not-found state for missing jobs and malformed route ids without throwing', async () => {
    const chain = makeQueryChain({ data: null, error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'student-123' } } });
    mocks.sessionFrom.mockReturnValue(chain);

    const missingElement = await JobDetailPage({ params: { id: 'does-not-exist' } });
    render(missingElement);
    expect(screen.getByText('Job listing not found')).toBeInTheDocument();
    cleanup();

    const malformedElement = await JobDetailPage({ params: { id: '%E0%A4%A' } });
    render(malformedElement);
    expect(screen.getByText('Job listing not found')).toBeInTheDocument();
    expect(mocks.sessionFrom).toHaveBeenCalledTimes(1);
  });

  it('links job cards in JobsFeedClient to /dashboard/jobs/[id]', () => {
    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Frontend Engineering Intern', skills: ['React'] },
        initialJobs: [{ ...fullJobRow, id: 'job/with space' }],
        initialError: null,
      }),
    );

    expect(screen.getByRole('link', { name: 'Frontend Engineering Intern' })).toHaveAttribute(
      'href',
      '/dashboard/jobs/job%2Fwith%20space',
    );
    expect(screen.getByRole('link', { name: 'View details' })).toHaveAttribute(
      'href',
      '/dashboard/jobs/job%2Fwith%20space',
    );
  });
});
