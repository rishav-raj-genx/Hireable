import Link from 'next/link';
import {
  ArrowRight,
  BriefcaseBusiness,
  CheckCircle2,
  EyeOff,
  Mic2,
  Users,
} from 'lucide-react';
import { summarizeMsotJobs } from '@/lib/admin-dashboard';
import type { MsotJobWithApplicants } from '@/lib/msot-jobs';

interface AdminDashboardOverviewProps {
  jobs: MsotJobWithApplicants[];
  jobsError: string | null;
  applicantsError: string | null;
}

function formatDate(value: string | null): string {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function AdminDashboardOverview({
  jobs,
  jobsError,
  applicantsError,
}: AdminDashboardOverviewProps) {
  const summary = summarizeMsotJobs(jobs, 5);
  const countPlaceholder = (value: number, failed: boolean): string => (failed ? '—' : String(value));

  return (
    <div className="space-y-6 pb-16">
      <section className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
        <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Staff workspace</p>
        <h1 className="mt-2 font-[var(--font-display)] text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
          MSOT command center
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-stone-400">
          Manage official placement opportunities and faculty-led viva reviews from one protected workspace.
        </p>
      </section>

      {(jobsError || applicantsError) && (
        <div
          role="alert"
          className="rounded-xl border border-red-900/50 bg-red-950/40 px-4 py-3 text-xs text-red-300"
        >
          {jobsError ?? applicantsError}
        </div>
      )}

      <section aria-label="Job board summary counts" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Total postings</p>
            <BriefcaseBusiness className="h-4 w-4 text-orange-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-3xl font-bold text-stone-100">{countPlaceholder(summary.total, Boolean(jobsError))}</p>
        </div>
        <div className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Published</p>
            <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-3xl font-bold text-stone-100">{countPlaceholder(summary.published, Boolean(jobsError))}</p>
        </div>
        <div className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Unpublished</p>
            <EyeOff className="h-4 w-4 text-stone-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-3xl font-bold text-stone-100">{countPlaceholder(summary.unpublished, Boolean(jobsError))}</p>
        </div>
        <div className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Applicants</p>
            <Users className="h-4 w-4 text-orange-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-3xl font-bold text-stone-100">
            {countPlaceholder(summary.totalApplicants, Boolean(jobsError || applicantsError))}
          </p>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <Link
          href="/admin-students"
          className="group rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 transition-all hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-orange-500/20 bg-orange-500/10 text-orange-400">
              <Users className="h-5 w-5" aria-hidden="true" />
            </div>
            <ArrowRight className="h-4 w-4 text-stone-400 transition-transform group-hover:translate-x-1 group-hover:text-orange-400" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-stone-100 transition-colors group-hover:text-orange-400">Student directory</h2>
          <p className="mt-1 text-xs text-stone-400">
            Search all students including zero-session profiles, disambiguate duplicate names, and open read-only details.
          </p>
        </Link>

        <Link
          href="/admin-jobs"
          className="group rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 transition-all hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-orange-500/20 bg-orange-500/10 text-orange-400">
              <BriefcaseBusiness className="h-5 w-5" aria-hidden="true" />
            </div>
            <ArrowRight className="h-4 w-4 text-stone-400 transition-transform group-hover:translate-x-1 group-hover:text-orange-400" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-stone-100 transition-colors group-hover:text-orange-400">Job board</h2>
          <p className="mt-1 text-xs text-stone-400">
            Publish, edit, unpublish, or delete verified partner roles and track applicant activity.
          </p>
        </Link>

        <Link
          href="/admin-interviews"
          className="group rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 transition-all hover:border-orange-500/50"
        >
          <div className="flex items-center justify-between">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-orange-500/20 bg-orange-500/10 text-orange-400">
              <Mic2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <ArrowRight className="h-4 w-4 text-stone-400 transition-transform group-hover:translate-x-1 group-hover:text-orange-400" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-stone-100 transition-colors group-hover:text-orange-400">Viva reviews</h2>
          <p className="mt-1 text-xs text-stone-400">
            Audit mock interviews, review timestamped audio transcripts, submit overrides, and inspect override history.
          </p>
        </Link>
      </section>

      <section
        aria-labelledby="recent-postings-heading"
        className="rounded-2xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 sm:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Latest activity</p>
            <h2 id="recent-postings-heading" className="mt-1 text-lg font-bold text-stone-100">
              Recent postings
            </h2>
          </div>
          <Link
            href="/admin-jobs"
            className="inline-flex items-center gap-1 rounded-lg border border-stone-700 px-3 py-1.5 text-xs font-semibold text-stone-200 transition hover:border-orange-500/50 hover:text-orange-400"
          >
            Manage all
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        {jobsError ? (
          <p className="mt-4 rounded-xl border border-dashed border-stone-800 px-4 py-8 text-center text-xs text-stone-400">
            Recent postings are unavailable until the job feed loads.
          </p>
        ) : summary.recentJobs.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-stone-800 px-4 py-10 text-center">
            <BriefcaseBusiness className="mx-auto h-6 w-6 text-stone-400" aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-stone-200">No MSOT job postings yet</p>
            <p className="mt-1 text-xs text-stone-400">Publish your first role from the canonical job board.</p>
          </div>
        ) : (
          <ul className="mt-4 space-y-2">
            {summary.recentJobs.map((job) => (
              <li
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-800 bg-stone-950/50 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-stone-100">{job.title}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${
                        job.publication_status === 'published'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : 'border-stone-700 bg-stone-900 text-stone-400'
                      }`}
                    >
                      {job.publication_status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-stone-400">
                    {job.company} · {formatDate(job.posted_at)}
                    {!applicantsError ? ` · ${job.applicants.length} applicant${job.applicants.length === 1 ? '' : 's'}` : ''}
                  </p>
                </div>
                <Link
                  href="/admin-jobs"
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-800 bg-stone-900 px-3 py-1.5 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-400"
                >
                  Manage
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
