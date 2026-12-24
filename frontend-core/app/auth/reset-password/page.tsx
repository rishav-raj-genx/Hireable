'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, ArrowRight, Eye, EyeOff, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '@/lib/supabase-client';
import { getAuthErrorMessage } from '@/lib/auth-errors';
import {
  MIN_PASSWORD_LENGTH,
  UNCONFIGURED_RESET_MESSAGE,
  validateNewPassword,
} from '@/lib/password-reset';
import { toast } from '@/lib/toast';

type RecoveryStatus = 'checking' | 'ready' | 'invalid' | 'unconfigured';

function hasExpiredErrorInUrl(searchParams: URLSearchParams): boolean {
  if (searchParams.get('error') || searchParams.get('error_code')) return true;
  if (typeof window !== 'undefined' && window.location.hash) {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    if (hashParams.get('error') || hashParams.get('error_code')) return true;
  }
  return false;
}

function ResetPasswordContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [status, setStatus] = useState<RecoveryStatus>(
    isSupabaseConfigured ? 'checking' : 'unconfigured',
  );
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setStatus('unconfigured');
      return;
    }

    if (hasExpiredErrorInUrl(searchParams)) {
      setStatus('invalid');
      return;
    }

    let active = true;
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_IN' && session)) {
        setStatus('ready');
      }
    });

    const verifySession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!active) return;
        if (error || !data.session) {
          setStatus('invalid');
          return;
        }
        setStatus('ready');
      } catch {
        if (active) setStatus('invalid');
      }
    };

    void verifySession();

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUpdating) return;

    const validationError = validateNewPassword(password, confirmPassword);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    if (!isSupabaseConfigured) {
      setStatus('unconfigured');
      return;
    }

    setIsUpdating(true);
    setFormError(null);

    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        const message = getAuthErrorMessage(error, 'password_update');
        setFormError(message);
        toast.error(message);
        return;
      }

      toast.success('Password updated. You can now sign in with your new password.');
      router.replace('/auth?mode=login');
      router.refresh();
    } catch (err: unknown) {
      const message = getAuthErrorMessage(err, 'password_update');
      setFormError(message);
      toast.error(message);
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#1a1310] px-4 py-12 text-stone-200">
      <div className="w-full max-w-md rounded-2xl border border-stone-800 bg-[#28201E] p-7 shadow-lg shadow-black/50 sm:p-9">
        <div className="mb-6">
          <div className="inline-flex items-center gap-1.5 rounded border border-stone-700 bg-stone-800 px-2.5 py-0.5 font-mono text-xs uppercase tracking-wider text-stone-300">
            <ShieldCheck className="h-3.5 w-3.5 text-[#D93829]" />
            <span>Password Recovery</span>
          </div>
          <h1 className="mt-3 font-[var(--font-display)] text-2xl font-bold tracking-tight text-stone-100">
            Set a new password
          </h1>
        </div>

        {status === 'checking' && (
          <div className="flex items-center gap-2 py-4 text-sm text-stone-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Verifying recovery link…</span>
          </div>
        )}

        {status === 'unconfigured' && (
          <div className="space-y-4">
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-900/60 bg-amber-950/30 px-3.5 py-3 text-xs text-amber-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{UNCONFIGURED_RESET_MESSAGE}</span>
            </div>
            <Link
              href="/auth?mode=login"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-400 transition-colors hover:text-stone-200"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Sign In</span>
            </Link>
          </div>
        )}

        {status === 'invalid' && (
          <div className="space-y-4">
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-900/60 bg-red-950/30 px-3.5 py-3 text-xs text-red-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>
                This password reset link is invalid or has expired. Return to sign in and request a new recovery link.
              </span>
            </div>
            <Link
              href="/auth?mode=login"
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 font-[var(--font-display)] text-xs font-semibold text-white transition-colors hover:bg-red-700"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back to Sign In</span>
            </Link>
          </div>
        )}

        {status === 'ready' && (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <p className="text-xs text-stone-400">
              Choose a new password with at least {MIN_PASSWORD_LENGTH} characters.
            </p>

            <div>
              <label htmlFor="new-password" className="mb-1.5 block text-xs font-medium text-stone-300">
                New password
              </label>
              <div className="relative">
                <input
                  id="new-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  className="h-11 w-full rounded-lg border border-stone-800 bg-stone-900/90 px-3.5 pl-10 pr-10 text-sm text-stone-100 outline-none transition-colors placeholder:text-stone-500 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
                  placeholder="••••••••"
                />
                <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-stone-500" />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3.5 top-3.5 text-stone-500 hover:text-stone-300"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="confirm-password" className="mb-1.5 block text-xs font-medium text-stone-300">
                Confirm new password
              </label>
              <div className="relative">
                <input
                  id="confirm-password"
                  name="confirmPassword"
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  className="h-11 w-full rounded-lg border border-stone-800 bg-stone-900/90 px-3.5 pl-10 text-sm text-stone-100 outline-none transition-colors placeholder:text-stone-500 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
                  placeholder="••••••••"
                />
                <Lock className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-stone-500" />
              </div>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-red-900/50 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-300"
              >
                {formError}
              </div>
            )}

            <button
              type="submit"
              disabled={isUpdating}
              aria-busy={isUpdating}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 font-[var(--font-display)] text-xs font-semibold text-white shadow-md shadow-red-950/40 transition-colors hover:bg-red-700 active:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isUpdating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Updating password…</span>
                </>
              ) : (
                <>
                  <span>Update Password</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#1a1310]" />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
