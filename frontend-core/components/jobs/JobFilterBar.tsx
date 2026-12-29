'use client';

import { useMemo } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  formatFacetLabel,
  hasNonDefaultJobControls,
  JOB_PAGE_SIZE_OPTIONS,
  STANDARD_EXPERIENCE_LEVELS,
  STANDARD_FIELDS,
  STANDARD_PAY_CURRENCIES,
  STANDARD_REMOTE_ELIGIBILITY_OPTIONS,
  type CompensationFilterOption,
  type DeadlineFilterOption,
  type EmploymentTypeFilterOption,
  type FilterableJob,
  type JobFilterState,
  type JobSortOption,
  type PostedWithinOption,
  type WorkModeFilterOption,
} from '@/lib/job-filters';

interface JobFilterBarProps {
  filters: JobFilterState;
  availableJobs: readonly FilterableJob[];
  onChange: <K extends keyof JobFilterState>(key: K, value: JobFilterState[K]) => void;
  onClear: () => void;
  validationError?: string | null;
  idPrefix?: string;
}

const INPUT_CLASS =
  'mt-1.5 w-full rounded-lg border border-stone-700 bg-stone-900 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none';

const LABEL_TITLE_CLASS = 'font-mono text-[10px] uppercase tracking-wider text-stone-400';

export function JobFilterBar({
  filters,
  availableJobs,
  onChange,
  onClear,
  validationError = null,
  idPrefix = 'jobs',
}: JobFilterBarProps) {
  const dynamicOptions = useMemo(() => {
    const fields = new Set<string>(STANDARD_FIELDS);
    const experiences = new Set<string>(STANDARD_EXPERIENCE_LEVELS);
    const currencies = new Set<string>(STANDARD_PAY_CURRENCIES);
    const sources = new Set<string>(['msot', 'greenhouse', 'lever', 'jsearch', 'weworkremotely', 'jobicy']);
    const remoteValues = new Set<string>(
      STANDARD_REMOTE_ELIGIBILITY_OPTIONS.map((opt) => opt.value.toLowerCase()),
    );
    const extraRemote: string[] = [];

    for (const job of availableJobs) {
      if (job.field?.trim()) fields.add(job.field.trim().toLowerCase());
      if (job.experienceLevel?.trim()) experiences.add(job.experienceLevel.trim().toLowerCase());
      if (job.compensationCurrency?.trim()) currencies.add(job.compensationCurrency.trim().toUpperCase());
      if (job.source.trim()) sources.add(job.source.trim().toLowerCase());
      if (job.remoteEligibility?.trim()) {
        const clean = job.remoteEligibility.trim();
        if (!remoteValues.has(clean.toLowerCase())) {
          remoteValues.add(clean.toLowerCase());
          extraRemote.push(clean);
        }
      }
    }

    return {
      fields: Array.from(fields).sort(),
      experiences: Array.from(experiences).sort(),
      currencies: Array.from(currencies).sort(),
      sources: Array.from(sources).sort(),
      extraRemote: extraRemote.sort(),
    };
  }, [availableJobs]);

  const showClear = hasNonDefaultJobControls(filters);
  const sourceListId = `${idPrefix}-source-suggestions`;

  return (
    <section
      aria-label="Job search and filters"
      className="mt-6 space-y-3 rounded-2xl border border-stone-800 bg-[#28201E] p-4"
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr_auto] lg:items-end">
        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Search</span>
          <div className="relative mt-1.5">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" aria-hidden="true" />
            <input
              type="search"
              value={filters.q}
              onChange={(event) => onChange('q', event.target.value)}
              placeholder="Title, skill, company, or synonym (e.g. SWE, wet lab)"
              aria-label="Search jobs by title, skill, or synonym"
              className="w-full rounded-lg border border-stone-700 bg-stone-900 py-2 pl-9 pr-3 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none"
            />
          </div>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Role</span>
          <input
            type="text"
            value={filters.role}
            onChange={(event) => onChange('role', event.target.value)}
            placeholder="e.g. Frontend, Data Analyst"
            aria-label="Filter jobs by role"
            className={INPUT_CLASS}
          />
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>City</span>
          <input
            type="text"
            value={filters.city}
            onChange={(event) => onChange('city', event.target.value)}
            placeholder="e.g. Bengaluru, Remote"
            aria-label="Filter jobs by city"
            className={INPUT_CLASS}
          />
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Source</span>
          <input
            type="text"
            list={sourceListId}
            value={filters.source}
            onChange={(event) => onChange('source', event.target.value)}
            placeholder="e.g. msot, greenhouse"
            aria-label="Filter jobs by source"
            className={INPUT_CLASS}
          />
          <datalist id={sourceListId}>
            {dynamicOptions.sources.map((src) => (
              <option key={src} value={src} />
            ))}
          </datalist>
        </label>

        {showClear && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClear}
            className="h-9 rounded-lg border-stone-700 bg-stone-900 px-3 text-xs text-stone-200 hover:bg-stone-800"
          >
            Clear filters
          </Button>
        )}
      </div>

      <div className="grid gap-3 border-t border-stone-800/80 pt-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6">
        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Work mode</span>
          <select
            value={filters.workMode}
            onChange={(event) => onChange('workMode', event.target.value as WorkModeFilterOption)}
            aria-label="Filter jobs by work mode"
            className={INPUT_CLASS}
          >
            <option value="">All modes</option>
            <option value="remote">Remote</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">On-site</option>
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Remote region</span>
          <select
            value={filters.remoteEligibility}
            onChange={(event) => onChange('remoteEligibility', event.target.value)}
            aria-label="Filter jobs by remote eligibility"
            className={INPUT_CLASS}
          >
            <option value="">Any region</option>
            {STANDARD_REMOTE_ELIGIBILITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
            {dynamicOptions.extraRemote.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Field</span>
          <select
            value={filters.field}
            onChange={(event) => onChange('field', event.target.value)}
            aria-label="Filter jobs by field"
            className={INPUT_CLASS}
          >
            <option value="">All fields</option>
            {dynamicOptions.fields.map((field) => (
              <option key={field} value={field}>{formatFacetLabel(field)}</option>
            ))}
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Experience</span>
          <select
            value={filters.experience}
            onChange={(event) => onChange('experience', event.target.value)}
            aria-label="Filter jobs by experience level"
            className={INPUT_CLASS}
          >
            <option value="">All levels</option>
            {dynamicOptions.experiences.map((level) => (
              <option key={level} value={level}>{formatFacetLabel(level)}</option>
            ))}
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Employment</span>
          <select
            value={filters.employmentType}
            onChange={(event) => onChange('employmentType', event.target.value as EmploymentTypeFilterOption)}
            aria-label="Filter jobs by employment type"
            className={INPUT_CLASS}
          >
            <option value="">All types</option>
            <option value="full_time">Full time</option>
            <option value="part_time">Part time</option>
            <option value="contract">Contract</option>
            <option value="internship">Internship</option>
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Posted</span>
          <select
            value={filters.postedWithin}
            onChange={(event) => onChange('postedWithin', event.target.value as PostedWithinOption)}
            aria-label="Filter jobs by posted date"
            className={INPUT_CLASS}
          >
            <option value="">Any time</option>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="14">Last 14 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
        </label>
      </div>

      <div className="grid gap-3 border-t border-stone-800/80 pt-3 sm:grid-cols-2 md:grid-cols-4 xl:grid-cols-7">
        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Deadline</span>
          <select
            value={filters.deadline}
            onChange={(event) => onChange('deadline', event.target.value as DeadlineFilterOption)}
            aria-label="Filter jobs by deadline"
            className={INPUT_CLASS}
          >
            <option value="">Any deadline</option>
            <option value="open">Open / no expiry</option>
            <option value="has_deadline">Has open deadline</option>
            <option value="closing_soon">Closing in 7 days</option>
            <option value="expired">Expired</option>
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Pay type</span>
          <select
            value={filters.compensationType}
            onChange={(event) => onChange('compensationType', event.target.value as CompensationFilterOption)}
            aria-label="Filter jobs by pay type"
            className={INPUT_CLASS}
          >
            <option value="">Any pay type</option>
            <option value="monthly_stipend">Monthly stipend</option>
            <option value="annual_salary">Annual salary</option>
            <option value="unpaid">Unpaid</option>
            <option value="undisclosed">Undisclosed</option>
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Currency</span>
          <select
            value={filters.payCurrency}
            onChange={(event) => onChange('payCurrency', event.target.value)}
            aria-label="Filter jobs by pay currency"
            className={INPUT_CLASS}
          >
            <option value="">Any currency</option>
            {dynamicOptions.currencies.map((currency) => (
              <option key={currency} value={currency}>{currency}</option>
            ))}
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Min pay</span>
          <input
            type="number"
            min="0"
            inputMode="numeric"
            value={filters.payMin}
            onChange={(event) => onChange('payMin', event.target.value)}
            placeholder="e.g. 12000"
            aria-label="Minimum pay"
            className={INPUT_CLASS}
          />
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Max pay</span>
          <input
            type="number"
            min="0"
            inputMode="numeric"
            value={filters.payMax}
            onChange={(event) => onChange('payMax', event.target.value)}
            placeholder="e.g. 500000"
            aria-label="Maximum pay"
            className={INPUT_CLASS}
          />
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Sort</span>
          <select
            value={filters.sort}
            onChange={(event) => onChange('sort', event.target.value as JobSortOption)}
            aria-label="Sort jobs"
            className={INPUT_CLASS}
          >
            <option value="relevance">Relevance</option>
            <option value="newest">Newest first</option>
            <option value="deadline_soon">Soonest deadline</option>
            <option value="pay_high">Highest pay</option>
            <option value="pay_low">Lowest pay</option>
            <option value="company_az">Company (A–Z)</option>
            <option value="title_az">Title (A–Z)</option>
          </select>
        </label>

        <label className="block text-xs text-stone-400">
          <span className={LABEL_TITLE_CLASS}>Per page</span>
          <select
            value={String(filters.pageSize)}
            onChange={(event) => onChange('pageSize', Number(event.target.value))}
            aria-label="Jobs per page"
            className={INPUT_CLASS}
          >
            {JOB_PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={String(size)}>{size} per page</option>
            ))}
          </select>
        </label>
      </div>

      {(filters.payMin.trim() || filters.payMax.trim() || filters.sort === 'pay_high' || filters.sort === 'pay_low')
        && !filters.compensationType && (
        <p className="text-[11px] text-stone-400">
          Tip: Select pay type (monthly stipend vs annual salary) and currency to compare pay bands accurately.
        </p>
      )}

      {validationError && (
        <p role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
          {validationError}
        </p>
      )}
    </section>
  );
}

interface JobPaginationProps {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  onPageChange: (nextPage: number) => void;
}

export function JobPagination({
  page,
  pageSize,
  totalCount,
  totalPages,
  onPageChange,
}: JobPaginationProps) {
  if (totalCount === 0) return null;

  const startItem = (page - 1) * pageSize + 1;
  const endItem = Math.min(totalCount, page * pageSize);
  const pages: number[] = [];
  const windowStart = Math.max(1, page - 2);
  const windowEnd = Math.min(totalPages, page + 2);
  for (let current = windowStart; current <= windowEnd; current += 1) {
    pages.push(current);
  }

  return (
    <nav
      aria-label="Pagination"
      className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-800 bg-[#28201E] px-4 py-3 text-xs text-stone-400"
    >
      <p className="font-mono text-xs text-stone-400">
        Showing {startItem}–{endItem} of {totalCount}
      </p>

      {totalPages > 1 && (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label="Previous page"
            className="h-8 rounded-lg border-stone-700 bg-stone-900 px-2.5 text-xs text-stone-200 hover:bg-stone-800 disabled:opacity-40"
          >
            <ChevronLeft className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            Prev
          </Button>
          {pages.map((pageNum) => (
            <button
              key={pageNum}
              type="button"
              onClick={() => onPageChange(pageNum)}
              aria-current={pageNum === page ? 'page' : undefined}
              className={
                pageNum === page
                  ? 'h-8 min-w-8 rounded-lg border border-[#D93829]/50 bg-[#D93829]/15 px-2.5 font-mono text-xs font-semibold text-stone-100'
                  : 'h-8 min-w-8 rounded-lg border border-stone-800 bg-stone-900 px-2.5 font-mono text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200'
              }
            >
              {pageNum}
            </button>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
            aria-label="Next page"
            className="h-8 rounded-lg border-stone-700 bg-stone-900 px-2.5 text-xs text-stone-200 hover:bg-stone-800 disabled:opacity-40"
          >
            Next
            <ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}
    </nav>
  );
}
