'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  CheckCircle2,
  Clock3,
  Loader2,
  MapPin,
  Mic2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wifi,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/shared/empty-state';
import { TrackedApplyLink } from '@/components/jobs/TrackedApplyLink';
import {
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJobs,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';
import { extractRoleTerms, titleMatchesRoleTerms } from '@/lib/job-matching';
import { cn } from '@/lib/utils';
import type { DiscoveredJob } from '@/types';

export interface CandidateMatchProfile {
  targetRole: string;
  skills: string[];
}

export interface JobFeedFilters {
  role: string;
  city: string;
  source: string;
}

interface JobsFeedClientProps {
  profile: CandidateMatchProfile | null;
  initialJobs: DiscoveredJob[];
  initialError: string | null;
  initialFilters?: JobFeedFilters;
}

const EMPTY_FILTERS: JobFeedFilters = { role: '', city: '', source: '' };

export function filterJobsByFeedFilters(jobs: DiscoveredJob[], filters: JobFeedFilters): DiscoveredJob[] {
  const roleQuery = filters.role.trim();
  const cityQuery = filters.city.trim().toLowerCase();
  const sourceQuery = filters.source.trim().toLowerCase();
  const roleTerms = roleQuery ? extractRoleTerms(roleQuery) : [];

  return jobs.filter((job) => {
    if (roleQuery) {
      const normalizedTitle = job.title.toLowerCase();
      const matchesTitle = roleTerms.length > 0
        ? titleMatchesRoleTerms(job.title, roleTerms)
        : normalizedTitle.includes(roleQuery.toLowerCase());
      if (!matchesTitle) return false;
    }

    if (cityQuery) {
      const locationMatches = job.location.toLowerCase().includes(cityQuery);
      const remoteMatches = cityQuery === 'remote' && job.is_remote;
      if (!locationMatches && !remoteMatches) return false;
    }

    if (sourceQuery) {
      const sourceMatches = job.source.toLowerCase().includes(sourceQuery);
      const msotMatches = sourceQuery === 'msot' && job.is_msot_post;
      if (!sourceMatches && !msotMatches) return false;
    }

    return true;
  });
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

function normalizeSkill(value: string): string {
  return value.trim().toLowerCase();
}

function formatPostedAt(value: string): string {
  if (!value) return 'Recently added';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Recently added';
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
    return 'Recommended from your target role, skills, and candidate profile.';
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
    : defaults?.label || job.source || 'Verified ATS';
  const url = readSafeAttributionUrl(job.source_attribution_url) ?? defaults?.url ?? null;
  return { label, url };
}

function JobCard({ job }: JobCardProps) {
  const matchScore = clampScore(job.relevance_score);
  const matchedSkills = new Set(job.matched_skills.map(normalizeSkill));
  const displayEmploymentType = resolveDisplayEmploymentType(job);
  const displayMatchReason = resolveDisplayMatchReason(job, displayEmploymentType);
  const hasAdminOnlyUrl = isAdminOnlyUrl(job.url);
  const attribution = resolveSourceAttribution(job);
  const location = job.is_remote
    ? job.location ? `Remote · ${job.location}` : 'Remote'
    : job.location || 'Location not specified';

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
          <span className="rounded-full border border-stone-800 bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-stone-400">
            {EMPLOYMENT_LABELS[displayEmploymentType]}
          </span>
          <span className={`rounded-full border px-2.5 py-1 text-[11px] font-mono font-medium ${matchBadgeClass(matchScore)}`}>
            {matchScore}% match
          </span>
        </div>
      </div>

      <div className="mt-5">
        <h2 className="text-xl font-bold leading-snug text-stone-100">{job.title}</h2>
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
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-1.5" aria-label="Required skills">
        {job.required_skills.length > 0 ? job.required_skills.slice(0, 8).map((skill) => {
          const isMatched = matchedSkills.has(normalizeSkill(skill));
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
          <p className="line-clamp-2 text-xs leading-relaxed text-stone-400">
            {displayMatchReason}
          </p>
        </div>
        <div className="mt-4 flex flex-col sm:flex-row gap-2">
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
  initialError,
  initialFilters = EMPTY_FILTERS,
}: JobsFeedClientProps) {
  const [jobs, setJobs] = useState<DiscoveredJob[]>(initialJobs);
  const [filters, setFilters] = useState<JobFeedFilters>(initialFilters);
  const [isDiscovering, setIsDiscovering] = useState<boolean>(initialJobs.length === 0);
  const [loadError, setLoadError] = useState<string | null>(initialError);
  const autoTriggeredRef = useRef<boolean>(false);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const searchKey = searchParams.toString();

  useEffect(() => {
    const currentParams = new URLSearchParams(searchKey);
    const nextRole = (currentParams.get('role') ?? '').trim();
    const nextCity = (currentParams.get('city') ?? '').trim();
    const nextSource = (currentParams.get('source') ?? '').trim();
    setFilters((current) => (
      current.role === nextRole && current.city === nextCity && current.source === nextSource
        ? current
        : { role: nextRole, city: nextCity, source: nextSource }
    ));
  }, [searchKey]);

  const updateFilter = useCallback((key: keyof JobFeedFilters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    const params = new URLSearchParams(searchParams.toString());
    const trimmed = value.trim();
    if (trimmed) {
      params.set(key, trimmed);
    } else {
      params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const clearFilters = useCallback(() => {
    setFilters(EMPTY_FILTERS);
    const params = new URLSearchParams(searchParams.toString());
    params.delete('role');
    params.delete('city');
    params.delete('source');
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const hasActiveFilters = Boolean(filters.role.trim() || filters.city.trim() || filters.source.trim());
  const visibleJobs = useMemo(
    () => (hasActiveFilters ? filterJobsByFeedFilters(jobs, filters) : jobs),
    [filters, hasActiveFilters, jobs],
  );

  const triggerDiscover = useCallback(async () => {
    setIsDiscovering(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/jobs/discover', { method: 'POST' });
      if (!res.ok) {
        const errorData = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errorData?.error || 'Failed to discover jobs.');
      }
      const data = (await res.json()) as { jobs?: unknown[] };
      if (data && Array.isArray(data.jobs) && data.jobs.length > 0) {
        const normalized = normalizeDiscoveredJobs(data.jobs);
        const roleFiltered = hasActiveFilters
          ? normalized
          : filterDiscoveredJobsForTargetRole(normalized, profile?.targetRole ?? '');
        const jobsToRank = roleFiltered.length > 0 ? roleFiltered : normalized;
        const ranked = personalizeAndRankDiscoveredJobs(jobsToRank, profile?.skills ?? []);
        setJobs(ranked.length > 0 ? ranked : jobsToRank);
        router.refresh();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Job discovery is updating.';
      setLoadError(msg);
    } finally {
      setIsDiscovering(false);
    }
  }, [hasActiveFilters, profile?.skills, profile?.targetRole, router]);

  useEffect(() => {
    const hasDiscoveredJobs = jobs.some((j) => !j.is_msot_post);
    if (!hasDiscoveredJobs && !autoTriggeredRef.current) {
      autoTriggeredRef.current = true;
      void triggerDiscover();
    }
  }, [jobs, triggerDiscover]);

  const previousRoleRef = useRef(profile?.targetRole);
  useEffect(() => {
    if (previousRoleRef.current && previousRoleRef.current !== profile?.targetRole) {
      previousRoleRef.current = profile?.targetRole;
      autoTriggeredRef.current = false;
      void triggerDiscover();
    }
  }, [profile?.targetRole, triggerDiscover]);

  return (
    <>
      <div className="mt-6 grid gap-3 rounded-2xl border border-stone-800 bg-[#28201E] p-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end">
        <label className="block text-xs text-stone-400">
          <span className="font-mono text-[10px] uppercase tracking-wider">Role</span>
          <input
            type="text"
            value={filters.role}
            onChange={(event) => updateFilter('role', event.target.value)}
            placeholder="e.g. Frontend, Data Analyst"
            aria-label="Filter jobs by role"
            className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none"
          />
        </label>
        <label className="block text-xs text-stone-400">
          <span className="font-mono text-[10px] uppercase tracking-wider">City</span>
          <input
            type="text"
            value={filters.city}
            onChange={(event) => updateFilter('city', event.target.value)}
            placeholder="e.g. Bengaluru, Remote"
            aria-label="Filter jobs by city"
            className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none"
          />
        </label>
        <label className="block text-xs text-stone-400">
          <span className="font-mono text-[10px] uppercase tracking-wider">Source</span>
          <input
            type="text"
            value={filters.source}
            onChange={(event) => updateFilter('source', event.target.value)}
            placeholder="e.g. msot, greenhouse"
            aria-label="Filter jobs by source"
            className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none"
          />
        </label>
        {hasActiveFilters && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={clearFilters}
            className="h-9 rounded-lg border-stone-700 bg-stone-900 px-3 text-xs text-stone-200 hover:bg-stone-800"
          >
            Clear filters
          </Button>
        )}
      </div>

      {isDiscovering && jobs.length === 0 ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-red-400" aria-hidden="true" />
            <h3 className="mt-4 text-base font-semibold text-stone-100">Fetching tailored opportunities...</h3>
            <p className="mt-1 max-w-md text-xs text-stone-400 leading-relaxed">
              Scanning live ATS feeds and calibrating roles for your candidate profile.
            </p>
          </CardContent>
        </Card>
      ) : visibleJobs.length > 0 ? (
        <section className="mt-6" aria-labelledby="matches-heading">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Ranked by relevance</p>
              <h2 id="matches-heading" className="mt-0.5 text-lg font-bold text-stone-100">Best opportunities for you</h2>
            </div>
            <div className="flex items-center gap-3">
              <p className="font-mono text-xs text-stone-400">{visibleJobs.length} published {visibleJobs.length === 1 ? 'role' : 'roles'}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void triggerDiscover()}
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
        </section>
      ) : hasActiveFilters && jobs.length > 0 ? (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No jobs match the current filters"
              description="Try adjusting or clearing the role, city, or source filters to view available roles."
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
      ) : (
        <Card className="mt-6 rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No jobs available right now"
              description={
                loadError
                  ? 'Job feeds are updating in the background. Please refresh in a moment.'
                  : 'The discovery engine is scanning verified ATS feeds and official MSOT postings. Complete your candidate profile to unlock calibrated opportunities.'
              }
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
