'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Loader2,
  MapPin,
  Mic2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
  Wifi,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/shared/empty-state';
import { JobFilterBar, JobPagination } from '@/components/jobs/JobFilterBar';
import { TrackedApplyLink } from '@/components/jobs/TrackedApplyLink';
import {
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJobs,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';
import {
  applyJobFiltersAndSort,
  countActiveJobFilters,
  DEFAULT_JOB_FILTER_STATE,
  discoveredJobToFilterable,
  formatCompensationLabel,
  formatDeadlineLabel,
  formatFacetLabel,
  JOB_FILTER_PARAM_KEYS,
  jobFilterStatesEqual,
  parseJobFilterState,
  resolveEffectiveWorkMode,
  writeJobFilterStateToParams,
  type JobFilterState,
} from '@/lib/job-filters';
import {
  buildProfileMatchKey,
  isAbortError,
  resolveJobsCacheFreshness,
} from '@/lib/job-freshness';
import { canonicalSkill } from '@/lib/job-matching';
import { cn } from '@/lib/utils';
import type { DiscoveredJob } from '@/types';

export interface CandidateMatchProfile {
  targetRole: string;
  skills: string[];
  targetLocations?: string[];
}

export interface JobFeedFilters extends Partial<JobFilterState> {
  role: string;
  city: string;
  source: string;
}

interface JobsFeedClientProps {
  profile: CandidateMatchProfile | null;
  initialJobs: DiscoveredJob[];
  allJobs?: DiscoveredJob[];
  initialError: string | null;
  initialFilters?: Partial<JobFilterState>;
}

function mergeWithDefaults(partial?: Partial<JobFilterState>): JobFilterState {
  if (!partial) return DEFAULT_JOB_FILTER_STATE;
  return {
    ...DEFAULT_JOB_FILTER_STATE,
    ...partial,
  };
}

export function filterJobsByFeedFilters(jobs: DiscoveredJob[], filters: JobFeedFilters): DiscoveredJob[] {
  return applyJobFiltersAndSort(
    jobs,
    discoveredJobToFilterable,
    mergeWithDefaults(filters),
  ).filteredItems;
}

interface JobCardProps {
  job: DiscoveredJob;
}

const EMPLOYMENT_LABELS: Record<DiscoveredJob['employment_type'], string> = {
  full_time: 'Full time',
  part_time: 'Part time',
  contract: 'Contract',
  internship: 'Internship',
};

function clampScore(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)));
}

function formatPostedAt(value: string | null): string {
  if (!value) return 'Posted date unknown';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Posted date unknown';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function matchBadgeClass(score: number): string {
  if (score >= 80) {
    return 'border-[#D93829]/30 bg-[#D93829]/10 text-stone-200';
  }
  if (score >= 60) {
    return 'border-stone-700 bg-stone-800 text-stone-300';
  }
  return 'border-stone-800 bg-stone-900 text-stone-400';
}

function isAdminOnlyUrl(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    return pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/admin-');
  } catch {
    const normalized = rawUrl.toLowerCase();
    return normalized === '/admin' || normalized.startsWith('/admin/') || normalized.startsWith('/admin-');
  }
}

function resolveDisplayEmploymentType(job: DiscoveredJob): DiscoveredJob['employment_type'] {
  if (
    job.employment_type === 'internship'
    && /\b(senior|staff|principal|lead|manager|director)\b/i.test(job.title)
    && !/\b(intern|internship|co-op|trainee)\b/i.test(job.title)
  ) {
    return 'full_time';
  }
  return job.employment_type;
}

function resolveDisplayMatchReason(job: DiscoveredJob, displayEmploymentType: DiscoveredJob['employment_type']): string {
  const reason = job.match_reason?.trim();
  if (!reason) {
    return job.required_skills.length === 0
      ? 'No required skills listed for this role.'
      : 'Recommended based on your candidate profile.';
  }
  if (displayEmploymentType === 'full_time' && job.employment_type === 'internship') {
    const cleaned = reason
      .split(/\s*(?:\||•)\s*/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !/^Student-friendly role \(intern\)\.?$/i.test(part))
      .join(' | ');
    return cleaned || 'Matched from your target role and technical skills.';
  }
  return reason;
}

const DEFAULT_SOURCE_ATTRIBUTION: Record<string, { label: string; url: string | null }> = {
  weworkremotely_rss: { label: 'We Work Remotely', url: 'https://weworkremotely.com' },
  jobicy_rss: { label: 'Jobicy', url: 'https://jobicy.com' },
  greenhouse_ats: { label: 'Greenhouse', url: null },
  lever_ats: { label: 'Lever', url: null },
  jsearch_api: { label: 'JSearch', url: null },
};

function readSafeAttributionUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'linkedin.com' || host === 'www.linkedin.com' || host.endsWith('.linkedin.com')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveSourceAttribution(job: DiscoveredJob): { label: string; url: string | null } {
  if (job.is_msot_post) {
    return { label: 'MSOT placement office', url: null };
  }
  const sourceKey = (job.source || '').trim().toLowerCase();
  const defaults = DEFAULT_SOURCE_ATTRIBUTION[sourceKey];
  const publisher = job.source_publisher?.trim();
  const label = publisher
    ? sourceKey === 'jsearch_api'
      ? `JSearch · ${publisher}`
      : publisher
    : defaults?.label || job.source || 'Unknown source';
  const url = readSafeAttributionUrl(job.source_attribution_url) ?? defaults?.url ?? null;
  return { label, url };
}

function JobCard({ job }: JobCardProps) {
  const matchScore = typeof job.relevance_score === 'number' ? clampScore(job.relevance_score) : null;
  const matchedSkills = new Set(job.matched_skills.map(canonicalSkill).filter(Boolean));
  const missingSkills = job.required_skills.filter((skill) => !matchedSkills.has(canonicalSkill(skill)));
  const displayEmploymentType = resolveDisplayEmploymentType(job);
  const displayMatchReason = resolveDisplayMatchReason(job, displayEmploymentType);
  const showsMissingInReason = /\bmissing:/i.test(displayMatchReason);
  const hasAdminOnlyUrl = isAdminOnlyUrl(job.url);
  const isClosed = job.publication_status === 'closed' || Boolean(job.closed_at);
  const attribution = resolveSourceAttribution(job);
  const location = job.is_remote
    ? job.location ? `Remote · ${job.location}` : 'Remote'
    : job.location || 'Location not specified';
  const filterable = discoveredJobToFilterable(job);
  const workMode = resolveEffectiveWorkMode(filterable);
  const compensationLabel = formatCompensationLabel(filterable);
  const deadlineInfo = formatDeadlineLabel(job.application_deadline ?? null);

  return (
    <article className={cn(
      'flex min-h-[360px] flex-col rounded-2xl border bg-[#28201E] p-6 transition-colors',
      job.is_msot_post
        ? 'border-stone-700 hover:border-stone-600'
        : 'border-stone-800 hover:border-stone-700',
    )}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-stone-800 bg-stone-900 text-stone-300">
            <Building2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-stone-100">{job.company}</p>
            <p className="mt-0.5 truncate font-mono text-[10px] uppercase tracking-wider text-stone-400">
              {attribution.url ? (
                <a
                  href={attribution.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline decoration-stone-600 underline-offset-2 transition-colors hover:text-stone-200 hover:decoration-stone-400"
                >
                  {attribution.label}
                </a>
              ) : (
                attribution.label
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {job.is_msot_post && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-900/40 bg-amber-950/30 px-2.5 py-1 text-[11px] font-medium text-amber-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> MSOT official
            </span>
          )}
          {job.is_sample && (
            <span className="rounded-full border border-sky-900/50 bg-sky-950/40 px-2.5 py-1 text-[11px] font-medium text-sky-300">
              Sample listing
            </span>
          )}
          {isClosed && (
            <span className="rounded-full border border-red-900/50 bg-red-950/40 px-2.5 py-1 text-[11px] font-medium text-red-300">
              Closed
            </span>
          )}
          <span className="rounded-full border border-stone-800 bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-stone-400">
            {EMPLOYMENT_LABELS[displayEmploymentType]}
          </span>
          <span className={`rounded-full border px-2.5 py-1 text-[11px] font-mono font-medium ${matchScore !== null ? matchBadgeClass(matchScore) : 'border-stone-800 bg-stone-900 text-stone-400'}`}>
            {matchScore !== null ? `${matchScore}% match` : 'Unscored'}
          </span>
        </div>
      </div>

      <div className="mt-5">
        <h2 className="text-xl font-bold leading-snug text-stone-100">
          <Link
            href={`/dashboard/jobs/${encodeURIComponent(job.id)}`}
            className="transition-colors hover:text-red-300 focus-visible:outline-none focus-visible:underline"
          >
            {job.title}
          </Link>
        </h2>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-stone-400">
          <span className="inline-flex items-center gap-1.5">
            {job.is_remote
              ? <Wifi className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
              : <MapPin className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />}
            {location}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
            {formatPostedAt(job.posted_at)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Wallet className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
            {compensationLabel}
          </span>
          {deadlineInfo && (
            <span
              className={cn(
                'inline-flex items-center gap-1.5',
                deadlineInfo.expired ? 'text-amber-300' : 'text-stone-400',
              )}
            >
              <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
              {deadlineInfo.label}
            </span>
          )}
        </div>
        {(workMode || job.remote_eligibility || job.field || job.experience_level) && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {workMode && (
              <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] font-medium text-stone-300">
                {formatFacetLabel(workMode)}
              </span>
            )}
            {job.remote_eligibility && (
              <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                Eligible: {job.remote_eligibility}
              </span>
            )}
            {job.field && (
              <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                {formatFacetLabel(job.field)}
              </span>
            )}
            {job.experience_level && (
              <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2 py-0.5 text-[10px] text-stone-400">
                {formatFacetLabel(job.experience_level)}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-1.5" aria-label="Required skills">
        {job.required_skills.length > 0 ? job.required_skills.slice(0, 8).map((skill) => {
          const isMatched = matchedSkills.has(canonicalSkill(skill));
          return (
            <span
              key={skill}
              className={isMatched
                ? 'rounded-md border border-[#D93829]/30 bg-[#D93829]/10 px-2.5 py-1 text-[11px] font-medium text-stone-200'
                : 'rounded-md border border-stone-800 bg-stone-900/80 px-2.5 py-1 text-[11px] text-stone-400'}
            >
              {skill}
            </span>
          );
        }) : (
          <span className="text-xs text-stone-400">Skills supplied after opening the role</span>
        )}
      </div>

      <div className="mt-auto border-t border-stone-800/80 pt-4">
        <div className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" aria-hidden="true" />
          <div className="min-w-0 text-xs leading-relaxed text-stone-400">
            <p>{displayMatchReason}</p>
            {missingSkills.length > 0 && !showsMissingInReason && (
              <p className="mt-1">Missing: {missingSkills.join(', ')}</p>
            )}
          </div>
        </div>
        <div className="mt-4 flex flex-col items-stretch sm:flex-row sm:items-start gap-2">
          <Link
            href={`/dashboard/jobs/${encodeURIComponent(job.id)}`}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-700 bg-stone-900/90 px-3.5 py-2.5 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-800 hover:text-white"
          >
            View details
          </Link>
          {hasAdminOnlyUrl ? (
            <span
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-900/40 bg-amber-950/20 px-3.5 py-2.5 text-xs font-semibold text-amber-300"
              title="External application link has not been published yet"
            >
              Contact placement office
            </span>
          ) : (
            <TrackedApplyLink
              jobId={job.id}
              company={job.company}
              jobTitle={job.title}
              url={job.url}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#D93829] px-3.5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] active:bg-[#AB281B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D93829]"
            >
              Apply now <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </TrackedApplyLink>
          )}
          <Link
            href={`/dashboard/interview?role=${encodeURIComponent(job.title)}&company=${encodeURIComponent(job.company)}&skills=${encodeURIComponent(job.required_skills.join(','))}&jobId=${encodeURIComponent(job.id)}`}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800/90 px-3.5 py-2.5 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-700 hover:text-white"
          >
            <Mic2 className="h-3.5 w-3.5 text-red-400" aria-hidden="true" />
            Practice Interview
          </Link>
        </div>
      </div>
    </article>
  );
}

export function JobsFeedClient({
  profile,
  initialJobs,
  allJobs,
  initialError,
  initialFilters,
}: JobsFeedClientProps) {
  const [jobs, setJobs] = useState<DiscoveredJob[]>(initialJobs);
  const [catalogJobs, setCatalogJobs] = useState<DiscoveredJob[] | undefined>(allJobs);
  const [browseAll, setBrowseAll] = useState<boolean>(false);
  const [filters, setFilters] = useState<JobFilterState>(() => mergeWithDefaults(initialFilters));
  const [isDiscovering, setIsDiscovering] = useState<boolean>(
    initialJobs.length === 0 && (!allJobs || allJobs.length === 0) && !initialError,
  );
  const [loadError, setLoadError] = useState<string | null>(initialError);
  const autoTriggeredRef = useRef<boolean>(false);
  const discoverControllerRef = useRef<AbortController | null>(null);
  const discoverSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const hasCatalogRef = useRef<boolean>(allJobs !== undefined);
  hasCatalogRef.current = catalogJobs !== undefined;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      discoverControllerRef.current?.abort();
    };
  }, []);

  const searchKey = searchParams.toString();

  useEffect(() => {
    const nextFilters = parseJobFilterState(new URLSearchParams(searchKey));
    setFilters((current) => (jobFilterStatesEqual(current, nextFilters) ? current : nextFilters));
  }, [searchKey]);

  const replaceUrlWithFilters = useCallback((nextState: JobFilterState) => {
    const params = writeJobFilterStateToParams(new URLSearchParams(searchParams.toString()), nextState);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const updateFilter = useCallback(<K extends keyof JobFilterState>(key: K, value: JobFilterState[K]) => {
    setFilters((current) => {
      const next: JobFilterState = {
        ...current,
        [key]: value,
        page: key === 'page' ? (value as number) : 1,
      };
      replaceUrlWithFilters(next);
      return next;
    });
  }, [replaceUrlWithFilters]);

  const clearFilters = useCallback(() => {
    setFilters(DEFAULT_JOB_FILTER_STATE);
    setBrowseAll(false);
    const params = new URLSearchParams(searchParams.toString());
    for (const key of JOB_FILTER_PARAM_KEYS) {
      params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const activeFilterCount = countActiveJobFilters(filters);
  const hasActiveFilters = activeFilterCount > 0;
  const usingCatalogPool = Boolean(catalogJobs && (hasActiveFilters || browseAll));
  const sourceJobs = usingCatalogPool && catalogJobs ? catalogJobs : jobs;

  const availableFilterables = useMemo(
    () => (catalogJobs && catalogJobs.length > 0 ? catalogJobs : jobs).map(discoveredJobToFilterable),
    [catalogJobs, jobs],
  );

  const queryResult = useMemo(
    () => applyJobFiltersAndSort(
      sourceJobs,
      discoveredJobToFilterable,
      filters,
      undefined,
      { targetRole: profile?.targetRole ?? '' },
    ),
    [filters, profile?.targetRole, sourceJobs],
  );

  const visibleJobs = queryResult.items;
  const cacheFreshness = useMemo(
    () => resolveJobsCacheFreshness(sourceJobs),
    [sourceJobs],
  );

  const triggerDiscover = useCallback(async (forceRefresh = false) => {
    autoTriggeredRef.current = true;
    const requestSeq = ++discoverSeqRef.current;
    discoverControllerRef.current?.abort();
    const controller = new AbortController();
    discoverControllerRef.current = controller;

    setIsDiscovering(true);
    setLoadError(null);
    try {
      const queryOverride = filters.q.trim() || filters.role.trim();
      const cityOverride = filters.city.trim();
      const bodyPayload: Record<string, unknown> = {
        max_results: 100,
        ...(forceRefresh ? { force_refresh: true } : {}),
      };
      if (queryOverride) bodyPayload.query = queryOverride;
      if (cityOverride) bodyPayload.locations = [cityOverride];

      const res = await fetch('/api/jobs/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });
      if (controller.signal.aborted || requestSeq !== discoverSeqRef.current || !isMountedRef.current) {
        return;
      }
      if (!res.ok) {
        const errorData = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errorData?.error || 'Unable to load job listings right now.');
      }
      const data = (await res.json()) as { jobs?: unknown[] };
      if (controller.signal.aborted || requestSeq !== discoverSeqRef.current || !isMountedRef.current) {
        return;
      }
      if (data && Array.isArray(data.jobs)) {
        const normalized = normalizeDiscoveredJobs(data.jobs);
        const rankedAll = personalizeAndRankDiscoveredJobs(normalized, profile?.skills ?? [], {
          targetRole: profile?.targetRole ?? '',
        });
        if (hasCatalogRef.current) {
          setCatalogJobs(rankedAll);
        }
        if (queryOverride || hasActiveFilters || browseAll) {
          setJobs(rankedAll);
        } else {
          const roleFiltered = filterDiscoveredJobsForTargetRole(normalized, profile?.targetRole ?? '');
          setJobs(personalizeAndRankDiscoveredJobs(roleFiltered, profile?.skills ?? [], {
            targetRole: profile?.targetRole ?? '',
          }));
        }
        router.refresh();
      }
    } catch (err: unknown) {
      if (
        isAbortError(err, controller.signal)
        || requestSeq !== discoverSeqRef.current
        || !isMountedRef.current
      ) {
        return;
      }
      const msg = err instanceof Error && err.message.trim()
        ? err.message
        : 'Unable to load job listings right now.';
      setLoadError(msg);
    } finally {
      if (requestSeq === discoverSeqRef.current && isMountedRef.current) {
        setIsDiscovering(false);
      }
    }
  }, [browseAll, filters.city, filters.q, filters.role, hasActiveFilters, profile?.skills, profile?.targetRole, router]);

  useEffect(() => {
    const discoveryPool = catalogJobs ?? jobs;
    const hasDiscoveredJobs = discoveryPool.some((j) => !j.is_msot_post);
    if (!hasDiscoveredJobs && !loadError && !autoTriggeredRef.current) {
      autoTriggeredRef.current = true;
      void triggerDiscover(false);
    }
  }, [catalogJobs, jobs, loadError, triggerDiscover]);

  const profileMatchKey = useMemo(
    () => buildProfileMatchKey({
      targetRole: profile?.targetRole,
      skills: profile?.skills,
      targetLocations: profile?.targetLocations,
    }),
    [profile?.skills, profile?.targetLocations, profile?.targetRole],
  );
  const previousMatchKeyRef = useRef<string>(profileMatchKey);
  useEffect(() => {
    if (previousMatchKeyRef.current !== profileMatchKey) {
      previousMatchKeyRef.current = profileMatchKey;
      autoTriggeredRef.current = false;
      void triggerDiscover(true);
    }
  }, [profileMatchKey, triggerDiscover]);

  return (
    <>
      <JobFilterBar
        filters={filters}
        availableJobs={availableFilterables}
        onChange={updateFilter}
        onClear={clearFilters}
        validationError={queryResult.validationError}
        idPrefix="dashboard-jobs"
      />

      {isDiscovering && jobs.length === 0 && (!catalogJobs || catalogJobs.length === 0) ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-red-400" aria-hidden="true" />
            <h3 className="mt-4 text-base font-semibold text-stone-100">Fetching tailored opportunities...</h3>
            <p className="mt-1 max-w-md text-xs text-stone-400 leading-relaxed">
              Scanning live ATS feeds and calibrating roles for your candidate profile.
            </p>
          </CardContent>
        </Card>
      ) : queryResult.validationError ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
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
          </CardContent>
        </Card>
      ) : visibleJobs.length > 0 ? (
        <section className="mt-6" aria-labelledby="matches-heading">
          {loadError && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-900/50 bg-red-950/40 px-4 py-3 text-xs text-red-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
                <span>
                  Failed to refresh job listings: {loadError}{' '}
                  Showing cached jobs ({cacheFreshness.lastCheckedAt
                    ? `last checked ${cacheFreshness.ageLabel}`
                    : 'check time unavailable'}).
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triggerDiscover(true)}
                disabled={isDiscovering}
                className="h-7 rounded-lg border-red-800/70 bg-red-950/60 px-2.5 text-xs text-red-100 hover:bg-red-900/60"
              >
                <RefreshCw className={cn('mr-1.5 h-3 w-3', isDiscovering && 'animate-spin')} />
                Retry
              </Button>
            </div>
          )}
          {!loadError && cacheFreshness.isStale && (
            <div
              role="status"
              className="mb-4 flex items-center gap-2 rounded-xl border border-amber-900/50 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200"
            >
              <Clock3 className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>
                Cached job listings were last checked {cacheFreshness.ageLabel} and may be out of date.
              </span>
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">
                {filters.sort === 'relevance' ? 'Ranked by relevance' : `Sorted by ${formatFacetLabel(filters.sort)}`}
              </p>
              <h2 id="matches-heading" className="mt-0.5 text-lg font-bold text-stone-100">Best opportunities for you</h2>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <p
                className="font-mono text-xs text-stone-400"
                title={cacheFreshness.lastCheckedAt ?? undefined}
              >
                {cacheFreshness.lastCheckedAt
                  ? `Last checked ${cacheFreshness.ageLabel}`
                  : 'Check time unavailable'}
              </p>
              <p className="font-mono text-xs text-stone-400">
                {queryResult.totalCount} published {queryResult.totalCount === 1 ? 'role' : 'roles'}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triggerDiscover(true)}
                disabled={isDiscovering}
                className="h-8 rounded-lg border-stone-700 bg-stone-800/80 px-2.5 text-xs text-stone-300 hover:bg-stone-700"
              >
                <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', isDiscovering && 'animate-spin')} />
                {isDiscovering ? 'Scanning...' : 'Refresh'}
              </Button>
            </div>
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            {visibleJobs.map((job) => <JobCard key={job.id} job={job} />)}
          </div>
          <JobPagination
            page={queryResult.page}
            pageSize={queryResult.pageSize}
            totalCount={queryResult.totalCount}
            totalPages={queryResult.totalPages}
            onPageChange={(nextPage) => updateFilter('page', nextPage)}
          />
        </section>
      ) : loadError ? (
        <Card className="mt-6 rounded-2xl border border-red-900/50 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <div role="alert">
              <EmptyState
                icon={<AlertTriangle className="h-6 w-6 text-red-400" />}
                title="Unable to load job listings"
                description={loadError}
                action={
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <Button
                      onClick={() => void triggerDiscover()}
                      disabled={isDiscovering}
                      className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
                    >
                      <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', isDiscovering && 'animate-spin')} />
                      {isDiscovering ? 'Retrying...' : 'Retry'}
                    </Button>
                    <Link href="/tracker">
                      <Button variant="outline" className="rounded-lg border-stone-700 bg-stone-800 px-4 text-xs font-semibold text-stone-200 hover:bg-stone-700">
                        View Application Tracker
                      </Button>
                    </Link>
                  </div>
                }
              />
            </div>
          </CardContent>
        </Card>
      ) : hasActiveFilters && sourceJobs.length > 0 ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No jobs match the current filters"
              description={`0 of ${sourceJobs.length} loaded ${sourceJobs.length === 1 ? 'role matches' : 'roles match'} your ${activeFilterCount} active ${activeFilterCount === 1 ? 'filter' : 'filters'}. Adjust or clear filters to see available roles.`}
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
          </CardContent>
        </Card>
      ) : !usingCatalogPool && jobs.length === 0 && catalogJobs && catalogJobs.length > 0 ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No jobs match your target role"
              description={`0 of ${catalogJobs.length} published ${catalogJobs.length === 1 ? 'role matches' : 'roles match'} "${profile?.targetRole || 'your target role'}". Expired, senior, and unrelated roles are hidden by default.`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Button
                    type="button"
                    onClick={() => setBrowseAll(true)}
                    className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
                  >
                    Browse all {catalogJobs.length} published roles
                  </Button>
                  <Link href="/dashboard/profile">
                    <Button variant="outline" className="rounded-lg border-stone-700 bg-stone-800 px-4 text-xs font-semibold text-stone-200 hover:bg-stone-700">
                      <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                      Update Target Role
                    </Button>
                  </Link>
                </div>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No matching jobs found"
              description="No open roles currently match your profile criteria. Update your candidate profile or scan again for new postings."
              action={
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Button
                    onClick={() => void triggerDiscover()}
                    disabled={isDiscovering}
                    className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
                  >
                    <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', isDiscovering && 'animate-spin')} />
                    {isDiscovering ? 'Scanning...' : 'Scan for Opportunities'}
                  </Button>
                  <Link href="/dashboard/profile">
                    <Button variant="outline" className="rounded-lg border-stone-700 bg-stone-800 px-4 text-xs font-semibold text-stone-200 hover:bg-stone-700">
                      <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                      Complete Profile
                    </Button>
                  </Link>
                  <Link href="/tracker">
                    <Button variant="outline" className="rounded-lg border-stone-700 bg-stone-800 px-4 text-xs font-semibold text-stone-200 hover:bg-stone-700">
                      View Application Tracker
                    </Button>
                  </Link>
                </div>
              }
            />
          </CardContent>
        </Card>
      )}
    </>
  );
}
