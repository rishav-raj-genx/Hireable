import type { MsotJobWithApplicants } from '@/lib/msot-jobs';
import type { DiscoveredJob } from '@/types';

export interface MsotDashboardSummary {
  total: number;
  published: number;
  unpublished: number;
  closed: number;
  retired: number;
  totalApplicants: number;
  recentJobs: MsotJobWithApplicants[];
}

export function hasAdminRole(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (value as Record<string, unknown>).role === 'admin';
}

function postedTime(value: string | null): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function summarizeMsotJobs(
  jobs: ReadonlyArray<MsotJobWithApplicants>,
  recentLimit = 5,
): MsotDashboardSummary {
  let published = 0;
  let unpublished = 0;
  let closed = 0;
  let retired = 0;
  let totalApplicants = 0;

  for (const job of jobs) {
    if (job.publication_status === 'published') published += 1;
    else if (job.publication_status === 'closed') closed += 1;
    else if (job.publication_status === 'retired') retired += 1;
    else unpublished += 1;
    totalApplicants += job.applicants.length;
  }

  const recentJobs = [...jobs]
    .sort((first, second) => postedTime(second.posted_at) - postedTime(first.posted_at))
    .slice(0, Math.max(0, recentLimit));

  return {
    total: jobs.length,
    published,
    unpublished,
    closed,
    retired,
    totalApplicants,
    recentJobs,
  };
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface MsotJobFormInput {
  title: string;
  company: string;
  location: string;
  applicationUrl: string;
  employmentType: DiscoveredJob['employment_type'];
  publicationStatus: DiscoveredJob['publication_status'];
  requiredSkills: string[];
  description: string;
}

export interface MsotJobValidationResult {
  valid: boolean;
  error: string | null;
  normalized: MsotJobFormInput;
}

export function validateMsotJobInput(input: MsotJobFormInput): MsotJobValidationResult {
  const normalized: MsotJobFormInput = {
    title: input.title.trim(),
    company: input.company.trim(),
    location: input.location.trim(),
    applicationUrl: input.applicationUrl.trim(),
    employmentType: input.employmentType,
    publicationStatus: input.publicationStatus,
    requiredSkills: Array.from(new Set(input.requiredSkills.map((s) => s.trim()).filter(Boolean))),
    description: input.description.trim(),
  };

  if (!normalized.title || !normalized.company || !normalized.location || !normalized.description) {
    return {
      valid: false,
      error: 'Title, company, location, and description are required.',
      normalized,
    };
  }
  if (!isValidHttpUrl(normalized.applicationUrl)) {
    return {
      valid: false,
      error: 'Enter a valid HTTP or HTTPS application URL.',
      normalized,
    };
  }
  if (normalized.requiredSkills.length === 0) {
    return {
      valid: false,
      error: 'Add at least one required skill.',
      normalized,
    };
  }

  return { valid: true, error: null, normalized };
}
