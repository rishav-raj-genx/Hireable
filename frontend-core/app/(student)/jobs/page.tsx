'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { BriefcaseBusiness, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/shared/page-header';
import { JobBoard } from '@/components/jobs/job-board';
import { ApplicationKanban } from '@/components/jobs/application-kanban';
import { EmptyState } from '@/components/shared/empty-state';
import { useApplicationStore } from '@/stores/application-store';
import { useAuthStore } from '@/stores/auth-store';
import { useJobStore } from '@/stores/job-store';
import { normalizeDiscoveredJobs } from '@/lib/data-adapters';
import type { JobPosting } from '@/types';
import { toast } from '@/lib/toast';
import { isOfficialJob } from '@/lib/jobs';
import {
  DEFAULT_JOB_FILTER_STATE,
  JOB_FILTER_PARAM_KEYS,
  jobFilterStatesEqual,
  parseJobFilterState,
  writeJobFilterStateToParams,
  type JobFilterState,
} from '@/lib/job-filters';
import {
  findMatchingApplication,
  formatApplicationStageLabel,
  isConfirmedStage,
  openExternalPosting,
  type ApplyVisitResult,
} from '@/lib/applications';
import { matchesJobProfile } from '@/lib/job-matching';

type JobsTab = 'matched' | 'official' | 'tracker';

function parseJobsTab(raw: string | null): JobsTab {
  if (raw === 'official' || raw === 'tracker') return raw;
  return 'matched';
}

function JobsWorkspace() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchKey = params.toString();
  const [tab, setTab] = useState<JobsTab>(() => parseJobsTab(params.get('tab')));
  const [filters, setFilters] = useState<JobFilterState>(() => parseJobFilterState(params));

  useEffect(() => {
    const parsed = new URLSearchParams(searchKey);
    const nextTab = parseJobsTab(parsed.get('tab'));
    const nextFilters = parseJobFilterState(parsed);
    setTab((current) => (current === nextTab ? current : nextTab));
    setFilters((current) => (jobFilterStatesEqual(current, nextFilters) ? current : nextFilters));
  }, [searchKey]);

  const selectTab = useCallback((nextTab: JobsTab) => {
    setTab(nextTab);
    const nextParams = new URLSearchParams(params.toString());
    nextParams.delete('page');
    if (nextTab === 'matched') {
      nextParams.delete('tab');
    } else {
      nextParams.set('tab', nextTab);
    }
    const query = nextParams.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [params, pathname, router]);

  const handleFiltersChange = useCallback((nextFilters: JobFilterState) => {
    setFilters(nextFilters);
    const nextParams = writeJobFilterStateToParams(new URLSearchParams(params.toString()), nextFilters);
    const query = nextParams.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [params, pathname, router]);

  const handleClearFilters = useCallback(() => {
    setFilters(DEFAULT_JOB_FILTER_STATE);
    const nextParams = new URLSearchParams(params.toString());
    for (const key of JOB_FILTER_PARAM_KEYS) {
      nextParams.delete(key);
    }
    const query = nextParams.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [params, pathname, router]);

  const [allDiscovered, setAllDiscovered] = useState<JobPosting[]>([]);
  const [discoveredMatches, setDiscoveredMatches] = useState<JobPosting[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const autoDiscoveryRequested = useRef(false);
  const user = useAuthStore((state) => state.user);
  const { jobs, matchedJobs: storedMatches, isHydrated, hydrate } = useJobStore();
  const {
    applications,
    isHydrated: applicationsHydrated,
    error: applicationsError,
    hydrate: hydrateApplications,
    addApplication,
    moveApplication,
  } = useApplicationStore();

  const matchProfile = useMemo(() => ({
    id: user?.id,
    targetRole: user?.targetRole ?? '',
    skills: user?.skills ?? [],
  }), [user?.id, user?.skills, user?.targetRole]);

  useEffect(() => {
    if (user?.id) {
      void hydrate(matchProfile);
      void hydrateApplications(user.id);
    } else {
      void hydrate(undefined);
      void hydrateApplications(undefined);
    }
  }, [hydrate, hydrateApplications, matchProfile, user?.id]);

  const discover = useCallback(async (shouldForceRefresh = false) => {
    setDiscovering(true);
    setDiscoveryError(null);
    try {
      const response = await fetch('/api/jobs/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force_refresh: shouldForceRefresh, max_results: 100 }),
      });
      const payload: unknown = await response.json();
      if (!response.ok) {
        throw new Error(
          typeof payload === 'object' && payload !== null && 'error' in payload
            ? String(payload.error)
            : 'Discovery unavailable.'
        );
      }
      const rawJobs = typeof payload === 'object' && payload !== null && 'jobs' in payload ? payload.jobs : [];
      const normalizedPublished = normalizeDiscoveredJobs(rawJobs).filter(
        (job) => job.status === 'published',
      );
      setAllDiscovered(normalizedPublished);
      setDiscoveredMatches(
        normalizedPublished.filter((job) => matchesJobProfile(job, matchProfile)),
      );
    } catch (error) {
      setDiscoveryError(error instanceof Error ? error.message : 'Discovery unavailable.');
      setDiscoveredMatches(storedMatches);
    } finally {
      setDiscovering(false);
    }
  }, [matchProfile, storedMatches]);

  useEffect(() => {
    if (!isHydrated || autoDiscoveryRequested.current) return;
    autoDiscoveryRequested.current = true;
    void discover(false);
  }, [discover, isHydrated]);

  const persistVisit = useCallback(async (job: JobPosting): Promise<ApplyVisitResult> => {
    if (!user || !job.applicationUrl) {
      return {
        status: 'error',
        message: !user ? 'Sign in to apply and track roles.' : 'Application link unavailable.',
      };
    }

    const existing = findMatchingApplication(applications, {
      userId: user.id,
      jobId: job.id,
      company: job.company,
      jobTitle: job.title,
    });
    if (existing && isConfirmedStage(existing.status)) {
      const stageLabel = formatApplicationStageLabel(existing.status);
      const message = `External posting opened. Existing tracker status (${stageLabel}) preserved.`;
      toast.info(message);
      return { status: 'already_tracked', message, existingStatus: existing.status };
    }

    if (existing?.status === 'saved') {
      const message = 'External posting opened. Confirm once you submit your application.';
      toast.info(message);
      return { status: 'visited', message, existingStatus: 'saved' };
    }

    try {
      await addApplication({
        jobId: job.id,
        userId: user.id,
        company: job.company,
        jobTitle: job.title,
        status: 'saved',
        applicationDate: new Date().toISOString().slice(0, 10),
        jobPostingUrl: job.applicationUrl,
      });
      const message = 'External posting opened and saved as a draft visit. Confirm once you submit.';
      toast.info(message);
      return { status: 'visited', message, existingStatus: 'saved' };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save this job visit.';
      toast.error(message);
      return { status: 'error', message };
    }
  }, [addApplication, applications, user]);

  const applyAndLog = useCallback(async (job: JobPosting): Promise<ApplyVisitResult> => {
    if (!user || !job.applicationUrl) {
      return {
        status: 'error',
        message: !user ? 'Sign in to apply and track roles.' : 'Application link unavailable.',
      };
    }

    if (!openExternalPosting(job.applicationUrl)) {
      const message =
        'Pop-up blocked — external posting did not open. Allow pop-ups for this site and click Apply again.';
      toast.error(message);
      return { status: 'popup_blocked', message };
    }

    return persistVisit(job);
  }, [persistVisit, user]);

  const confirmApplied = useCallback(async (job: JobPosting): Promise<void> => {
    if (!user || !job.applicationUrl) {
      throw new Error(!user ? 'Sign in to confirm this application.' : 'Application link unavailable.');
    }

    const existing = findMatchingApplication(applications, {
      userId: user.id,
      jobId: job.id,
      company: job.company,
      jobTitle: job.title,
    });
    if (existing && isConfirmedStage(existing.status)) {
      toast.info(`Existing tracker status (${formatApplicationStageLabel(existing.status)}) preserved.`);
      return;
    }

    try {
      await addApplication({
        jobId: job.id,
        userId: user.id,
        company: job.company,
        jobTitle: job.title,
        status: 'applied',
        applicationDate: new Date().toISOString().slice(0, 10),
        jobPostingUrl: job.applicationUrl,
      });
      toast.success(`Application confirmed for ${job.company}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not confirm the application.';
      toast.error(message);
      throw error instanceof Error ? error : new Error(message);
    }
  }, [addApplication, applications, user]);

  const officialJobs = useMemo(
    () => jobs.filter((job) => job.status === 'published' && isOfficialJob(job)),
    [jobs],
  );
  const allPublishedJobs = useMemo(() => {
    const byId = new Map<string, JobPosting>();
    for (const job of allDiscovered) {
      if (job.status === 'published') byId.set(job.id, job);
    }
    for (const job of jobs) {
      if (job.status === 'published' && !byId.has(job.id)) {
        byId.set(job.id, job);
      }
    }
    return Array.from(byId.values());
  }, [allDiscovered, jobs]);
  const fallbackMatched = discoveredMatches.length ? discoveredMatches : storedMatches;
  const tabs: Array<{ id: JobsTab; label: string }> = [
    { id: 'matched', label: 'Matched jobs' },
    { id: 'official', label: 'Official opportunities' },
    { id: 'tracker', label: 'Application tracker' },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Jobs workspace"
        description="Discover profile-matched roles, browse official placements, and track each application in one place."
        action={
          tab === 'matched' ? (
            <Button
              variant="outline"
              disabled={discovering}
              onClick={() => void discover(true)}
              className="rounded-lg border-stone-800 bg-stone-900 text-xs font-medium text-stone-200 hover:bg-stone-800"
            >
              {discovering ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-2 h-3.5 w-3.5" />}
              Refresh matches
            </Button>
          ) : undefined
        }
      />

      <div role="tablist" aria-label="Jobs workspace" className="inline-flex rounded-lg border border-stone-800 bg-[#28201E] p-1">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => selectTab(item.id)}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${
              tab === item.id
                ? 'border border-stone-700 bg-stone-800 text-stone-100 shadow-none'
                : 'text-stone-400 hover:text-stone-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {discoveryError && tab === 'matched' && (
        <p className="rounded-lg border border-amber-900/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-300">
          Automation unavailable; showing Supabase fallback. {discoveryError}
        </p>
      )}

      {tab === 'matched' && (
        <JobBoard
          jobs={fallbackMatched}
          allSearchableJobs={allPublishedJobs}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onClearFilters={handleClearFilters}
          onApply={applyAndLog}
          onRetrySaveVisit={persistVisit}
          onConfirmApply={confirmApplied}
          applications={applications}
          userId={user?.id}
          emptyMessage="No matched jobs are available yet."
          idPrefix="student-matched-jobs"
        />
      )}

      {tab === 'official' && (
        <JobBoard
          jobs={officialJobs}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onClearFilters={handleClearFilters}
          onApply={applyAndLog}
          onRetrySaveVisit={persistVisit}
          onConfirmApply={confirmApplied}
          applications={applications}
          userId={user?.id}
          emptyMessage="No official jobs are currently published."
          idPrefix="student-official-jobs"
        />
      )}

      {tab === 'tracker' && applicationsError && (
        <p role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-300">
          {applicationsError}
        </p>
      )}

      {tab === 'tracker' && !applicationsHydrated && (
        <div className="grid min-h-48 place-items-center">
          <Loader2 className="h-6 w-6 animate-spin text-stone-400" />
        </div>
      )}

      {tab === 'tracker' && applicationsHydrated && applications.length > 0 && (
        <ApplicationKanban applications={applications} onMove={moveApplication} />
      )}

      {tab === 'tracker' && applicationsHydrated && applications.length === 0 && (
        <div className="rounded-2xl border border-stone-800 bg-[#28201E] p-8">
          <EmptyState
            icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
            title="No applications tracked yet"
            description="Apply to a matched opportunity or log an application to view your stage progression."
            action={
              <Button
                onClick={() => selectTab('matched')}
                className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
              >
                Discover Jobs
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}

export default function JobsPage() {
  return (
    <Suspense fallback={<div className="grid min-h-64 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-stone-400" /></div>}>
      <JobsWorkspace />
    </Suspense>
  );
}
