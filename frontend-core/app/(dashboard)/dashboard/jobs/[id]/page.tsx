import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  Clock3,
  MapPin,
  Mic2,
  RefreshCw,
  ShieldCheck,
  Wallet,
  Wifi,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/shared/empty-state';
import { TrackedApplyLink } from '@/components/jobs/TrackedApplyLink';
import { DISCOVERED_JOB_COLUMNS, normalizeDiscoveredJob } from '@/lib/discovered-jobs';
import {
  discoveredJobToFilterable,
  formatCompensationLabel,
  formatDeadlineLabel,
  formatFacetLabel,
  resolveEffectiveWorkMode,
} from '@/lib/job-filters';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { cn } from '@/lib/utils';
import type { DiscoveredJob } from '@/types';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface JobDetailPageProps {
  params: {
    id: string;
  };
}

interface JobDetailResult {
  job: DiscoveredJob | null;
  error: string | null;
  notFound: boolean;
}

const EMPLOYMENT_LABELS: Record<DiscoveredJob['employment_type'], string> = {
  full_time: 'Full time',
  part_time: 'Part time',
  contract: 'Contract',
  internship: 'Internship',
};

const DEFAULT_SOURCE_ATTRIBUTION: Record<string, { label: string; url: string | null }> = {
  weworkremotely_rss: { label: 'We Work Remotely', url: 'https://weworkremotely.com' },
  jobicy_rss: { label: 'Jobicy', url: 'https://jobicy.com' },
  greenhouse_ats: { label: 'Greenhouse', url: null },
  lever_ats: { label: 'Lever', url: null },
  jsearch_api: { label: 'JSearch', url: null },
};

function decodeJobId(rawId: string): string | null {
  try {
    const decoded = decodeURIComponent(rawId).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function formatDateLabel(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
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

async function loadJobDetail(rawId: string): Promise<JobDetailResult> {
  const jobId = decodeJobId(rawId);
  if (!jobId) {
    return { job: null, error: null, notFound: true };
  }

  try {
    const supabase = createServerSessionClient();
    const { data: authData } = await supabase.auth.getUser();
    const jobsClient = authData.user ? supabase : createSupabaseServiceClient();

    let query = jobsClient
      .from('discovered_jobs')
      .select(DISCOVERED_JOB_COLUMNS)
      .eq('id', jobId)
      .in('publication_status', ['published', 'closed']);

    if (authData.user) {
      query = query.or(`student_id.eq.${authData.user.id},student_id.is.null,is_msot_post.eq.true`);
    } else {
      query = query.or('student_id.is.null,is_msot_post.eq.true');
    }

    const { data, error } = await query.maybeSingle();

    if (error) {
      return { job: null, error: error.message || 'Unable to load this job listing.', notFound: false };
    }

    if (!data) {
      return { job: null, error: null, notFound: true };
    }

    const normalized = normalizeDiscoveredJob(data);
    if (!normalized) {
      return { job: null, error: null, notFound: true };
    }

    return { job: normalized, error: null, notFound: false };
  } catch {
    return { job: null, error: 'Unable to load this job listing right now.', notFound: false };
  }
}

export default async function JobDetailPage({ params }: JobDetailPageProps) {
  const { job, error, notFound } = await loadJobDetail(params.id);

  if (error) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 pb-24">
        <Link
          href="/dashboard/jobs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-400 transition-colors hover:text-stone-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to job matches
        </Link>
        <Card className="rounded-2xl border border-red-900/50 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <div role="alert">
              <EmptyState
                icon={<AlertTriangle className="h-6 w-6 text-red-400" />}
                title="Unable to load job details"
                description={error}
                action={
                  <Link href="/dashboard/jobs">
                    <Button className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]">
                      Return to Jobs
                    </Button>
                  </Link>
                }
              />
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (notFound || !job) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 pb-24">
        <Link
          href="/dashboard/jobs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-400 transition-colors hover:text-stone-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to job matches
        </Link>
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="Job listing not found"
              description="This role may have been unpublished, removed, or the link may be invalid."
              action={
                <Link href="/dashboard/jobs">
                  <Button className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]">
                    Browse open jobs
                  </Button>
                </Link>
              }
            />
          </CardContent>
        </Card>
      </div>
    );
  }

  const displayEmploymentType = resolveDisplayEmploymentType(job);
  const attribution = resolveSourceAttribution(job);
  const isClosed = job.publication_status === 'closed' || Boolean(job.closed_at);
  const hasAdminOnlyUrl = isAdminOnlyUrl(job.url);
  const location = job.is_remote
    ? job.location ? `Remote · ${job.location}` : 'Remote'
    : job.location || 'Location not specified';
  const filterable = discoveredJobToFilterable(job);
  const workMode = resolveEffectiveWorkMode(filterable);
  const compensationLabel = formatCompensationLabel(filterable);
  const deadlineInfo = formatDeadlineLabel(job.application_deadline ?? null);
  const fullDescription = job.description.trim();

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-24">
      <Link
        href="/dashboard/jobs"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-400 transition-colors hover:text-stone-200"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Back to job matches
      </Link>

      <article className="space-y-6 rounded-2xl border border-stone-800 bg-[#28201E] p-6 sm:p-8">
        <header className="space-y-4 border-b border-stone-800 pb-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-stone-800 bg-stone-900 text-stone-300">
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
              <span className="rounded-full border border-stone-800 bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-stone-300">
                {EMPLOYMENT_LABELS[displayEmploymentType]}
              </span>
            </div>
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-stone-100 sm:text-3xl">{job.title}</h1>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-stone-400">
            <span className="inline-flex items-center gap-1.5">
              {job.is_remote
                ? <Wifi className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
                : <MapPin className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />}
              {location}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
              {formatDateLabel(job.posted_at, 'Posted date unknown')}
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
            {job.last_checked_at && (
              <span className="inline-flex items-center gap-1.5">
                <RefreshCw className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
                Last checked {formatDateLabel(job.last_checked_at, 'unknown')}
              </span>
            )}
          </div>

          {(workMode || job.remote_eligibility || job.field || job.experience_level) && (
            <div className="flex flex-wrap gap-1.5">
              {workMode && (
                <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2.5 py-0.5 text-[11px] font-medium text-stone-300">
                  {formatFacetLabel(workMode)}
                </span>
              )}
              {job.remote_eligibility && (
                <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2.5 py-0.5 text-[11px] text-stone-300">
                  Eligible: {job.remote_eligibility}
                </span>
              )}
              {job.field && (
                <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2.5 py-0.5 text-[11px] text-stone-300">
                  {formatFacetLabel(job.field)}
                </span>
              )}
              {job.experience_level && (
                <span className="rounded-md border border-stone-800 bg-stone-900/70 px-2.5 py-0.5 text-[11px] text-stone-300">
                  {formatFacetLabel(job.experience_level)}
                </span>
              )}
            </div>
          )}

          {isClosed && (
            <p role="status" className="rounded-xl border border-red-900/50 bg-red-950/30 px-4 py-3 text-xs text-red-200">
              This posting is marked closed{job.closed_at ? ` as of ${formatDateLabel(job.closed_at, 'an earlier check')}` : ''}. Verify availability on the employer site before applying.
            </p>
          )}
        </header>

        <section aria-labelledby="job-skills-heading" className="space-y-3">
          <h2 id="job-skills-heading" className="text-sm font-semibold text-stone-100">
            Required skills &amp; qualifications
          </h2>
          {job.required_skills.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {job.required_skills.map((skill) => (
                <span
                  key={skill}
                  className="rounded-md border border-stone-800 bg-stone-900/80 px-2.5 py-1 text-xs text-stone-300"
                >
                  {skill}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-stone-400">No specific required skills were listed by the source.</p>
          )}
        </section>

        <section aria-labelledby="job-description-heading" className="space-y-3">
          <h2 id="job-description-heading" className="text-sm font-semibold text-stone-100">
            Full job description
          </h2>
          {fullDescription ? (
            <div className="whitespace-pre-line text-sm leading-relaxed text-stone-300">
              {fullDescription}
            </div>
          ) : (
            <p className="text-xs text-stone-400">
              Full job description was not provided by the source. Review the employer posting before submitting an application.
            </p>
          )}
        </section>

        <footer className="flex flex-col items-stretch gap-3 border-t border-stone-800 pt-6 sm:flex-row sm:items-start">
          {hasAdminOnlyUrl ? (
            <span
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-900/40 bg-amber-950/20 px-4 py-2.5 text-xs font-semibold text-amber-300"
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
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#D93829] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] active:bg-[#AB281B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D93829]"
            >
              {isClosed ? 'View external posting' : 'Apply externally'}{' '}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </TrackedApplyLink>
          )}
          <Link
            href={`/dashboard/interview?role=${encodeURIComponent(job.title)}&company=${encodeURIComponent(job.company)}&skills=${encodeURIComponent(job.required_skills.join(','))}&jobId=${encodeURIComponent(job.id)}`}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800/90 px-4 py-2.5 text-xs font-semibold text-stone-200 transition-colors hover:bg-stone-700 hover:text-white"
          >
            <Mic2 className="h-3.5 w-3.5 text-red-400" aria-hidden="true" />
            Practice Interview
          </Link>
        </footer>
      </article>
    </div>
  );
}
