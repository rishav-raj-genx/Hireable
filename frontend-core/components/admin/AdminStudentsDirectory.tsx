'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Search, Users, X } from 'lucide-react';
import { AdminRetryButton } from '@/components/admin/AdminRetryButton';
import {
  buildStudentDetailHref,
  buildStudentDirectoryHref,
  formatCurrentAccessLabel,
  formatFreeRemainingLabel,
  formatFreeUsedLabel,
  formatPaymentEvidenceLabel,
  formatScoreValue,
  formatTrialExhaustedLabel,
  type StudentAccessFilter,
  type StudentDirectoryRow,
  type StudentDirectorySort,
  type StudentEntitlementCounts,
} from '@/lib/admin-students';

interface AdminStudentsDirectoryProps {
  students: StudentDirectoryRow[];
  query: string;
  sort: StudentDirectorySort;
  accessFilter?: StudentAccessFilter;
  accessCounts?: StudentEntitlementCounts | null;
  accessCountsError?: string | null;
  page: number;
  pageSize: number;
  totalCount: number | null;
  loadError: string | null;
  readinessError: string | null;
  interviewsError: string | null;
}

const ACCESS_FILTER_OPTIONS: ReadonlyArray<{
  value: StudentAccessFilter;
  label: string;
}> = [
  { value: 'all', label: 'All students' },
  { value: 'free_remaining', label: 'Free remaining' },
  { value: 'exhausted', label: 'Exhausted' },
  { value: 'active_access', label: 'Active access' },
  { value: 'verified_payment', label: 'Verified payment' },
  { value: 'unknown', label: 'Unknown' },
];

function formatDate(value: string): string {
  if (!value) return 'Not available';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Not available';
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(value: string | null): string {
  if (!value) return 'Not verified';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Not verified';
  return parsed.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function filterCountValue(
  value: StudentAccessFilter,
  counts: StudentEntitlementCounts | null | undefined,
): string {
  if (!counts) return 'Not loaded';
  switch (value) {
    case 'free_remaining':
      return String(counts.freeRemaining);
    case 'exhausted':
      return String(counts.exhausted);
    case 'active_access':
      return String(counts.activeAccess);
    case 'verified_payment':
      return String(counts.verifiedPayment);
    case 'unknown':
      return String(counts.unknown);
    default:
      return String(counts.totalStudents);
  }
}

export function AdminStudentsDirectory({
  students,
  query,
  sort,
  accessFilter = 'all',
  accessCounts,
  accessCountsError,
  page,
  pageSize,
  totalCount,
  loadError,
  readinessError,
  interviewsError,
}: AdminStudentsDirectoryProps) {
  const router = useRouter();
  const [searchInput, setSearchInput] = useState(query);

  useEffect(() => {
    setSearchInput(query);
  }, [query]);

  const currentDirectoryHref = buildStudentDirectoryHref({ query, page, sort, access: accessFilter });
  const totalPages = totalCount !== null && totalCount > 0 ? Math.ceil(totalCount / pageSize) : 1;
  const startIndex = totalCount !== null && totalCount > 0 ? (page - 1) * pageSize + 1 : 0;
  const endIndex = totalCount !== null && totalCount > 0 ? Math.min(totalCount, page * pageSize) : 0;
  const isOutOfRange = totalCount !== null && totalCount > 0 && page > totalPages;
  const showAccessSummary = accessCounts !== undefined || Boolean(accessCountsError);
  const hasFilters = Boolean(query) || accessFilter !== 'all';

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    router.push(buildStudentDirectoryHref({ query: searchInput, page: 1, sort, access: accessFilter }));
  };

  const handleSortChange = (nextSort: StudentDirectorySort) => {
    router.push(buildStudentDirectoryHref({ query, page: 1, sort: nextSort, access: accessFilter }));
  };

  const handleAccessChange = (nextAccess: StudentAccessFilter) => {
    router.push(buildStudentDirectoryHref({ query, page: 1, sort, access: nextAccess }));
  };

  return (
    <div className="space-y-6 pb-16">
      <section className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
        <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Staff workspace</p>
        <h1 className="mt-2 font-[var(--font-display)] text-3xl font-bold tracking-tight text-stone-100">
          Student directory
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
          Browse all student profiles including those without completed interviews or scores. Duplicate names are flagged with email, ID, and target role. Read-only trial and payment-evidence status never infers verified payment from is_premium alone.
        </p>
      </section>

      {!loadError && showAccessSummary && (
        <section
          aria-label="Trial and access filter counts"
          className="rounded-xl border border-stone-800 bg-stone-900 p-4 shadow-md shadow-black/30"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p className="text-stone-300">
              Distinct counts across all students (matching dashboard). No payment ledger is configured.
            </p>
            <p className="font-mono text-[11px] text-stone-400">
              {accessCounts && !accessCountsError
                ? `Last verified: ${formatDateTime(accessCounts.verifiedAt)}`
                : 'Last verified: Not verified'}
            </p>
          </div>
          {accessCountsError && (
            <p role="alert" className="mt-2 text-xs text-amber-200">
              {accessCountsError}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {ACCESS_FILTER_OPTIONS.map((option) => {
              const active = accessFilter === option.value;
              return (
                <Link
                  key={option.value}
                  href={buildStudentDirectoryHref({ query, page: 1, sort, access: option.value })}
                  aria-current={active ? 'true' : undefined}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'border-orange-500/60 bg-orange-500/15 text-orange-200'
                      : 'border-stone-700 bg-stone-950 text-stone-300 hover:border-orange-500/40 hover:text-orange-200'
                  }`}
                >
                  <span>{option.label}</span>
                  <span className="font-mono text-[11px] text-stone-400">
                    {filterCountValue(option.value, accessCountsError ? null : accessCounts)}
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section
        aria-label="Student directory controls"
        className="flex flex-col gap-3 rounded-xl border border-stone-800 bg-stone-900 p-4 shadow-md shadow-black/30 lg:flex-row lg:items-end lg:justify-between"
      >
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor="student-directory-search" className="block text-xs font-medium text-stone-300">
              Search by name, email, or exact student ID
            </label>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" aria-hidden="true" />
              <input
                id="student-directory-search"
                name="q"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="e.g. Asha, asha@example.com, or full UUID"
                className="w-full rounded-lg border border-stone-700 bg-stone-950 py-2 pl-9 pr-3 text-sm text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="inline-flex items-center justify-center rounded-lg border border-orange-500/40 bg-orange-500/10 px-4 py-2 text-xs font-medium text-orange-200 transition hover:bg-orange-500/20"
            >
              Search
            </button>
            {hasFilters && (
              <Link
                href={buildStudentDirectoryHref({ page: 1, sort })}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs font-medium text-stone-300 transition hover:border-stone-500 hover:text-stone-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </Link>
            )}
          </div>
        </form>

        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="shrink-0">
            <label htmlFor="student-directory-access-filter" className="block text-xs font-medium text-stone-300">
              Access filter
            </label>
            <select
              id="student-directory-access-filter"
              value={accessFilter}
              onChange={(event) => handleAccessChange(event.target.value as StudentAccessFilter)}
              className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 sm:w-48"
            >
              {ACCESS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="shrink-0">
            <label htmlFor="student-directory-sort" className="block text-xs font-medium text-stone-300">
              Sort by
            </label>
            <select
              id="student-directory-sort"
              value={sort}
              onChange={(event) => handleSortChange(event.target.value as StudentDirectorySort)}
              className="mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-sm text-stone-100 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500 sm:w-44"
            >
              <option value="name_asc">Name (A–Z)</option>
              <option value="name_desc">Name (Z–A)</option>
              <option value="newest">Newest first</option>
              <option value="updated">Recently updated</option>
            </select>
          </div>
        </div>
      </section>

      {loadError ? (
        <section
          role="alert"
          className="rounded-xl border border-red-900/50 bg-stone-900 p-6 shadow-md shadow-black/30"
        >
          <p className="text-sm font-medium text-red-300">{loadError}</p>
          <p className="mt-1 text-xs text-stone-400">
            The student list could not be loaded from the database. Retry the request.
          </p>
          <div className="mt-4">
            <AdminRetryButton />
          </div>
        </section>
      ) : (
        <>
          {(readinessError || interviewsError) && (
            <div
              role="alert"
              className="space-y-1 rounded-xl border border-amber-500/30 bg-amber-950/25 px-4 py-3 text-xs text-amber-200"
            >
              {readinessError && <p>{readinessError}</p>}
              {interviewsError && <p>{interviewsError}</p>}
            </div>
          )}

          {isOutOfRange ? (
            <section className="rounded-xl border border-dashed border-stone-700 bg-stone-900 p-8 text-center">
              <p className="text-sm font-medium text-stone-200">
                Page {page} is beyond the available {totalPages} page{totalPages === 1 ? '' : 's'}.
              </p>
              <Link
                href={buildStudentDirectoryHref({ query, page: totalPages, sort, access: accessFilter })}
                className="mt-4 inline-flex items-center gap-1 rounded-lg border border-orange-500/40 bg-orange-500/10 px-4 py-2 text-xs font-medium text-orange-200 transition hover:bg-orange-500/20"
              >
                Go to page {totalPages}
              </Link>
            </section>
          ) : students.length === 0 ? (
            <section className="rounded-xl border border-dashed border-stone-700 bg-stone-900 p-10 text-center">
              <Users className="mx-auto h-6 w-6 text-stone-400" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-stone-200">
                {interviewsError && accessFilter !== 'all' && accessFilter !== 'verified_payment'
                  ? 'Filter results could not be verified'
                  : accessFilter === 'verified_payment'
                    ? 'No students have verified payment records'
                    : query
                      ? `No students matched "${query}"`
                      : accessFilter !== 'all'
                        ? `No students matched the "${ACCESS_FILTER_OPTIONS.find((item) => item.value === accessFilter)?.label ?? accessFilter}" filter`
                        : 'No student profiles yet'}
              </p>
              <p className="mt-1 text-xs text-stone-400">
                {interviewsError && accessFilter !== 'all' && accessFilter !== 'verified_payment'
                  ? 'Interview counts failed to load, so trial-based filter membership could not be determined. Retry once database access recovers.'
                  : accessFilter === 'verified_payment'
                    ? 'No verified payment ledger is configured in this database; is_premium alone never counts as verified payment.'
                    : query
                      ? 'Try a different name, email address, or exact full student UUID.'
                      : accessFilter !== 'all'
                        ? 'Try selecting All students or clearing filters.'
                        : 'Student accounts will appear here once created.'}
              </p>
              {hasFilters && (
                <Link
                  href={buildStudentDirectoryHref({ page: 1, sort })}
                  className="mt-4 inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
                >
                  Clear filters
                </Link>
              )}
            </section>
          ) : (
            <section className="overflow-hidden rounded-xl border border-stone-800 bg-stone-900 shadow-md shadow-black/30">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-800 px-4 py-3 text-xs text-stone-400">
                <span>
                  {totalCount !== null
                    ? `Showing ${startIndex}–${endIndex} of ${totalCount} student${totalCount === 1 ? '' : 's'}`
                    : `${students.length} student${students.length === 1 ? '' : 's'}`}
                </span>
                <span>Page {page} of {totalPages}</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[1280px] text-left text-xs">
                  <thead className="border-b border-stone-800 bg-stone-950/60 font-mono uppercase tracking-wider text-stone-400">
                    <tr>
                      <th scope="col" className="px-4 py-3">Student</th>
                      <th scope="col" className="px-4 py-3">Target role</th>
                      <th scope="col" className="px-4 py-3">Readiness</th>
                      <th scope="col" className="px-4 py-3">Interviews</th>
                      <th scope="col" className="px-4 py-3">Lifetime completed</th>
                      <th scope="col" className="px-4 py-3">Free used</th>
                      <th scope="col" className="px-4 py-3">Free remaining</th>
                      <th scope="col" className="px-4 py-3">Trial exhausted</th>
                      <th scope="col" className="px-4 py-3">Right to practise</th>
                      <th scope="col" className="px-4 py-3">Payment evidence</th>
                      <th scope="col" className="px-4 py-3">Last verified</th>
                      <th scope="col" className="px-4 py-3">Last score</th>
                      <th scope="col" className="px-4 py-3">Updated</th>
                      <th scope="col" className="px-4 py-3 text-right">Profile</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-800/80">
                    {students.map((student) => (
                      <tr key={student.id} className="transition hover:bg-stone-950/40">
                        <td className="max-w-[260px] px-4 py-3.5 align-top">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-words text-sm font-medium text-stone-100">
                              {student.displayName}
                            </span>
                            {student.hasDuplicateName && (
                              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-amber-200">
                                Duplicate name
                              </span>
                            )}
                          </div>
                          <p className="mt-1 break-words text-stone-400">
                            {student.email || 'No email'}
                          </p>
                          <p className="mt-0.5 break-all font-mono text-[11px] text-stone-400" title={student.id}>
                            ID: {student.id.slice(0, 8)}…
                          </p>
                        </td>
                        <td className="max-w-[180px] break-words px-4 py-3.5 align-top text-stone-300">
                          {student.targetRole}
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          {readinessError ? (
                            <span className="text-stone-400">—</span>
                          ) : (
                            <>
                              <p className="font-mono font-medium text-stone-100">
                                {formatScoreValue(student.readinessScore)}
                              </p>
                              {student.readinessLevel && (
                                <p className="mt-0.5 text-[11px] text-stone-400">{student.readinessLevel}</p>
                              )}
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-stone-200">
                          {interviewsError ? '—' : `${student.completedInterviews} / ${student.totalInterviews}`}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-stone-200">
                          {student.entitlement.lifetimeCompleted === null
                            ? 'Not loaded'
                            : String(student.entitlement.lifetimeCompleted)}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-stone-200">
                          {formatFreeUsedLabel(
                            student.entitlement.freeUsed,
                            student.entitlement.freeLimit,
                          )}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-stone-200">
                          {formatFreeRemainingLabel(student.entitlement)}
                        </td>
                        <td className="px-4 py-3.5 align-top text-stone-200">
                          {formatTrialExhaustedLabel(student.entitlement.trialExhausted)}
                        </td>
                        <td className="px-4 py-3.5 align-top text-stone-200">
                          {formatCurrentAccessLabel(student.entitlement.currentAccess)}
                        </td>
                        <td className="max-w-[190px] break-words px-4 py-3.5 align-top text-stone-300">
                          {formatPaymentEvidenceLabel(student.entitlement.paymentEvidence)}
                        </td>
                        <td className="px-4 py-3.5 align-top text-stone-400">
                          {formatDateTime(student.entitlement.lastVerifiedAt)}
                        </td>
                        <td className="px-4 py-3.5 align-top font-mono text-stone-200">
                          {interviewsError
                            ? '—'
                            : student.completedInterviews > 0
                              ? formatScoreValue(student.lastCompletedScore, 'Not scored')
                              : 'None'}
                        </td>
                        <td className="px-4 py-3.5 align-top text-stone-400">
                          {formatDate(student.updatedAt)}
                        </td>
                        <td className="px-4 py-3.5 text-right align-top">
                          <Link
                            href={buildStudentDetailHref(student.id, currentDirectoryHref)}
                            aria-label={`View profile for ${student.displayName} (${student.email || student.id})`}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-950 px-3 py-1.5 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
                          >
                            View
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <nav
                  aria-label="Student directory pagination"
                  className="flex items-center justify-between border-t border-stone-800 px-4 py-3"
                >
                  {page > 1 ? (
                    <Link
                      href={buildStudentDirectoryHref({ query, page: page - 1, sort, access: accessFilter })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-950 px-3 py-1.5 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Previous
                    </Link>
                  ) : (
                    <span className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-stone-800 bg-stone-950/40 px-3 py-1.5 text-xs font-medium text-stone-400">
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Previous
                    </span>
                  )}
                  <span className="font-mono text-xs text-stone-400">
                    Page {page} / {totalPages}
                  </span>
                  {page < totalPages ? (
                    <Link
                      href={buildStudentDirectoryHref({ query, page: page + 1, sort, access: accessFilter })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-950 px-3 py-1.5 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
                    >
                      Next
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : (
                    <span className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-stone-800 bg-stone-950/40 px-3 py-1.5 text-xs font-medium text-stone-400">
                      Next
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  )}
                </nav>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
