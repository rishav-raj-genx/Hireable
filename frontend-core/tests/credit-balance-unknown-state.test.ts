import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  supabaseFrom: vi.fn(),
  supabaseSignOut: vi.fn(async () => ({ error: null })),
  authUser: { id: 'user-23', displayName: 'Student' } as { id: string; displayName: string } | null,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/interview',
}));

vi.mock('@/components/ui/NotificationBell', () => ({
  NotificationBell: () => React.createElement('div', { 'data-testid': 'notification-bell' }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (...args: unknown[]) => hoisted.supabaseFrom(...args),
    auth: {
      signOut: hoisted.supabaseSignOut,
      getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
}));

vi.mock('@/stores/auth-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/auth-store')>();
  return {
    ...actual,
    useAuthStore: Object.assign(
      (selector?: (s: { user: typeof hoisted.authUser }) => unknown) => {
        const state = { user: hoisted.authUser };
        return typeof selector === 'function' ? selector(state) : state;
      },
      {
        getState: actual.useAuthStore.getState,
        setState: actual.useAuthStore.setState,
      },
    ),
  };
});

import {
  PROFILE_SAFE_FALLBACK_COLUMNS,
  PROFILE_SELECT_COLUMNS,
  normalizeUserProfile,
} from '@/lib/profile-adapters';
import { parseLiveKitSessionResponse } from '@/lib/livekit-session';
import { useProfileStore } from '@/stores/profile-store';
import { useAuthStore } from '@/stores/auth-store';
import { TopHeader } from '@/components/layout/top-header';

function mockProfileTables(options: {
  profileRow: Record<string, unknown> | null;
  sessionData?: unknown;
  sessionError?: { message: string } | null;
}) {
  hoisted.supabaseFrom.mockImplementation((table: string) => {
    if (table === 'profiles') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: options.profileRow, error: null }),
          }),
        }),
      };
    }
    if (table === 'interview_sessions') {
      return {
        select: () => ({
          or: () => ({
            eq: async () => ({
              data: 'sessionData' in options ? options.sessionData : [],
              error: options.sessionError ?? null,
            }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    };
  });
}

describe('Issue #23: unknown/loading credit balance handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.authUser = { id: 'user-23', displayName: 'Student' };
    useProfileStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('includes interview_credits and is_premium in profile select columns and never defaults missing balance to 3', () => {
    expect(PROFILE_SELECT_COLUMNS.split(',')).toContain('interview_credits');
    expect(PROFILE_SELECT_COLUMNS.split(',')).toContain('is_premium');
    expect(PROFILE_SAFE_FALLBACK_COLUMNS.split(',')).toContain('interview_credits');
    expect(PROFILE_SAFE_FALLBACK_COLUMNS.split(',')).toContain('is_premium');

    const missing = normalizeUserProfile({
      id: 'user-23',
      email: 'student@example.com',
      display_name: 'Student',
      role: 'student',
      created_at: '2026-12-29T00:00:00.000Z',
    });
    expect(missing?.interviewCredits).toBeUndefined();

    const invalid = normalizeUserProfile({
      id: 'user-23',
      interview_credits: Number.NaN,
    });
    expect(invalid?.interviewCredits).toBeUndefined();

    const zero = normalizeUserProfile({
      id: 'user-23',
      interview_credits: 0,
      is_premium: false,
    });
    expect(zero?.interviewCredits).toBe(0);
  });

  it('surfaces sessionCountResponse.error in useProfileStore instead of substituting 0 completed sessions', async () => {
    mockProfileTables({
      profileRow: {
        id: 'user-23',
        email: 'student@example.com',
        display_name: 'Student',
        role: 'student',
        interview_credits: 3,
        is_premium: false,
        created_at: '2026-12-29T00:00:00.000Z',
      },
      sessionData: null,
      sessionError: { message: 'interview_sessions read timed out' },
    });

    await useProfileStore.getState().hydrate('user-23');
    expect(useProfileStore.getState().profile).toBeNull();
    expect(useProfileStore.getState().isLoading).toBe(false);
    expect(useProfileStore.getState().error).toBe('interview_sessions read timed out');
  });

  it('rejects non-array session count data and keeps missing interview_credits undefined when read succeeds', async () => {
    mockProfileTables({
      profileRow: {
        id: 'user-23',
        email: 'student@example.com',
        display_name: 'Student',
        role: 'student',
        created_at: '2026-12-29T00:00:00.000Z',
      },
      sessionData: null,
      sessionError: null,
    });

    await useProfileStore.getState().hydrate('user-23');
    expect(useProfileStore.getState().profile).toBeNull();
    expect(useProfileStore.getState().error).toContain('completed interview count');

    mockProfileTables({
      profileRow: {
        id: 'user-23',
        email: 'student@example.com',
        display_name: 'Student',
        role: 'student',
        created_at: '2026-12-29T00:00:00.000Z',
      },
      sessionData: [{ id: 'intv_1', status: 'completed', config: { type: 'voice' } }],
      sessionError: null,
    });

    await useProfileStore.getState().hydrate('user-23');
    expect(useProfileStore.getState().profile?.interviewCredits).toBeUndefined();
    expect(useProfileStore.getState().profile?.interviewCount).toBe(1);
  });

  it('resets useProfileStore during signOut so a previous account balance never flashes', async () => {
    useProfileStore.setState({
      profile: {
        id: 'user-prev',
        email: 'prev@example.com',
        displayName: 'Prev',
        role: 'student',
        createdAt: '2026-12-29T00:00:00.000Z',
        targetLocations: [],
        skills: [],
        projects: [],
        interviewCredits: 2,
        isPremium: false,
      },
    });
    useAuthStore.setState({
      user: useProfileStore.getState().profile,
      isPreview: false,
      isGuest: false,
    });

    await useAuthStore.getState().signOut();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useProfileStore.getState().profile).toBeNull();
  });

  it('renders loading and unavailable credit states in TopHeader without falling back to 3', () => {
    useProfileStore.setState({ profile: null, isLoading: true, error: null });
    const { rerender } = render(React.createElement(TopHeader));
    expect(screen.getByTestId('interview-credits-counter')).toHaveTextContent('Checking credits...');
    expect(screen.getByTestId('interview-credits-counter')).not.toHaveTextContent('3 interviews left');

    useProfileStore.setState({ profile: null, isLoading: false, error: 'read failed' });
    rerender(React.createElement(TopHeader));
    expect(screen.getByTestId('interview-credits-counter')).toHaveTextContent('Credits unavailable');
    expect(screen.getByTestId('interview-credits-counter')).not.toHaveTextContent('3 interviews left');

    useProfileStore.setState({
      profile: {
        id: 'user-23',
        email: 'student@example.com',
        displayName: 'Student',
        role: 'student',
        createdAt: '2026-12-29T00:00:00.000Z',
        targetLocations: [],
        skills: [],
        projects: [],
        interviewCredits: 0,
        isPremium: false,
      },
      isLoading: false,
      error: null,
    });
    rerender(React.createElement(TopHeader));
    expect(screen.getByTestId('interview-credits-counter')).toHaveTextContent('0 interviews left');

    useProfileStore.setState({
      profile: {
        id: 'user-23',
        email: 'student@example.com',
        displayName: 'Student',
        role: 'student',
        createdAt: '2026-12-29T00:00:00.000Z',
        targetLocations: [],
        skills: [],
        projects: [],
        interviewCredits: 1,
        isPremium: false,
      },
    });
    rerender(React.createElement(TopHeader));
    expect(screen.getByTestId('interview-credits-counter')).toHaveTextContent('1 interview left');
  });

  it('preserves remainingCredits in parseLiveKitSessionResponse including 0 and omits invalid values', () => {
    const base = {
      token: 'header.payload.signature',
      roomName: 'interview_user_23',
      interviewId: 'intv_23',
      serverUrl: 'wss://hireable.livekit.cloud',
    };

    expect(parseLiveKitSessionResponse({ ...base, remainingCredits: 0 }, base.serverUrl)).toEqual({
      ...base,
      remainingCredits: 0,
    });
    expect(parseLiveKitSessionResponse({ ...base, remainingCredits: 2 }, base.serverUrl)).toEqual({
      ...base,
      remainingCredits: 2,
    });
    const omitted = parseLiveKitSessionResponse({ ...base, remainingCredits: 'invalid' }, base.serverUrl);
    expect(Object.prototype.hasOwnProperty.call(omitted, 'remainingCredits')).toBe(false);
  });
});
