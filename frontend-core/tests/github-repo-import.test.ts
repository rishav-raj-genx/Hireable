import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';
import {
  mergeGitHubRefreshIntoProject,
  normalizeGitHubMetadata,
  parseGitHubRepoUrl,
  readSafeHttpUrl,
} from '@/lib/github-repo';
import type { ProjectGitHubMetadata, ProjectItem } from '@/types';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  profileUpdate: vi.fn(),
  hydrateMock: vi.fn(),
  analyzeMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastLoading: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  state: {
    user: { id: 'student-90', email: 'maya@example.com', displayName: 'Maya', role: 'student' as const },
    profile: null as Record<string, unknown> | null,
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push, replace: hoisted.replace }),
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

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getSession: hoisted.getSession },
    storage: { from: () => ({ upload: vi.fn(), remove: vi.fn() }) },
    from: (table: string) => ({
      update: (payload: Record<string, unknown>) => ({
        eq: () => hoisted.profileUpdate(table, payload),
      }),
    }),
  },
}));

vi.mock('@/stores/auth-store', () => {
  const useAuthStore = Object.assign(
    <T,>(selector: (state: { user: typeof hoisted.state.user; hydrate: () => void; signOut: () => Promise<void> }) => T): T =>
      selector({ user: hoisted.state.user, hydrate: vi.fn(), signOut: async () => {} }),
    { getState: () => ({ user: hoisted.state.user, hydrate: vi.fn(), signOut: async () => {} }) },
  );
  return { useAuthStore };
});

vi.mock('@/stores/profile-store', () => {
  const makeState = () => ({
    profile: hoisted.state.profile,
    readiness: null,
    review: null,
    isAnalyzing: false,
    analysisStage: null,
    analysisMessage: null,
    analysisPillars: null,
    hydrate: hoisted.hydrateMock,
    analyze: hoisted.analyzeMock,
    cancelAnalysis: vi.fn(),
  });
  const useProfileStore = Object.assign(
    <T,>(selector: (state: ReturnType<typeof makeState>) => T): T => selector(makeState()),
    { getState: makeState },
  );
  return { useProfileStore };
});

import { POST as githubImportPost } from '@/app/api/projects/github-import/route';
import ProfilePage from '@/app/(dashboard)/profile/page';

function makeMeta(overrides: Partial<ProjectGitHubMetadata> = {}): ProjectGitHubMetadata {
  return {
    owner: 'octocat',
    name: 'hello-world',
    fullName: 'octocat/hello-world',
    htmlUrl: 'https://github.com/octocat/hello-world',
    description: 'Upstream repo description',
    defaultBranch: 'main',
    languages: ['TypeScript', 'Python'],
    topics: ['placement', 'fullstack'],
    stars: 42,
    forks: 7,
    isFork: false,
    homepage: 'https://hello-world.example.com',
    pushedAt: '2026-12-20T10:00:00+00:00',
    daysSincePush: 9,
    hasRecentActivity: true,
    hasReadme: true,
    readmePreview: '# Hello World\nQuickstart guide.',
    fetchedAt: '2026-12-29T10:00:00+00:00',
    cacheHit: false,
    ...overrides,
  };
}

describe('Issue #90: github-repo helpers', () => {
  it('parses public GitHub repo URLs and rejects invalid or non-GitHub hosts', () => {
    expect(parseGitHubRepoUrl('https://github.com/octocat/hello-world')).toEqual({
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
      canonicalUrl: 'https://github.com/octocat/hello-world',
    });
    expect(parseGitHubRepoUrl('github.com/octocat/hello-world.git')).toEqual({
      owner: 'octocat',
      repo: 'hello-world',
      fullName: 'octocat/hello-world',
      canonicalUrl: 'https://github.com/octocat/hello-world',
    });
    expect(parseGitHubRepoUrl('https://www.github.com/org-1/repo_2/tree/main/src')).toEqual({
      owner: 'org-1',
      repo: 'repo_2',
      fullName: 'org-1/repo_2',
      canonicalUrl: 'https://github.com/org-1/repo_2',
    });
    expect(parseGitHubRepoUrl('https://gitlab.com/octocat/hello-world')).toBeNull();
    expect(parseGitHubRepoUrl('https://evil.com/github.com/octocat/hello-world')).toBeNull();
    expect(parseGitHubRepoUrl('https://github.com/settings/tokens')).toBeNull();
    expect(parseGitHubRepoUrl('javascript:alert(1)')).toBeNull();
    expect(parseGitHubRepoUrl('octocat/hello-world')).toBeNull();
    expect(readSafeHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(readSafeHttpUrl('https://example.com/demo')).toBe('https://example.com/demo');
  });

  it('merges GitHub refreshes non-destructively while updating metadata and unedited fields', () => {
    const initial = mergeGitHubRefreshIntoProject(
      { name: '', title: '', description: '' },
      makeMeta(),
    );
    expect(initial.preservedFields).toEqual([]);
    expect(initial.project.title).toBe('hello-world');
    expect(initial.project.description).toBe('Upstream repo description');
    expect(initial.project.liveUrl).toBe('https://hello-world.example.com');
    expect(initial.project.source).toBe('github');

    const editedProject: ProjectItem = {
      ...initial.project,
      title: 'My Custom Portfolio App',
      description: 'Custom impact bullets',
      userEditedFields: { title: true, description: true },
    };
    const refreshed = mergeGitHubRefreshIntoProject(
      editedProject,
      makeMeta({
        name: 'hello-world-renamed',
        description: 'New upstream description',
        homepage: 'https://v2.example.com',
        stars: 99,
      }),
    );
    expect(refreshed.preservedFields).toEqual(['title', 'description']);
    expect(refreshed.project.title).toBe('My Custom Portfolio App');
    expect(refreshed.project.description).toBe('Custom impact bullets');
    expect(refreshed.project.liveUrl).toBe('https://v2.example.com');
    expect(refreshed.project.githubMetadata?.stars).toBe(99);
    expect(refreshed.project.userEditedFields).toEqual({ title: true, description: true });
  });

  it('preserves existing legacy fields and intentionally cleared edited fields on refresh', () => {
    const legacy: ProjectItem = {
      id: 'legacy-1',
      title: 'Legacy Custom Name',
      description: 'Legacy custom writeup',
      repoUrl: 'https://github.com/octocat/hello-world',
    };
    const mergedLegacy = mergeGitHubRefreshIntoProject(legacy, makeMeta());
    expect(mergedLegacy.preservedFields).toEqual(['title', 'description']);
    expect(mergedLegacy.project.title).toBe('Legacy Custom Name');
    expect(mergedLegacy.project.description).toBe('Legacy custom writeup');
    expect(mergedLegacy.project.liveUrl).toBe('https://hello-world.example.com');

    const clearedDesc: ProjectItem = {
      title: 'hello-world',
      description: '',
      githubMetadata: makeMeta(),
      userEditedFields: { description: true },
    };
    const mergedCleared = mergeGitHubRefreshIntoProject(
      clearedDesc,
      makeMeta({ description: 'Should stay overridden' }),
    );
    expect(mergedCleared.project.description).toBe('');
    expect(mergedCleared.preservedFields).toContain('description');
  });

  it('normalizes snake_case API payloads and drops unsafe homepage URLs', () => {
    const normalized = normalizeGitHubMetadata({
      owner: 'octocat',
      name: 'demo',
      full_name: 'octocat/demo',
      html_url: 'https://github.com/octocat/demo',
      default_branch: 'main',
      languages: ['Go'],
      topics: ['cli'],
      stars: 12,
      homepage: 'javascript:alert(1)',
      pushed_at: '2026-12-01T00:00:00Z',
      fetched_at: '2026-12-29T00:00:00Z',
      unavailable_checks: ['readme'],
    });
    expect(normalized?.fullName).toBe('octocat/demo');
    expect(normalized?.homepage).toBeNull();
    expect(normalized?.unavailableChecks).toEqual(['readme']);
  });
});

describe('Issue #90: POST /api/projects/github-import', () => {
  const originalUrl = process.env.PROFILE_REVIEW_API_URL;
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PROFILE_REVIEW_API_URL = 'http://127.0.0.1:8000';
    process.env.INTERNAL_SERVICE_SECRET = 'secret-token';
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'student-90' } }, error: null });
  });

  afterEach(() => {
    process.env.PROFILE_REVIEW_API_URL = originalUrl;
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
    global.fetch = originalFetch;
  });

  it('returns 401 when unauthenticated and 400 for invalid URLs', async () => {
    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const unauthRes = await githubImportPost(
      new NextRequest('http://localhost/api/projects/github-import', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://github.com/octocat/hello-world' }),
      }),
    );
    expect(unauthRes.status).toBe(401);

    const invalidRes = await githubImportPost(
      new NextRequest('http://localhost/api/projects/github-import', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://gitlab.com/octocat/hello-world' }),
      }),
    );
    expect(invalidRes.status).toBe(400);
  });

  it('returns normalized metadata and forwards upstream 404/429 honestly', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            owner: 'octocat',
            name: 'hello-world',
            full_name: 'octocat/hello-world',
            html_url: 'https://github.com/octocat/hello-world',
            description: 'Demo repo',
            default_branch: 'main',
            languages: ['TypeScript'],
            topics: ['nextjs'],
            stars: 15,
            forks: 2,
            homepage: 'https://demo.example.com',
            pushed_at: '2026-12-20T00:00:00Z',
            days_since_push: 9,
            has_recent_activity: true,
            has_readme: true,
            readme_preview: '# Demo',
            fetched_at: '2026-12-29T10:00:00Z',
            cache_hit: false,
            unavailable_checks: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Repository not found.' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    global.fetch = fetchMock;

    const okRes = await githubImportPost(
      new NextRequest('http://localhost/api/projects/github-import', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://github.com/octocat/hello-world', forceRefresh: true }),
      }),
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as ProjectGitHubMetadata;
    expect(body.fullName).toBe('octocat/hello-world');
    expect(body.defaultBranch).toBe('main');
    expect(body.stars).toBe(15);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/github/repo',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://github.com/octocat/hello-world', force_refresh: true }),
      }),
    );

    const notFoundRes = await githubImportPost(
      new NextRequest('http://localhost/api/projects/github-import', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://github.com/octocat/missing' }),
      }),
    );
    expect(notFoundRes.status).toBe(404);
    expect((await notFoundRes.json()) as { error: string }).toEqual({ error: 'Repository not found.' });
  });
});

describe('Issue #90: ProfilePage project import modal and non-destructive refresh', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getSession.mockResolvedValue({ data: { session: { user: hoisted.state.user } } });
    hoisted.profileUpdate.mockResolvedValue({ error: null });
    hoisted.hydrateMock.mockResolvedValue(undefined);
    hoisted.state.profile = {
      ...hoisted.state.user,
      targetRole: 'Fullstack Engineer',
      targetLocations: [],
      skills: [],
      projects: [],
    };
  });

  afterEach(() => {
    cleanup();
    global.fetch = originalFetch;
  });

  it('shows non-code-inclusive empty state, imports preview on paste, preserves edits on refresh, and saves manual projects', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeMeta()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(
            makeMeta({
              stars: 108,
              description: 'Upstream updated description',
              homepage: 'https://v2.example.com',
            }),
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = fetchMock;

    render(React.createElement(ProfilePage));

    expect(screen.getByText(/import a public GitHub repo or add a manual\/non-code project/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /add project/i }));
    const repoInput = screen.getByLabelText(/repository url/i) as HTMLInputElement;

    fireEvent.paste(repoInput, {
      clipboardData: { getData: () => 'https://github.com/octocat/hello-world' },
    });

    await waitFor(() => {
      expect(screen.getByTestId('github-repo-preview')).toBeTruthy();
    });

    expect(screen.getByText('octocat/hello-world')).toBeTruthy();
    expect(screen.getByText(/TypeScript, Python/)).toBeTruthy();
    expect(screen.getByText(/placement, fullstack/)).toBeTruthy();
    expect(screen.getByText(/# Hello World/)).toBeTruthy();

    const titleInput = screen.getByLabelText(/project title/i) as HTMLInputElement;
    const descInput = screen.getByLabelText(/project description/i) as HTMLTextAreaElement;
    expect(titleInput.value).toBe('hello-world');
    expect(descInput.value).toBe('Upstream repo description');

    fireEvent.change(titleInput, { target: { value: 'Student Custom Title' } });
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));

    await waitFor(() => {
      expect(screen.getByText(/Kept your edits for: title/i)).toBeTruthy();
    });
    expect(titleInput.value).toBe('Student Custom Title');
    expect(descInput.value).toBe('Upstream updated description');
    expect(screen.getByText(/108/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /save project/i }));
    await waitFor(() => {
      expect(hoisted.profileUpdate).toHaveBeenCalledWith(
        'profiles',
        expect.objectContaining({
          projects: [
            expect.objectContaining({
              title: 'Student Custom Title',
              source: 'github',
              userEditedFields: { title: true },
              githubMetadata: expect.objectContaining({ stars: 108, fullName: 'octocat/hello-world' }),
            }),
          ],
        }),
      );
    });

    // Manual non-code project works without any GitHub fetch
    const callsAfterGitHub = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /add project/i }));
    fireEvent.change(screen.getByLabelText(/project title/i), {
      target: { value: 'Market Sizing Case Study' },
    });
    fireEvent.change(screen.getByLabelText(/project description/i), {
      target: { value: 'Primary survey of 120 campus students.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save project/i }));

    await waitFor(() => {
      expect(hoisted.profileUpdate).toHaveBeenLastCalledWith(
        'profiles',
        expect.objectContaining({
          projects: expect.arrayContaining([
            expect.objectContaining({
              title: 'Market Sizing Case Study',
              source: 'manual',
            }),
          ]),
        }),
      );
    });
    expect(fetchMock.mock.calls.length).toBe(callsAfterGitHub);
  });

  it('shows honest error alert when GitHub preview fails without wiping manual fields', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Only public GitHub repositories can be imported.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(React.createElement(ProfilePage));
    fireEvent.click(screen.getByRole('button', { name: /add project/i }));

    const titleInput = screen.getByLabelText(/project title/i) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Draft Title' } });

    const repoInput = screen.getByLabelText(/repository url/i);
    fireEvent.paste(repoInput, {
      clipboardData: { getData: () => 'https://github.com/octocat/private-repo' },
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Only public GitHub repositories');
    });
    expect(titleInput.value).toBe('Draft Title');
  });
});
