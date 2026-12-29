import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DiscoveredJob, JobPosting, UserProfile } from '@/types';
import {
  buildProfileMatchKey,
  JOBS_STALE_THRESHOLD_MS,
  resolveJobsCacheFreshness,
} from '@/lib/job-freshness';

const hoisted = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastLoading: vi.fn(),
  hydrateProfile: vi.fn(),
  analyzeProfile: vi.fn(),
  hydrateJobs: vi.fn(),
  hydrateApps: vi.fn(),
  refreshUser: vi.fn(),
  setAuthState: vi.fn(),
  getSession: vi.fn(),
  profileFrom: vi.fn(),
  authUser: null as UserProfile | null,
  profileStoreUser: null as UserProfile | null,
  storedJobs: [] as JobPosting[],
  storedMatchedJobs: [] as JobPosting[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: hoisted.refresh,
    push: hoisted.push,
    replace: hoisted.replace,
  }),
  usePathname: () => '/jobs',
  useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: hoisted.toastSuccess,
    warning: hoisted.toastWarning,
    error: hoisted.toastError,
    info: hoisted.toastInfo,
    loading: hoisted.toastLoading,
  },
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: hoisted.getSession,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ error: null })),
        remove: vi.fn(async () => ({ error: null })),
      }),
    },
    from: (table: string) => hoisted.profileFrom(table),
  },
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

vi.mock('@/stores/auth-store', () => {
  const getState = () => ({
    user: hoisted.authUser,
    hydrate: vi.fn(),
    refreshUser: hoisted.refreshUser,
    signOut: vi.fn(async () => {}),
  });
  const useAuthStore = Object.assign(
    <T,>(selector: (state: ReturnType<typeof getState>) => T): T => selector(getState()),
    {
      getState,
      setState: hoisted.setAuthState,
    },
  );
  return { useAuthStore };
});

vi.mock('@/stores/profile-store', () => {
  const getState = () => ({
    profile: hoisted.profileStoreUser,
    readiness: null,
    review: null,
    isAnalyzing: false,
    analysisStage: null,
    analysisMessage: null,
    analysisPillars: null,
    hydrate: hoisted.hydrateProfile,
    analyze: hoisted.analyzeProfile,
    cancelAnalysis: vi.fn(),
  });
  const useProfileStore = Object.assign(
    <T,>(selector: (state: ReturnType<typeof getState>) => T): T => selector(getState()),
    { getState },
  );
  return { useProfileStore };
});

vi.mock('@/stores/job-store', () => ({
  useJobStore: () => ({
    jobs: hoisted.storedJobs,
    matchedJobs: hoisted.storedMatchedJobs,
    isHydrated: true,
    hydrate: hoisted.hydrateJobs,
  }),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: () => ({
    applications: [],
    isHydrated: true,
    error: null,
    hydrate: hoisted.hydrateApps,
    addApplication: vi.fn(async () => {}),
    moveApplication: vi.fn(async () => {}),
    updateApplication: vi.fn(async () => {}),
    deleteApplication: vi.fn(async () => {}),
  }),
}));

import { JobsFeedClient } from '@/components/jobs/JobsFeedClient';
import StudentJobsPage from '@/app/(student)/jobs/page';
import ProfilePage from '@/app/(dashboard)/profile/page';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDiscoveredJob(overrides: Partial<DiscoveredJob> = {}): DiscoveredJob {
  return {
    id: 'job-1',
    title: 'Backend Engineer',
    company: 'Alpha Corp',
    location: 'Bengaluru',
    url: 'https://example.com/jobs/1',
    source: 'greenhouse_ats',
    description: 'Build reliable APIs.',
    required_skills: ['Python'],
    matched_skills: ['Python'],
    relevance_score: 88,
    match_reason: 'Matches Python.',
    is_remote: false,
    job_type: 'full_time',
    employment_type: 'full_time',
    publication_status: 'published',
    is_msot_post: false,
    posted_at: '2026-12-29T06:00:00.000Z',
    last_checked_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeJobPosting(overrides: Partial<JobPosting> = {}): JobPosting {
  return {
    id: 'posting-1',
    title: 'Backend Engineer',
    company: 'Alpha Corp',
    location: 'Bengaluru',
    employmentType: 'full_time',
    description: 'Build reliable APIs.',
    requiredSkills: ['Python'],
    applicationUrl: 'https://example.com/jobs/1',
    status: 'published',
    createdAt: '2026-12-29T06:00:00.000Z',
    updatedAt: '2026-12-29T06:00:00.000Z',
    source: 'greenhouse_ats',
    lastCheckedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeUser(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u-1',
    email: 'student@example.com',
    displayName: 'Aarav',
    role: 'student',
    createdAt: '2026-01-01T00:00:00.000Z',
    targetRole: 'Frontend Engineer',
    skills: ['React'],
    targetLocations: ['Bengaluru'],
    projects: [],
    interviewCredits: 3,
    isPremium: false,
    ...overrides,
  };
}

describe('Issue #80: job-freshness helpers', () => {
  it('normalizes profile match keys across empty/null/case/order variations', () => {
    expect(buildProfileMatchKey(null)).toBe(buildProfileMatchKey({ targetRole: '', skills: [], targetLocations: [] }));
    expect(
      buildProfileMatchKey({
        targetRole: ' Backend Engineer ',
        skills: ['Python', 'SQL', 'python'],
        targetLocations: ['Remote', 'Bengaluru'],
      }),
    ).toBe(
      buildProfileMatchKey({
        targetRole: 'backend engineer',
        skills: ['sql', 'Python'],
        targetLocations: ['bengaluru', 'remote'],
      }),
    );
    expect(buildProfileMatchKey({ targetRole: '' })).not.toBe(
      buildProfileMatchKey({ targetRole: 'Backend Engineer' }),
    );
    expect(buildProfileMatchKey({ targetRole: 'Backend', skills: ['Go'] })).not.toBe(
      buildProfileMatchKey({ targetRole: 'Backend', skills: ['Go', 'Rust'] }),
    );
    expect(buildProfileMatchKey({ targetRole: 'Backend', targetLocations: ['Pune'] })).not.toBe(
      buildProfileMatchKey({ targetRole: 'Backend', targetLocations: ['Remote'] }),
    );
  });

  it('computes honest freshness labels and flags caches older than threshold as stale', () => {
    const now = Date.parse('2026-12-29T12:00:00.000Z');
    expect(resolveJobsCacheFreshness([{ last_checked_at: null }], now)).toEqual({
      lastCheckedAt: null,
      ageMs: null,
      ageLabel: 'check time unavailable',
      isStale: false,
    });
    expect(
      resolveJobsCacheFreshness([{ last_checked_at: '2026-12-29T11:55:00.000Z' }], now),
    ).toMatchObject({ ageLabel: '5m ago', isStale: false });
    expect(
      resolveJobsCacheFreshness(
        [{ lastCheckedAt: new Date(now - JOBS_STALE_THRESHOLD_MS - 3_600_000).toISOString() }],
        now,
      ),
    ).toMatchObject({ ageLabel: '1d ago', isStale: true });
  });
});

describe('Issue #80: JobsFeedClient profile transitions, races, and freshness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('triggers discovery on empty-to-role, skill, and targetLocation transitions', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ jobs: [makeDiscoveredJob()] }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: '', skills: [], targetLocations: [] },
        initialJobs: [makeDiscoveredJob({ id: 'initial-1', title: 'Initial Role' })],
        initialError: null,
      }),
    );

    expect(fetchMock).not.toHaveBeenCalled();

    rerender(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Backend Engineer', skills: [], targetLocations: [] },
        initialJobs: [makeDiscoveredJob({ id: 'initial-1', title: 'Initial Role' })],
        initialError: null,
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ force_refresh: true });

    rerender(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Backend Engineer', skills: ['Python'], targetLocations: [] },
        initialJobs: [makeDiscoveredJob({ id: 'initial-1', title: 'Initial Role' })],
        initialError: null,
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    rerender(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Backend Engineer', skills: ['Python'], targetLocations: ['Remote'] },
        initialJobs: [makeDiscoveredJob({ id: 'initial-1', title: 'Initial Role' })],
        initialError: null,
      }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  it('aborts older requests and ignores slow stale responses that resolve after newer ones', async () => {
    const first = createDeferred<Response>();
    const second = createDeferred<Response>();
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      return signals.length === 1 ? first.promise : second.promise;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Frontend Engineer', skills: ['React'] },
        initialJobs: [makeDiscoveredJob({ id: 'seed', title: 'Frontend Engineer' })],
        initialError: null,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Data Engineer', skills: ['SQL'] },
        initialJobs: [makeDiscoveredJob({ id: 'seed', title: 'Frontend Engineer' })],
        initialError: null,
      }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    await act(async () => {
      second.resolve(
        new Response(
          JSON.stringify({ jobs: [makeDiscoveredJob({ id: 'new-job', title: 'Data Engineer' })] }),
          { status: 200 },
        ),
      );
      await second.promise;
    });
    await waitFor(() => {
      expect(screen.getByText('Data Engineer')).toBeInTheDocument();
    });

    await act(async () => {
      first.resolve(
        new Response(
          JSON.stringify({ jobs: [makeDiscoveredJob({ id: 'old-job', title: 'Stale Slow Role' })] }),
          { status: 200 },
        ),
      );
      await first.promise;
    });

    expect(screen.getByText('Data Engineer')).toBeInTheDocument();
    expect(screen.queryByText('Stale Slow Role')).not.toBeInTheDocument();
  });

  it('shows stale warning and cache age when jobs are old, and preserves cache age in refresh errors', async () => {
    const staleTimestamp = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('Upstream offline');
    }));

    render(
      React.createElement(JobsFeedClient, {
        profile: { targetRole: 'Backend Engineer', skills: ['Python'] },
        initialJobs: [makeDiscoveredJob({ last_checked_at: staleTimestamp })],
        initialError: null,
      }),
    );

    expect(screen.getByRole('status')).toHaveTextContent(/last checked 3d ago/i);
    expect(screen.getByText('Last checked 3d ago')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /refresh/i })[0]);

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Upstream offline');
      expect(alert).toHaveTextContent('last checked 3d ago');
    });
    expect(screen.getByText('Backend Engineer')).toBeInTheDocument();
  });
});

describe('Issue #80: StudentJobsPage auth sync, race guard, and freshness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.authUser = makeUser({ targetRole: 'Frontend Engineer', skills: ['React'], targetLocations: ['Pune'] });
    hoisted.storedJobs = [makeJobPosting({ id: 's-1', title: 'Frontend Engineer', requiredSkills: ['React'] })];
    hoisted.storedMatchedJobs = hoisted.storedJobs;
    hoisted.refreshUser.mockResolvedValue(hoisted.authUser);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('calls refreshUser on mount and visibilitychange, ignores older slow discovery response, and shows error + cache age', async () => {
    const first = createDeferred<Response>();
    const second = createDeferred<Response>();
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      if (signals.length === 1) return first.promise;
      if (signals.length === 2) return second.promise;
      return Promise.reject(new Error('Provider 503'));
    });
    vi.stubGlobal('fetch', fetchMock);

    const staleTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    hoisted.storedMatchedJobs = [
      makeJobPosting({ id: 'stale-1', title: 'Frontend Engineer', requiredSkills: ['React'], lastCheckedAt: staleTime }),
    ];

    const { rerender } = render(React.createElement(StudentJobsPage));

    expect(hoisted.refreshUser).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(/last checked 2d ago/i);

    hoisted.authUser = makeUser({
      targetRole: 'Frontend Engineer',
      skills: ['React', 'TypeScript'],
      targetLocations: ['Remote'],
    });
    rerender(React.createElement(StudentJobsPage));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(signals[0]?.aborted).toBe(true);

    const freshTime = new Date().toISOString();
    await act(async () => {
      second.resolve(
        new Response(
          JSON.stringify({
            jobs: [
              {
                id: 'new-fe',
                title: 'Frontend Engineer',
                company: 'Fresh Co',
                location: 'Remote',
                url: 'https://example.com/new-fe',
                required_skills: ['React'],
                publication_status: 'published',
                employment_type: 'full_time',
                last_checked_at: freshTime,
              },
            ],
          }),
          { status: 200 },
        ),
      );
      await second.promise;
    });
    await waitFor(() => expect(screen.getByText('Fresh Co')).toBeInTheDocument());

    await act(async () => {
      first.resolve(
        new Response(
          JSON.stringify({
            jobs: [
              {
                id: 'old-fe',
                title: 'Frontend Engineer',
                company: 'Stale Co',
                location: 'Pune',
                url: 'https://example.com/old-fe',
                required_skills: ['React'],
                publication_status: 'published',
                employment_type: 'full_time',
                last_checked_at: staleTime,
              },
            ],
          }),
          { status: 200 },
        ),
      );
      await first.promise;
    });

    expect(screen.getByText('Fresh Co')).toBeInTheDocument();
    expect(screen.queryByText('Stale Co')).not.toBeInTheDocument();

    // Failing refresh preserves existing jobs and shows alert + cache age
    fireEvent.click(screen.getByRole('button', { name: /refresh matches/i }));
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Provider 503');
      expect(alert).toHaveTextContent(/last checked/i);
    });
    expect(screen.getByText('Fresh Co')).toBeInTheDocument();

    // Visibility change triggers another refreshUser check
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(hoisted.refreshUser).toHaveBeenCalledTimes(2));
  });
});

describe('Issue #80: ProfilePage invalidation on skills/locations changes and auth sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const initialUser = makeUser({
      id: 'u-1',
      targetRole: 'Backend Engineer',
      skills: ['Python'],
      targetLocations: ['Bengaluru'],
    });
    hoisted.authUser = initialUser;
    hoisted.profileStoreUser = initialUser;
    hoisted.getSession.mockResolvedValue({ data: { session: { user: { id: 'u-1' } } } });
    hoisted.hydrateProfile.mockResolvedValue(undefined);
    hoisted.analyzeProfile.mockImplementation(async () => {
      hoisted.profileStoreUser = makeUser({
        id: 'u-1',
        targetRole: 'Backend Engineer',
        skills: ['Python', 'Kubernetes'],
        targetLocations: ['Bengaluru'],
      });
      return true;
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('invalidates cache, syncs auth store, and warns if background refresh fails after skills/location update', async () => {
    const updatedFromPatch = {
      id: 'u-1',
      email: 'student@example.com',
      display_name: 'Aarav',
      role: 'student',
      created_at: '2026-01-01T00:00:00.000Z',
      target_role: 'Backend Engineer',
      skills: ['Python'],
      target_locations: ['Remote'],
      projects: [],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/profile') {
        return new Response(JSON.stringify({ success: true, profile: updatedFromPatch }), { status: 200 });
      }
      if (url === '/api/jobs/invalidate') {
        return new Response(JSON.stringify({ success: false, error: 'db busy' }), { status: 500 });
      }
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(ProfilePage));
    fireEvent.click(screen.getByRole('button', { name: /Save Profile Changes/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/jobs/invalidate', { method: 'POST' });
    });
    await waitFor(() => {
      expect(hoisted.toastWarning).toHaveBeenCalledWith(
        expect.stringContaining('could not be refreshed automatically'),
      );
    });
    expect(hoisted.setAuthState).toHaveBeenCalled();
  });
});
