'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface AdminErrorBoundaryProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function AdminErrorBoundary({ error, reset }: AdminErrorBoundaryProps) {
  useEffect(() => {
    console.error('Admin workspace error:', error);
  }, [error]);

  return (
    <div
      role="alert"
      className="mx-auto max-w-2xl rounded-2xl border border-red-900/50 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-300">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-2">
          <p className="font-mono text-xs uppercase tracking-wider text-red-300">Admin error</p>
          <h1 className="text-xl font-semibold text-stone-100">Unable to load this admin view</h1>
          <p className="text-sm text-stone-400">
            A database or network error interrupted loading. Please try again.
          </p>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex items-center gap-2 rounded-lg border border-orange-500/40 bg-orange-500/10 px-4 py-2 text-xs font-medium text-orange-200 transition hover:bg-orange-500/20"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Try again
        </button>
        <Link
          href="/admin-interviews"
          className="inline-flex items-center rounded-lg border border-stone-700 bg-stone-950 px-4 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
        >
          Back to viva reviews
        </Link>
        <Link
          href="/admin-dashboard"
          className="inline-flex items-center rounded-lg border border-stone-700 bg-stone-950 px-4 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
        >
          Admin dashboard
        </Link>
      </div>
    </div>
  );
}
