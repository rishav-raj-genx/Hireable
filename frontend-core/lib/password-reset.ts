export const MIN_PASSWORD_LENGTH = 8;

export const NEUTRAL_RESET_CONFIRMATION =
  'If an account exists for that email address, a password reset link has been sent.';

export const UNCONFIGURED_RESET_MESSAGE =
  'Password recovery is unavailable because Supabase is not configured in this local environment.';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

export function getResetRedirectUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return `${window.location.origin}/auth/reset-password`;
}

export function validateNewPassword(password: string, confirmPassword: string): string | null {
  if (!password) {
    return 'Please enter a new password.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match.';
  }
  return null;
}

interface RecoveryErrorShape {
  message?: unknown;
  code?: unknown;
  status?: unknown;
}

export function isRecoverableServiceError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const details = error as RecoveryErrorShape;
  const code = typeof details.code === 'string' ? details.code.toLowerCase() : '';
  const message = typeof details.message === 'string' ? details.message.toLowerCase() : '';

  if (details.status === 429 || code.includes('rate_limit') || message.includes('rate limit')) {
    return true;
  }
  return (
    message.includes('failed to fetch')
    || message.includes('network request failed')
    || message.includes('networkerror')
    || message.includes('load failed')
  );
}
