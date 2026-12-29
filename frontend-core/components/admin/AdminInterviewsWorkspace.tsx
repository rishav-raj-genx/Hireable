'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  AudioLines,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Code2,
  Clock3,
  ExternalLink,
  Loader2,
  MessageSquareText,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  buildAdminInterviewsHref,
  formatAdminDateTimeUtc,
  formatInterviewStatusLabel,
  summarizeFacultyVivas,
  type AdminInterviewModeFilter,
  type AdminInterviewReviewFilter,
  type AdminInterviewStatus,
  type AdminInterviewStatusFilter,
  type FacultyVivaRecord,
  type VivaTranscriptTurn,
} from '@/lib/admin-interviews';

interface AdminInterviewsWorkspaceProps {
  interviews: FacultyVivaRecord[];
  loadError: string | null;
  profilesError?: string | null;
  overrideHistoryError?: string | null;
  page?: number;
  pageSize?: number;
  totalCount?: number | null;
  statusFilter?: AdminInterviewStatusFilter;
  modeFilter?: AdminInterviewModeFilter;
  reviewFilter?: AdminInterviewReviewFilter;
  studentIdFilter?: string | null;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function formatTimestamp(value: number): string {
  const seconds = Math.max(0, Math.floor(value));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function initials(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'CA';
}

function errorMessage(value: unknown, fallback: string): string {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
  }
  return fallback;
}

function activeTranscriptIndex(transcript: VivaTranscriptTurn[], currentTime: number): number {
  let activeIndex = -1;
  for (let index = 0; index < transcript.length; index += 1) {
    if (transcript[index].timestampSeconds <= currentTime) activeIndex = index;
    else break;
  }
  return activeIndex;
}

function statusBadgeClass(status: AdminInterviewStatus): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'in_progress':
    case 'created':
      return 'border-sky-500/30 bg-sky-500/10 text-sky-300';
    case 'abandoned':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    default:
      return 'border-red-500/30 bg-red-500/10 text-red-300';
  }
}

export function AdminInterviewsWorkspace({
  interviews,
  loadError,
  profilesError = null,
  overrideHistoryError = null,
  page = 1,
  pageSize = 25,
  totalCount = null,
  statusFilter = 'completed',
  modeFilter = 'all',
  reviewFilter = 'all',
  studentIdFilter = null,
}: AdminInterviewsWorkspaceProps) {
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const audioRef = useRef<HTMLAudioElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [selected, setSelected] = useState<FacultyVivaRecord | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioPlaybackFailed, setAudioPlaybackFailed] = useState(false);
  const [isRefreshingAudio, setIsRefreshingAudio] = useState(false);
  const [overrideScore, setOverrideScore] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const summary = summarizeFacultyVivas(interviews);
  const hasActiveFilters =
    statusFilter !== 'completed' ||
    modeFilter !== 'all' ||
    reviewFilter !== 'all' ||
    Boolean(studentIdFilter);
  const isCompletedQueueOnly = statusFilter === 'completed';

  const refreshSelectedAudio = useCallback(async (): Promise<void> => {
    if (!selected || isRefreshingAudio || selected.audioConsent === 'declined') return;
    setIsRefreshingAudio(true);
    try {
      const response = await fetch(
        `/api/interview/recording?interviewId=${encodeURIComponent(selected.id)}`,
        { cache: 'no-store' },
      );
      const payload: unknown = await response.json().catch(() => null);
      const record =
        typeof payload === 'object' && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      if (response.ok && typeof record.audioUrl === 'string' && record.audioUrl.trim()) {
        const freshUrl = record.audioUrl.trim();
        setAudioPlaybackFailed(false);
        setSelected((prev) =>
          prev && prev.id === selected.id
            ? { ...prev, audioUrl: freshUrl, audioStatus: 'available' }
            : prev,
        );
      } else {
        setAudioPlaybackFailed(true);
        setSelected((prev) =>
          prev && prev.id === selected.id
            ? { ...prev, audioUrl: null, audioStatus: 'expired' }
            : prev,
        );
      }
    } catch {
      setAudioPlaybackFailed(true);
    } finally {
      setIsRefreshingAudio(false);
    }
  }, [selected, isRefreshingAudio]);

  const effectiveTotal = loadError ? null : (totalCount ?? interviews.length);
  const totalPages = effectiveTotal === null ? 1 : Math.max(1, Math.ceil(effectiveTotal / Math.max(1, pageSize)));
  const isMultiPage = effectiveTotal !== null && effectiveTotal > interviews.length;

  const openAudit = (interview: FacultyVivaRecord, trigger?: HTMLElement | null): void => {
    lastTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setSelected(interview);
    setCurrentTime(0);
    setAudioPlaybackFailed(false);
    setOverrideScore(interview.hasAiScore ? String(interview.effectiveScore) : '');
    setOverrideReason('');
  };

  const closeAudit = useCallback((): void => {
    if (isSaving) return;
    setSelected(null);
    setCurrentTime(0);
  }, [isSaving]);

  useEffect(() => {
    if (selected) {
      wasOpenRef.current = true;
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      if (closeButtonRef.current) {
        closeButtonRef.current.focus();
      } else if (dialogRef.current) {
        dialogRef.current.focus();
      }

      const handleDialogKeyDown = (event: globalThis.KeyboardEvent): void => {
        if (event.key === 'Escape') {
          closeAudit();
          return;
        }
        if (event.key !== 'Tab' || !dialogRef.current) return;

        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((element) => element.getAttribute('aria-hidden') !== 'true');

        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      };

      window.addEventListener('keydown', handleDialogKeyDown);
      return () => {
        document.body.style.overflow = previousOverflow;
        window.removeEventListener('keydown', handleDialogKeyDown);
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const trigger = lastTriggerRef.current;
      lastTriggerRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    }
    return undefined;
  }, [selected, closeAudit]);

  const handleRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, interview: FacultyVivaRecord): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openAudit(interview, event.currentTarget);
    }
  };

  const navigateFilters = (overrides: {
    status?: AdminInterviewStatusFilter;
    mode?: AdminInterviewModeFilter;
    review?: AdminInterviewReviewFilter;
    studentId?: string | null;
  }): void => {
    router.push(
      buildAdminInterviewsHref({
        page: 1,
        status: overrides.status ?? statusFilter,
        mode: overrides.mode ?? modeFilter,
        review: overrides.review ?? reviewFilter,
        studentId: overrides.studentId === undefined ? studentIdFilter : overrides.studentId,
      }),
    );
  };

  const seekToTurn = (turn: VivaTranscriptTurn): void => {
    const audio = audioRef.current;
    if (!audio || !selected?.audioUrl || selected.audioConsent === 'declined') return;
    audio.currentTime = turn.timestampSeconds;
    setCurrentTime(turn.timestampSeconds);
    void audio.play().catch(() => undefined);
  };

  const canOverrideSelected = Boolean(
    selected && selected.sessionStatus === 'completed' && selected.hasAiScore,
  );

  const handleOverride = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!selected || isSaving || !canOverrideSelected) return;
    const trimmedScore = overrideScore.trim();
    const score = trimmedScore ? Number(trimmedScore) : Number.NaN;
    const reason = overrideReason.trim();
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      toast.error('Override score must be between 0 and 100.');
      return;
    }
    if (!reason) {
      toast.error('A reason for the override is required.');
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch('/api/admin/interviews/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          interviewId: selected.id,
          score,
          reason,
        }),
      });

      if (!response.ok) {
        const errorBody: unknown = await response.json().catch(() => null);
        const apiMessage =
          typeof errorBody === 'object' &&
          errorBody !== null &&
          'error' in errorBody &&
          typeof (errorBody as Record<string, unknown>).error === 'string' &&
          (errorBody as Record<string, unknown>).error
            ? String((errorBody as Record<string, unknown>).error)
            : 'Unable to save the score override.';
        throw new Error(apiMessage);
      }

      toast.success('Score overridden and faculty audit logged.');
      setSelected(null);
      router.refresh();
    } catch (error: unknown) {
      toast.error(errorMessage(error, 'Unable to save the score override.'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6 pb-16">
      <section className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40 p-6 sm:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">
              {studentIdFilter
                ? 'Student interview history'
                : isCompletedQueueOnly
                  ? 'Faculty audit queue · Completed only'
                  : 'Interview history · Filtered statuses'}
            </p>
            <h1 className="mt-2 font-[var(--font-display)] text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
              {studentIdFilter ? 'Candidate interview history' : 'Faculty viva reviews'}
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
              {isCompletedQueueOnly
                ? 'Audit completed scored interviews, replay consent-aware recordings, and record faculty overrides.'
                : 'Inspect chronological sessions across completed, active, abandoned, and failed statuses without conflating them into the Completed count.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Completed</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">
                {loadError
                  ? '—'
                  : isCompletedQueueOnly && summary.failedOrAbandoned === 0 && summary.active === 0
                    ? (effectiveTotal ?? 0)
                    : summary.completed}
              </p>
            </div>
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-rose-400">Needs review</p>
              <p className="mt-1 text-2xl font-bold text-rose-400">
                {loadError ? '—' : summary.needsReview}
              </p>
            </div>
            {!loadError && (!isCompletedQueueOnly || summary.failedOrAbandoned > 0 || summary.active > 0) && (
              <>
                <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
                  <p className="font-mono text-xs uppercase tracking-wider text-sky-400">Active</p>
                  <p className="mt-1 text-2xl font-bold text-sky-300">{summary.active}</p>
                </div>
                <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
                  <p className="font-mono text-xs uppercase tracking-wider text-amber-400">Failed / Abandoned</p>
                  <p className="mt-1 text-2xl font-bold text-amber-300">{summary.failedOrAbandoned}</p>
                </div>
              </>
            )}
          </div>
        </div>
        {!loadError && isMultiPage && !isCompletedQueueOnly && (
          <p className="mt-3 text-xs text-stone-400">
            Status breakdown counts reflect the {interviews.length} session{interviews.length === 1 ? '' : 's'} loaded on this page ({effectiveTotal} total matching).
          </p>
        )}
      </section>

      <section
        aria-label="Interview queue filters"
        className="flex flex-col gap-3 rounded-xl border border-stone-800 bg-stone-900 p-4 shadow-md shadow-black/30 lg:flex-row lg:items-end lg:justify-between"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          <div>
            <label htmlFor="interview-status-filter" className="block text-xs font-medium text-stone-300">
              Status
            </label>
            <select
              id="interview-status-filter"
              value={statusFilter}
              onChange={(event) =>
                navigateFilters({ status: event.target.value as AdminInterviewStatusFilter })
              }
              className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 sm:w-44"
            >
              <option value="completed">Completed queue</option>
              <option value="all">All statuses</option>
              <option value="in_progress">In progress</option>
              <option value="created">Created</option>
              <option value="abandoned">Abandoned</option>
              <option value="error">Failed / Error</option>
            </select>
          </div>
          <div>
            <label htmlFor="interview-mode-filter" className="block text-xs font-medium text-stone-300">
              Mode
            </label>
            <select
              id="interview-mode-filter"
              value={modeFilter}
              onChange={(event) =>
                navigateFilters({ mode: event.target.value as AdminInterviewModeFilter })
              }
              className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 sm:w-36"
            >
              <option value="all">All modes</option>
              <option value="voice">Voice</option>
              <option value="text">Text</option>
              <option value="coding">Coding</option>
            </select>
          </div>
          <div>
            <label htmlFor="interview-review-filter" className="block text-xs font-medium text-stone-300">
              Review status
            </label>
            <select
              id="interview-review-filter"
              value={reviewFilter}
              onChange={(event) =>
                navigateFilters({ review: event.target.value as AdminInterviewReviewFilter })
              }
              className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 sm:w-44"
            >
              <option value="all">All reviews</option>
              <option value="needs_review">Needs review</option>
              <option value="standard">Standard</option>
              <option value="uncalibrated">Uncalibrated</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {studentIdFilter && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-orange-500/30 bg-orange-500/10 px-3 py-1.5 font-mono text-xs text-orange-200">
              Student: {studentIdFilter.slice(0, 8)}…
              <Link
                href={buildAdminInterviewsHref({
                  page: 1,
                  status: statusFilter,
                  mode: modeFilter,
                  review: reviewFilter,
                  studentId: null,
                })}
                aria-label="Clear student filter"
                className="rounded p-0.5 hover:bg-orange-500/20"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </Link>
            </span>
          )}
          {hasActiveFilters && (
            <Link
              href="/admin-interviews"
              className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
            >
              Reset to completed queue
            </Link>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40 p-5 sm:p-7" aria-labelledby="recent-vivas-heading">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">
              {isCompletedQueueOnly ? 'Completed review queue' : 'Chronological session history'}
            </p>
            <h2 id="recent-vivas-heading" className="mt-1 text-lg font-bold text-stone-100">
              Student mock interviews
            </h2>
          </div>
          <SlidersHorizontal className="h-5 w-5 text-stone-400" aria-hidden="true" />
        </div>

        {loadError && (
          <div className="mt-5 rounded-xl border border-red-900/50 bg-red-950/40 p-4 text-sm text-red-300" role="alert">{loadError}</div>
        )}

        {!loadError && profilesError && (
          <div className="mt-5 rounded-xl border border-amber-900/50 bg-amber-950/40 p-4 text-xs text-amber-300" role="alert">{profilesError}</div>
        )}

        {loadError ? (
          <div className="mt-6 rounded-xl border border-dashed border-stone-800 px-5 py-12 text-center">
            <MessageSquareText className="mx-auto h-8 w-8 text-stone-400" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-stone-200">
              {isCompletedQueueOnly
                ? 'Completed interviews are unavailable right now.'
                : 'Interview history is unavailable right now.'}
            </p>
            <p className="mt-1 text-xs text-stone-400">Refresh after database connectivity is restored.</p>
          </div>
        ) : interviews.length === 0 ? (
          <div className="mt-6 rounded-xl border border-dashed border-stone-800 px-5 py-14 text-center">
            <MessageSquareText className="mx-auto h-8 w-8 text-stone-400" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-stone-200">
              {isCompletedQueueOnly && !hasActiveFilters
                ? '0 Completed Interviews'
                : 'No matching interview sessions'}
            </p>
            <p className="mt-1 text-xs text-stone-400">
              {isCompletedQueueOnly && !hasActiveFilters
                ? 'Completed viva sessions will appear here for faculty review.'
                : 'Try adjusting the status, mode, or review filters.'}
            </p>
          </div>
        ) : (
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[1120px] border-collapse text-left">
              <thead>
                <tr className="border-b border-stone-800 font-mono text-xs uppercase tracking-wider text-stone-400">
                  <th className="px-4 pb-3 font-medium">Student name</th>
                  <th className="px-4 pb-3 font-medium">Target role &amp; company</th>
                  <th className="px-4 pb-3 font-medium">Mode / Duration</th>
                  <th className="px-4 pb-3 font-medium">Session status</th>
                  <th className="px-4 pb-3 font-medium">Rounds / Tests</th>
                  <th className="px-4 pb-3 font-medium text-right">Score</th>
                  <th className="px-4 pb-3 font-medium">Date (UTC)</th>
                  <th className="px-4 pb-3 font-medium">Review status</th>
                  <th className="px-4 pb-3"><span className="sr-only">Open audit</span></th>
                </tr>
              </thead>
              <tbody>
                {interviews.map((interview) => (
                  <tr
                    key={interview.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Review ${interview.studentName}'s interview for ${interview.targetRole}`}
                    onClick={(event) => openAudit(interview, event.currentTarget)}
                    onKeyDown={(event) => handleRowKeyDown(event, interview)}
                    className="group cursor-pointer border-b border-stone-800/80 outline-none transition-colors hover:bg-stone-900/40 focus-visible:bg-stone-900/60"
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-stone-700 bg-stone-800 font-mono text-xs font-semibold text-stone-200">
                          {initials(interview.studentName)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-stone-100">{interview.studentName}</span>
                          <span className="block truncate text-xs text-stone-400">{interview.studentEmail || interview.studentId}</span>
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-xs">
                      <p className="text-sm text-stone-200">{interview.targetRole}</p>
                      <p className="mt-0.5 text-stone-400">{interview.company}</p>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-stone-300">
                      <p>{interview.mode}{interview.isRoundTwo ? ' · R2' : ''}</p>
                      <p className="mt-0.5 text-stone-400">
                        {interview.durationMinutes !== null ? `${interview.durationMinutes} min` : 'Duration N/A'}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(interview.sessionStatus)}`}
                      >
                        {formatInterviewStatusLabel(interview.sessionStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-stone-300">
                      {interview.roundScores.length > 0 && (
                        <p className="font-mono">
                          {interview.roundScores.map((round) => `${round.label.split(' ')[0]} ${Math.round(round.score)}`).join(' · ')}
                        </p>
                      )}
                      {interview.codingTests ? (
                        <p className="mt-0.5 font-mono text-stone-400">
                          Tests: {interview.codingTests.passed}/{interview.codingTests.total}
                        </p>
                      ) : interview.roundScores.length === 0 ? (
                        <span className="text-stone-400">Not recorded</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <span className="font-mono text-base font-bold text-stone-100">
                        {interview.hasAiScore ? Math.round(interview.aiScore) : '—'}
                      </span>
                      {interview.hasAiScore && <span className="text-xs text-stone-400">/100</span>}
                      {interview.override && (
                        <span className="ml-2 rounded border border-orange-500/20 bg-orange-500/10 px-1.5 py-0.5 text-xs font-semibold text-orange-400">
                          → {Math.round(interview.effectiveScore)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-stone-400">{formatAdminDateTimeUtc(interview.completedAt)}</td>
                    <td className="px-4 py-3.5">
                      {interview.needsReview ? (
                        <span className="inline-flex items-center gap-1.5 rounded border border-amber-900/60 bg-amber-950/40 px-2 py-0.5 text-xs font-medium text-amber-300">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />Needs review
                        </span>
                      ) : interview.aiConfidence === null ? (
                        <span className="inline-flex items-center gap-1.5 rounded border border-stone-700 bg-stone-800 px-2 py-0.5 text-xs text-stone-400">
                          Uncalibrated
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded border border-stone-700 bg-stone-800 px-2 py-0.5 text-xs font-medium text-stone-300">
                          <CheckCircle2 className="h-3.5 w-3.5 text-stone-400" />Standard
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <ChevronRight className="ml-auto h-4 w-4 text-stone-400 transition-transform group-hover:translate-x-0.5 group-hover:text-stone-300" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loadError && (totalPages > 1 || page > 1) && (
          <nav aria-label="Interview queue pagination" className="mt-5 flex items-center justify-between border-t border-stone-800 pt-4 text-xs text-stone-400">
            <span>
              Page {page} of {totalPages}
              {effectiveTotal !== null ? ` · ${effectiveTotal} total` : ''}
            </span>
            <div className="flex items-center gap-2">
              {page > 1 ? (
                <Link
                  href={buildAdminInterviewsHref({
                    page: page - 1,
                    status: statusFilter,
                    mode: modeFilter,
                    review: reviewFilter,
                    studentId: studentIdFilter,
                  })}
                  className="rounded-lg border border-stone-700 px-3 py-1.5 font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-400"
                >
                  Previous
                </Link>
              ) : (
                <span className="cursor-not-allowed rounded-lg border border-stone-800 px-3 py-1.5 text-stone-400 opacity-50">
                  Previous
                </span>
              )}
              {page < totalPages ? (
                <Link
                  href={buildAdminInterviewsHref({
                    page: page + 1,
                    status: statusFilter,
                    mode: modeFilter,
                    review: reviewFilter,
                    studentId: studentIdFilter,
                  })}
                  className="rounded-lg border border-stone-700 px-3 py-1.5 font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-400"
                >
                  Next
                </Link>
              ) : (
                <span className="cursor-not-allowed rounded-lg border border-stone-800 px-3 py-1.5 text-stone-400 opacity-50">
                  Next
                </span>
              )}
            </div>
          </nav>
        )}
      </section>

      <AnimatePresence>
        {selected && (
          <motion.div
            className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeAudit();
            }}
          >
            <motion.aside
              ref={dialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="viva-audit-title"
              initial={reduceMotion ? false : { x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 250, damping: 30 }}
              className="absolute inset-y-0 right-0 w-full max-w-5xl overflow-y-auto border-l border-stone-800 bg-stone-900 shadow-md shadow-black/40 focus:outline-none"
            >
              <header className="sticky top-0 z-20 flex items-center justify-between border-b border-stone-800 bg-stone-900/95 px-5 py-4 backdrop-blur-sm sm:px-7">
                <div className="min-w-0">
                  <p className="font-mono text-xs uppercase tracking-wider text-orange-400">
                    Faculty audit · {formatInterviewStatusLabel(selected.sessionStatus)}
                  </p>
                  <h2 id="viva-audit-title" className="mt-0.5 truncate text-lg font-bold text-stone-100">
                    {selected.studentName} · {selected.targetRole}
                  </h2>
                </div>
                <button
                  ref={closeButtonRef}
                  type="button"
                  onClick={closeAudit}
                  disabled={isSaving}
                  aria-label="Close audit drawer"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-stone-800 text-stone-400 transition hover:bg-stone-800 hover:text-stone-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
              </header>

              <div className="grid gap-6 p-5 sm:p-7 xl:grid-cols-[1.15fr_0.85fr]">
                <div className="space-y-6">
                  <section className="rounded-xl border border-stone-800 bg-stone-900/60 p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Evidence playback</p>
                        <h3 className="mt-0.5 text-base font-bold text-stone-100">Transcript &amp; audio</h3>
                      </div>
                      {selected.aiConfidence !== null && (
                        <span className="rounded border border-stone-700 bg-stone-800 px-2 py-1 text-xs font-medium text-stone-300">
                          Confidence {Math.round(selected.aiConfidence * 100)}%
                        </span>
                      )}
                    </div>

                    <div className="mt-4 rounded-lg border border-stone-800 bg-stone-950/60 p-3">
                      {selected.audioConsent === 'declined' || selected.audioStatus === 'no_consent' ? (
                        <p role="status" className="flex items-center gap-2 px-1 py-1 text-xs text-amber-200">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                          Recording withheld: candidate declined or withdrew audio consent. Transcript evidence remains available below.
                        </p>
                      ) : selected.audioUrl && !audioPlaybackFailed ? (
                        <div className="space-y-2">
                          <audio
                            ref={audioRef}
                            controls
                            preload="metadata"
                            src={selected.audioUrl}
                            onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
                            onError={() => setAudioPlaybackFailed(true)}
                            className="w-full"
                            aria-label="Interview audio recording"
                          >
                            Your browser does not support audio playback.
                          </audio>
                          {selected.audioConsent === 'unknown' && (
                            <p className="text-[11px] text-stone-400">
                              Consent status: not recorded on this legacy session.
                            </p>
                          )}
                        </div>
                      ) : selected.audioStatus === 'expired' || audioPlaybackFailed ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-1">
                          <p role="alert" className="flex items-center gap-2 text-xs text-amber-300">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
                            Audio recording expired or could not be loaded. Transcript evidence remains available below.
                          </p>
                          {(selected.audioPath || audioPlaybackFailed) && (
                            <button
                              type="button"
                              onClick={() => void refreshSelectedAudio()}
                              disabled={isRefreshingAudio}
                              className="h-7 rounded-md border border-amber-800/60 bg-stone-950 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-950/50 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {isRefreshingAudio ? 'Refreshing...' : 'Refresh link'}
                            </button>
                          )}
                        </div>
                      ) : (
                        <p className="flex items-center gap-2 px-1 py-1 text-xs text-stone-400">
                          <AudioLines className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          No recording attached. Timestamped transcript evidence remains available below.
                        </p>
                      )}
                    </div>

                    <div className="mt-4 max-h-[26rem] space-y-2.5 overflow-y-auto pr-2" aria-label="Interview transcript">
                      {selected.transcript.length > 0 ? (
                        selected.transcript.map((turn, index) => {
                          const active = index === activeTranscriptIndex(selected.transcript, currentTime);
                          return (
                            <button
                              key={turn.id}
                              type="button"
                              onClick={() => seekToTurn(turn)}
                              disabled={!selected.audioUrl || selected.audioConsent === 'declined'}
                              className={`block w-full rounded-lg border p-3.5 text-left transition-colors ${
                                turn.speaker === 'student' ? 'ml-auto max-w-[92%]' : 'mr-auto max-w-[92%]'
                              } ${
                                active
                                  ? 'border-orange-500 bg-orange-500/10'
                                  : 'border-stone-800 bg-stone-950/40 hover:border-stone-700'
                              } disabled:cursor-default`}
                            >
                              <span className="flex items-center justify-between gap-3">
                                <span className={`text-xs font-semibold ${
                                  turn.speaker === 'student' ? 'text-stone-200' : 'text-orange-400'
                                }`}>
                                  {turn.speaker === 'student' ? 'Student' : 'Interviewer'}
                                </span>
                                <span className="inline-flex items-center gap-1 font-mono text-xs text-stone-400">
                                  <Clock3 className="h-3 w-3" />
                                  {formatTimestamp(turn.timestampSeconds)}
                                </span>
                              </span>
                              <span className="mt-1.5 block text-xs leading-relaxed text-stone-300">
                                {turn.text}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        <p className="rounded-lg border border-dashed border-stone-800 px-4 py-8 text-center text-xs text-stone-400">
                          No transcript retained for this session.
                        </p>
                      )}
                    </div>
                  </section>

                  <section className="rounded-xl border border-stone-800 bg-stone-900/60 p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Code2 className="h-4 w-4 text-orange-400" aria-hidden="true" />
                        <div>
                          <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Round 2 evidence</p>
                          <h3 className="mt-0.5 text-base font-bold text-stone-100">Code snapshot &amp; tests</h3>
                        </div>
                      </div>
                      <span className="rounded border border-stone-700 bg-stone-950 px-2.5 py-1 font-mono text-xs text-stone-300">
                        {selected.codingTests
                          ? `Tests passed: ${selected.codingTests.passed}/${selected.codingTests.total}`
                          : 'Coding tests: Not recorded'}
                      </span>
                    </div>
                    {selected.codeHistory ? (
                      <pre className="mt-4 max-h-[28rem] overflow-auto rounded-lg border border-stone-800 bg-stone-950 p-4 text-xs leading-relaxed text-stone-200">
                        <code>{selected.codeHistory}</code>
                      </pre>
                    ) : (
                      <p className="mt-4 rounded-lg border border-dashed border-stone-800 px-4 py-8 text-center text-xs text-stone-400">
                        No Round 2 code snapshot was saved for this session.
                      </p>
                    )}
                  </section>

                  <section className="rounded-xl border border-stone-800 bg-stone-900/60 p-5 sm:p-6">
                    <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Evaluation</p>
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <h3 className="mt-0.5 text-base font-bold text-stone-100">AI evaluation &amp; reasoning</h3>
                      <p className="font-mono text-lg font-bold text-stone-100">
                        {selected.hasAiScore ? Math.round(selected.aiScore) : 'Pending'}
                        {selected.hasAiScore && <span className="text-xs text-stone-400">/100</span>}
                      </p>
                    </div>
                    {selected.roundScores.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {selected.roundScores.map((round) => (
                          <span
                            key={round.label}
                            className="rounded border border-stone-700 bg-stone-950 px-2.5 py-1 font-mono text-xs text-stone-200"
                          >
                            {round.label}: {Math.round(round.score)}/100
                          </span>
                        ))}
                      </div>
                    )}
                    {selected.summary && (
                      <p className="mt-2 text-xs leading-relaxed text-stone-400">{selected.summary}</p>
                    )}

                    {(selected.strengths.length > 0 ||
                      selected.improvementAreas.length > 0 ||
                      selected.evidence.length > 0) && (
                      <div className="mt-4 grid gap-3 sm:grid-cols-2">
                        {selected.strengths.length > 0 && (
                          <div className="rounded-lg border border-emerald-900/40 bg-emerald-950/20 p-3">
                            <p className="font-mono text-[11px] uppercase tracking-wider text-emerald-300">
                              Overall strengths
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-200">
                              {selected.strengths.map((item, idx) => (
                                <li key={`str-${idx}`}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {selected.improvementAreas.length > 0 && (
                          <div className="rounded-lg border border-amber-900/40 bg-amber-950/20 p-3">
                            <p className="font-mono text-[11px] uppercase tracking-wider text-amber-300">
                              Overall improvement areas
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-200">
                              {selected.improvementAreas.map((item, idx) => (
                                <li key={`imp-${idx}`}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {selected.evidence.length > 0 && (
                          <div className="rounded-lg border border-stone-700 bg-stone-950/60 p-3 sm:col-span-2">
                            <p className="font-mono text-[11px] uppercase tracking-wider text-stone-300">
                              Supporting evidence
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-300">
                              {selected.evidence.map((item, idx) => (
                                <li key={`ev-${idx}`}>{item}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      {selected.rubric.length > 0 ? (
                        selected.rubric.map((rubric) => (
                          <div key={rubric.key} className="rounded-lg border border-stone-800 bg-stone-950/60 p-3.5">
                            <div className="flex items-center justify-between gap-3">
                              <p className="text-xs font-medium text-stone-200">{rubric.label}</p>
                              <span className="font-mono text-xs font-bold text-stone-100">
                                {Math.round(rubric.score)}/100
                              </span>
                            </div>
                            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-stone-800">
                              <div
                                className="h-full rounded-full bg-orange-500"
                                style={{ width: `${rubric.score}%` }}
                              />
                            </div>
                            {rubric.feedback && (
                              <p className="mt-2 text-xs leading-relaxed text-stone-400">{rubric.feedback}</p>
                            )}
                            {rubric.strengths.length > 0 && (
                              <div className="mt-2.5">
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                                  Strengths
                                </p>
                                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-stone-300">
                                  {rubric.strengths.map((item, idx) => (
                                    <li key={`${rubric.key}-s-${idx}`}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {rubric.improvementAreas.length > 0 && (
                              <div className="mt-2.5">
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                                  Improvement areas
                                </p>
                                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-stone-300">
                                  {rubric.improvementAreas.map((item, idx) => (
                                    <li key={`${rubric.key}-i-${idx}`}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {rubric.evidence.length > 0 && (
                              <div className="mt-2.5">
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-300">
                                  Evidence
                                </p>
                                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-stone-400">
                                  {rubric.evidence.map((item, idx) => (
                                    <li key={`${rubric.key}-e-${idx}`}>{item}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-stone-400">No category rubric included.</p>
                      )}
                    </div>
                  </section>
                </div>

                <div className="space-y-6">
                  <section className="rounded-xl border border-stone-800 bg-stone-900/70 p-5 sm:p-6">
                    <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Student context</p>
                    <h3 className="mt-0.5 text-base font-bold text-stone-100">{selected.studentName}</h3>
                    <p className="mt-1 text-xs text-stone-400">Target role: {selected.targetRole}</p>
                    <p className="mt-0.5 text-xs text-stone-400">Company: {selected.company}</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Link
                        href={selected.profileHref}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 px-3 py-2 text-xs font-semibold text-stone-200 transition hover:border-orange-500 hover:text-orange-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                      >
                        View full profile
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                      <Link
                        href={buildAdminInterviewsHref({
                          status: 'all',
                          studentId: selected.studentId,
                        })}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs font-medium text-stone-300 transition hover:border-orange-500/50 hover:text-orange-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                      >
                        All statuses for student
                      </Link>
                    </div>
                  </section>

                  <section className="rounded-xl border border-stone-800 bg-stone-900/70 p-5 sm:p-6">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Score control</p>
                        <h3 className="mt-0.5 text-base font-bold text-stone-100">Faculty override</h3>
                      </div>
                      <ShieldCheck className="h-5 w-5 text-orange-400" />
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-3">
                      <div className="rounded-lg border border-stone-800 bg-stone-950/60 p-3">
                        <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Original AI</p>
                        <p className="mt-1 text-xl font-bold text-stone-100">
                          {selected.hasAiScore ? Math.round(selected.aiScore) : 'Pending'}
                          {selected.hasAiScore && <span className="text-xs text-stone-400">/100</span>}
                        </p>
                      </div>
                      <div className="rounded-lg border border-stone-800 bg-stone-950/60 p-3">
                        <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Effective</p>
                        <p className="mt-1 text-xl font-bold text-orange-400">
                          {selected.hasAiScore || selected.adminScore !== null
                            ? Math.round(selected.effectiveScore)
                            : 'Pending'}
                          {(selected.hasAiScore || selected.adminScore !== null) && (
                            <span className="text-xs text-stone-400">/100</span>
                          )}
                        </p>
                      </div>
                    </div>

                    {selected.override && (
                      <div className="mt-3.5 rounded-lg border border-stone-800 bg-stone-950/40 p-3">
                        <p className="text-xs font-medium text-stone-200">
                          Last overridden by {selected.override.facultyName}
                        </p>
                        <p className="mt-0.5 text-xs text-stone-400">{formatAdminDateTimeUtc(selected.override.overriddenAt)}</p>
                        <p className="mt-1.5 text-xs leading-relaxed text-stone-400">{selected.override.reason}</p>
                      </div>
                    )}

                    {!selected.override && selected.adminFeedback && (
                      <div className="mt-3.5 rounded-lg border border-stone-800 bg-stone-950/40 p-3">
                        <p className="text-xs font-medium text-stone-200">Latest faculty feedback</p>
                        <p className="mt-1.5 text-xs leading-relaxed text-stone-400">{selected.adminFeedback}</p>
                      </div>
                    )}

                    {!canOverrideSelected && (
                      <p className="mt-3.5 rounded-lg border border-amber-900/60 bg-amber-950/40 p-3 text-xs leading-relaxed text-amber-300">
                        {selected.sessionStatus !== 'completed'
                          ? `Overrides are available only for completed, AI-scored sessions. Current status: ${formatInterviewStatusLabel(selected.sessionStatus)}.`
                          : 'This completed session has no AI score yet. Transcript and code evidence remain available, but an override cannot be submitted until scoring completes.'}
                      </p>
                    )}

                    <form onSubmit={(event) => void handleOverride(event)} className="mt-4 space-y-3.5">
                      <div>
                        <label htmlFor="override-score" className="text-xs font-medium text-stone-300">
                          Override score
                        </label>
                        <input
                          id="override-score"
                          type="number"
                          min="0"
                          max="100"
                          step="0.1"
                          value={overrideScore}
                          onChange={(event) => setOverrideScore(event.target.value)}
                          disabled={isSaving || !canOverrideSelected}
                          className="mt-1.5 h-10 w-full rounded-lg border border-stone-800 bg-stone-950/80 px-3 text-sm text-stone-200 outline-none focus:border-orange-500 focus:ring-1 focus:ring-orange-500"
                        />
                      </div>
                      <div>
                        <label htmlFor="override-reason" className="text-xs font-medium text-stone-300">
                          Reason for override <span className="text-rose-400">*</span>
                        </label>
                        <textarea
                          id="override-reason"
                          required
                          rows={4}
                          value={overrideReason}
                          onChange={(event) => setOverrideReason(event.target.value)}
                          disabled={isSaving || !canOverrideSelected}
                          placeholder="Explain the evidence and rubric basis for changing this score…"
                          className="mt-1.5 w-full resize-y rounded-lg border border-stone-800 bg-stone-950/80 px-3 py-2 text-xs leading-relaxed text-stone-200 outline-none placeholder:text-stone-400 focus:border-orange-500 focus:ring-1 focus:ring-orange-500"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={isSaving || !canOverrideSelected}
                        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-red-700 active:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                        {isSaving ? 'Saving audit…' : 'Submit Override'}
                      </button>
                    </form>

                    <div className="mt-5 border-t border-stone-800 pt-4">
                      <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Override history</p>
                      {overrideHistoryError ? (
                        <p className="mt-2 rounded-lg border border-red-900/50 bg-red-950/40 p-3 text-xs text-red-300" role="alert">
                          {overrideHistoryError}
                        </p>
                      ) : selected.overrideHistory.length === 0 ? (
                        <p className="mt-2 text-xs text-stone-400">
                          No score overrides recorded yet.
                        </p>
                      ) : (
                        <ul className="mt-2.5 max-h-56 space-y-2 overflow-y-auto pr-1" aria-label="Score override history">
                          {selected.overrideHistory.map((entry) => (
                            <li
                              key={entry.id}
                              className="rounded-lg border border-stone-800 bg-stone-950/50 p-3 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium text-stone-200">{entry.facultyName}</span>
                                <span className="font-mono font-semibold text-orange-400">
                                  {Math.round(entry.previousScore)} → {Math.round(entry.overrideScore)}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11px] text-stone-400">{formatAdminDateTimeUtc(entry.createdAt)}</p>
                              <p className="mt-1.5 leading-relaxed text-stone-300">{entry.reason}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </section>

                  <section className="rounded-xl border border-stone-800 bg-stone-900/60 p-5">
                    <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Session metadata</p>
                    <dl className="mt-3 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-4">
                        <dt className="inline-flex items-center gap-1.5 text-stone-400">
                          <UserRound className="h-3.5 w-3.5" />Candidate
                        </dt>
                        <dd className="text-right font-medium text-stone-200">{selected.studentName}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Company</dt>
                        <dd className="text-right font-medium text-stone-200">{selected.company}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Mode</dt>
                        <dd className="text-right font-medium text-stone-200">
                          {selected.mode}{selected.isRoundTwo ? ' (Round 2)' : ''}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Duration</dt>
                        <dd className="text-right font-medium text-stone-200">
                          {selected.durationMinutes !== null ? `${selected.durationMinutes} min` : 'Not recorded'}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Status</dt>
                        <dd className="text-right font-medium text-stone-200">
                          {formatInterviewStatusLabel(selected.sessionStatus)}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Audio consent</dt>
                        <dd className="text-right font-medium text-stone-200">
                          {selected.audioConsent === 'granted'
                            ? 'Granted'
                            : selected.audioConsent === 'declined'
                              ? 'Declined / Withdrawn'
                              : 'Not recorded'}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="inline-flex items-center gap-1.5 text-stone-400">
                          <CalendarDays className="h-3.5 w-3.5" />
                          {selected.sessionStatus === 'completed' ? 'Completed' : 'Last updated'}
                        </dt>
                        <dd className="text-right font-medium text-stone-200">{formatAdminDateTimeUtc(selected.completedAt)}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <dt className="text-stone-400">Session ID</dt>
                        <dd className="max-w-[12rem] truncate font-mono text-xs text-stone-400">{selected.id}</dd>
                      </div>
                    </dl>
                  </section>
                </div>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
