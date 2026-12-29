import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DiscoveredJob } from '@/types';

const hoisted = vi.hoisted(() => ({
  refresh: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: vi.fn(),
    replace: vi.fn(),
  }),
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

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';

const zeroScoreUnknownDateJob: DiscoveredJob = {
  id: 'job-zero-1',
  title: 'Software Engineer Intern',
  company: 'Honest Co',
  location: 'Bengaluru',
  url: 'https://example.com/jobs/zero-1',
  source: null,
  description: 'Build reliable tools.',
  required_skills: ['TypeScript'],
  matched_skills: [],
  relevance_score: 0,
  match_reason: 'Matched role title.',
  is_remote: false,
  job_type: 'internship/entry-level',
  employment_type: 'internship',
  publication_status: 'published',
  is_msot_post: false,
  posted_at: null,
  last_checked_at: '2026-10-20T08:00:00.000Z',
  is_sample: false,
  closed_at: null,
  expires_at: null,
};

describe('JobsFeedClient honest error, empty, and metadata rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', hoisted.fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows an explicit error and retry state when initialError is set instead of claiming feeds are updating', async () => {
    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Software Engineer Intern', skills: ['TypeScript'] },
        initialJobs: [],
        initialError: 'Upstream job provider timed out (504).',
      }),
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Unable to load job listings');
    expect(alert).toHaveTextContent('Upstream job provider timed out (504).');
    expect(screen.queryByText(/updating in the background/i)).not.toBeInTheDocument();
    expect(hoisted.fetchMock).not.toHaveBeenCalled();

    hoisted.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ jobs: [zeroScoreUnknownDateJob] }),
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(hoisted.fetchMock).toHaveBeenCalledWith(
        '/api/jobs/discover',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(screen.getByText('Software Engineer Intern')).toBeInTheDocument();
    });
  });

  it('shows an explicit error state when discovery fetch fails and keeps genuine empty state distinct', async () => {
    hoisted.fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'JSearch rate limit exceeded (429).' }),
    });

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Backend Engineer', skills: ['Python'] },
        initialJobs: [],
        initialError: null,
      }),
    );

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Unable to load job listings');
      expect(alert).toHaveTextContent('JSearch rate limit exceeded (429).');
    });
    expect(screen.queryByText(/updating in the background/i)).not.toBeInTheDocument();

    // Retry succeeds with genuine zero results -> shows empty state, not error alert
    hoisted.fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ jobs: [] }),
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('No matching jobs found')).toBeInTheDocument();
    });
  });

  it('renders zero scores, unscored rows, unknown dates/sources, sample badges, and closed badges honestly', () => {
    const unscoredSampleClosedJob: DiscoveredJob = {
      ...zeroScoreUnknownDateJob,
      id: 'job-sample-closed',
      title: 'Closed Sample Role',
      relevance_score: null,
      is_sample: true,
      publication_status: 'closed',
      closed_at: '2026-10-21T00:00:00.000Z',
    };

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Software Engineer Intern', skills: ['TypeScript'] },
        initialJobs: [zeroScoreUnknownDateJob, unscoredSampleClosedJob],
        initialError: null,
      }),
    );

    expect(screen.getByText('0% match')).toBeInTheDocument();
    expect(screen.getByText('Unscored')).toBeInTheDocument();
    expect(screen.getAllByText('Posted date unknown')).toHaveLength(2);
    expect(screen.getAllByText('Unknown source')).toHaveLength(2);
    expect(screen.getByText('Sample listing')).toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    expect(screen.queryByText('60% match')).not.toBeInTheDocument();
    expect(screen.queryByText('Recently added')).not.toBeInTheDocument();
    expect(screen.queryByText('Verified ATS')).not.toBeInTheDocument();
  });

  it('surfaces an inline error banner with retry when manual refresh fails while cached jobs are shown', async () => {
    hoisted.fetchMock.mockRejectedValueOnce(new Error('Network offline'));

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Software Engineer Intern', skills: ['TypeScript'] },
        initialJobs: [zeroScoreUnknownDateJob],
        initialError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Network offline');
    });
    expect(screen.getByText('Software Engineer Intern')).toBeInTheDocument();
  });
});
