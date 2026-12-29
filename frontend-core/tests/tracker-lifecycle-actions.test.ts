import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JobApplication } from '@/types';

const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
);

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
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
    'aria-label'?: string;
  }) => React.createElement('a', { href, className, ...rest }, children),
}));

import { ApplicationKanban } from '@/components/jobs/application-kanban';
import ApplicationsCompatibilityPage from '@/app/(student)/applications/page';
import { buildPracticeInterviewHref, isClosedPostingStatus } from '@/lib/applications';
import { normalizeApplicationStatus } from '@/lib/data-adapters';
import { statusAppliedAt } from '@/stores/application-store';

function makeApplication(overrides: Partial<JobApplication> = {}): JobApplication {
  return {
    id: 'app-1',
    userId: 'student-1',
    jobId: 'job-123',
    company: 'Acme Corp',
    jobTitle: 'Backend Engineer',
    status: 'applied',
    applicationDate: '2026-10-20',
    followUpDate: '2026-10-25',
    notes: 'Referred by Alex; ask about on-call rotation',
    jobPostingUrl: 'https://acme.example.com/jobs/123',
    createdAt: '2026-10-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('Issue #84: Tracker lifecycle actions and route parity', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('supports withdrawn/archived statuses and avoids fabricating applied_at dates', () => {
    expect(normalizeApplicationStatus('withdrawn')).toBe('withdrawn');
    expect(normalizeApplicationStatus('archived')).toBe('archived');
    expect(statusAppliedAt('withdrawn', '')).toBeNull();
    expect(statusAppliedAt('archived', '')).toBeNull();
    expect(isClosedPostingStatus('closed')).toBe(true);
    expect(isClosedPostingStatus('retired')).toBe(true);
    expect(isClosedPostingStatus('unpublished')).toBe(true);
    expect(isClosedPostingStatus('published')).toBe(false);
  });

  it('renders notes, closed-posting badge, and tailored practice interview link on cards', () => {
    const app = makeApplication();
    render(
      React.createElement(ApplicationKanban, {
        applications: [app],
        onMove: vi.fn(async () => undefined),
        onUpdate: vi.fn(async () => undefined),
        onDelete: vi.fn(async () => undefined),
        closedJobIds: new Set(['job-123']),
      }),
    );

    expect(screen.getByText('Referred by Alex; ask about on-call rotation')).toBeInTheDocument();
    expect(screen.getByText('Posting closed')).toBeInTheDocument();

    const practiceLink = screen.getByRole('link', {
      name: 'Practice interview for Backend Engineer at Acme Corp',
    });
    expect(practiceLink).toHaveAttribute('href', buildPracticeInterviewHref(app));
    expect(practiceLink.getAttribute('href')).toContain('/dashboard/interview?');
    expect(practiceLink.getAttribute('href')).toContain('role=Backend+Engineer');
    expect(practiceLink.getAttribute('href')).toContain('company=Acme+Corp');
    expect(practiceLink.getAttribute('href')).toContain('jobId=job-123');
  });

  it('allows editing notes/dates, clearing follow-up date, and saving updates', async () => {
    const app = makeApplication();
    const onUpdate = vi.fn(async () => undefined);

    render(
      React.createElement(ApplicationKanban, {
        applications: [app],
        onMove: vi.fn(async () => undefined),
        onUpdate,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit Backend Engineer at Acme Corp' }));
    expect(screen.getByRole('dialog', { name: 'Edit Application' })).toBeInTheDocument();

    const notesInput = screen.getByLabelText(/^notes$/i) as HTMLTextAreaElement;
    expect(notesInput.value).toBe('Referred by Alex; ask about on-call rotation');
    fireEvent.change(notesInput, { target: { value: 'Phone screen scheduled Tuesday' } });

    const appliedInput = screen.getByLabelText(/date applied/i);
    fireEvent.change(appliedInput, { target: { value: '2026-10-22' } });

    fireEvent.click(screen.getByRole('button', { name: 'Clear follow-up date' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update Application' }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith('app-1', {
        company: 'Acme Corp',
        jobTitle: 'Backend Engineer',
        jobPostingUrl: 'https://acme.example.com/jobs/123',
        status: 'applied',
        applicationDate: '2026-10-22',
        followUpDate: undefined,
        notes: 'Phone screen scheduled Tuesday',
      });
    });
  });

  it('supports withdraw, archive, undo move, restore, and delete confirmation with error handling', async () => {
    const activeApp = makeApplication({ id: 'app-1', status: 'applied' });
    const archivedApp = makeApplication({
      id: 'app-2',
      jobId: undefined,
      company: 'Old Co',
      jobTitle: 'Junior Dev',
      status: 'archived',
      notes: 'Role closed early',
    });

    const onMove = vi.fn(async () => undefined);
    const onDelete = vi.fn(async () => {
      throw new Error('Delete blocked by network error');
    });

    render(
      React.createElement(ApplicationKanban, {
        applications: [activeApp, archivedApp],
        onMove,
        onDelete,
      }),
    );

    // Withdraw active app and undo
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw Backend Engineer at Acme Corp' }));
    await waitFor(() => expect(onMove).toHaveBeenCalledWith('app-1', 'withdrawn'));

    const undoButton = await screen.findByRole('button', { name: /undo move/i });
    fireEvent.click(undoButton);
    await waitFor(() => expect(onMove).toHaveBeenLastCalledWith('app-1', 'applied'));

    // Expand withdrawn & archived section and restore archived card
    const toggle = screen.getByRole('button', { name: /withdrawn & archived/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Junior Dev')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Restore Junior Dev at Old Co' }));
    await waitFor(() => expect(onMove).toHaveBeenLastCalledWith('app-2', 'saved'));

    // Confirmed delete surfaces error cleanly without crashing
    fireEvent.click(screen.getByRole('button', { name: 'Delete Backend Engineer at Acme Corp' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Backend Engineer at Acme Corp' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('app-1'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Delete blocked by network error');
  });

  it('redirects /applications to /dashboard/tracker for route parity', () => {
    expect(() => ApplicationsCompatibilityPage()).toThrow('REDIRECT:/dashboard/tracker');
    expect(redirectMock).toHaveBeenCalledWith('/dashboard/tracker');
  });
});
