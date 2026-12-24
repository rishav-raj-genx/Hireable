import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_PASSWORD_LENGTH,
  NEUTRAL_RESET_CONFIRMATION,
  UNCONFIGURED_RESET_MESSAGE,
  isRecoverableServiceError,
  isValidEmailFormat,
  validateNewPassword,
} from '@/lib/password-reset';

const replaceMock = vi.fn();
const refreshMock = vi.fn();
const resetPasswordForEmailMock = vi.fn();
const updateUserMock = vi.fn();
const getSessionMock = vi.fn();
const unsubscribeMock = vi.fn();
const onAuthStateChangeMock = vi.fn();
const toastInfoMock = vi.fn();
const toastErrorMock = vi.fn();
const toastSuccessMock = vi.fn();
let mockConfigured = true;
let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), refresh: refreshMock }),
  useSearchParams: () => mockSearchParams,
}));

vi.mock('@/lib/supabase-client', () => ({
  get isSupabaseConfigured() {
    return mockConfigured;
  },
  supabase: {
    auth: {
      resetPasswordForEmail: (...args: unknown[]) => resetPasswordForEmailMock(...args),
      updateUser: (...args: unknown[]) => updateUserMock(...args),
      getSession: (...args: unknown[]) => getSessionMock(...args),
      onAuthStateChange: (...args: unknown[]) => onAuthStateChangeMock(...args),
    },
  },
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    info: (...args: unknown[]) => toastInfoMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    success: (...args: unknown[]) => toastSuccessMock(...args),
  },
}));

afterEach(() => {
  cleanup();
});

describe('H-001 (#1): Password reset helpers', () => {
  it('validates email syntax and new password rules', () => {
    expect(isValidEmailFormat('student@college.edu')).toBe(true);
    expect(isValidEmailFormat('not-an-email')).toBe(false);
    expect(isValidEmailFormat('   ')).toBe(false);

    expect(validateNewPassword('', '')).toBe('Please enter a new password.');
    expect(validateNewPassword('short', 'short')).toContain(`${MIN_PASSWORD_LENGTH}`);
    expect(validateNewPassword('validpass1', 'different1')).toBe('Passwords do not match.');
    expect(validateNewPassword('validpass1', 'validpass1')).toBeNull();
  });

  it('distinguishes rate-limit/network errors from user-lookup errors', () => {
    expect(isRecoverableServiceError({ status: 429 })).toBe(true);
    expect(isRecoverableServiceError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isRecoverableServiceError({ message: 'User not found' })).toBe(false);
  });
});

describe('H-001 (#1): Forgot password recovery flow in LoginForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfigured = true;
    mockSearchParams = new URLSearchParams();
    window.history.replaceState({}, '', '/auth?mode=login');
    resetPasswordForEmailMock.mockResolvedValue({ data: {}, error: null });
    updateUserMock.mockResolvedValue({ data: { user: {} }, error: null });
    getSessionMock.mockResolvedValue({ data: { session: null }, error: null });
    onAuthStateChangeMock.mockReturnValue({
      data: { subscription: { unsubscribe: unsubscribeMock } },
    });
  });

  it('opens a real recovery request calling resetPasswordForEmail instead of a stub toast', async () => {
    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'student@college.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));

    expect(screen.getByLabelText(/recovery email address/i)).toHaveValue('student@college.edu');
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await vi.waitFor(() => {
      expect(resetPasswordForEmailMock).toHaveBeenCalledWith('student@college.edu', {
        redirectTo: `${window.location.origin}/auth/reset-password`,
      });
    });

    expect(await screen.findByRole('status')).toHaveTextContent(NEUTRAL_RESET_CONFIRMATION);
  });

  it('rejects invalid email addresses before calling Supabase', async () => {
    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.change(screen.getByLabelText(/recovery email address/i), {
      target: { value: 'bad-email' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Please enter a valid email address.');
    expect(resetPasswordForEmailMock).not.toHaveBeenCalled();
  });

  it('returns neutral confirmation even if Supabase reports user-not-found', async () => {
    resetPasswordForEmailMock.mockResolvedValue({
      data: {},
      error: { message: 'User not found', code: 'user_not_found' },
    });

    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.change(screen.getByLabelText(/recovery email address/i), {
      target: { value: 'missing@college.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(NEUTRAL_RESET_CONFIRMATION);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows rate-limit errors via getAuthErrorMessage', async () => {
    resetPasswordForEmailMock.mockResolvedValue({
      data: {},
      error: { status: 429, message: 'rate limit exceeded' },
    });

    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.change(screen.getByLabelText(/recovery email address/i), {
      target: { value: 'student@college.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many authentication attempts. Wait a moment and try again.',
    );
  });

  it('guards against unconfigured Supabase without calling resetPasswordForEmail', async () => {
    mockConfigured = false;
    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.change(screen.getByLabelText(/recovery email address/i), {
      target: { value: 'student@college.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(UNCONFIGURED_RESET_MESSAGE);
    expect(resetPasswordForEmailMock).not.toHaveBeenCalled();
  });

  it('returns cleanly to Sign In view when clicking Back to Sign In', async () => {
    const { LoginForm } = await import('@/components/auth/LoginForm');
    render(React.createElement(LoginForm, { isSignUp: false, isStaff: false }));

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    fireEvent.click(screen.getByRole('button', { name: /back to sign in/i }));

    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
  });
});

describe('H-001 (#1): /auth/reset-password route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfigured = true;
    mockSearchParams = new URLSearchParams();
    window.history.replaceState({}, '', '/auth/reset-password');
    updateUserMock.mockResolvedValue({ data: { user: {} }, error: null });
    getSessionMock.mockResolvedValue({ data: { session: null }, error: null });
    onAuthStateChangeMock.mockReturnValue({
      data: { subscription: { unsubscribe: unsubscribeMock } },
    });
  });

  it('provides an /auth/reset-password route', () => {
    const routePath = path.resolve(__dirname, '../app/auth/reset-password/page.tsx');
    expect(fs.existsSync(routePath)).toBe(true);
  });

  it('shows non-crashing setup notice when Supabase is unconfigured', async () => {
    mockConfigured = false;
    const { default: ResetPasswordPage } = await import('@/app/auth/reset-password/page');
    render(React.createElement(ResetPasswordPage));

    expect(await screen.findByRole('alert')).toHaveTextContent(UNCONFIGURED_RESET_MESSAGE);
    expect(getSessionMock).not.toHaveBeenCalled();
  });

  it('shows invalid/expired retry message when no recovery session exists', async () => {
    const { default: ResetPasswordPage } = await import('@/app/auth/reset-password/page');
    render(React.createElement(ResetPasswordPage));

    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid or has expired/i);
    expect(screen.getByRole('link', { name: /back to sign in/i })).toHaveAttribute(
      'href',
      '/auth?mode=login',
    );
  });

  it('validates password rules and updates password for a valid recovery session', async () => {
    getSessionMock.mockResolvedValue({
      data: { session: { user: { id: 'u-1' } } },
      error: null,
    });
    const { default: ResetPasswordPage } = await import('@/app/auth/reset-password/page');
    render(React.createElement(ResetPasswordPage));

    const newPwd = await screen.findByLabelText(/^new password$/i);
    const confirmPwd = screen.getByLabelText(/confirm new password/i);

    fireEvent.change(newPwd, { target: { value: 'short' } });
    fireEvent.change(confirmPwd, { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 8 characters/i);
    expect(updateUserMock).not.toHaveBeenCalled();

    fireEvent.change(newPwd, { target: { value: 'NewStrongPass9!' } });
    fireEvent.change(confirmPwd, { target: { value: 'Mismatch9!' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not match/i);
    expect(updateUserMock).not.toHaveBeenCalled();

    fireEvent.change(confirmPwd, { target: { value: 'NewStrongPass9!' } });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await vi.waitFor(() => {
      expect(updateUserMock).toHaveBeenCalledWith({ password: 'NewStrongPass9!' });
    });
    expect(toastSuccessMock).toHaveBeenCalled();
    expect(replaceMock).toHaveBeenCalledWith('/auth?mode=login');
  });
});
