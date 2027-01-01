'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, BriefcaseBusiness, FileCheck2, Mic2 } from 'lucide-react';
import { HireableLogo } from '@/components/brand/hireable-logo';
import { IntroSequence } from '@/components/IntroSequence';
import { SkipLink } from '@/components/a11y/skip-link';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/stores/auth-store';
import { isTourCompleted } from '@/lib/tour-storage';

export default function Home() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const isHydrated = useAuthStore((state) => state.isHydrated);
  const hydrate = useAuthStore((state) => state.hydrate);
  const [showIntro, setShowIntro] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    if (!isHydrated) {
      hydrate();
    }
  }, [hydrate, isHydrated]);

  useEffect(() => {
    if (!mounted) return;

    const completed = isTourCompleted({
      userId: user?.id,
      onboardingCompletedAt: user?.onboardingCompletedAt,
    });

    if (completed) {
      router.replace('/dashboard');
    }
  }, [mounted, router, user]);

  if (!mounted) {
    return (
      <div className="min-h-screen bg-[#1a1310]">
        <h1 className="sr-only">Prepare with evidence, not guesswork.</h1>
      </div>
    );
  }

  return (
    <>
    <SkipLink />
    <main id="main-content" tabIndex={-1} className="flex min-h-screen items-center justify-center bg-[#1a1310] px-6 py-16 text-stone-200">
      <div className="w-full max-w-3xl rounded-2xl border border-[#382D2A] bg-[#28201E] p-8 shadow-lg shadow-black/40 sm:p-10">
        <div className="flex items-center gap-3">
          <HireableLogo size={36} priority />
          <span className="font-display text-lg font-bold tracking-tight text-stone-100">
            Hireable
          </span>
        </div>

        <h1 className="mt-6 font-display text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
          Prepare with evidence, not guesswork.
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-stone-400">
          Review your resume and profile signals, practice two-round mock interviews, and track real openings in one workspace.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-[#382D2A] bg-[#1a1310] p-4">
            <FileCheck2 className="h-4 w-4 text-orange-400" aria-hidden="true" />
            <h2 className="mt-2.5 text-sm font-semibold text-stone-100">Profile audit</h2>
            <p className="mt-1 text-xs text-stone-400">
              Evidence-backed feedback on resume, projects, and links.
            </p>
          </div>
          <div className="rounded-xl border border-[#382D2A] bg-[#1a1310] p-4">
            <Mic2 className="h-4 w-4 text-red-400" aria-hidden="true" />
            <h2 className="mt-2.5 text-sm font-semibold text-stone-100">Mock interviews</h2>
            <p className="mt-1 text-xs text-stone-400">
              Viva and coding rounds with saved transcripts and feedback.
            </p>
          </div>
          <div className="rounded-xl border border-[#382D2A] bg-[#1a1310] p-4">
            <BriefcaseBusiness className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <h2 className="mt-2.5 text-sm font-semibold text-stone-100">Jobs &amp; tracker</h2>
            <p className="mt-1 text-xs text-stone-400">
              Curated roles and a Kanban pipeline from saved to offer.
            </p>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Button
            asChild
            className="rounded-lg bg-[#D93829] px-5 text-xs font-semibold text-white hover:bg-[#C22F21]"
          >
            <Link href="/dashboard">
              Open dashboard <ArrowRight className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setShowIntro(true)}
            className="rounded-lg border-stone-700 bg-[#1a1310] px-4 text-xs font-semibold text-stone-200 hover:bg-stone-800"
          >
            Take product tour
          </Button>
          <Button
            asChild
            variant="ghost"
            className="px-3 text-xs font-medium text-stone-400 hover:bg-stone-800 hover:text-stone-100"
          >
            <Link href="/auth?mode=login">Sign in</Link>
          </Button>
        </div>
      </div>

      {showIntro && (
        <IntroSequence
          open={showIntro}
          onClose={() => {
            setShowIntro(false);
            router.replace('/dashboard');
          }}
        />
      )}
    </main>
    </>
  );
}
