import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import ExplainItTwice from '@/components/constructed/ExplainItTwice';
import { HireableLogo } from '@/components/brand/hireable-logo';

export const metadata = {
  title: 'Explain It Twice — Hireable',
  description:
    'Interactive concurrency & transaction reasoning lab: predict, replay a double-booking race condition, test repairs across all six orderings, and explain a transfer scenario.',
};

export default function ExplainItTwicePage(): JSX.Element {
  return (
    <div className="min-h-screen bg-[#1a1310] text-stone-200">
      <header className="sticky top-0 z-20 border-b border-stone-800/80 bg-[#1a1310]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[56rem] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-stone-300 transition-colors hover:bg-stone-900 hover:text-stone-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Dashboard</span>
          </Link>
          <HireableLogo size={28} />
        </div>
      </header>
      <main>
        <ExplainItTwice />
      </main>
    </div>
  );
}
