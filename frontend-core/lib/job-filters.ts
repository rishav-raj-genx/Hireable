import {
  extractRoleTermGroups,
  extractRoleTerms,
  isEntryLevelTargetRole,
  isSeniorJobRole,
  titleMatchesRoleGroups,
} from '@/lib/job-matching';
import type { CompensationType, DiscoveredJob, JobPosting, WorkMode } from '@/types';

export type PostedWithinOption = '' | '1' | '7' | '14' | '30' | '90';
export type DeadlineFilterOption = '' | 'open' | 'has_deadline' | 'closing_soon' | 'expired';
export type CompensationFilterOption = '' | CompensationType;
export type WorkModeFilterOption = '' | WorkMode;
export type EmploymentTypeFilterOption = '' | DiscoveredJob['employment_type'];
export type JobSortOption =
  | 'relevance'
  | 'newest'
  | 'deadline_soon'
  | 'pay_high'
  | 'pay_low'
  | 'company_az'
  | 'title_az';

export const DEFAULT_JOB_PAGE_SIZE = 12;
export const JOB_PAGE_SIZE_OPTIONS: readonly number[] = [12, 24, 48];

export interface JobFilterState {
  q: string;
  role: string;
  city: string;
  remoteEligibility: string;
  workMode: WorkModeFilterOption;
  field: string;
  experience: string;
  employmentType: EmploymentTypeFilterOption;
  postedWithin: PostedWithinOption;
  deadline: DeadlineFilterOption;
  source: string;
  compensationType: CompensationFilterOption;
  payCurrency: string;
  payMin: string;
  payMax: string;
  sort: JobSortOption;
  page: number;
  pageSize: number;
}

export const DEFAULT_JOB_FILTER_STATE: JobFilterState = {
  q: '',
  role: '',
  city: '',
  remoteEligibility: '',
  workMode: '',
  field: '',
  experience: '',
  employmentType: '',
  postedWithin: '',
  deadline: '',
  source: '',
  compensationType: '',
  payCurrency: '',
  payMin: '',
  payMax: '',
  sort: 'relevance',
  page: 1,
  pageSize: DEFAULT_JOB_PAGE_SIZE,
};

export interface FilterableJob {
  id: string;
  title: string;
  company: string;
  location: string;
  description: string;
  source: string;
  sourcePublisher: string | null;
  requiredSkills: readonly string[];
  isRemote: boolean;
  isMsotPost: boolean;
  employmentType: DiscoveredJob['employment_type'];
  compensationType: CompensationType;
  compensationCurrency: string | null;
  compensationMin: number | null;
  compensationMax: number | null;
  applicationDeadline: string | null;
  experienceLevel: string | null;
  field: string | null;
  workMode: WorkMode | null;
  remoteEligibility: string | null;
  postedAt: string | null;
  matchScore: number | null;
}

export interface JobQueryResult<T> {
  items: T[];
  filteredItems: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  validationError: string | null;
  activeFilterCount: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const STANDARD_FIELDS: readonly string[] = [
  'engineering',
  'data',
  'design',
  'product',
  'documentation',
  'biology',
  'marketing',
  'sales',
  'finance',
  'operations',
  'hr',
];

export const STANDARD_EXPERIENCE_LEVELS: readonly string[] = [
  'internship',
  'entry_level',
  'mid_level',
  'senior',
  'lead',
];

export const STANDARD_REMOTE_ELIGIBILITY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'india_eligible', label: 'India eligible (incl. Global)' },
  { value: 'India-only', label: 'India only' },
  { value: 'US-only', label: 'US only' },
  { value: 'EU-only', label: 'EU only' },
  { value: 'UK-only', label: 'UK only' },
  { value: 'Global', label: 'Global / Worldwide' },
];

export const STANDARD_PAY_CURRENCIES: readonly string[] = ['INR', 'USD', 'EUR', 'GBP'];

const SYNONYM_CLUSTERS: ReadonlyArray<readonly string[]> = [
  ['frontend', 'front end', 'ui engineer', 'ui developer', 'web developer', 'react'],
  ['backend', 'back end', 'api engineer', 'server engineer', 'node', 'django', 'fastapi'],
  ['fullstack', 'full stack', 'full-stack'],
  ['software engineer', 'swe', 'sde', 'software developer', 'programmer'],
  ['data analyst', 'data scientist', 'data engineer', 'analytics', 'business intelligence', 'bi'],
  ['machine learning', 'ml', 'ai', 'artificial intelligence', 'deep learning', 'nlp'],
  ['devops', 'sre', 'site reliability', 'platform engineer', 'cloud engineer', 'infrastructure'],
  ['mobile', 'android', 'ios', 'react native', 'flutter'],
  ['product manager', 'pm', 'product analyst', 'product management', 'apm'],
  ['designer', 'ux', 'ui ux', 'product design', 'graphic design', 'visual designer'],
  ['technical writer', 'documentation', 'tech docs', 'docs engineer', 'content writer'],
  ['biology', 'biotech', 'wet lab', 'laboratory', 'bioinformatics', 'life sciences', 'molecular biology'],
  ['marketing', 'seo', 'growth', 'content strategist', 'digital marketing'],
  ['sales', 'account executive', 'business development', 'bdr', 'sdr'],
  ['finance', 'accountant', 'accounting', 'audit', 'financial analyst'],
  ['operations', 'supply chain', 'logistics', 'ops', 'program coordinator'],
  ['hr', 'human resources', 'recruiter', 'talent acquisition', 'people ops'],
  ['intern', 'internship', 'co op', 'trainee'],
  ['qa', 'quality assurance', 'test engineer', 'sdet', 'testing'],
];

const WORK_MODE_VALUES: ReadonlySet<string> = new Set(['remote', 'hybrid', 'onsite']);
const EMPLOYMENT_TYPE_VALUES: ReadonlySet<string> = new Set(['full_time', 'part_time', 'contract', 'internship']);
const POSTED_WITHIN_VALUES: ReadonlySet<string> = new Set(['1', '7', '14', '30', '90']);
const DEADLINE_FILTER_VALUES: ReadonlySet<string> = new Set(['open', 'has_deadline', 'closing_soon', 'expired']);
const COMPENSATION_FILTER_VALUES: ReadonlySet<string> = new Set([
  'monthly_stipend',
  'annual_salary',
  'unpaid',
  'undisclosed',
]);
const SORT_VALUES: ReadonlySet<string> = new Set([
  'relevance',
  'newest',
  'deadline_soon',
  'pay_high',
  'pay_low',
  'company_az',
  'title_az',
]);

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function padded(value: string): string {
  return ` ${normalizeText(value)} `;
}

function expandTermWithSynonyms(rawQuery: string): string[] {
  const normalized = normalizeText(rawQuery);
  if (!normalized) return [];

  const expanded = new Set<string>([normalized]);
  for (const term of extractRoleTerms(rawQuery)) {
    const cleanTerm = normalizeText(term);
    if (cleanTerm) expanded.add(cleanTerm);
  }

  for (const cluster of SYNONYM_CLUSTERS) {
    const matchedCluster = cluster.some((phrase) => {
      const normalizedPhrase = normalizeText(phrase);
      return normalizedPhrase === normalized || ` ${normalized} `.includes(` ${normalizedPhrase} `);
    });
    if (matchedCluster) {
      for (const phrase of cluster) {
        const normalizedPhrase = normalizeText(phrase);
        if (normalizedPhrase) expanded.add(normalizedPhrase);
      }
    }
  }

  return Array.from(expanded);
}

function textMatchesAnyPhrase(haystackPadded: string, phrases: readonly string[]): boolean {
  return phrases.some((phrase) => phrase.length > 0 && (
    haystackPadded.includes(` ${phrase} `) || (phrase.length >= 4 && haystackPadded.includes(phrase))
  ));
}

function parseOptionalNumber(raw: string): { value: number | null; valid: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, valid: true };
  const cleaned = trimmed.replace(/,/g, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return { value: null, valid: false };
  return { value: parsed, valid: true };
}

function parseTimestamp(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = new Date(raw).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveEffectiveWorkMode(job: Pick<FilterableJob, 'workMode' | 'isRemote'>): WorkMode | null {
  if (job.workMode) return job.workMode;
  return job.isRemote ? 'remote' : null;
}

export function formatCompensationLabel(
  job: Pick<FilterableJob, 'compensationType' | 'compensationCurrency' | 'compensationMin' | 'compensationMax'>,
): string {
  if (job.compensationType === 'unpaid') return 'Unpaid';
  if (job.compensationType === 'undisclosed') return 'Pay undisclosed';

  const currency = job.compensationCurrency?.toUpperCase() || '';
  const suffix = job.compensationType === 'monthly_stipend' ? '/mo stipend' : '/yr';
  const formatAmt = (amount: number): string => (
    currency === 'INR'
      ? amount.toLocaleString('en-IN')
      : amount.toLocaleString('en-US')
  );

  if (job.compensationMin !== null && job.compensationMax !== null) {
    const prefix = currency ? `${currency} ` : '';
    if (job.compensationMin === job.compensationMax) {
      return `${prefix}${formatAmt(job.compensationMin)}${suffix}`;
    }
    return `${prefix}${formatAmt(job.compensationMin)}–${formatAmt(job.compensationMax)}${suffix}`;
  }
  if (job.compensationMin !== null) {
    return `${currency ? `${currency} ` : ''}${formatAmt(job.compensationMin)}+${suffix}`;
  }
  if (job.compensationMax !== null) {
    return `Up to ${currency ? `${currency} ` : ''}${formatAmt(job.compensationMax)}${suffix}`;
  }
  return job.compensationType === 'monthly_stipend' ? 'Monthly stipend' : 'Annual salary';
}

export function isDeadlineExpired(deadlineIso: string | null, now: Date = new Date()): boolean {
  const ts = parseTimestamp(deadlineIso);
  return ts !== null && ts < now.getTime();
}

export function formatDeadlineLabel(deadlineIso: string | null, now: Date = new Date()): { label: string; expired: boolean } | null {
  const ts = parseTimestamp(deadlineIso);
  if (ts === null) return null;
  const expired = ts < now.getTime();
  const formatted = new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return {
    label: expired ? `Expired ${formatted}` : `Apply by ${formatted}`,
    expired,
  };
}

export function formatFacetLabel(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'hr') return 'HR';
  if (normalized === 'qa') return 'QA';
  if (normalized === 'monthly_stipend') return 'Monthly stipend';
  if (normalized === 'annual_salary') return 'Annual salary';
  if (normalized === 'full_time') return 'Full time';
  if (normalized === 'part_time') return 'Part time';
  if (normalized === 'onsite') return 'On-site';
  return normalized
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function discoveredJobToFilterable(job: DiscoveredJob): FilterableJob {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    description: job.description,
    source: job.source ?? '',
    sourcePublisher: job.source_publisher ?? null,
    requiredSkills: job.required_skills,
    isRemote: job.is_remote,
    isMsotPost: job.is_msot_post,
    employmentType: job.employment_type,
    compensationType: job.compensation_type ?? 'undisclosed',
    compensationCurrency: job.compensation_currency ?? null,
    compensationMin: job.compensation_min ?? null,
    compensationMax: job.compensation_max ?? null,
    applicationDeadline: job.application_deadline ?? null,
    experienceLevel: job.experience_level ?? null,
    field: job.field ?? null,
    workMode: job.work_mode ?? null,
    remoteEligibility: job.remote_eligibility ?? null,
    postedAt: job.posted_at || null,
    matchScore: Number.isFinite(job.relevance_score) ? job.relevance_score : null,
  };
}

export function jobPostingToFilterable(job: JobPosting): FilterableJob {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    description: job.description,
    source: job.source ?? '',
    sourcePublisher: job.sourcePublisher ?? null,
    requiredSkills: job.requiredSkills,
    isRemote: job.isRemote === true,
    isMsotPost: job.isMsotPost === true,
    employmentType: job.employmentType,
    compensationType: job.compensationType ?? 'undisclosed',
    compensationCurrency: job.compensationCurrency ?? null,
    compensationMin: job.compensationMin ?? null,
    compensationMax: job.compensationMax ?? null,
    applicationDeadline: job.applicationDeadline ?? null,
    experienceLevel: job.experienceLevel ?? null,
    field: job.field ?? null,
    workMode: job.workMode ?? null,
    remoteEligibility: job.remoteEligibility ?? null,
    postedAt: job.postedAt ?? job.createdAt ?? null,
    matchScore: typeof job.matchScore === 'number' && Number.isFinite(job.matchScore) ? job.matchScore : null,
  };
}

export function matchesSearchQuery(job: FilterableJob, query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  const haystack = padded([
    job.title,
    job.company,
    job.location,
    job.field ?? '',
    job.experienceLevel ?? '',
    job.requiredSkills.join(' '),
    job.description,
  ].join(' '));

  // Direct phrase or cluster synonym match
  const expandedPhrase = expandTermWithSynonyms(trimmed);
  if (textMatchesAnyPhrase(haystack, expandedPhrase)) return true;

  // Otherwise require every distinct meaningful token (or one of its synonyms) to match
  const tokens = normalizeText(trimmed).split(' ').filter((token) => token.length > 1);
  if (tokens.length === 0) return true;
  return tokens.every((token) => textMatchesAnyPhrase(haystack, expandTermWithSynonyms(token)));
}

function matchesRemoteEligibility(job: FilterableJob, filterValue: string): boolean {
  const target = filterValue.trim().toLowerCase();
  if (!target) return true;

  const effectiveWorkMode = resolveEffectiveWorkMode(job);
  if (effectiveWorkMode !== 'remote' && effectiveWorkMode !== 'hybrid') return false;

  const eligibility = (job.remoteEligibility ?? '').trim().toLowerCase();
  if (!eligibility) return false;

  if (target === 'india_eligible') {
    return eligibility === 'india' || eligibility === 'india-only' || eligibility === 'global';
  }
  return eligibility === target;
}

export function countActiveJobFilters(filters: JobFilterState): number {
  let count = 0;
  if (filters.q.trim()) count += 1;
  if (filters.role.trim()) count += 1;
  if (filters.city.trim()) count += 1;
  if (filters.remoteEligibility.trim()) count += 1;
  if (filters.workMode) count += 1;
  if (filters.field.trim()) count += 1;
  if (filters.experience.trim()) count += 1;
  if (filters.employmentType) count += 1;
  if (filters.postedWithin) count += 1;
  if (filters.deadline) count += 1;
  if (filters.source.trim()) count += 1;
  if (filters.compensationType) count += 1;
  if (filters.payCurrency.trim()) count += 1;
  if (filters.payMin.trim()) count += 1;
  if (filters.payMax.trim()) count += 1;
  return count;
}

export function hasNonDefaultJobControls(filters: JobFilterState): boolean {
  return countActiveJobFilters(filters) > 0
    || filters.sort !== 'relevance'
    || filters.pageSize !== DEFAULT_JOB_PAGE_SIZE;
}

function compareText(a: string, b: string): number {
  const localized = a.localeCompare(b, 'en', { sensitivity: 'base' });
  if (localized !== 0) return localized;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

interface RoleSortContext {
  groups: string[][];
  targetIsEntryLevel: boolean;
}

export interface ApplyJobFiltersOptions {
  targetRole?: string;
}

function matchesRoleSortContext(job: FilterableJob, roleContext: RoleSortContext): boolean {
  if (roleContext.groups.length === 0) return false;
  if (roleContext.targetIsEntryLevel && isSeniorJobRole(job.title, job.experienceLevel)) {
    return false;
  }
  return titleMatchesRoleGroups(job.title, roleContext.groups);
}

function sortNumericPayValue(job: FilterableJob, direction: 'high' | 'low'): number | null {
  if (job.compensationType !== 'annual_salary' && job.compensationType !== 'monthly_stipend') {
    return null;
  }
  if (direction === 'high') {
    return job.compensationMax ?? job.compensationMin;
  }
  return job.compensationMin ?? job.compensationMax;
}

function compareJobs(
  first: FilterableJob,
  second: FilterableJob,
  sort: JobSortOption,
  nowMs: number,
  hasPayTypeFilter: boolean,
  roleContext: RoleSortContext,
): number {
  switch (sort) {
    case 'newest': {
      const a = parseTimestamp(first.postedAt) ?? 0;
      const b = parseTimestamp(second.postedAt) ?? 0;
      return b - a || compareText(first.title, second.title) || compareText(first.company, second.company) || compareText(first.id, second.id);
    }
    case 'deadline_soon': {
      const aTs = parseTimestamp(first.applicationDeadline);
      const bTs = parseTimestamp(second.applicationDeadline);
      const aRank = aTs === null ? 2 : aTs >= nowMs ? 0 : 1;
      const bRank = bTs === null ? 2 : bTs >= nowMs ? 0 : 1;
      if (aRank !== bRank) return aRank - bRank;
      if (aTs !== null && bTs !== null && aTs !== bTs) {
        return aRank === 0 ? aTs - bTs : bTs - aTs;
      }
      return compareText(first.title, second.title) || compareText(first.company, second.company) || compareText(first.id, second.id);
    }
    case 'pay_high':
    case 'pay_low': {
      const direction = sort === 'pay_high' ? 'high' : 'low';
      const aVal = sortNumericPayValue(first, direction);
      const bVal = sortNumericPayValue(second, direction);
      if (aVal !== null && bVal === null) return -1;
      if (aVal === null && bVal !== null) return 1;
      if (aVal !== null && bVal !== null) {
        // Keep annual salaries and monthly stipends grouped separately when pay type isn't filtered
        if (!hasPayTypeFilter && first.compensationType !== second.compensationType) {
          return first.compensationType === 'annual_salary' ? -1 : 1;
        }
        const aCurr = (first.compensationCurrency ?? '').toUpperCase();
        const bCurr = (second.compensationCurrency ?? '').toUpperCase();
        if (aCurr !== bCurr) return compareText(aCurr, bCurr);
        if (aVal !== bVal) return sort === 'pay_high' ? bVal - aVal : aVal - bVal;
      }
      const aTypeRank = first.compensationType === 'unpaid' ? 1 : 2;
      const bTypeRank = second.compensationType === 'unpaid' ? 1 : 2;
      if (aTypeRank !== bTypeRank) return aTypeRank - bTypeRank;
      return compareText(first.title, second.title) || compareText(first.company, second.company) || compareText(first.id, second.id);
    }
    case 'company_az':
      return compareText(first.company, second.company) || compareText(first.title, second.title) || compareText(first.id, second.id);
    case 'title_az':
      return compareText(first.title, second.title) || compareText(first.company, second.company) || compareText(first.id, second.id);
    case 'relevance':
    default: {
      const aTsDeadline = parseTimestamp(first.applicationDeadline);
      const bTsDeadline = parseTimestamp(second.applicationDeadline);
      const aExpired = aTsDeadline !== null && aTsDeadline < nowMs;
      const bExpired = bTsDeadline !== null && bTsDeadline < nowMs;
      if (aExpired !== bExpired) return aExpired ? 1 : -1;

      if (roleContext.groups.length > 0) {
        const aRoleMatch = matchesRoleSortContext(first, roleContext);
        const bRoleMatch = matchesRoleSortContext(second, roleContext);
        if (aRoleMatch !== bRoleMatch) return aRoleMatch ? -1 : 1;
      }

      const aScore = first.matchScore ?? -1;
      const bScore = second.matchScore ?? -1;
      if (aScore !== bScore) return bScore - aScore;
      if (first.isMsotPost !== second.isMsotPost) return first.isMsotPost ? -1 : 1;

      const aTs = parseTimestamp(first.postedAt) ?? 0;
      const bTs = parseTimestamp(second.postedAt) ?? 0;
      if (aTs !== bTs) return bTs - aTs;

      return compareText(first.title, second.title) || compareText(first.company, second.company) || compareText(first.id, second.id);
    }
  }
}

export function applyJobFiltersAndSort<T>(
  items: readonly T[],
  toFilterable: (item: T) => FilterableJob,
  filters: JobFilterState,
  now: Date = new Date(),
  options: ApplyJobFiltersOptions = {},
): JobQueryResult<T> {
  const activeFilterCount = countActiveJobFilters(filters);
  const pageSize = JOB_PAGE_SIZE_OPTIONS.includes(filters.pageSize)
    ? filters.pageSize
    : DEFAULT_JOB_PAGE_SIZE;

  const parsedMin = parseOptionalNumber(filters.payMin);
  const parsedMax = parseOptionalNumber(filters.payMax);
  if (!parsedMin.valid || !parsedMax.valid) {
    return {
      items: [],
      filteredItems: [],
      totalCount: 0,
      page: 1,
      pageSize,
      totalPages: 1,
      validationError: 'Enter valid non-negative numbers for minimum and maximum pay.',
      activeFilterCount,
    };
  }
  if (parsedMin.value !== null && parsedMax.value !== null && parsedMin.value > parsedMax.value) {
    return {
      items: [],
      filteredItems: [],
      totalCount: 0,
      page: 1,
      pageSize,
      totalPages: 1,
      validationError: 'Minimum pay cannot exceed maximum pay.',
      activeFilterCount,
    };
  }

  const nowMs = now.getTime();
  const roleQuery = filters.role.trim();
  const rolePhrases = roleQuery ? expandTermWithSynonyms(roleQuery) : [];
  const cityQuery = filters.city.trim().toLowerCase();
  const sourceQuery = filters.source.trim().toLowerCase();
  const fieldQuery = filters.field.trim().toLowerCase();
  const expQuery = filters.experience.trim().toLowerCase();
  const currencyQuery = filters.payCurrency.trim().toUpperCase();
  const postedCutoffMs = filters.postedWithin ? nowMs - Number(filters.postedWithin) * MS_PER_DAY : null;
  const hasPayBounds = parsedMin.value !== null || parsedMax.value !== null;

  const entries = items.map((raw) => ({ raw, f: toFilterable(raw) }));
  const filtered = entries.filter(({ f }) => {
    if (filters.q.trim() && !matchesSearchQuery(f, filters.q)) return false;

    if (roleQuery) {
      const paddedTitle = padded(f.title);
      const matchesTitle = textMatchesAnyPhrase(paddedTitle, rolePhrases)
        || paddedTitle.includes(normalizeText(roleQuery));
      if (!matchesTitle) return false;
    }

    if (cityQuery) {
      const locationMatches = f.location.toLowerCase().includes(cityQuery);
      const remoteMatches = cityQuery === 'remote' && resolveEffectiveWorkMode(f) === 'remote';
      if (!locationMatches && !remoteMatches) return false;
    }

    if (filters.remoteEligibility.trim() && !matchesRemoteEligibility(f, filters.remoteEligibility)) {
      return false;
    }

    if (filters.workMode) {
      if (resolveEffectiveWorkMode(f) !== filters.workMode) return false;
    }

    if (fieldQuery && (f.field ?? '').trim().toLowerCase() !== fieldQuery) return false;
    if (expQuery && (f.experienceLevel ?? '').trim().toLowerCase() !== expQuery) return false;
    if (filters.employmentType && f.employmentType !== filters.employmentType) return false;

    if (postedCutoffMs !== null) {
      const postedTs = parseTimestamp(f.postedAt);
      if (postedTs === null || postedTs < postedCutoffMs) return false;
    }

    if (filters.deadline) {
      const deadlineTs = parseTimestamp(f.applicationDeadline);
      if (filters.deadline === 'open' && deadlineTs !== null && deadlineTs < nowMs) return false;
      if (filters.deadline === 'has_deadline' && (deadlineTs === null || deadlineTs < nowMs)) return false;
      if (
        filters.deadline === 'closing_soon'
        && (deadlineTs === null || deadlineTs < nowMs || deadlineTs > nowMs + 7 * MS_PER_DAY)
      ) {
        return false;
      }
      if (filters.deadline === 'expired' && (deadlineTs === null || deadlineTs >= nowMs)) return false;
    }

    if (sourceQuery) {
      const sourceMatches = f.source.toLowerCase().includes(sourceQuery);
      const publisherMatches = (f.sourcePublisher ?? '').toLowerCase().includes(sourceQuery);
      const msotMatches = sourceQuery === 'msot' && f.isMsotPost;
      if (!sourceMatches && !publisherMatches && !msotMatches) return false;
    }

    if (filters.compensationType && f.compensationType !== filters.compensationType) return false;

    if (currencyQuery) {
      if ((f.compensationCurrency ?? '').toUpperCase() !== currencyQuery) return false;
    }

    if (hasPayBounds) {
      if (f.compensationType === 'unpaid' || f.compensationType === 'undisclosed') return false;
      const effectiveMin = f.compensationMin ?? f.compensationMax;
      const effectiveMax = f.compensationMax ?? f.compensationMin;
      if (effectiveMin === null || effectiveMax === null) return false;
      if (parsedMin.value !== null && effectiveMax < parsedMin.value) return false;
      if (parsedMax.value !== null && effectiveMin > parsedMax.value) return false;
    }

    return true;
  });

  const trimmedTargetRole = options.targetRole?.trim() ?? '';
  const roleContext: RoleSortContext = {
    groups: trimmedTargetRole ? extractRoleTermGroups(trimmedTargetRole) : [],
    targetIsEntryLevel: trimmedTargetRole ? isEntryLevelTargetRole(trimmedTargetRole) : false,
  };

  filtered.sort((a, b) => compareJobs(a.f, b.f, filters.sort, nowMs, Boolean(filters.compensationType), roleContext));

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = Number.isFinite(filters.page) && filters.page >= 1 ? Math.floor(filters.page) : 1;
  const page = Math.min(rawPage, totalPages);
  const start = (page - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize).map((entry) => entry.raw),
    filteredItems: filtered.map((entry) => entry.raw),
    totalCount,
    page,
    pageSize,
    totalPages,
    validationError: null,
    activeFilterCount,
  };
}

function readSingleParam(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' ? raw.trim() : '';
}

function parsePositiveInt(raw: string, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export function parseJobFilterState(
  source: URLSearchParams | Record<string, string | string[] | undefined>,
): JobFilterState {
  const get = (key: string): string => {
    if (source instanceof URLSearchParams) {
      return (source.get(key) ?? '').trim();
    }
    return readSingleParam(source[key]);
  };

  const workModeRaw = get('workMode');
  const employmentRaw = get('employmentType');
  const postedRaw = get('postedWithin');
  const deadlineRaw = get('deadline');
  const compRaw = get('compensationType');
  const sortRaw = get('sort');
  const rawPageSize = parsePositiveInt(get('pageSize'), DEFAULT_JOB_PAGE_SIZE);

  return {
    q: get('q'),
    role: get('role'),
    city: get('city'),
    remoteEligibility: get('remoteEligibility'),
    workMode: WORK_MODE_VALUES.has(workModeRaw) ? (workModeRaw as WorkModeFilterOption) : '',
    field: get('field'),
    experience: get('experience'),
    employmentType: EMPLOYMENT_TYPE_VALUES.has(employmentRaw)
      ? (employmentRaw as EmploymentTypeFilterOption)
      : '',
    postedWithin: POSTED_WITHIN_VALUES.has(postedRaw) ? (postedRaw as PostedWithinOption) : '',
    deadline: DEADLINE_FILTER_VALUES.has(deadlineRaw) ? (deadlineRaw as DeadlineFilterOption) : '',
    source: get('source'),
    compensationType: COMPENSATION_FILTER_VALUES.has(compRaw)
      ? (compRaw as CompensationFilterOption)
      : '',
    payCurrency: get('payCurrency').toUpperCase(),
    payMin: get('payMin'),
    payMax: get('payMax'),
    sort: SORT_VALUES.has(sortRaw) ? (sortRaw as JobSortOption) : 'relevance',
    page: parsePositiveInt(get('page'), 1),
    pageSize: JOB_PAGE_SIZE_OPTIONS.includes(rawPageSize) ? rawPageSize : DEFAULT_JOB_PAGE_SIZE,
  };
}

export const JOB_FILTER_PARAM_KEYS: readonly string[] = [
  'q',
  'role',
  'city',
  'remoteEligibility',
  'workMode',
  'field',
  'experience',
  'employmentType',
  'postedWithin',
  'deadline',
  'source',
  'compensationType',
  'payCurrency',
  'payMin',
  'payMax',
  'sort',
  'page',
  'pageSize',
];

export function writeJobFilterStateToParams(
  baseParams: URLSearchParams,
  state: JobFilterState,
): URLSearchParams {
  const params = new URLSearchParams(baseParams.toString());
  for (const key of JOB_FILTER_PARAM_KEYS) {
    params.delete(key);
  }

  const setIfPresent = (key: string, value: string): void => {
    const trimmed = value.trim();
    if (trimmed) params.set(key, trimmed);
  };

  setIfPresent('q', state.q);
  setIfPresent('role', state.role);
  setIfPresent('city', state.city);
  setIfPresent('remoteEligibility', state.remoteEligibility);
  setIfPresent('workMode', state.workMode);
  setIfPresent('field', state.field);
  setIfPresent('experience', state.experience);
  setIfPresent('employmentType', state.employmentType);
  setIfPresent('postedWithin', state.postedWithin);
  setIfPresent('deadline', state.deadline);
  setIfPresent('source', state.source);
  setIfPresent('compensationType', state.compensationType);
  setIfPresent('payCurrency', state.payCurrency);
  setIfPresent('payMin', state.payMin);
  setIfPresent('payMax', state.payMax);
  if (state.sort !== 'relevance') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.pageSize !== DEFAULT_JOB_PAGE_SIZE) params.set('pageSize', String(state.pageSize));

  return params;
}

export function jobFilterStatesEqual(a: JobFilterState, b: JobFilterState): boolean {
  return a.q === b.q
    && a.role === b.role
    && a.city === b.city
    && a.remoteEligibility === b.remoteEligibility
    && a.workMode === b.workMode
    && a.field === b.field
    && a.experience === b.experience
    && a.employmentType === b.employmentType
    && a.postedWithin === b.postedWithin
    && a.deadline === b.deadline
    && a.source === b.source
    && a.compensationType === b.compensationType
    && a.payCurrency === b.payCurrency
    && a.payMin === b.payMin
    && a.payMax === b.payMax
    && a.sort === b.sort
    && a.page === b.page
    && a.pageSize === b.pageSize;
}
