'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  findMatchingApplication,
  formatApplicationStageLabel,
  isConfirmedStage,
  openExternalPosting,
} from '@/lib/applications';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { useApplicationStore } from '@/stores/application-store';
import { useAuthStore } from '@/stores/auth-store';

type PromptState = 'idle' | 'awaiting_confirmation' | 'popup_blocked' | 'visit_error' | 'confirm_error';

interface TrackedApplyLinkProps {
  jobId: string;
  company: string;
  jobTitle: string;
  url: string;
  className?: string;
  children: ReactNode;
}

const POPUP_BLOCKED_MESSAGE =
  'Pop-up blocked — external posting did not open. Allow pop-ups for this site and click Apply again.';

export function TrackedApplyLink({
  jobId,
  company,
  jobTitle,
  url,
  className,
  children,
}: TrackedApplyLinkProps) {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const applications = useApplicationStore((state) => state.applications);
  const addApplication = useApplicationStore((state) => state.addApplication);
  const [isTracking, setIsTracking] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [promptState, setPromptState] = useState<PromptState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const existingApp = user
    ? findMatchingApplication(applications, { userId: user.id, jobId, company, jobTitle })
    : undefined;
  const alreadyConfirmed = Boolean(existingApp && isConfirmedStage(existingApp.status));

  const saveVisit = async (): Promise<void> => {
    if (!user || isTracking) return;
    setIsTracking(true);
    setErrorMessage(null);

    try {
      await addApplication({
        userId: user.id,
        jobId,
        company,
        jobTitle,
        status: 'saved',
        applicationDate: new Date().toISOString().slice(0, 10),
        jobPostingUrl: url,
      });
      setPromptState('awaiting_confirmation');
      toast.info(`Opened ${company} posting. Saved as a draft visit — confirm once you submit.`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to save this visit.';
      setErrorMessage(message);
      setPromptState('visit_error');
      toast.error(message);
    } finally {
      setIsTracking(false);
    }
  };

  const confirmApplied = async (): Promise<void> => {
    if (!user || isConfirming) return;
    if (existingApp && isConfirmedStage(existingApp.status)) {
      setPromptState('idle');
      setErrorMessage(null);
      toast.info(`Existing tracker status (${formatApplicationStageLabel(existingApp.status)}) preserved.`);
      return;
    }

    setIsConfirming(true);
    setErrorMessage(null);

    try {
      await addApplication({
        userId: user.id,
        jobId,
        company,
        jobTitle,
        status: 'applied',
        applicationDate: new Date().toISOString().slice(0, 10),
        jobPostingUrl: url,
      });
      setPromptState('idle');
      toast.success(`Application confirmed for ${company}! Practice tailored interview questions now.`, {
        action: {
          label: 'Practice Interview',
          onClick: () =>
            router.push(
              `/dashboard/interview?role=${encodeURIComponent(jobTitle)}&company=${encodeURIComponent(company)}&jobId=${encodeURIComponent(jobId)}`,
            ),
        },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to confirm this application.';
      setErrorMessage(message);
      setPromptState('confirm_error');
      toast.error(message);
    } finally {
      setIsConfirming(false);
    }
  };

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!user) {
      event.preventDefault();
      router.push('/auth');
      return;
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (isTracking || isConfirming) {
      event.preventDefault();
      return;
    }
    event.preventDefault();

    if (!openExternalPosting(url)) {
      setErrorMessage(POPUP_BLOCKED_MESSAGE);
      setPromptState('popup_blocked');
      toast.error(POPUP_BLOCKED_MESSAGE);
      return;
    }

    if (existingApp && isConfirmedStage(existingApp.status)) {
      setPromptState('idle');
      setErrorMessage(null);
      toast.info(
        `External posting opened. Existing tracker status (${formatApplicationStageLabel(existingApp.status)}) preserved.`,
      );
      return;
    }

    if (existingApp?.status === 'saved') {
      setErrorMessage(null);
      setPromptState('awaiting_confirmation');
      toast.info(`Opened ${company} posting. Confirm once you submit your application.`);
      return;
    }

    void saveVisit();
  };

  const busy = isTracking || isConfirming;

  return (
    <div className="flex flex-1 flex-col gap-2">
      <a
        href={user ? url : '/auth'}
        target={user ? '_blank' : undefined}
        rel={user ? 'noopener noreferrer' : undefined}
        onClick={handleClick}
        aria-busy={busy}
        className={cn(className, busy && 'pointer-events-none opacity-70')}
      >
        {children}
      </a>

      {alreadyConfirmed && existingApp && (
        <p className="text-[11px] font-medium text-stone-300">
          Tracked: {formatApplicationStageLabel(existingApp.status)}
        </p>
      )}

      {!alreadyConfirmed && promptState === 'idle' && existingApp?.status === 'saved' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-800 bg-stone-900/70 px-2.5 py-2 text-[11px] text-stone-300">
          <span>Saved visit (not submitted yet)</span>
          <button
            type="button"
            onClick={() => void confirmApplied()}
            disabled={isConfirming}
            className="rounded-md bg-stone-800 px-2.5 py-1 font-semibold text-stone-100 transition-colors hover:bg-stone-700 disabled:opacity-50"
          >
            {isConfirming ? 'Saving...' : 'Mark as applied'}
          </button>
        </div>
      )}

      {!alreadyConfirmed && promptState === 'awaiting_confirmation' && (
        <div role="status" className="rounded-lg border border-stone-700 bg-stone-900/90 p-2.5 text-xs text-stone-300">
          <p>External posting opened. Did you submit your application?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void confirmApplied()}
              disabled={isConfirming}
              className="rounded-md bg-[#D93829] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#C22F21] disabled:opacity-50"
            >
              {isConfirming ? 'Saving...' : 'Mark as applied'}
            </button>
            <button
              type="button"
              onClick={() => setPromptState('idle')}
              disabled={isConfirming}
              className="rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 text-[11px] font-medium text-stone-200 transition-colors hover:bg-stone-700 disabled:opacity-50"
            >
              Not yet
            </button>
          </div>
        </div>
      )}

      {promptState === 'popup_blocked' && errorMessage && (
        <p role="alert" className="rounded-lg border border-amber-900/40 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-300">
          {errorMessage}
        </p>
      )}

      {promptState === 'visit_error' && errorMessage && (
        <div role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-2.5 py-2 text-[11px] text-red-300">
          <p>{errorMessage}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void saveVisit()}
              disabled={isTracking}
              className="rounded-md border border-red-800 bg-red-950/50 px-2.5 py-1 font-semibold text-red-200 transition-colors hover:bg-red-900/50 disabled:opacity-50"
            >
              {isTracking ? 'Retrying...' : 'Retry save'}
            </button>
            <button
              type="button"
              onClick={() => void confirmApplied()}
              disabled={isConfirming}
              className="rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 font-medium text-stone-200 transition-colors hover:bg-stone-700 disabled:opacity-50"
            >
              Mark as applied
            </button>
          </div>
        </div>
      )}

      {promptState === 'confirm_error' && errorMessage && (
        <div role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-2.5 py-2 text-[11px] text-red-300">
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={() => void confirmApplied()}
            disabled={isConfirming}
            className="mt-2 rounded-md border border-red-800 bg-red-950/50 px-2.5 py-1 font-semibold text-red-200 transition-colors hover:bg-red-900/50 disabled:opacity-50"
          >
            {isConfirming ? 'Retrying...' : 'Retry confirmation'}
          </button>
        </div>
      )}
    </div>
  );
}
