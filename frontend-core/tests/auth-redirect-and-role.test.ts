import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GET as callbackGet } from '@/app/auth/callback/route';
import AuthPage from '@/app/auth/page';
import { LoginForm } from '@/components/auth/LoginForm';
import { getAuthRedirectErrorMessage } from '@/lib/auth-errors';
import { safeInternalPath } from '@/lib/auth-routing';
import type { UserProfile } from '@/types';

const mockReplace = vi.fn();
const mockRefresh = vi.fn();
const mockSearchParamsGet = vi.fn<(key: string) => string | null>(() => null);
const mockExchangeCodeForSession = vi.fn();
const mockSignIn = vi.fn();
const mockClearError = vi.fn();
const mockSignOut = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
const mockToastInfo = vi.fn();

let mockStoreState: {
  user: UserProfile | null;
  isLoading: boolean;
  error: string | null;
  signIn: typeof mockSignIn;
  clearError: typeof mockClearError;
  signOut: typeof mockSignOut;
} = {
  user: null,
  isLoading: false,
  error: null,
  signIn: mockSignIn,
  clearError: mockClearError,
  signOut: mockSignOut,
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    refresh: mockRefresh,
  }),
  useSearchParams: () => ({
    get: mockSearchParamsGet,
  }),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    getAll: () => [],
    set: vi.fn(),
  })),
}));

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
    },
  })),
}));

vi.mock('@/stores/auth-store', () => {
  const hook = Object.assign(
    (selector?: (state: typeof mockStoreState) => unknown) =>
      selector ? selector(mockStoreState) : mockStoreState,
    {
      getState: () => mockStoreState,
    }
  );
  return { useAuthStore: hook };
});

vi.mock('@/lib/toast', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    info: (...args: unknown[]) => mockToastInfo(...args),
  },
}));

function buildUser(overrides: Partial<UserProfile>): UserProfile {
  return {
    id: 'user-1',
    email: 'student@college.edu',
    displayName: 'Test User',
    role: 'student',
    createdAt: '2026-01-01T00:00:00.000Z',
    targetLocations: [],
    skills: [],
    projects: [],
    onboardingCompletedAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('auth callback next validation', () => {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    mockExchangeCodeForSession.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
  });

  it('rejects @evil.com/, //evil.com, https://evil.com, and /\\evil.com', async () => {
    for (const next of ['@evil.com/', '//evil.com', 'https://evil.com', '/\\evil.com']) {
      expect(safeInternalPath(next)).toBeNull();
      const request = new Request(
        `http://127.0.0.1:3000/auth/callback?code=valid-code&next=${encodeURIComponent(next)}`,
        { headers: { host: '127.0.0.1:3000' } }
      );
      const response = await callbackGet(request);
      expect(response.status).toBe(307);
      expect(response.headers.get('location')).toBe('http://127.0.0.1:3000/dashboard');
    }
  });

  it('preserves valid relative next paths with query strings', async () => {
    const request = new Request(
      'http://127.0.0.1:3000/auth/callback?code=valid-code&next=%2Fjobs%3Ftab%3Dtracker',
      { headers: { host: '127.0.0.1:3000' } }
    );
    const response = await callbackGet(request);
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://127.0.0.1:3000/jobs?tab=tracker');
  });

  it('redirects to /auth?error=could_not_authenticate when code exchange fails', async () => {
    mockExchangeCodeForSession.mockResolvedValue({ error: new Error('Invalid code') });
    const request = new Request(
      'http://127.0.0.1:3000/auth/callback?code=bad-code&next=%2Fjobs',
      { headers: { host: '127.0.0.1:3000' } }
    );
    const response = await callbackGet(request);
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://127.0.0.1:3000/auth?error=could_not_authenticate'
    );
  });
});

describe('/auth page error display and redirect sanitization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState = {
      user: null,
      isLoading: false,
      error: null,
      signIn: mockSignIn,
      clearError: mockClearError,
      signOut: mockSignOut,
    };
  });

  afterEach(() => {
    cleanup();
  });

  it('maps callback error codes without echoing raw untrusted error strings', () => {
    expect(getAuthRedirectErrorMessage('could_not_authenticate')).toContain('failed');
    expect(getAuthRedirectErrorMessage('unknown_raw_value')).toBe(
      'Authentication failed. Please try signing in again.'
    );
    expect(getAuthRedirectErrorMessage(null)).toBeNull();
  });

  it('renders an accessible alert when ?error=could_not_authenticate is present', () => {
    mockSearchParamsGet.mockImplementation((key: string) =>
      key === 'error' ? 'could_not_authenticate' : null
    );

    render(React.createElement(AuthPage));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/sign-in or email verification failed/i);
    expect(alert.textContent).toMatch(/try/i);
  });

  it('sanitizes unsafe redirectTo and preserves valid relative redirectTo in /auth', async () => {
    mockSignIn.mockImplementation(async () => {
      mockStoreState = {
        ...mockStoreState,
        user: buildUser({ role: 'student' }),
      };
    });

    mockSearchParamsGet.mockImplementation((key: string) =>
      key === 'redirectTo' ? '@evil.com/' : null
    );
    const { unmount } = render(React.createElement(AuthPage));
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'student@college.edu' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'secret123' },
    });
    fireEvent.submit(screen.getByLabelText('Email address').closest('form')!);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/dashboard'));
    unmount();

    mockReplace.mockClear();
    mockSearchParamsGet.mockImplementation((key: string) =>
      key === 'redirectTo' ? '/jobs?tab=tracker' : null
    );
    render(React.createElement(AuthPage));
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'student@college.edu' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'secret123' },
    });
    fireEvent.submit(screen.getByLabelText('Email address').closest('form')!);
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/jobs?tab=tracker'));
  });
});

describe('LoginForm role-based welcome and redirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState = {
      user: null,
      isLoading: false,
      error: null,
      signIn: mockSignIn,
      clearError: mockClearError,
      signOut: mockSignOut,
    };
  });

  afterEach(() => {
    cleanup();
  });

  async function submitCredentials() {
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'user@college.edu' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'secret123' },
    });
    fireEvent.submit(screen.getByLabelText('Email address').closest('form')!);
  }

  it('routes student to /dashboard with candidate welcome even when isStaff is toggled', async () => {
    mockSignIn.mockImplementation(async () => {
      mockStoreState = {
        ...mockStoreState,
        user: buildUser({ role: 'student' }),
      };
    });

    render(
      React.createElement(LoginForm, {
        isStaff: true,
        redirectTo: '/admin-interviews',
      })
    );

    await submitCredentials();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/dashboard'));
    expect(mockToastSuccess).toHaveBeenCalledWith('Welcome back to Hireable');
    expect(mockToastSuccess).not.toHaveBeenCalledWith('Welcome to Faculty & Admin Portal');
    expect(mockReplace).not.toHaveBeenCalledWith('/admin-interviews');
    expect(screen.getByText('Loading candidate workspace…')).toBeTruthy();
  });

  it('routes incomplete student with isStaff toggled via getAuthenticatedDestination', async () => {
    mockSignIn.mockImplementation(async () => {
      mockStoreState = {
        ...mockStoreState,
        user: buildUser({ role: 'student', onboardingCompletedAt: undefined }),
      };
    });

    render(
      React.createElement(LoginForm, {
        isStaff: true,
        redirectTo: '/jobs?tab=tracker',
      })
    );

    await submitCredentials();

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('/auth?mode=signup&resume=1')
    );
    expect(mockToastSuccess).toHaveBeenCalledWith('Welcome back to Hireable');
  });

  it('shows admin welcome and preserves valid admin redirect based on user role, not isStaff', async () => {
    mockSignIn.mockImplementation(async () => {
      mockStoreState = {
        ...mockStoreState,
        user: buildUser({ role: 'admin', email: 'faculty@institution.edu' }),
      };
    });

    render(
      React.createElement(LoginForm, {
        isStaff: false,
        redirectTo: '/admin-jobs?status=open',
      })
    );

    await submitCredentials();

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('/admin-jobs?status=open')
    );
    expect(mockToastSuccess).toHaveBeenCalledWith('Welcome to Faculty & Admin Portal');
    expect(screen.getByText('Loading administrative portal…')).toBeTruthy();
  });

  it('rejects non-admin or unsafe redirectTo for admin users and falls back to /admin-interviews', async () => {
    mockSignIn.mockImplementation(async () => {
      mockStoreState = {
        ...mockStoreState,
        user: buildUser({ role: 'admin', email: 'faculty@institution.edu' }),
      };
    });

    const { unmount } = render(
      React.createElement(LoginForm, {
        isStaff: true,
        redirectTo: '@evil.com/',
      })
    );
    await submitCredentials();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin-interviews'));
    unmount();

    mockReplace.mockClear();
    render(
      React.createElement(LoginForm, {
        isStaff: true,
        redirectTo: '/administrator',
      })
    );
    await submitCredentials();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/admin-interviews'));
  });
});
