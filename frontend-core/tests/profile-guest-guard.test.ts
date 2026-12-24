import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { SupabaseClient } from '@supabase/supabase-js';

interface MockState {
  isConfigured: boolean;
  sessionUser: { id: string; email?: string } | null;
}

const hoisted = vi.hoisted(() => {
  const state: MockState = {
    isConfigured: false,
    sessionUser: null,
  };
  const push = vi.fn();
  const replace = vi.fn();
  const getSession = vi.fn<() => Promise<{ data: { session: { user: { id: string; email?: string } } | null } }>>();
  const getSupabaseBrowserClient = vi.fn<() => SupabaseClient>();
  const hydrateAuth = vi.fn<() => void>();
  return { state, push, replace, getSession, getSupabaseBrowserClient, hydrateAuth };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: hoisted.push,
    replace: hoisted.replace,
  }),
}));

vi.mock('@/lib/supabase-client', () => {
  const proxy = new Proxy({} as SupabaseClient, {
    get: (_target, property) => {
      const client = hoisted.getSupabaseBrowserClient();
      const value: unknown = Reflect.get(client, property, client);
      return typeof value === 'function' ? value.bind(client) : value;
    },
  });

  return {
    get isSupabaseConfigured(): boolean {
      return hoisted.state.isConfigured;
    },
    getSupabaseBrowserClient: hoisted.getSupabaseBrowserClient,
    supabase: proxy,
  };
});

vi.mock('@/stores/auth-store', () => {
  const authState = {
    user: null,
    hydrate: hoisted.hydrateAuth,
  };
  const useAuthStore = Object.assign(
    <T,>(selector: (state: typeof authState) => T): T => selector(authState),
    { getState: () => authState },
  );
  return { useAuthStore };
});

vi.mock('@/stores/profile-store', () => {
  const profileState = {
    profile: null,
    readiness: null,
    isAnalyzing: false,
    hydrate: vi.fn(),
    analyze: vi.fn(),
  };
  const useProfileStore = Object.assign(
    <T,>(selector: (state: typeof profileState) => T): T => selector(profileState),
    { getState: () => profileState },
  );
  return { useProfileStore };
});

import ProfilePage from '@/app/(dashboard)/profile/page';
import DashboardProfilePage from '@/app/(dashboard)/dashboard/profile/page';

describe('ProfilePage guest preview Supabase guard (H-002 / #3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.state.isConfigured = false;
    hoisted.state.sessionUser = null;
    hoisted.getSession.mockImplementation(async () => ({
      data: {
        session: hoisted.state.sessionUser ? { user: hoisted.state.sessionUser } : null,
      },
    }));
    hoisted.getSupabaseBrowserClient.mockImplementation(() => {
      if (!hoisted.state.isConfigured) {
        throw new Error(
          'Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to frontend-core/.env.local.',
        );
      }
      return {
        auth: {
          getSession: hoisted.getSession,
        },
      } as unknown as SupabaseClient;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('does not call getSupabaseBrowserClient and renders preview mode when Supabase is not configured', () => {
    expect(() => render(React.createElement(ProfilePage))).not.toThrow();
    expect(hoisted.getSupabaseBrowserClient).not.toHaveBeenCalled();
    expect(screen.getByText('Preview Mode — You are not signed in')).toBeInTheDocument();
  });

  it('does not call getSupabaseBrowserClient and renders preview mode on /dashboard/profile re-export when unconfigured', () => {
    expect(() => render(React.createElement(DashboardProfilePage))).not.toThrow();
    expect(hoisted.getSupabaseBrowserClient).not.toHaveBeenCalled();
    expect(screen.getByText('Preview Mode — You are not signed in')).toBeInTheDocument();
  });

  it('calls getSession and hydrates auth store when Supabase is configured and a session exists', async () => {
    hoisted.state.isConfigured = true;
    hoisted.state.sessionUser = { id: 'user-123', email: 'student@example.com' };

    render(React.createElement(ProfilePage));

    await waitFor(() => {
      expect(hoisted.getSession).toHaveBeenCalledTimes(1);
      expect(hoisted.hydrateAuth).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps preview mode and does not hydrate when Supabase is configured with no session', async () => {
    hoisted.state.isConfigured = true;
    hoisted.state.sessionUser = null;

    render(React.createElement(ProfilePage));

    await waitFor(() => {
      expect(hoisted.getSession).toHaveBeenCalledTimes(1);
    });
    expect(hoisted.hydrateAuth).not.toHaveBeenCalled();
    expect(screen.getByText('Preview Mode — You are not signed in')).toBeInTheDocument();
  });
});
