import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const pathnameState = vi.hoisted(() => ({ pathname: '/dashboard' }));

vi.mock('next/navigation', () => ({
  usePathname: () => pathnameState.pathname,
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => React.createElement('a', { href, className, ...rest }, children),
}));

import { SkipLink } from '@/components/a11y/skip-link';
import { RouteFocusManager } from '@/components/a11y/route-focus-manager';
import ExplainItTwicePage from '@/app/(dashboard)/explain-it-twice/page';

const authState = vi.hoisted(() => ({
  user: null as { id: string } | null,
  isHydrated: true,
  error: null as string | null,
  hydrate: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
}));

const profileState = vi.hoisted(() => ({
  profile: null,
  review: null,
  readiness: null,
  isAnalyzing: false,
  isLoading: false,
  error: null as string | null,
  hydrate: vi.fn(async () => undefined),
  analyze: vi.fn(async () => undefined),
}));

const applicationState = vi.hoisted(() => ({
  applications: [],
  isHydrated: true,
  error: null as string | null,
  hydrate: vi.fn(async () => undefined),
  moveApplication: vi.fn(async () => undefined),
  addApplication: vi.fn(async () => undefined),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: (selector: (state: typeof profileState) => unknown) => selector(profileState),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: (selector: (state: typeof applicationState) => unknown) => selector(applicationState),
}));

vi.mock('@/lib/tour-storage', () => ({
  isTourCompleted: () => true,
}));

vi.mock('@/lib/round-status', () => ({
  checkRound1Completed: vi.fn(async () => false),
}));

vi.mock('@/components/IntroSequence', () => ({
  IntroSequence: () => null,
}));

import DashboardHomePage from '@/app/(dashboard)/dashboard/page';

vi.stubGlobal(
  'IntersectionObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

function shellTree() {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(RouteFocusManager),
    React.createElement('main', { id: 'main-content', tabIndex: -1 }, 'content'),
  );
}

afterEach(() => {
  cleanup();
  pathnameState.pathname = '/dashboard';
});

describe('shell accessibility (issue #127)', () => {
  it('renders a skip link targeting the main landmark', () => {
    render(React.createElement(SkipLink));
    const link = screen.getByRole('link', { name: /skip to main content/i });
    expect(link).toHaveAttribute('href', '#main-content');
    expect(link.className).toContain('sr-only');
    expect(link.className).toContain('focus:not-sr-only');
  });

  it('moves focus to the main landmark on SPA route changes', () => {
    const { rerender } = render(shellTree());
    const main = document.getElementById('main-content') as HTMLElement;
    expect(document.activeElement).not.toBe(main);

    pathnameState.pathname = '/dashboard/jobs';
    rerender(shellTree());
    expect(document.activeElement).toBe(main);
  });

  it('exposes exactly one h1 on /explain-it-twice', () => {
    render(React.createElement(ExplainItTwicePage));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole('heading', { level: 1, name: /explain it twice/i }),
    ).toBeInTheDocument();
  });

  it('does not nest interactive controls inside links on /dashboard', () => {
    const { container } = render(React.createElement(DashboardHomePage));
    expect(container.querySelector('a button, a [role="button"]')).toBeNull();
    const startRound = screen.getByRole('link', { name: /start round 1/i });
    expect(startRound.tagName).toBe('A');
  });
});
