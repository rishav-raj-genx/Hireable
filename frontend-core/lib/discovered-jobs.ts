import type { SupabaseClient } from '@supabase/supabase-js';
import {
  canonicalSkill,
  extractRoleTermGroups,
  isEntryLevelTargetRole,
  isSeniorJobRole,
  titleMatchesRoleGroups,
} from '@/lib/job-matching';
import type { CompensationType, DiscoveredJob, WorkMode } from '@/types';

export const DISCOVERED_JOB_COLUMNS = [
  'id',
  'title',
  'company',
  'location',
  'url',
  'source',
  'description',
  'required_skills',
  'matched_skills',
  'relevance_score',
  'match_reason',
  'is_remote',
  'job_type',
  'employment_type',
  'compensation_type',
  'compensation_currency',
  'compensation_min',
  'compensation_max',
  'application_deadline',
  'experience_level',
  'field',
  'work_mode',
  'remote_eligibility',
  'source_publisher',
  'source_attribution_url',
  'publication_status',
  'is_msot_post',
  'posted_at',
  'last_checked_at',
  'is_sample',
  'closed_at',
  'expires_at',
  'hidden_reason',
  'hidden_by',
  'hidden_at',
  'suppressed_from_refresh',
].join(',');

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const values = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return Array.from(new Set(values));
}

function readOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readOptionalIsoTimestamp(value: unknown): string | null {
  const candidate = readString(value);
  if (!candidate) return null;
  const parsed = Date.parse(candidate);
  return Number.isFinite(parsed) ? candidate : null;
}

function readHttpUrl(value: unknown): string {
  const candidate = readString(value);
  if (!candidate) return '';

  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function isEmploymentType(value: unknown): value is DiscoveredJob['employment_type'] {
  return value === 'full_time'
    || value === 'part_time'
    || value === 'contract'
    || value === 'internship';
}

function isPublicationStatus(value: unknown): value is DiscoveredJob['publication_status'] {
  return value === 'published'
    || value === 'unpublished'
    || value === 'closed'
    || value === 'retired';
}

function normalizeEmploymentType(value: unknown): DiscoveredJob['employment_type'] | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase().replace(/[-\s]/g, '_');
  if (clean === 'full_time' || clean === 'fulltime') return 'full_time';
  if (clean === 'intern' || clean === 'internship') return 'internship';
  if (clean === 'part_time' || clean === 'parttime') return 'part_time';
  if (clean === 'contract' || clean === 'contractor') return 'contract';
  return null;
}

function normalizePublicationStatus(value: unknown): DiscoveredJob['publication_status'] | null {
  if (value === undefined || value === null || value === '') return 'unpublished';
  if (isPublicationStatus(value)) return value;
  return null;
}

function normalizeNullableString(value: unknown): string | null {
  const cleaned = readString(value);
  return cleaned || null;
}

function normalizeNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeIsoDate(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function normalizeCompensationType(value: unknown): CompensationType {
  if (typeof value !== 'string') return 'undisclosed';
  const clean = value.trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (clean === 'monthly_stipend' || clean === 'monthly' || clean === 'month' || clean === 'stipend') {
    return 'monthly_stipend';
  }
  if (clean === 'annual_salary' || clean === 'annual' || clean === 'yearly' || clean === 'year') {
    return 'annual_salary';
  }
  if (clean === 'unpaid') return 'unpaid';
  return 'undisclosed';
}

export function normalizeWorkMode(value: unknown, isRemote?: boolean): WorkMode | null {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase().replace(/[-\s]+/g, '_');
    if (clean === 'remote' || clean === 'wfh' || clean === 'work_from_home') return 'remote';
    if (clean === 'hybrid') return 'hybrid';
    if (clean === 'onsite' || clean === 'on_site' || clean === 'in_office') return 'onsite';
  }
  return isRemote === true ? 'remote' : null;
}

export interface StructuredJobMetadata {
  employment_type: DiscoveredJob['employment_type'];
  compensation_type: CompensationType;
  compensation_currency: string | null;
  compensation_min: number | null;
  compensation_max: number | null;
  application_deadline: string | null;
  experience_level: string | null;
  field: string | null;
  work_mode: WorkMode | null;
  remote_eligibility: string | null;
}

function parseCompensation(raw: Record<string, unknown>, description: string): Pick<
  StructuredJobMetadata,
  'compensation_type' | 'compensation_currency' | 'compensation_min' | 'compensation_max'
> {
  const explicitType = readString(raw.compensation_type);
  const salaryPeriod = readString(raw.job_salary_period).toUpperCase();
  const minAmount = normalizeNullableNumber(raw.compensation_min ?? raw.job_min_salary);
  const maxAmount = normalizeNullableNumber(raw.compensation_max ?? raw.job_max_salary);
  const currency = normalizeNullableString(raw.compensation_currency ?? raw.job_salary_currency);

  let compensationType: CompensationType = 'undisclosed';
  if (explicitType) {
    compensationType = normalizeCompensationType(explicitType);
  } else if (salaryPeriod === 'MONTH' || salaryPeriod === 'MONTHLY') {
    compensationType = 'monthly_stipend';
  } else if (salaryPeriod === 'YEAR' || salaryPeriod === 'YEARLY' || salaryPeriod === 'ANNUAL') {
    compensationType = 'annual_salary';
  } else if (salaryPeriod === 'UNPAID' || /\bunpaid\b/i.test(description)) {
    compensationType = 'unpaid';
  } else if (/\b(?:per\s+month|\/\s*mo(?:nth)?|monthly\s+stipend|stipend)\b/i.test(description)) {
    compensationType = 'monthly_stipend';
  } else if (/\b(?:per\s+annum|per\s+year|\/\s*yr|\/\s*year|lpa|p\.a\.|annual\s+salary)\b/i.test(description)) {
    compensationType = 'annual_salary';
  }

  if (compensationType === 'unpaid') {
    return {
      compensation_type: 'unpaid',
      compensation_currency: null,
      compensation_min: null,
      compensation_max: null,
    };
  }
  if (compensationType === 'undisclosed') {
    return {
      compensation_type: 'undisclosed',
      compensation_currency: null,
      compensation_min: null,
      compensation_max: null,
    };
  }

  return {
    compensation_type: compensationType,
    compensation_currency: currency ? currency.toUpperCase() : null,
    compensation_min: minAmount,
    compensation_max: maxAmount,
  };
}

function parseExperienceLevel(raw: Record<string, unknown>, title: string): string | null {
  const explicit = normalizeNullableString(raw.experience_level);
  if (explicit) return explicit;

  if (/\b(intern|internship|co-op|trainee)\b/i.test(title)) return 'internship';
  if (/\b(staff|principal|lead|manager|director)\b/i.test(title)) return 'lead';
  if (/\b(senior|sr\.?)\b/i.test(title)) return 'senior';
  if (/\b(junior|jr\.?|entry[\s-]?level|graduate|fresher)\b/i.test(title)) return 'entry_level';

  const reqExp = isRecord(raw.job_required_experience) ? raw.job_required_experience : null;
  if (reqExp) {
    if (reqExp.no_experience_required === true) return 'entry_level';
    const months = normalizeNullableNumber(reqExp.required_experience_in_months);
    if (months !== null) {
      if (months <= 12) return 'entry_level';
      if (months <= 48) return 'mid_level';
      return 'senior';
    }
  }
  return null;
}

function parseField(raw: Record<string, unknown>, title: string): string | null {
  const explicit = normalizeNullableString(raw.field);
  if (explicit) return explicit;

  if (/\b(technical\s+writer|documentation|tech\s+docs)\b/i.test(title)) return 'documentation';
  if (/\b(biology|biotech|wet\s+lab|laboratory|bioinformatics)\b/i.test(title)) return 'biology';
  if (/\b(data\s+(?:scientist|analyst|engineer)|analytics|machine\s+learning|\bml\b)\b/i.test(title)) return 'data';
  if (/\b(designer|ux|ui\/ux|graphic|product\s+design)\b/i.test(title)) return 'design';
  if (/\b(product\s+manager|product\s+analyst|pm)\b/i.test(title)) return 'product';
  if (/\b(marketing|seo|content\s+strategist)\b/i.test(title)) return 'marketing';
  if (/\b(sales|account\s+executive|business\s+development)\b/i.test(title)) return 'sales';
  if (/\b(finance|accountant|audit)\b/i.test(title)) return 'finance';
  if (/\b(operations|supply\s+chain|logistics)\b/i.test(title)) return 'operations';
  if (/\b(hr|human\s+resources|recruiter|talent)\b/i.test(title)) return 'hr';
  if (/\b(software|engineer|developer|frontend|backend|fullstack|devops|sre|qa|sde|cloud)\b/i.test(title)) {
    return 'engineering';
  }
  return null;
}

function parseRemoteEligibility(
  raw: Record<string, unknown>,
  workMode: WorkMode | null,
  location: string,
  description: string,
): string | null {
  const explicit = normalizeNullableString(raw.remote_eligibility);
  if (explicit) return explicit;
  if (workMode !== 'remote' && workMode !== 'hybrid') return null;

  const combined = `${location}\n${description}`;
  if (/\b(?:us|u\.s\.|united\s+states)\s+only\b|\bmust\s+(?:reside|be\s+located|live)\s+in\s+(?:the\s+)?(?:us|u\.s\.|united\s+states)\b/i.test(combined)) {
    return 'US-only';
  }
  if (/\bindia\s+only\b|\bmust\s+(?:reside|be\s+located|live)\s+in\s+india\b/i.test(combined)) {
    return 'India-only';
  }
  if (/\b(?:eu|europe)\s+only\b/i.test(combined)) return 'EU-only';
  if (/\b(?:uk|united\s+kingdom)\s+only\b/i.test(combined)) return 'UK-only';
  if (/\b(?:global|worldwide|anywhere|work\s+from\s+anywhere)\b/i.test(combined)) return 'Global';

  const country = normalizeNullableString(raw.job_country);
  if (country) {
    const upper = country.toUpperCase();
    if (upper === 'US' || upper === 'USA') return 'US';
    if (upper === 'IN' || upper === 'INDIA') return 'India';
    return country;
  }
  return null;
}

export function extractJobStructuredMetadata(
  raw: Record<string, unknown>,
  fallbackTitle = '',
): StructuredJobMetadata {
  const title = readString(raw.job_title ?? raw.title) || fallbackTitle;
  const description = readString(raw.job_description ?? raw.description);
  const location = readString(raw.location) || [readString(raw.job_city), readString(raw.job_state), readString(raw.job_country)].filter(Boolean).join(', ');
  const isRemote = raw.job_is_remote === true || raw.is_remote === true;

  let employmentType: DiscoveredJob['employment_type'] = 'full_time';
  const empTypesRaw = Array.isArray(raw.job_employment_types) ? raw.job_employment_types : [];
  const firstEmp = empTypesRaw.length > 0 ? normalizeEmploymentType(empTypesRaw[0]) : null;
  if (firstEmp) {
    employmentType = firstEmp;
  } else if (typeof raw.employment_type === 'string') {
    employmentType = normalizeEmploymentType(raw.employment_type) ?? 'full_time';
  } else if (/\b(contract|contractor|freelance)\b/i.test(title)) {
    employmentType = 'contract';
  } else if (/\bpart[\s-]?time\b/i.test(title)) {
    employmentType = 'part_time';
  } else if (/\b(intern|internship|co-op|trainee)\b/i.test(title)) {
    employmentType = 'internship';
  }

  let workMode = normalizeWorkMode(raw.work_mode ?? raw.workplace_type);
  if (!workMode) {
    if (/\bhybrid\b/i.test(`${location} ${title}`)) workMode = 'hybrid';
    else if (isRemote) workMode = 'remote';
    else if (/\b(?:on[\s-]?site|in[\s-]?office)\b/i.test(`${location} ${title}`)) workMode = 'onsite';
  }

  const compensation = parseCompensation(raw, `${title}\n${description}`);
  return {
    employment_type: employmentType,
    ...compensation,
    application_deadline: normalizeIsoDate(raw.application_deadline ?? raw.job_offer_expiration_datetime_utc),
    experience_level: parseExperienceLevel(raw, title),
    field: parseField(raw, title),
    work_mode: workMode,
    remote_eligibility: parseRemoteEligibility(raw, workMode, location, description),
  };
}

export function normalizeDiscoveredJob(value: unknown): DiscoveredJob | null {
  if (!isRecord(value)) return null;

  const id = readString(value.id);
  const title = readString(value.title);
  const company = readString(value.company);
  const url = readHttpUrl(value.url);
  if (!id || !title || !company || !url) return null;

  const employment_type = normalizeEmploymentType(value.employment_type);
  const publication_status = normalizePublicationStatus(value.publication_status);
  if (!employment_type || !publication_status) return null;

  const job: DiscoveredJob = {
    id,
    title,
    company,
    location: readString(value.location) || 'Remote / Various',
    url,
    source: readString(value.source) || null,
    description: readString(value.description),
    required_skills: readStringArray(value.required_skills),
    matched_skills: readStringArray(value.matched_skills),
    relevance_score: readOptionalNumber(value.relevance_score),
    match_reason: readString(value.match_reason),
    is_remote: value.is_remote === true,
    job_type: readString(value.job_type) || (employment_type === 'internship' ? 'internship/entry-level' : employment_type),
    employment_type,
    publication_status,
    is_msot_post: value.is_msot_post === true,
    posted_at: readOptionalIsoTimestamp(value.posted_at),
    last_checked_at: readOptionalIsoTimestamp(value.last_checked_at),
    is_sample: value.is_sample === true,
    closed_at: readOptionalIsoTimestamp(value.closed_at),
    expires_at: readOptionalIsoTimestamp(value.expires_at),
  };

  if ('compensation_type' in value) {
    job.compensation_type = normalizeCompensationType(value.compensation_type);
  }
  if ('compensation_currency' in value) {
    job.compensation_currency = normalizeNullableString(value.compensation_currency);
  }
  if ('compensation_min' in value) {
    job.compensation_min = normalizeNullableNumber(value.compensation_min);
  }
  if ('compensation_max' in value) {
    job.compensation_max = normalizeNullableNumber(value.compensation_max);
  }
  if ('application_deadline' in value) {
    job.application_deadline = normalizeIsoDate(value.application_deadline);
  }
  if ('experience_level' in value) {
    job.experience_level = normalizeNullableString(value.experience_level);
  }
  if ('field' in value) {
    job.field = normalizeNullableString(value.field);
  }
  if ('work_mode' in value) {
    job.work_mode = normalizeWorkMode(value.work_mode, value.is_remote === true);
  }
  if ('remote_eligibility' in value) {
    job.remote_eligibility = normalizeNullableString(value.remote_eligibility);
  }
  if ('source_publisher' in value) {
    job.source_publisher = normalizeNullableString(value.source_publisher);
  }
  if ('source_attribution_url' in value) {
    job.source_attribution_url = readHttpUrl(value.source_attribution_url) || null;
  }
  if ('hidden_reason' in value) {
    job.hidden_reason = normalizeNullableString(value.hidden_reason);
  }
  if ('hidden_by' in value) {
    job.hidden_by = normalizeNullableString(value.hidden_by);
  }
  if ('hidden_at' in value) {
    job.hidden_at = readOptionalIsoTimestamp(value.hidden_at);
  }
  if ('suppressed_from_refresh' in value) {
    job.suppressed_from_refresh = value.suppressed_from_refresh === true;
  }

  return job;
}

export function normalizeDiscoveredJobs(value: unknown): DiscoveredJob[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(normalizeDiscoveredJob)
    .filter((job): job is DiscoveredJob => job !== null);
}

export function normalizeProfileSkills(value: unknown): string[] {
  return readStringArray(value);
}

function timestamp(value: string | null): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareOrdinal(first: string, second: string): number {
  const localized = first.localeCompare(second, 'en', { sensitivity: 'base' });
  if (localized !== 0) return localized;
  if (first < second) return -1;
  if (first > second) return 1;
  return 0;
}

export interface PersonalizeAndRankOptions {
  targetRole?: string;
  now?: Date;
}

function buildPersonalizedMatchReason(
  job: DiscoveredJob,
  matchedSkills: readonly string[],
  missingSkills: readonly string[],
  hasCandidateSkills: boolean,
): string {
  if (job.required_skills.length === 0) {
    return job.is_msot_post
      ? 'Official opportunity published by the MSOT placement team. No required skills listed.'
      : 'No required skills listed for this role.';
  }

  const totalRequired = job.required_skills.length;
  const prefix = job.is_msot_post ? 'Official MSOT opportunity matching' : 'Matches';

  if (matchedSkills.length > 0 && missingSkills.length === 0) {
    return `${prefix} all ${matchedSkills.length} required skills (${matchedSkills.join(', ')}).`;
  }
  if (matchedSkills.length > 0) {
    return `${prefix} ${matchedSkills.length} of ${totalRequired} required skills (${matchedSkills.join(', ')}). Missing: ${missingSkills.join(', ')}.`;
  }
  if (hasCandidateSkills) {
    return `${prefix} 0 of ${totalRequired} required skills. Missing: ${missingSkills.join(', ')}.`;
  }
  return job.is_msot_post
    ? `Official MSOT opportunity. Add profile skills to score match. Missing: ${missingSkills.join(', ')}.`
    : `Add profile skills to score match. Missing: ${missingSkills.join(', ')}.`;
}

function isJobDeadlineExpired(job: DiscoveredJob, nowMs: number): boolean {
  const raw = job.application_deadline;
  if (!raw) return false;
  const deadlineMs = new Date(raw).getTime();
  return Number.isFinite(deadlineMs) && deadlineMs < nowMs;
}

function isGeneralOpenCampusPost(job: DiscoveredJob): boolean {
  if (!job.is_msot_post) return false;
  if (job.field && job.field.trim().length > 0) return false;
  if (job.required_skills.length > 0) return false;
  return /\b(?:graduate|campus|general|open|placement|fresher)\s+(?:hiring|drive|opportunity|cohort|program)\b/i.test(
    job.title,
  );
}

export function filterDiscoveredJobsForTargetRole(
  jobs: DiscoveredJob[],
  targetRole: string,
  now: Date = new Date(),
): DiscoveredJob[] {
  const nowMs = now.getTime();
  const activeJobs = jobs.filter((job) => !isJobDeadlineExpired(job, nowMs));
  const trimmedRole = targetRole.trim();
  if (!trimmedRole) return activeJobs;

  const groups = extractRoleTermGroups(trimmedRole);
  if (groups.length === 0) return [];

  const targetIsEntryLevel = isEntryLevelTargetRole(trimmedRole);

  return activeJobs.filter((job) => {
    if (isGeneralOpenCampusPost(job)) return true;
    if (targetIsEntryLevel && isSeniorJobRole(job.title, job.experience_level)) {
      return false;
    }
    return titleMatchesRoleGroups(job.title, groups);
  });
}

export function personalizeAndRankDiscoveredJobs(
  jobs: DiscoveredJob[],
  profileSkills: string[],
  options: PersonalizeAndRankOptions = {},
): DiscoveredJob[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const trimmedRole = options.targetRole?.trim() ?? '';
  const roleGroups = trimmedRole ? extractRoleTermGroups(trimmedRole) : [];
  const targetIsEntryLevel = trimmedRole ? isEntryLevelTargetRole(trimmedRole) : false;

  const candidateSkills = new Set(profileSkills.map(canonicalSkill).filter(Boolean));
  const hasCandidateSkills = candidateSkills.size > 0;

  const personalized = jobs.map((job): DiscoveredJob => {
    const matchedSkills: string[] = [];
    const missingSkills: string[] = [];
    for (const skill of job.required_skills) {
      if (candidateSkills.has(canonicalSkill(skill))) {
        matchedSkills.push(skill);
      } else {
        missingSkills.push(skill);
      }
    }

    const relevanceScore = job.required_skills.length > 0
      ? Math.round((matchedSkills.length / job.required_skills.length) * 100)
      : job.relevance_score === null
        ? null
        : 0;

    return {
      ...job,
      matched_skills: matchedSkills,
      relevance_score: relevanceScore,
      match_reason: buildPersonalizedMatchReason(
        job,
        matchedSkills,
        missingSkills,
        hasCandidateSkills,
      ),
    };
  });

  const isRoleMatch = (job: DiscoveredJob): boolean => {
    if (roleGroups.length === 0) return false;
    if (targetIsEntryLevel && isSeniorJobRole(job.title, job.experience_level)) {
      return false;
    }
    return titleMatchesRoleGroups(job.title, roleGroups);
  };

  return personalized.sort((first, second) => {
    const firstExpired = isJobDeadlineExpired(first, nowMs);
    const secondExpired = isJobDeadlineExpired(second, nowMs);
    if (firstExpired !== secondExpired) return firstExpired ? 1 : -1;

    if (roleGroups.length > 0) {
      const firstRoleMatch = isRoleMatch(first);
      const secondRoleMatch = isRoleMatch(second);
      if (firstRoleMatch !== secondRoleMatch) return firstRoleMatch ? -1 : 1;
    }

    const firstScore = first.relevance_score ?? -1;
    const secondScore = second.relevance_score ?? -1;
    if (firstScore !== secondScore) {
      return secondScore - firstScore;
    }
    if (first.is_msot_post !== second.is_msot_post) return first.is_msot_post ? -1 : 1;

    const postedDiff = timestamp(second.posted_at) - timestamp(first.posted_at);
    if (postedDiff !== 0) return postedDiff;

    return (
      compareOrdinal(first.title, second.title)
      || compareOrdinal(first.company, second.company)
      || compareOrdinal(first.id, second.id)
    );
  });
}

export async function fetchDiscoveredJobs(
  supabase: SupabaseClient,
  user: { id: string }
) {
  const { data: jobs, error } = await supabase
    .from('discovered_jobs')
    .select('*')
    .or(`student_id.eq.${user.id},is_msot_post.eq.true`)
    .eq('publication_status', 'published')
    .order('is_msot_post', { ascending: false })
    .order('relevance_score', { ascending: false });

  if (error) {
    console.error("Job Fetch Error:", error.message);
  }
  return { data: jobs, error };
}

