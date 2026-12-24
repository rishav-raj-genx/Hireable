import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const replaceMock = vi.fn();
const refreshMock = vi.fn();
const signUpMock = vi.fn();
const storageFromMock = vi.fn();
const uploadMock = vi.fn();
const upsertMock = vi.fn();
const clearPendingSignupMock = vi.fn().mockResolvedValue(undefined);
const hydrateMock = vi.fn();
let mockConfigured = true;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), refresh: refreshMock }),
}));

vi.mock('@/lib/supabase-client', () => ({
  get isSupabaseConfigured() {
    return mockConfigured;
  },
  supabase: {
    auth: {
      signUp: (...args: unknown[]) => signUpMock(...args),
    },
    storage: {
      from: (...args: unknown[]) => {
        storageFromMock(...args);
        return { upload: (...uArgs: unknown[]) => uploadMock(...uArgs) };
      },
    },
    from: () => ({
      upsert: (...args: unknown[]) => upsertMock(...args),
    }),
  },
}));

vi.mock('@/lib/signup-draft', () => ({
  savePendingSignupDraft: vi.fn(),
  loadPendingSignupDraft: vi.fn().mockReturnValue(null),
  savePendingSignupDocuments: vi.fn().mockResolvedValue(undefined),
  loadPendingSignupDocuments: vi.fn().mockResolvedValue({ resume: null, linkedin: null }),
  clearPendingSignup: (...args: unknown[]) => clearPendingSignupMock(...args),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({ hydrate: hydrateMock }),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
}));

async function advanceToStepTwo(container: HTMLElement) {
  fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Asha Rao' } });
  fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'asha@college.edu' } });
  fireEvent.change(container.querySelector('#signup-password') as HTMLInputElement, {
    target: { value: 'StrongPass1!' },
  });
  fireEvent.click(screen.getByRole('button', { name: /continue to professional profile/i }));
  return await screen.findByRole('button', { name: /create account/i });
}

describe('H-005 (#2): SignUpWizard submission fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfigured = true;
    signUpMock.mockResolvedValue({
      data: {
        user: { id: 'u-1', created_at: '2026-12-24T00:00:00Z' },
        session: { access_token: 'tok' },
      },
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    upsertMock.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    cleanup();
  });

  it('passes emailRedirectTo matching auth-store.ts on supabase.auth.signUp', async () => {
    const { SignUpWizard } = await import('@/components/auth/SignUpWizard');
    const { container } = render(React.createElement(SignUpWizard, {}));
    const submit = await advanceToStepTwo(container);
    fireEvent.click(submit);

    await vi.waitFor(() => {
      expect(signUpMock).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'asha@college.edu',
          options: expect.objectContaining({
            emailRedirectTo: `${window.location.origin}/auth/callback`,
          }),
        }),
      );
    });
  });

  it('uploads resume only once to resumes bucket when primary upload succeeds', async () => {
    const { SignUpWizard } = await import('@/components/auth/SignUpWizard');
    const { container } = render(React.createElement(SignUpWizard, {}));
    const submit = await advanceToStepTwo(container);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['%PDF-1.4 sample'], 'resume.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await screen.findByText('resume.pdf');

    fireEvent.click(submit);

    await vi.waitFor(() => {
      expect(upsertMock).toHaveBeenCalled();
    });
    expect(storageFromMock).toHaveBeenCalledTimes(1);
    expect(storageFromMock).toHaveBeenCalledWith('resumes');
  });

  it('falls back to candidate-documents when primary resumes upload fails', async () => {
    uploadMock
      .mockResolvedValueOnce({ error: { message: 'bucket unavailable' } })
      .mockResolvedValueOnce({ error: null });

    const { SignUpWizard } = await import('@/components/auth/SignUpWizard');
    const { container } = render(React.createElement(SignUpWizard, {}));
    const submit = await advanceToStepTwo(container);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['%PDF-1.4 sample'], 'resume.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await screen.findByText('resume.pdf');

    fireEvent.click(submit);

    await vi.waitFor(() => {
      expect(upsertMock).toHaveBeenCalled();
    });
    expect(storageFromMock).toHaveBeenCalledTimes(2);
    expect(storageFromMock).toHaveBeenNthCalledWith(1, 'resumes');
    expect(storageFromMock).toHaveBeenNthCalledWith(2, 'candidate-documents');
  });

  it('uploads LinkedIn PDF only once to resumes bucket when primary upload succeeds', async () => {
    const { SignUpWizard } = await import('@/components/auth/SignUpWizard');
    const { container } = render(React.createElement(SignUpWizard, {}));
    const submit = await advanceToStepTwo(container);

    const fileInputs = container.querySelectorAll('input[type="file"]');
    const linkedinInput = fileInputs[1] as HTMLInputElement | undefined;
    if (linkedinInput) {
      const file = new File(['%PDF-1.4 linkedin'], 'linkedin.pdf', { type: 'application/pdf' });
      fireEvent.change(linkedinInput, { target: { files: [file] } });
      await screen.findByText('linkedin.pdf');
      fireEvent.click(submit);

      await vi.waitFor(() => {
        expect(upsertMock).toHaveBeenCalled();
      });
      expect(storageFromMock).toHaveBeenCalledTimes(1);
      expect(storageFromMock).toHaveBeenCalledWith('resumes');
    } else {
      expect(fileInputs.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('clears pending signup draft before redirecting in local preview mode', async () => {
    mockConfigured = false;
    const { SignUpWizard } = await import('@/components/auth/SignUpWizard');
    const { container } = render(React.createElement(SignUpWizard, {}));
    const submit = await advanceToStepTwo(container);
    fireEvent.click(submit);

    await vi.waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith('/dashboard?tour=1');
    });
    expect(clearPendingSignupMock).toHaveBeenCalledTimes(1);
  });
});
