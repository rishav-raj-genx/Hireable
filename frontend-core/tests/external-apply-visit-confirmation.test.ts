import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JobApplication, JobPosting } from '@/types';

const hoisted = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  addApplication: vi.fn(),
  user: { id: 'student-1', email: 'student@example.com', targetRole: 'Frontend Engineer', skills: ['React'] } as {
    id: string;
    email: string;
    targetRole: string;
    skills: string[];
  } | null,
  applications: [] as JobApplication[],
  jobs: [] as JobPosting[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push, replace: hoisted.replace, refresh: hoisted.refresh }),
  usePathname: () => '/jobs',
  useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
    info: hoisted.toastInfo,
    warning: vi.fn(),
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: { user: typeof hoisted.user }) => unknown) =>
    selector({ user: hoisted.user }),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: (selector?: (state: {
    applications: JobApplication[];
    isHydrated: boolean;
    error: null;
    hydrate: () => Promise<void>;
    addApplication: typeof hoisted.addApplication;
    moveApplication: () => Promise<void>;
  }) => unknown) => {
    const state = {
      applications: hoisted.applications,
      isHydrated: true,
      error: null,
      hydrate: async () => {},
      addApplication: hoisted.addApplication,
      moveApplication: async () => {},
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('@/stores/job-store', () => ({
  useJobStore: () => ({
    jobs: hoisted.jobs,
    matchedJobs: hoisted.jobs,
    isHydrated: true,
    hydrate: async () => {},
  }),
}));

import { TrackedApplyLink } from '@/components/jobs/TrackedApplyLink';
import { openExternalPosting } from '@/lib/applications';
import StudentJobsPage from '@/app/(student)/jobs/page';

const SAMPLE_JOB: JobPosting = {
  id: 'job-42',
  title: 'Frontend Engineer',
  company: 'Acme Labs',
  location: 'Bengaluru',
  employmentType: 'full_time',
  description: 'Build UIs.',
  requiredSkills: ['React'],
  applicationUrl: 'https://boards.greenhouse.io/acme/jobs/42',
  status: 'published',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  source: 'greenhouse',
};

describe('Issue #42: external Apply visit tracking and explicit confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.user = {
      id: 'student-1',
      email: 'student@example.com',
      targetRole: 'Frontend Engineer',
      skills: ['React'],
    };
    hoisted.applications = [];
    hoisted.jobs = [SAMPLE_JOB];
    hoisted.addApplication.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ jobs: [] }), { status: 200 })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('openExternalPosting rejects non-http URLs and clears opener on allowed popups', () => {
    const openSpy = vi.spyOn(window, 'open');
    expect(openExternalPosting('javascript:alert(1)')).toBe(false);
    expect(openExternalPosting('not-a-url')).toBe(false);
    expect(openSpy).not.toHaveBeenCalled();

    const fakePopup = { opener: window as unknown };
    openSpy.mockReturnValueOnce(fakePopup as Window);
    expect(openExternalPosting('https://boards.greenhouse.io/acme/jobs/42')).toBe(true);
    expect(fakePopup.opener).toBeNull();
  });

  it('TrackedApplyLink ignores cancelled and modifier clicks without writing or opening a tab', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({ opener: null } as unknown as Window);
    render(
      React.createElement(
        TrackedApplyLink,
        {
          jobId: 'job-42',
          company: 'Acme Labs',
          jobTitle: 'Frontend Engineer',
          url: 'https://boards.greenhouse.io/acme/jobs/42',
          children: 'Apply now',
        },
      ),
    );

    const link = screen.getByRole('link', { name: 'Apply now' });
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { shiftKey: true });
    fireEvent.click(link, { button: 1 });

    const cancelledEvent = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    cancelledEvent.preventDefault();
    link.dispatchEvent(cancelledEvent);

    expect(openSpy).not.toHaveBeenCalled();
    expect(hoisted.addApplication).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
  });

  it('TrackedApplyLink never records success when popup is blocked', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      React.createElement(
        TrackedApplyLink,
        {
          jobId: 'job-42',
          company: 'Acme Labs',
          jobTitle: 'Frontend Engineer',
          url: 'https://boards.greenhouse.io/acme/jobs/42',
          children: 'Apply now',
        },
      ),
    );

    fireEvent.click(screen.getByRole('link', { name: 'Apply now' }));

    expect(screen.getByRole('alert')).toHaveTextContent(/Pop-up blocked/i);
    expect(hoisted.addApplication).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Mark as applied' })).not.toBeInTheDocument();
  });

  it('TrackedApplyLink records a saved visit first, supports dismiss/retry, and only writes applied on explicit confirm', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({ opener: window } as unknown as Window);
    hoisted.addApplication
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Write timeout'))
      .mockResolvedValueOnce(undefined);

    render(
      React.createElement(
        TrackedApplyLink,
        {
          jobId: 'job-42',
          company: 'Acme Labs',
          jobTitle: 'Frontend Engineer',
          url: 'https://boards.greenhouse.io/acme/jobs/42',
          children: 'Apply now',
        },
      ),
    );

    fireEvent.click(screen.getByRole('link', { name: 'Apply now' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Network offline'));
    expect(hoisted.addApplication).toHaveBeenCalledWith(expect.objectContaining({ status: 'saved' }));
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();

    // Retry saving visit succeeds without re-opening the external tab
    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await waitFor(() =>
      expect(screen.getByText('External posting opened. Did you submit your application?')).toBeInTheDocument(),
    );
    expect(openSpy).toHaveBeenCalledTimes(1);

    // Failed confirmation surfaces alert and Retry confirmation button
    fireEvent.click(screen.getByRole('button', { name: 'Mark as applied' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Write timeout'));
    expect(hoisted.addApplication).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'applied' }));
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry confirmation' }));
    await waitFor(() => expect(hoisted.toastSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('TrackedApplyLink preserves existing interview stage, date, and notes without overwriting', () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({ opener: window } as unknown as Window);
    hoisted.applications = [{
      id: 'app-interview',
      userId: 'student-1',
      jobId: 'job-42',
      company: 'Acme Labs',
      jobTitle: 'Frontend Engineer',
      status: 'interview',
      applicationDate: '2026-10-05',
      notes: 'Panel round on Friday',
      jobPostingUrl: 'https://boards.greenhouse.io/acme/jobs/42',
      createdAt: '2026-10-05T00:00:00.000Z',
    }];

    render(
      React.createElement(
        TrackedApplyLink,
        {
          jobId: 'job-42',
          company: 'Acme Labs',
          jobTitle: 'Frontend Engineer',
          url: 'https://boards.greenhouse.io/acme/jobs/42',
          children: 'Apply now',
        },
      ),
    );

    expect(screen.getByText('Tracked: Interview')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Apply now' }));

    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(hoisted.addApplication).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    expect(hoisted.toastInfo).toHaveBeenCalledWith(expect.stringContaining('Interview'));
  });

  it('/jobs JobBoard flow logs saved visit on click, handles popup block and retry, and requires explicit confirm', async () => {
    const openSpy = vi.spyOn(window, 'open')
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({ opener: window } as unknown as Window);
    hoisted.addApplication
      .mockRejectedValueOnce(new Error('DB temporarily unavailable'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined);

    render(React.createElement(StudentJobsPage));

    const applyButton = await screen.findByRole('button', { name: 'Apply externally' });
    fireEvent.click(applyButton);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Pop-up blocked/i));
    expect(hoisted.addApplication).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();

    // Second click opens tab, visit save fails -> retry save succeeds without reopening tab
    fireEvent.click(applyButton);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('DB temporarily unavailable'));
    expect(hoisted.addApplication).toHaveBeenCalledWith(expect.objectContaining({ status: 'saved' }));

    fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await waitFor(() =>
      expect(screen.getByText('External posting opened. Did you submit your application?')).toBeInTheDocument(),
    );
    expect(openSpy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Mark as applied' }));
    await waitFor(() =>
      expect(hoisted.addApplication).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'applied' })),
    );
    expect(hoisted.toastSuccess).toHaveBeenCalledWith('Application confirmed for Acme Labs.');
  });

  it('/jobs JobBoard preserves existing interview rows and shows Tracked: Interview badge', async () => {
    vi.spyOn(window, 'open').mockReturnValue({ opener: window } as unknown as Window);
    hoisted.applications = [{
      id: 'app-interview-2',
      userId: 'student-1',
      jobId: 'job-42',
      company: 'Acme Labs',
      jobTitle: 'Frontend Engineer',
      status: 'interview',
      applicationDate: '2026-10-05',
      notes: 'Keep me',
      jobPostingUrl: 'https://boards.greenhouse.io/acme/jobs/42',
      createdAt: '2026-10-05T00:00:00.000Z',
    }];

    render(React.createElement(StudentJobsPage));

    expect(await screen.findByText('Tracked: Interview')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View posting' }));

    expect(hoisted.addApplication).not.toHaveBeenCalled();
    expect(hoisted.toastSuccess).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByText(/Existing tracker status \(Interview\) preserved\./)).toBeInTheDocument(),
    );
  });
});
