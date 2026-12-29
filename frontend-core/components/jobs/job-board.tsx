'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { BriefcaseBusiness, CalendarClock, ExternalLink, Loader2, MapPin, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/shared/empty-state';
import { JobFilterBar, JobPagination } from '@/components/jobs/JobFilterBar';
import {
  applyJobFiltersAndSort,
  countActiveJobFilters,
  DEFAULT_JOB_FILTER_STATE,
  formatCompensationLabel,
  formatDeadlineLabel,
  formatFacetLabel,
  jobPostingToFilterable,
  resolveEffectiveWorkMode,
  type JobFilterState,
} from '@/lib/job-filters';
import {
  findMatchingApplication,
  formatApplicationStageLabel,
  isConfirmedStage,
  type ApplyVisitResult,
} from '@/lib/applications';
import { cn } from '@/lib/utils';
import type { JobApplication, JobPosting } from '@/types';

interface JobApplyFeedback {
  status: 'awaiting_confirmation' | 'popup_blocked' | 'visit_error' | 'confirm_error' | 'already_tracked';
  message?: string;
}

interface JobBoardProps {
  jobs: JobPosting[];
  onApply: (job: JobPosting) => Promise<void | ApplyVisitResult>;
  onRetrySaveVisit?: (job: JobPosting) => Promise<ApplyVisitResult>;
  onConfirmApply?: (job: JobPosting) => Promise<void>;
  applications?: JobApplication[];
  userId?: string;
  emptyMessage: string;
  allSearchableJobs?: JobPosting[];
  filters?: JobFilterState;
  onFiltersChange?: (next: JobFilterState) => void;
  onClearFilters?: () => void;
  showFilters?: boolean;
  idPrefix?: string;
}

export function JobBoard({
  jobs,
  onApply,
  onRetrySaveVisit,
  onConfirmApply,
  applications,
  userId,
  emptyMessage,
  allSearchableJobs,
  filters: controlledFilters,
  onFiltersChange,
  onClearFilters,
  showFilters = true,
  idPrefix = 'job-board',
}: JobBoardProps) {
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [feedbackByJob, setFeedbackByJob] = useState<Record<string, JobApplyFeedback>>({});
  const [localFilters, setLocalFilters] = useState<JobFilterState>(DEFAULT_JOB_FILTER_STATE);

  const filters = controlledFilters ?? localFilters;

  const updateFilter = useCallback(<K extends keyof JobFilterState>(key: K, value: JobFilterState[K]) => {
    const next: JobFilterState = {
      ...filters,
      [key]: value,
      page: key === 'page' ? (value as number) : 1,
    };
    if (onFiltersChange) {
      onFiltersChange(next);
    } else {
      setLocalFilters(next);
    }
  }, [filters, onFiltersChange]);

  const clearFilters = useCallback(() => {
    if (onClearFilters) {
      onClearFilters();
    } else if (onFiltersChange) {
      onFiltersChange(DEFAULT_JOB_FILTER_STATE);
    } else {
      setLocalFilters(DEFAULT_JOB_FILTER_STATE);
    }
  }, [onClearFilters, onFiltersChange]);

  const activeFilterCount = countActiveJobFilters(filters);
  const usingExpandedPool = Boolean(allSearchableJobs && activeFilterCount > 0);
  const sourceJobs = usingExpandedPool && allSearchableJobs ? allSearchableJobs : jobs;

  const availableFilterables = useMemo(
    () => (allSearchableJobs && allSearchableJobs.length > 0 ? allSearchableJobs : jobs).map(jobPostingToFilterable),
    [allSearchableJobs, jobs],
  );

  const queryResult = useMemo(
    () => applyJobFiltersAndSort(sourceJobs, jobPostingToFilterable, filters),
    [filters, sourceJobs],
  );

  const setJobFeedback = useCallback((jobId: string, feedback: JobApplyFeedback | null) => {
    setFeedbackByJob((current) => {
      if (!feedback) {
        const next = { ...current };
        delete next[jobId];
        return next;
      }
      return { ...current, [jobId]: feedback };
    });
  }, []);

  const applyVisitResult = useCallback((jobId: string, result: void | ApplyVisitResult) => {
    if (!result) return;
    if (result.status === 'visited') {
      setJobFeedback(jobId, { status: 'awaiting_confirmation', message: result.message });
    } else if (result.status === 'popup_blocked') {
      setJobFeedback(jobId, { status: 'popup_blocked', message: result.message });
    } else if (result.status === 'error') {
      setJobFeedback(jobId, { status: 'visit_error', message: result.message });
    } else if (result.status === 'already_tracked') {
      setJobFeedback(jobId, { status: 'already_tracked', message: result.message });
    }
  }, [setJobFeedback]);

  const handleApply = async (job: JobPosting): Promise<void> => {
    if (applyingId) return;
    setApplyingId(job.id);
    try {
      const result = await onApply(job);
      applyVisitResult(job.id, result);
    } catch (error: unknown) {
      setJobFeedback(job.id, {
        status: 'visit_error',
        message: error instanceof Error ? error.message : 'Unable to save this visit.',
      });
    } finally {
      setApplyingId(null);
    }
  };

  const handleRetrySaveVisit = async (job: JobPosting): Promise<void> => {
    if (applyingId) return;
    if (!onRetrySaveVisit) {
      await handleApply(job);
      return;
    }
    setApplyingId(job.id);
    try {
      const result = await onRetrySaveVisit(job);
      applyVisitResult(job.id, result);
    } catch (error: unknown) {
      setJobFeedback(job.id, {
        status: 'visit_error',
        message: error instanceof Error ? error.message : 'Unable to save this visit.',
      });
    } finally {
      setApplyingId(null);
    }
  };

  const handleConfirm = async (job: JobPosting): Promise<void> => {
    if (!onConfirmApply || confirmingId) return;
    setConfirmingId(job.id);
    try {
      await onConfirmApply(job);
      setJobFeedback(job.id, null);
    } catch (error: unknown) {
      setJobFeedback(job.id, {
        status: 'confirm_error',
        message: error instanceof Error ? error.message : 'Unable to confirm this application.',
      });
    } finally {
      setConfirmingId(null);
    }
  };

  const renderedJobs = showFilters ? queryResult.items : jobs;

  return (
    <div>
      {showFilters && (
        <JobFilterBar
          filters={filters}
          availableJobs={availableFilterables}
          onChange={updateFilter}
          onClear={clearFilters}
          validationError={queryResult.validationError}
          idPrefix={idPrefix}
        />
      )}

      {showFilters && usingExpandedPool && !queryResult.validationError && (
        <p className="mt-3 text-xs text-stone-400">
          Searching across all {sourceJobs.length} published {sourceJobs.length === 1 ? 'role' : 'roles'} (clear filters to return to profile matches).
        </p>
      )}

      {showFilters && queryResult.validationError ? (
        <div className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] p-8">
          <EmptyState
            icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
            title="Invalid filter criteria"
            description={queryResult.validationError}
            action={
              <Button
                type="button"
                onClick={clearFilters}
                className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : renderedJobs.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] p-8">
          <EmptyState
            icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
            title={showFilters && activeFilterCount > 0 ? 'No jobs match the current filters' : 'No opportunities found'}
            description={
              showFilters && activeFilterCount > 0
                ? `0 of ${sourceJobs.length} ${sourceJobs.length === 1 ? 'role matches' : 'roles match'} your ${activeFilterCount} active ${activeFilterCount === 1 ? 'filter' : 'filters'}. Adjust or clear filters to view available roles.`
                : emptyMessage
            }
            action={
              showFilters && activeFilterCount > 0 ? (
                <Button
                  type="button"
                  onClick={clearFilters}
                  className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            {renderedJobs.map((job) => {
              const filterable = jobPostingToFilterable(job);
              const workMode = resolveEffectiveWorkMode(filterable);
              const compensationLabel = formatCompensationLabel(filterable);
              const deadlineInfo = formatDeadlineLabel(job.applicationDeadline ?? null);
              const existingApp = userId && applications
                ? findMatchingApplication(applications, {
                  userId,
                  jobId: job.id,
                  company: job.company,
                  jobTitle: job.title,
                })
                : undefined;
              const alreadyConfirmed = Boolean(existingApp && isConfirmedStage(existingApp.status));
              const feedback = feedbackByJob[job.id];

              return (
                <article key={job.id} className="flex flex-col rounded-2xl border border-stone-800 bg-[#28201E] p-5 text-stone-200">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-base font-semibold text-stone-100">
                        <Link
                          href={`/dashboard/jobs/${encodeURIComponent(job.id)}`}
                          className="transition-colors hover:text-red-300 focus-visible:outline-none focus-visible:underline"
                        >
                          {job.title}
                        </Link>
                      </h2>
                      <p className="mt-0.5 text-xs text-stone-400">{job.company}</p>
                    </div>
                    {typeof job.matchScore === 'number' && (
                      <span className="rounded border border-stone-700 bg-stone-800 px-2 py-0.5 font-mono text-xs font-semibold text-stone-200">
                        {job.matchScore}% match
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-400">
                    <span className="inline-flex items-center">
                      <MapPin className="mr-1.5 h-3.5 w-3.5 text-stone-400" />
                      {job.location || 'Unspecified location'}
                    </span>
                    <span className="inline-flex items-center">
                      <Wallet className="mr-1.5 h-3.5 w-3.5 text-stone-400" />
                      {compensationLabel}
                    </span>
                    {deadlineInfo && (
                      <span className={cn('inline-flex items-center', deadlineInfo.expired ? 'text-amber-300' : 'text-stone-400')}>
                        <CalendarClock className="mr-1.5 h-3.5 w-3.5" />
                        {deadlineInfo.label}
                      </span>
                    )}
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <span className="rounded border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] font-medium text-stone-300">
                      {formatFacetLabel(job.employmentType)}
                    </span>
                    {workMode && (
                      <span className="rounded border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-300">
                        {formatFacetLabel(workMode)}
                      </span>
                    )}
                    {job.remoteEligibility && (
                      <span className="rounded border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                        Eligible: {job.remoteEligibility}
                      </span>
                    )}
                    {job.field && (
                      <span className="rounded border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                        {formatFacetLabel(job.field)}
                      </span>
                    )}
                    {job.experienceLevel && (
                      <span className="rounded border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                        {formatFacetLabel(job.experienceLevel)}
                      </span>
                    )}
                  </div>
                  <p className="mt-3 line-clamp-3 flex-1 text-xs leading-relaxed text-stone-300">
                    {job.matchReason ?? job.description}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {job.requiredSkills.slice(0, 6).map((skill) => (
                      <span key={skill} className="rounded border border-stone-800 bg-stone-900/80 px-2 py-0.5 text-xs text-stone-400">
                        {skill}
                      </span>
                    ))}
                  </div>
                  <div className="mt-5 flex flex-col gap-2 border-t border-stone-800/80 pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs uppercase tracking-wider text-stone-400">
                        {job.source ?? 'Partner role'}
                      </span>
                      <div className="flex items-center gap-2">
                        <Link
                          href={`/dashboard/jobs/${encodeURIComponent(job.id)}`}
                          className="rounded-lg border border-stone-700 bg-stone-900 px-3 py-1.5 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-800 hover:text-white"
                        >
                          View details
                        </Link>
                        {alreadyConfirmed && existingApp && (
                          <span className="rounded border border-stone-700 bg-stone-900 px-2 py-0.5 text-[11px] font-medium text-stone-300">
                            Tracked: {formatApplicationStageLabel(existingApp.status)}
                          </span>
                        )}
                        <Button
                          size="sm"
                          disabled={!job.applicationUrl || applyingId === job.id}
                          onClick={() => void handleApply(job)}
                          className="rounded-lg bg-[#D93829] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] active:bg-[#AB281B] disabled:opacity-50"
                        >
                          {applyingId === job.id && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                          <span>{alreadyConfirmed ? 'View posting' : 'Apply externally'}</span>
                          <ExternalLink className="ml-1.5 h-3 w-3" />
                        </Button>
                      </div>
                    </div>

                    {!alreadyConfirmed && !feedback && existingApp?.status === 'saved' && onConfirmApply && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-800 bg-stone-900/70 px-2.5 py-2 text-[11px] text-stone-300">
                        <span>Saved visit (not submitted yet)</span>
                        <button
                          type="button"
                          onClick={() => void handleConfirm(job)}
                          disabled={confirmingId === job.id}
                          className="rounded-md bg-stone-800 px-2.5 py-1 font-semibold text-stone-100 transition-colors hover:bg-stone-700 disabled:opacity-50"
                        >
                          {confirmingId === job.id ? 'Saving...' : 'Mark as applied'}
                        </button>
                      </div>
                    )}

                    {!alreadyConfirmed && feedback?.status === 'awaiting_confirmation' && onConfirmApply && (
                      <div role="status" className="rounded-lg border border-stone-700 bg-stone-900/90 p-2.5 text-xs text-stone-300">
                        <p>External posting opened. Did you submit your application?</p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleConfirm(job)}
                            disabled={confirmingId === job.id}
                            className="rounded-md bg-[#D93829] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#C22F21] disabled:opacity-50"
                          >
                            {confirmingId === job.id ? 'Saving...' : 'Mark as applied'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setJobFeedback(job.id, null)}
                            disabled={confirmingId === job.id}
                            className="rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 text-[11px] font-medium text-stone-200 transition-colors hover:bg-stone-700 disabled:opacity-50"
                          >
                            Not yet
                          </button>
                        </div>
                      </div>
                    )}

                    {feedback?.status === 'already_tracked' && feedback.message && (
                      <p role="status" className="text-[11px] text-stone-300">
                        {feedback.message}
                      </p>
                    )}

                    {feedback?.status === 'popup_blocked' && feedback.message && (
                      <p role="alert" className="rounded-lg border border-amber-900/40 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-300">
                        {feedback.message}
                      </p>
                    )}

                    {feedback?.status === 'visit_error' && feedback.message && (
                      <div role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-2.5 py-2 text-[11px] text-red-300">
                        <p>{feedback.message}</p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleRetrySaveVisit(job)}
                            disabled={applyingId === job.id}
                            className="rounded-md border border-red-800 bg-red-950/50 px-2.5 py-1 font-semibold text-red-200 transition-colors hover:bg-red-900/50 disabled:opacity-50"
                          >
                            {applyingId === job.id ? 'Retrying...' : 'Retry save'}
                          </button>
                          {onConfirmApply && (
                            <button
                              type="button"
                              onClick={() => void handleConfirm(job)}
                              disabled={confirmingId === job.id}
                              className="rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 font-medium text-stone-200 transition-colors hover:bg-stone-700 disabled:opacity-50"
                            >
                              Mark as applied
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {feedback?.status === 'confirm_error' && feedback.message && (
                      <div role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-2.5 py-2 text-[11px] text-red-300">
                        <p>{feedback.message}</p>
                        <button
                          type="button"
                          onClick={() => void handleConfirm(job)}
                          disabled={confirmingId === job.id}
                          className="mt-2 rounded-md border border-red-800 bg-red-950/50 px-2.5 py-1 font-semibold text-red-200 transition-colors hover:bg-red-900/50 disabled:opacity-50"
                        >
                          {confirmingId === job.id ? 'Retrying...' : 'Retry confirmation'}
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {showFilters && (
            <JobPagination
              page={queryResult.page}
              pageSize={queryResult.pageSize}
              totalCount={queryResult.totalCount}
              totalPages={queryResult.totalPages}
              onPageChange={(nextPage) => updateFilter('page', nextPage)}
            />
          )}
        </>
      )}
    </div>
  );
}

export default JobBoard;
