import { normalizeCompensationType, normalizeWorkMode } from '@/lib/discovered-jobs';
import type {
  ApplicationStatus,
  JobApplication,
  JobPosting,
  JobStatus,
  ReadinessAction,
  ReadinessBreakdownItem,
  ReadinessScore,
} from '@/types';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function readNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function clampScore(value: unknown): number {
  return Math.round(Math.min(100, Math.max(0, readNumber(value))));
}

function normalizeReadinessAction(value: unknown): ReadinessAction | null {
  if (typeof value === 'string' && value.trim()) {
    return { title: value.trim(), priority: 'Recommended' };
  }
  if (!isRecord(value)) return null;

  const title = readString(value.title) || readString(value.action) || readString(value.description);
  if (!title.trim()) return null;

  return {
    title: title.trim(),
    priority: readString(value.priority) || readString(value.category, 'Recommended'),
    category: readString(value.category) || undefined,
    potentialPointGain: value.potential_point_gain === undefined
      ? undefined
      : readNumber(value.potential_point_gain),
    description: readString(value.description) || undefined,
  };
}

function normalizeBreakdownItem(value: unknown): ReadinessBreakdownItem | null {
  if (!isRecord(value)) return null;
  return {
    rawScore: clampScore(value.raw_score),
    weight: Math.min(1, Math.max(0, readNumber(value.weight))),
    weightedPoints: Math.max(0, readNumber(value.weighted_points)),
    present: value.present === true,
  };
}

export function normalizeReadinessScore(value: unknown): ReadinessScore | null {
  if (!isRecord(value)) return null;

  const rawActions = Array.isArray(value.top_actions) ? value.top_actions : [];
  const topActions = rawActions
    .map(normalizeReadinessAction)
    .filter((action): action is ReadinessAction => action !== null)
    .slice(0, 5);

  const breakdown: Record<string, ReadinessBreakdownItem> = {};
  const rawBreakdown = isRecord(value.breakdown)
    ? value.breakdown
    : isRecord(value.category_scores)
      ? value.category_scores
      : {};
  if (isRecord(rawBreakdown)) {
    for (const [key, item] of Object.entries(rawBreakdown)) {
      const normalized = normalizeBreakdownItem(item);
      if (normalized) breakdown[key] = normalized;
    }
  }

  const rawInputs = isRecord(value.raw_inputs) ? value.raw_inputs : value;

  return {
    totalScore: clampScore(value.total_score),
    readinessLevel: readString(value.readiness_level, 'Not ready'),
    topActions,
    breakdown,
    isProvisional: rawInputs.is_provisional === true,
    missingComponents: readStringArray(rawInputs.missing_components),
    updatedAt: readString(value.updated_at) || undefined,
  };
}

function normalizeEmploymentType(value: unknown): JobPosting['employmentType'] {
  const normalized = readString(value).toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized.includes('intern')) return 'internship';
  if (normalized === 'part_time' || normalized === 'parttime') return 'part_time';
  if (normalized === 'contract' || normalized === 'contractor') return 'contract';
  return 'full_time';
}

function normalizeJobStatus(value: unknown): JobStatus {
  const status = readString(value).toLowerCase();
  if (status === 'published') return 'published';
  if (status === 'closed') return 'closed';
  if (status === 'retired') return 'retired';
  return 'unpublished';
}

export function normalizeDiscoveredJobs(value: unknown): JobPosting[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): JobPosting[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.id);
    const title = readString(item.title);
    const company = readString(item.company);
    if (!id || !title || !company) return [];

    const matchReason = readString(item.match_reason);
    const createdAt = readString(item.created_at, new Date().toISOString());
    const minAmount = typeof item.compensation_min === 'number' && Number.isFinite(item.compensation_min)
      ? item.compensation_min
      : typeof item.compensation_min === 'string' && item.compensation_min.trim() && Number.isFinite(Number(item.compensation_min))
        ? Number(item.compensation_min)
        : null;
    const maxAmount = typeof item.compensation_max === 'number' && Number.isFinite(item.compensation_max)
      ? item.compensation_max
      : typeof item.compensation_max === 'string' && item.compensation_max.trim() && Number.isFinite(Number(item.compensation_max))
        ? Number(item.compensation_max)
        : null;
    return [{
      id,
      title,
      company,
      location: readString(item.location, item.is_remote === true ? 'Remote' : 'Location not specified'),
      employmentType: normalizeEmploymentType(item.employment_type ?? item.job_type),
      description: readString(item.description, matchReason || 'Job discovered by the placement automation service.'),
      requiredSkills: readStringArray(item.required_skills ?? item.matched_skills),
      applicationUrl: readString(item.url) || undefined,
      status: normalizeJobStatus(item.publication_status ?? item.status),
      createdAt,
      updatedAt: readString(item.updated_at, createdAt),
      source: readString(item.source) || undefined,
      matchedSkills: readStringArray(item.matched_skills),
      matchScore: item.relevance_score === null || item.relevance_score === undefined || item.relevance_score === ''
        ? undefined
        : clampScore(item.relevance_score),
      matchReason: matchReason || undefined,
      isRemote: typeof item.is_remote === 'boolean' ? item.is_remote : undefined,
      isMsotPost: item.is_msot_post === true,
      postedAt: readString(item.posted_at) || undefined,
      lastCheckedAt: readString(item.last_checked_at) || undefined,
      isSample: item.is_sample === true,
      closedAt: readString(item.closed_at) || undefined,
      expiresAt: readString(item.expires_at) || undefined,
      compensationType: 'compensation_type' in item ? normalizeCompensationType(item.compensation_type) : undefined,
      compensationCurrency: 'compensation_currency' in item ? (readString(item.compensation_currency).trim() || null) : undefined,
      compensationMin: 'compensation_min' in item ? minAmount : undefined,
      compensationMax: 'compensation_max' in item ? maxAmount : undefined,
      applicationDeadline: 'application_deadline' in item ? (readString(item.application_deadline).trim() || null) : undefined,
      experienceLevel: 'experience_level' in item ? (readString(item.experience_level).trim() || null) : undefined,
      field: 'field' in item ? (readString(item.field).trim() || null) : undefined,
      workMode: 'work_mode' in item ? normalizeWorkMode(item.work_mode, item.is_remote === true) : undefined,
      remoteEligibility: 'remote_eligibility' in item ? (readString(item.remote_eligibility).trim() || null) : undefined,
      sourcePublisher: 'source_publisher' in item ? (readString(item.source_publisher).trim() || null) : undefined,
      sourceAttributionUrl: 'source_attribution_url' in item ? (readString(item.source_attribution_url).trim() || null) : undefined,
    }];
  });
}

export function isApplicationStatus(value: string): value is ApplicationStatus {
  return [
    'saved',
    'applied',
    'shortlisted',
    'interview',
    'interviewing',
    'offer',
    'rejected',
    'withdrawn',
    'archived',
  ].includes(value);
}

export function normalizeApplicationStatus(value: unknown): ApplicationStatus {
  const normalized = readString(value).toLowerCase();
  if (normalized === 'interview' || normalized === 'interviewing') return 'interview';
  return isApplicationStatus(normalized) ? normalized : 'saved';
}

export function normalizeApplications(value: unknown): JobApplication[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item): JobApplication[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.id);
    const userId = readString(item.student_id);
    const company = readString(item.company);
    const jobTitle = readString(item.role);
    if (!id || !userId || !company || !jobTitle) return [];

    const createdAt = readString(item.created_at, new Date().toISOString());
    const appliedAt = readString(item.applied_at);
    return [{
      id,
      userId,
      jobId: readString(item.job_id) || undefined,
      company,
      jobTitle,
      status: normalizeApplicationStatus(item.status),
      applicationDate: (appliedAt || createdAt).slice(0, 10),
      notes: readString(item.notes) || undefined,
      jobPostingUrl: readString(item.url) || undefined,
      followUpDate: readString(item.follow_up_date) || undefined,
      createdAt,
    }];
  });
}
