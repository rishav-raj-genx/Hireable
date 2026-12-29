import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { JobApplication } from '@/types';

const storeState = vi.hoisted(() => ({
  applications: [] as JobApplication[],
  isHydrated: true,
  error: null as string | null,
  hydrate: vi.fn(async () => undefined),
  moveApplication: vi.fn(async () => undefined),
  addApplication: vi.fn(async () => undefined),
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

vi.mock('@/lib/toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (
    selector: (state: { user: { id: string } | null }) => unknown,
  ) => selector({ user: { id: 'student-1' } }),
}));

vi.mock('@/stores/application-store', () => ({
  useApplicationStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { ApplicationKanban } from '@/components/jobs/application-kanban';
import TrackerPage from '@/app/(dashboard)/tracker/page';

const sampleApplications: JobApplication[] = [
  {
    id: 'app-1',
    userId: 'student-1',
    company: 'Acme Corp',
    jobTitle: 'Frontend Intern',
    status: 'saved',
    applicationDate: '2026-10-20T00:00:00.000Z',
    createdAt: '2026-10-20T00:00:00.000Z',
  },
  {
    id: 'app-2',
    userId: 'student-1',
    company: 'Beta Labs',
    jobTitle: 'Backend Engineer',
    status: 'applied',
    applicationDate: '2026-10-21T00:00:00.000Z',
    createdAt: '2026-10-21T00:00:00.000Z',
  },
];

describe('Tracker accessibility (#85)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState.applications = sampleApplications;
    storeState.isHydrated = true;
    storeState.error = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('gives each application card status select a unique accessible label', () => {
    render(
      React.createElement(ApplicationKanban, {
        applications: sampleApplications,
        onMove: vi.fn(async () => undefined),
      }),
    );

    expect(
      screen.getByRole('combobox', { name: 'Status for Frontend Intern at Acme Corp' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('combobox', { name: 'Status for Backend Engineer at Beta Labs' }),
    ).toBeInTheDocument();
  });

  it('wires dialog aria-labelledby, close button label, and htmlFor/id form labels', () => {
    render(React.createElement(TrackerPage));

    const openButton = screen.getByRole('button', { name: /add application/i });
    openButton.focus();
    fireEvent.click(openButton);

    const dialog = screen.getByRole('dialog', { name: 'Add New Application' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'add-application-title');

    expect(
      screen.getByRole('button', { name: 'Close add application dialog' }),
    ).toBeInTheDocument();

    expect(screen.getByLabelText(/company name/i)).toHaveAttribute('id', 'add-company');
    expect(screen.getByLabelText(/job title/i)).toHaveAttribute('id', 'add-job-title');
    expect(screen.getByLabelText(/initial stage \/ status/i)).toHaveAttribute('id', 'add-status');
    expect(screen.getByLabelText(/job posting url/i)).toHaveAttribute('id', 'add-job-url');
    expect(screen.getByLabelText(/date applied/i)).toHaveAttribute('id', 'add-applied-date');
    expect(screen.getByLabelText(/follow-up date/i)).toHaveAttribute('id', 'add-follow-up-date');
    expect(screen.getByLabelText(/^notes$/i)).toHaveAttribute('id', 'add-notes');
  });

  it('focuses the first field on open, traps Tab/Shift+Tab, dismisses on Escape, and returns focus', () => {
    render(React.createElement(TrackerPage));

    const openButton = screen.getByRole('button', { name: /add application/i });
    openButton.focus();
    fireEvent.click(openButton);

    const companyInput = screen.getByLabelText(/company name/i);
    expect(document.activeElement).toBe(companyInput);

    const closeButton = screen.getByRole('button', { name: 'Close add application dialog' });
    const submitButton = screen.getByRole('button', { name: 'Save Application' });

    // Forward Tab from last focusable wraps to first focusable (close button)
    submitButton.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(closeButton);

    // Reverse Tab from first focusable wraps to last focusable (submit button)
    closeButton.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(submitButton);

    // Escape closes modal and restores focus to opener
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(openButton);
  });

  it('restores focus to opener when dismissed via the close button and still traps focus if escaped outside', () => {
    render(React.createElement(TrackerPage));

    const openButton = screen.getByRole('button', { name: /add application/i });
    openButton.focus();
    fireEvent.click(openButton);

    const closeButton = screen.getByRole('button', { name: 'Close add application dialog' });
    const companyInput = screen.getByLabelText(/company name/i);
    companyInput.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(closeButton);

    fireEvent.click(closeButton);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(openButton);
  });
});
