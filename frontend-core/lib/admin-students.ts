import {
  DOCUMENT_STORAGE_BUCKETS,
  isBucketNotFoundError,
  stripKnownBucketPrefix,
  type StorageErrorLike,
  type StorageListItem,
} from '@/lib/document-storage';
import {
  FREE_INTERVIEW_LIMIT,
  computeEffectiveFreeCredits,
  countCompletedLogicalInterviews,
  type InterviewCreditSessionRow,
} from '@/lib/interview-credits';

type UnknownRecord = Record<string, unknown>;

export const ADMIN_STUDENT_DOCUMENT_SIGNED_URL_TTL_SECONDS = 900;
export const ADMIN_STUDENTS_PAGE_SIZE = 25;
export const ADMIN_STUDENTS_MAX_QUERY_LENGTH = 120;

export type StudentDirectorySort = 'name_asc' | 'name_desc' | 'newest' | 'updated';
export type StudentAccessFilter =
  | 'all'
  | 'free_remaining'
  | 'exhausted'
  | 'active_access'
  | 'verified_payment'
  | 'unknown';
export type StudentCurrentAccess =
  | 'active_free'
  | 'active_premium_flag'
  | 'exhausted'
  | 'unknown';
export type StudentPaymentEvidence = 'verified' | 'unverified_flag' | 'none' | 'unknown';

export interface VerifiedPaymentEvidence {
  status: 'verified';
  verifiedAt: string;
  reference?: string | null;
}

export interface StudentEntitlementSummary {
  lifetimeCompleted: number | null;
  freeLimit: number;
  freeUsed: number | null;
  freeRemaining: number | null;
  trialExhausted: boolean | null;
  currentAccess: StudentCurrentAccess;
  paymentEvidence: StudentPaymentEvidence;
  paymentVerifiedAt: string | null;
  lastVerifiedAt: string | null;
  rawCredits: number | null;
  isPremium: boolean | null;
}

export interface StudentEntitlementCounts {
  totalStudents: number;
  freeRemaining: number;
  exhausted: number;
  activeAccess: number;
  verifiedPayment: number;
  unknown: number;
  premiumFlagOnly: number;
  verifiedAt: string | null;
}

export const ADMIN_STUDENT_ACCESS_COLUMNS = [
  'id',
  'interview_credits',
  'is_premium',
  'updated_at',
].join(',');

export const ADMIN_STUDENT_DIRECTORY_COLUMNS = [
  'id',
  'display_name',
  'name',
  'email',
  'target_role',
  'onboarding_completed_at',
  'interview_credits',
  'is_premium',
  'created_at',
  'updated_at',
].join(',');

export const ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS = [
  'student_id',
  'total_score',
  'readiness_level',
  'updated_at',
].join(',');

export const ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS = [
  'id',
  'student_id',
  'user_id',
  'status',
  'config',
  'parent_interview_id',
  'interview_score',
  'admin_score',
  'completed_at',
  'created_at',
  'abandoned:result->>is_abandoned',
  'result_status:result->>session_status',
].join(',');

export const ADMIN_STUDENT_PROFILE_COLUMNS = [
  'id',
  'email',
  'display_name',
  'name',
  'role',
  'target_role',
  'target_locations',
  'skills',
  'github_username',
  'github_handle',
  'linkedin_url',
  'linkedin_text',
  'leetcode_url',
  'coding_profile_url',
  'projects',
  'scores',
  'co_curricular',
  'interview_credits',
  'is_premium',
  'resume_pdf_path',
  'linkedin_pdf_path',
  'onboarding_completed_at',
  'created_at',
  'updated_at',
].join(',');

export const ADMIN_STUDENT_INTERVIEW_COLUMNS = [
  'id',
  'target_role',
  'status',
  'config',
  'parent_interview_id',
  'interview_score',
  'admin_score',
  'viva_scores',
  'result',
  'completed_at',
  'created_at',
].join(',');

export interface StudentProject {
  id: string;
  title: string;
  description: string;
  repositoryUrl: string | null;
  liveUrl: string | null;
}

export interface StudentScoreEntry {
  key: string;
  label: string;
  score: number | null;
  present: boolean;
}

export interface StudentCoCurricularField {
  key: string;
  label: string;
  value: string;
}

export interface StudentCoCurricular {
  score: number | null;
  fields: StudentCoCurricularField[];
}

export interface StudentProfileView {
  id: string;
  displayName: string;
  email: string;
  role: string;
  targetRole: string;
  targetLocations: string[];
  skills: string[];
  githubUrl: string | null;
  linkedinUrl: string | null;
  linkedinText: string;
  leetcodeUrl: string | null;
  codingProfileUrl: string | null;
  projects: StudentProject[];
  scores: StudentScoreEntry[];
  coCurricular: StudentCoCurricular | null;
  rawCredits: number | null;
  isPremium: boolean;
  isPremiumKnown: boolean;
  resumePdfPath: string;
  linkedinPdfPath: string;
  onboardingCompletedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ProfileReviewStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface StudentStructuredEntry {
  title: string;
  detail: string;
}

export interface StudentProfileReviewSummary {
  status: ProfileReviewStatus | null;
  startedAt: string;
  completedAt: string;
  updatedAt: string;
  errorMessage: string;
  education: StudentStructuredEntry[];
  experience: StudentStructuredEntry[];
}

export interface ReadinessBreakdownEntry {
  key: string;
  label: string;
  score: number | null;
  weightedPoints: number | null;
  maxPoints: number | null;
  present: boolean;
  status: string;
  preserved: boolean;
  error: string;
  lastSucceededAt: string;
}

export interface StudentReadinessSummary {
  totalScore: number | null;
  readinessLevel: string;
  algorithmVersion: string;
  isProvisional: boolean | null;
  missingComponents: string[];
  breakdown: ReadinessBreakdownEntry[];
  updatedAt: string;
}

export interface StudentLastInterviewScore {
  aiScore: number | null;
  adminScore: number | null;
  effectiveScore: number | null;
  completedAt: string;
  targetRole: string;
  status: string;
}

export interface StudentInterviewSummary {
  totalSessions: number;
  completedSessions: number;
  countableLogicalInterviews: number;
  activeSessions: number;
  abandonedOrErrorSessions: number;
  lastCompletedAt: string;
  lastCompleted: StudentLastInterviewScore | null;
}

export interface StudentAccessStatus {
  role: string;
  tier: 'premium' | 'free';
  rawCredits: number | null;
  effectiveFreeCredits: number | null;
  creditsStatus: 'available' | 'unlimited' | 'unavailable' | 'not_set';
  entitlement: StudentEntitlementSummary;
}

export type StudentDocumentVerificationStatus =
  | 'available'
  | 'missing'
  | 'not_provided'
  | 'invalid_path'
  | 'error';

export interface StudentDocumentStatus {
  status: StudentDocumentVerificationStatus;
  label: string;
  bucket: string | null;
  objectPath: string | null;
  downloadUrl: string | null;
  error: string | null;
}

export interface DocumentBucketClientLike {
  list?: (
    path?: string,
    options?: { limit?: number; offset?: number; search?: string },
  ) => Promise<{ data: StorageListItem[] | null; error: StorageErrorLike | null }>;
  createSignedUrl: (
    path: string,
    expiresIn: number,
    options?: { download?: string | boolean },
  ) => Promise<{ data: { signedUrl: string } | null; error: StorageErrorLike | null }>;
}

export interface DocumentStorageClientLike {
  from: (bucket: string) => DocumentBucketClientLike;
}

const KNOWN_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  resume: 'Resume',
  projects: 'Projects',
  mock_interview: 'Mock interview',
  github: 'GitHub',
  coding_practice: 'Coding practice',
  leetcode: 'LeetCode',
  linkedin: 'LinkedIn',
  co_curricular: 'Co-curricular',
};

const NON_COUNTABLE_RESULT_STATUSES: ReadonlySet<string> = new Set([
  'abandoned',
  'cancelled',
  'canceled',
  'failed',
]);

const SAFE_FILTER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const text = readString(item);
    return text ? [text] : [];
  });
}

function readHttpUrl(value: unknown): string | null {
  const candidate = readString(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function profileUrl(value: unknown, prefix: string): string | null {
  const candidate = readString(value);
  if (!candidate) return null;
  return readHttpUrl(candidate) ?? `${prefix}${encodeURIComponent(candidate.replace(/^@/, ''))}`;
}

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function formatLabel(key: string): string {
  const mapped = KNOWN_CATEGORY_LABELS[key.toLowerCase()];
  if (mapped) return mapped;
  return key
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/**
 * Strictly parses a score in [0, 100] without coercing null, undefined,
 * empty/whitespace strings, booleans, arrays, or objects to 0.
 */
export function parseStrictScore(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? clampScore(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? clampScore(parsed) : null;
  }
  return null;
}

function parseNonNegativeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
  }
  return null;
}

export function formatScoreValue(score: number | null, emptyLabel = 'Not assessed'): string {
  if (score === null) return emptyLabel;
  return `${Math.round(score)}/100`;
}

export function isSafeFilterStudentId(studentId: string): boolean {
  return SAFE_FILTER_ID_PATTERN.test(studentId);
}

export function normalizeProjects(value: unknown): StudentProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item, index): StudentProject[] => {
    if (!isRecord(item)) return [];
    const explicitTitle = readString(item.title) || readString(item.name);
    const description = readString(item.description);
    const repositoryUrl = readHttpUrl(
      item.repositoryUrl ?? item.repoUrl ?? item.githubUrl ?? item.repository_url,
    );
    const liveUrl = readHttpUrl(item.liveUrl ?? item.live_url);
    if (!explicitTitle && !description && !repositoryUrl && !liveUrl) return [];
    return [{
      id: readString(item.id) || `project-${index}`,
      title: explicitTitle || `Project ${index + 1}`,
      description,
      repositoryUrl,
      liveUrl,
    }];
  });
}

export function normalizeScores(value: unknown): StudentScoreEntry[] {
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([key, rawScore]): StudentScoreEntry => {
    const score = parseStrictScore(rawScore);
    return {
      key,
      label: formatLabel(key),
      score,
      present: score !== null,
    };
  });
}

function formatCoCurricularFieldValue(value: unknown): string | null {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (typeof item === 'number' && Number.isFinite(item)) return String(item);
        if (isRecord(item)) {
          return readString(item.title) || readString(item.name) || readString(item.label);
        }
        return '';
      })
      .filter(Boolean);
    return parts.length > 0 ? parts.join(', ') : null;
  }
  return null;
}

export function normalizeCoCurricular(value: unknown): StudentCoCurricular | null {
  if (!isRecord(value)) return null;
  const score = parseStrictScore(value.score);
  const fields: StudentCoCurricularField[] = [];
  for (const [key, rawValue] of Object.entries(value)) {
    if (key === 'score') continue;
    const formatted = formatCoCurricularFieldValue(rawValue);
    if (!formatted) continue;
    fields.push({
      key,
      label: formatLabel(key),
      value: formatted,
    });
  }
  if (score === null && fields.length === 0) return null;
  return { score, fields };
}

export function normalizeStudentProfile(value: unknown): StudentProfileView | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id);
  if (!id) return null;
  const githubIdentity = value.github_handle ?? value.github_username;
  return {
    id,
    displayName: readString(value.display_name) || readString(value.name) || 'Unnamed student',
    email: readString(value.email),
    role: readString(value.role) || 'student',
    targetRole: readString(value.target_role) || 'Not specified',
    targetLocations: readStringArray(value.target_locations),
    skills: readStringArray(value.skills),
    githubUrl: profileUrl(githubIdentity, 'https://github.com/'),
    linkedinUrl: readHttpUrl(value.linkedin_url),
    linkedinText: readString(value.linkedin_text),
    leetcodeUrl: readHttpUrl(value.leetcode_url),
    codingProfileUrl: readHttpUrl(value.coding_profile_url),
    projects: normalizeProjects(value.projects),
    scores: normalizeScores(value.scores),
    coCurricular: normalizeCoCurricular(value.co_curricular),
    rawCredits: parseNonNegativeInteger(value.interview_credits),
    isPremium: value.is_premium === true,
    isPremiumKnown: typeof value.is_premium === 'boolean',
    resumePdfPath: readString(value.resume_pdf_path),
    linkedinPdfPath: readString(value.linkedin_pdf_path),
    onboardingCompletedAt: readString(value.onboarding_completed_at),
    createdAt: readString(value.created_at),
    updatedAt: readString(value.updated_at),
  };
}

function isReviewStatus(value: unknown): value is ProfileReviewStatus {
  return value === 'pending' || value === 'processing' || value === 'completed' || value === 'failed';
}

function extractStructuredEntries(value: unknown): StudentStructuredEntry[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [{ title: trimmed, detail: '' }] : [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): StudentStructuredEntry[] => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      return trimmed ? [{ title: trimmed, detail: '' }] : [];
    }
    if (!isRecord(item)) return [];
    const title =
      readString(item.title) ||
      readString(item.role) ||
      readString(item.degree) ||
      readString(item.institution) ||
      readString(item.school) ||
      readString(item.company) ||
      readString(item.organization) ||
      readString(item.name);
    const subtitleParts = [
      readString(item.company) || readString(item.organization),
      readString(item.institution) || readString(item.school),
      readString(item.field) || readString(item.major),
      readString(item.dates) || readString(item.duration) || readString(item.period),
    ].filter((part) => part && part !== title);
    const description = readString(item.description) || readString(item.summary);
    const detail = [...subtitleParts, description].filter(Boolean).join(' · ');
    if (!title && !detail) return [];
    return [{ title: title || 'Entry', detail }];
  });
}

function collectSectionEntries(result: UnknownRecord, sectionKey: 'education' | 'experience'): StudentStructuredEntry[] {
  const candidates: unknown[] = [result[sectionKey]];
  if (isRecord(result.resume_review)) candidates.push(result.resume_review[sectionKey]);
  if (isRecord(result.linkedin_review)) candidates.push(result.linkedin_review[sectionKey]);
  for (const candidate of candidates) {
    const entries = extractStructuredEntries(candidate);
    if (entries.length > 0) return entries;
  }
  return [];
}

export function normalizeProfileReview(value: unknown): StudentProfileReviewSummary | null {
  if (!isRecord(value)) return null;
  const result = isRecord(value.result) ? value.result : {};
  return {
    status: isReviewStatus(value.status) ? value.status : null,
    startedAt: readString(value.started_at),
    completedAt: readString(value.completed_at),
    updatedAt: readString(value.updated_at),
    errorMessage: readString(value.error_message),
    education: collectSectionEntries(result, 'education'),
    experience: collectSectionEntries(result, 'experience'),
  };
}

export function normalizeReadinessSummary(value: unknown): StudentReadinessSummary | null {
  if (!isRecord(value)) return null;
  const rawInputs = isRecord(value.raw_inputs) ? value.raw_inputs : {};
  const breakdownRecord = isRecord(value.breakdown) ? value.breakdown : {};

  const breakdown: ReadinessBreakdownEntry[] = Object.entries(breakdownRecord).map(
    ([key, rawEntry]): ReadinessBreakdownEntry => {
      if (isRecord(rawEntry)) {
        const explicitPresent = typeof rawEntry.present === 'boolean' ? rawEntry.present : null;
        const parsedScore = parseStrictScore(rawEntry.raw_score ?? rawEntry.score);
        const present = explicitPresent === false ? false : parsedScore !== null;
        const score = present ? parsedScore : null;
        return {
          key,
          label: formatLabel(key),
          score,
          weightedPoints: present ? parseStrictScore(rawEntry.weighted_points) : null,
          maxPoints: typeof rawEntry.max_points === 'number' && Number.isFinite(rawEntry.max_points)
            ? rawEntry.max_points
            : null,
          present,
          status: readString(rawEntry.status),
          preserved: rawEntry.preserved === true,
          error: readString(rawEntry.error),
          lastSucceededAt: readString(rawEntry.last_succeeded_at),
        };
      }
      const score = parseStrictScore(rawEntry);
      return {
        key,
        label: formatLabel(key),
        score,
        weightedPoints: null,
        maxPoints: null,
        present: score !== null,
        status: '',
        preserved: false,
        error: '',
        lastSucceededAt: '',
      };
    },
  );

  return {
    totalScore: parseStrictScore(value.total_score),
    readinessLevel: readString(value.readiness_level),
    algorithmVersion: readString(value.algorithm_version),
    isProvisional: typeof rawInputs.is_provisional === 'boolean' ? rawInputs.is_provisional : null,
    missingComponents: readStringArray(rawInputs.missing_components).map(formatLabel),
    breakdown,
    updatedAt: readString(value.updated_at),
  };
}

function parseJsonRecord(value: unknown): UnknownRecord {
  if (isRecord(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function timestampMs(value: string): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeInterviewSummary(value: unknown): StudentInterviewSummary {
  if (!Array.isArray(value)) {
    return {
      totalSessions: 0,
      completedSessions: 0,
      countableLogicalInterviews: 0,
      activeSessions: 0,
      abandonedOrErrorSessions: 0,
      lastCompletedAt: '',
      lastCompleted: null,
    };
  }

  const rows = value.filter(isRecord);
  const creditRows: InterviewCreditSessionRow[] = rows.map((row) => ({
    id: typeof row.id === 'string' ? row.id : null,
    status: row.status,
    config: row.config,
    result: row.result,
    parent_interview_id: row.parent_interview_id,
  }));

  let completedSessions = 0;
  let activeSessions = 0;
  let abandonedOrErrorSessions = 0;
  const completedRows: Array<{ row: UnknownRecord; completedAt: string; time: number }> = [];

  for (const row of rows) {
    const status = readString(row.status).toLowerCase();
    const result = parseJsonRecord(row.result);
    const resultStatus = readString(result.session_status).toLowerCase();
    const isAbandoned = result.is_abandoned === true || readString(result.is_abandoned).toLowerCase() === 'true';

    const isFailedOrAbandoned =
      status === 'abandoned' ||
      status === 'error' ||
      status === 'cancelled' ||
      status === 'canceled' ||
      isAbandoned ||
      NON_COUNTABLE_RESULT_STATUSES.has(resultStatus);

    if (status === 'completed' && !isFailedOrAbandoned) {
      completedSessions += 1;
      const completedAt = readString(row.completed_at) || readString(row.created_at);
      completedRows.push({ row, completedAt, time: timestampMs(completedAt) });
    } else if (status === 'created' || status === 'active' || status === 'in_progress') {
      activeSessions += 1;
    }

    if (isFailedOrAbandoned) {
      abandonedOrErrorSessions += 1;
    }
  }

  completedRows.sort((a, b) => b.time - a.time);
  const latest = completedRows[0] ?? null;

  let lastCompleted: StudentLastInterviewScore | null = null;
  if (latest) {
    const result = parseJsonRecord(latest.row.result);
    const vivaScores = isRecord(latest.row.viva_scores) ? latest.row.viva_scores : {};
    const aiScore =
      parseStrictScore(latest.row.interview_score) ??
      parseStrictScore(vivaScores.interview_score) ??
      parseStrictScore(result.interview_score) ??
      parseStrictScore(result.finalScore);
    const adminScore = parseStrictScore(latest.row.admin_score);
    const effectiveScore = adminScore ?? aiScore;
    lastCompleted = {
      aiScore,
      adminScore,
      effectiveScore,
      completedAt: latest.completedAt,
      targetRole: readString(latest.row.target_role) || 'Role unavailable',
      status: readString(latest.row.status) || 'completed',
    };
  }

  return {
    totalSessions: rows.length,
    completedSessions,
    countableLogicalInterviews: countCompletedLogicalInterviews(creditRows),
    activeSessions,
    abandonedOrErrorSessions,
    lastCompletedAt: latest?.completedAt ?? '',
    lastCompleted,
  };
}

function isValidTimestamp(value: string | null | undefined): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return Number.isFinite(new Date(trimmed).getTime());
}

export function computeStudentEntitlement(input: {
  isPremium: boolean | null;
  rawCredits: number | null;
  completedSessions: number | null;
  countableLogicalInterviews: number | null;
  interviewsError: string | null;
  verifiedAt?: string | null;
  paymentRecord?: VerifiedPaymentEvidence | null;
}): StudentEntitlementSummary {
  const hasInterviewsError = Boolean(input.interviewsError);
  const lifetimeCompleted =
    !hasInterviewsError &&
    typeof input.completedSessions === 'number' &&
    Number.isFinite(input.completedSessions)
      ? Math.max(0, Math.floor(input.completedSessions))
      : null;
  const countableLogical =
    !hasInterviewsError &&
    typeof input.countableLogicalInterviews === 'number' &&
    Number.isFinite(input.countableLogicalInterviews)
      ? Math.max(0, Math.floor(input.countableLogicalInterviews))
      : null;
  const freeUsed =
    countableLogical !== null ? Math.min(FREE_INTERVIEW_LIMIT, countableLogical) : null;

  const hasVerifiedPayment =
    input.paymentRecord?.status === 'verified' && isValidTimestamp(input.paymentRecord.verifiedAt);
  const paymentEvidence: StudentPaymentEvidence = hasVerifiedPayment
    ? 'verified'
    : input.isPremium === true
      ? 'unverified_flag'
      : input.isPremium === false
        ? 'none'
        : 'unknown';
  const paymentVerifiedAt =
    hasVerifiedPayment && input.paymentRecord ? input.paymentRecord.verifiedAt.trim() : null;

  const checkedAt = isValidTimestamp(input.verifiedAt) ? input.verifiedAt.trim() : null;

  if (input.isPremium === true) {
    return {
      lifetimeCompleted,
      freeLimit: FREE_INTERVIEW_LIMIT,
      freeUsed,
      freeRemaining: null,
      trialExhausted: freeUsed !== null ? freeUsed >= FREE_INTERVIEW_LIMIT : null,
      currentAccess: 'active_premium_flag',
      paymentEvidence,
      paymentVerifiedAt,
      lastVerifiedAt: hasInterviewsError ? null : checkedAt,
      rawCredits: input.rawCredits,
      isPremium: true,
    };
  }

  if (input.isPremium === null || hasInterviewsError || input.rawCredits === null || countableLogical === null) {
    return {
      lifetimeCompleted,
      freeLimit: FREE_INTERVIEW_LIMIT,
      freeUsed,
      freeRemaining: null,
      trialExhausted: null,
      currentAccess: 'unknown',
      paymentEvidence,
      paymentVerifiedAt,
      lastVerifiedAt: null,
      rawCredits: input.rawCredits,
      isPremium: input.isPremium,
    };
  }

  const freeRemaining = computeEffectiveFreeCredits(input.rawCredits, countableLogical);
  const trialExhausted = freeRemaining === 0;
  return {
    lifetimeCompleted,
    freeLimit: FREE_INTERVIEW_LIMIT,
    freeUsed,
    freeRemaining,
    trialExhausted,
    currentAccess: trialExhausted ? 'exhausted' : 'active_free',
    paymentEvidence,
    paymentVerifiedAt,
    lastVerifiedAt: checkedAt,
    rawCredits: input.rawCredits,
    isPremium: false,
  };
}

export function matchesStudentAccessFilter(
  entitlement: StudentEntitlementSummary,
  filter: StudentAccessFilter,
): boolean {
  switch (filter) {
    case 'free_remaining':
      return (
        entitlement.isPremium === false &&
        entitlement.freeRemaining !== null &&
        entitlement.freeRemaining > 0
      );
    case 'exhausted':
      return entitlement.currentAccess === 'exhausted' && entitlement.trialExhausted === true;
    case 'active_access':
      return (
        entitlement.currentAccess === 'active_free' ||
        entitlement.currentAccess === 'active_premium_flag'
      );
    case 'verified_payment':
      return entitlement.paymentEvidence === 'verified';
    case 'unknown':
      return entitlement.currentAccess === 'unknown';
    default:
      return true;
  }
}

export function summarizeStudentEntitlements(
  entitlements: ReadonlyArray<StudentEntitlementSummary>,
  verifiedAt: string | null = null,
): StudentEntitlementCounts {
  let freeRemaining = 0;
  let exhausted = 0;
  let activeAccess = 0;
  let verifiedPayment = 0;
  let unknown = 0;
  let premiumFlagOnly = 0;

  for (const entitlement of entitlements) {
    if (matchesStudentAccessFilter(entitlement, 'free_remaining')) freeRemaining += 1;
    if (matchesStudentAccessFilter(entitlement, 'exhausted')) exhausted += 1;
    if (matchesStudentAccessFilter(entitlement, 'active_access')) activeAccess += 1;
    if (matchesStudentAccessFilter(entitlement, 'verified_payment')) verifiedPayment += 1;
    if (matchesStudentAccessFilter(entitlement, 'unknown')) unknown += 1;
    if (entitlement.paymentEvidence === 'unverified_flag') premiumFlagOnly += 1;
  }

  return {
    totalStudents: entitlements.length,
    freeRemaining,
    exhausted,
    activeAccess,
    verifiedPayment,
    unknown,
    premiumFlagOnly,
    verifiedAt: isValidTimestamp(verifiedAt) ? verifiedAt.trim() : null,
  };
}

export function formatCurrentAccessLabel(access: StudentCurrentAccess): string {
  switch (access) {
    case 'active_free':
      return 'Active (free trial)';
    case 'active_premium_flag':
      return 'Active (is_premium flag)';
    case 'exhausted':
      return 'Exhausted';
    default:
      return 'Unknown';
  }
}

export function formatPaymentEvidenceLabel(evidence: StudentPaymentEvidence): string {
  switch (evidence) {
    case 'verified':
      return 'Verified payment';
    case 'unverified_flag':
      return 'Unverified (is_premium flag only)';
    case 'none':
      return 'No payment record';
    default:
      return 'Unknown';
  }
}

export function formatFreeUsedLabel(freeUsed: number | null, freeLimit = FREE_INTERVIEW_LIMIT): string {
  if (freeUsed === null) return 'Not loaded';
  return `${Math.min(freeLimit, Math.max(0, freeUsed))} of ${freeLimit}`;
}

export function formatFreeRemainingLabel(entitlement: StudentEntitlementSummary): string {
  if (entitlement.isPremium === true) return 'Unlimited (is_premium)';
  if (entitlement.freeRemaining !== null) return String(entitlement.freeRemaining);
  return 'Unknown';
}

export function formatTrialExhaustedLabel(trialExhausted: boolean | null): string {
  if (trialExhausted === true) return 'Yes';
  if (trialExhausted === false) return 'No';
  return 'Unknown';
}

export function normalizeAccessStatus(
  profile: Pick<StudentProfileView, 'role' | 'isPremium' | 'rawCredits'> & {
    isPremiumKnown?: boolean;
  },
  interviewSummary: StudentInterviewSummary,
  interviewsError: string | null,
  options?: {
    verifiedAt?: string | null;
    paymentRecord?: VerifiedPaymentEvidence | null;
  },
): StudentAccessStatus {
  const isPremiumKnown = profile.isPremiumKnown ?? true;
  const entitlement = computeStudentEntitlement({
    isPremium: isPremiumKnown ? profile.isPremium : null,
    rawCredits: profile.rawCredits,
    completedSessions: interviewSummary.completedSessions,
    countableLogicalInterviews: interviewSummary.countableLogicalInterviews,
    interviewsError,
    verifiedAt: options?.verifiedAt ?? null,
    paymentRecord: options?.paymentRecord ?? null,
  });

  const tier: 'premium' | 'free' = profile.isPremium ? 'premium' : 'free';
  if (tier === 'premium') {
    return {
      role: profile.role,
      tier,
      rawCredits: profile.rawCredits,
      effectiveFreeCredits: null,
      creditsStatus: 'unlimited',
      entitlement,
    };
  }
  if (interviewsError) {
    return {
      role: profile.role,
      tier,
      rawCredits: profile.rawCredits,
      effectiveFreeCredits: null,
      creditsStatus: 'unavailable',
      entitlement,
    };
  }
  if (!isPremiumKnown || profile.rawCredits === null) {
    return {
      role: profile.role,
      tier,
      rawCredits: profile.rawCredits,
      effectiveFreeCredits: null,
      creditsStatus: 'not_set',
      entitlement,
    };
  }
  return {
    role: profile.role,
    tier,
    rawCredits: profile.rawCredits,
    effectiveFreeCredits: entitlement.freeRemaining,
    creditsStatus: 'available',
    entitlement,
  };
}

function isObjectNotFoundError(error: StorageErrorLike | null | undefined): boolean {
  if (!error) return false;
  const message = (error.message ?? '').toLowerCase();
  const status = String(error.statusCode ?? error.status ?? '');
  return (
    message.includes('object not found') ||
    message.includes('not found') ||
    message.includes('nosuchkey') ||
    status === '404'
  );
}

function normalizeOwnedStoragePath(rawPath: unknown, studentId: string): {
  status: 'ok' | 'empty' | 'invalid';
  objectPath: string | null;
} {
  const candidate = readString(rawPath);
  if (!candidate) return { status: 'empty', objectPath: null };
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(candidate) || candidate.includes('\0') || candidate.includes('\\')) {
    return { status: 'invalid', objectPath: null };
  }
  const stripped = stripKnownBucketPrefix(candidate);
  if (!stripped) return { status: 'invalid', objectPath: null };
  const segments = stripped.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return { status: 'invalid', objectPath: null };
  }
  if (!stripped.startsWith(`${studentId}/`)) {
    return { status: 'invalid', objectPath: null };
  }
  return { status: 'ok', objectPath: stripped };
}

export interface StudentDirectoryRow {
  id: string;
  displayName: string;
  email: string;
  targetRole: string;
  onboardingCompletedAt: string;
  isPremium: boolean;
  isPremiumKnown: boolean;
  rawCredits: number | null;
  createdAt: string;
  updatedAt: string;
  readinessScore: number | null;
  readinessLevel: string;
  totalInterviews: number;
  completedInterviews: number;
  countableLogicalInterviews: number;
  lastCompletedScore: number | null;
  lastCompletedAt: string;
  hasDuplicateName: boolean;
  entitlement: StudentEntitlementSummary;
}

export interface DirectorySearchFilter {
  rawQuery: string;
  isEmpty: boolean;
  hasInvalidOnlyQuery: boolean;
  orFilter: string | null;
}

export interface DirectorySortOrder {
  column: 'display_name' | 'created_at' | 'updated_at';
  ascending: boolean;
}

export interface AdminStudentBackLink {
  href: string;
  label: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseStudentDirectoryPage(rawPage: unknown): number {
  const raw = Array.isArray(rawPage) ? rawPage[0] : rawPage;
  const parsed = typeof raw === 'string' ? Number.parseInt(raw, 10) : typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.floor(parsed);
}

export function parseStudentDirectoryQuery(rawQuery: unknown): string {
  const raw = Array.isArray(rawQuery) ? rawQuery[0] : rawQuery;
  return typeof raw === 'string' ? raw.trim().slice(0, ADMIN_STUDENTS_MAX_QUERY_LENGTH) : '';
}

export function parseStudentDirectorySort(rawSort: unknown): StudentDirectorySort {
  const raw = Array.isArray(rawSort) ? rawSort[0] : rawSort;
  if (raw === 'name_desc' || raw === 'newest' || raw === 'updated') return raw;
  return 'name_asc';
}

export function parseStudentDirectoryAccessFilter(rawFilter: unknown): StudentAccessFilter {
  const raw = Array.isArray(rawFilter) ? rawFilter[0] : rawFilter;
  if (
    raw === 'free_remaining' ||
    raw === 'exhausted' ||
    raw === 'active_access' ||
    raw === 'verified_payment' ||
    raw === 'unknown'
  ) {
    return raw;
  }
  return 'all';
}

export function getStudentDirectorySortOrder(sort: StudentDirectorySort): DirectorySortOrder {
  switch (sort) {
    case 'name_desc':
      return { column: 'display_name', ascending: false };
    case 'newest':
      return { column: 'created_at', ascending: false };
    case 'updated':
      return { column: 'updated_at', ascending: false };
    default:
      return { column: 'display_name', ascending: true };
  }
}

export function buildStudentDirectorySearchFilter(rawQuery: string): DirectorySearchFilter {
  const trimmed = rawQuery.trim().slice(0, ADMIN_STUDENTS_MAX_QUERY_LENGTH);
  if (!trimmed) {
    return { rawQuery: '', isEmpty: true, hasInvalidOnlyQuery: false, orFilter: null };
  }
  if (UUID_PATTERN.test(trimmed)) {
    return {
      rawQuery: trimmed,
      isEmpty: false,
      hasInvalidOnlyQuery: false,
      orFilter: `id.eq.${trimmed},display_name.ilike.%${trimmed}%,name.ilike.%${trimmed}%,email.ilike.%${trimmed}%`,
    };
  }
  const sanitized = trimmed
    .replace(/[,()\\"'*:%]/g, '')
    .replace(/_/g, '\\_')
    .trim();
  if (!sanitized) {
    return { rawQuery: trimmed, isEmpty: false, hasInvalidOnlyQuery: true, orFilter: null };
  }
  return {
    rawQuery: trimmed,
    isEmpty: false,
    hasInvalidOnlyQuery: false,
    orFilter: `display_name.ilike.%${sanitized}%,name.ilike.%${sanitized}%,email.ilike.%${sanitized}%`,
  };
}

export function buildStudentDirectoryHref(params: {
  query?: string;
  page?: number;
  sort?: StudentDirectorySort;
  access?: StudentAccessFilter;
}): string {
  const search = new URLSearchParams();
  const query = params.query?.trim() ?? '';
  if (query) search.set('q', query);
  if (params.access && params.access !== 'all') search.set('access', params.access);
  if (params.sort && params.sort !== 'name_asc') search.set('sort', params.sort);
  if (params.page && params.page > 1) search.set('page', String(params.page));
  const qs = search.toString();
  return qs ? `/admin-students?${qs}` : '/admin-students';
}

export function buildStudentDetailHref(studentId: string, returnTo: string): string {
  const safeReturn = resolveAdminStudentBackLink(returnTo).href;
  const search = new URLSearchParams({ returnTo: safeReturn });
  return `/admin-students/${encodeURIComponent(studentId)}?${search.toString()}`;
}

export function resolveAdminStudentBackLink(rawReturnTo: unknown): AdminStudentBackLink {
  const defaultLink: AdminStudentBackLink = {
    href: '/admin-interviews',
    label: 'Back to viva reviews',
  };
  const raw = Array.isArray(rawReturnTo) ? rawReturnTo[0] : rawReturnTo;
  const candidate = readString(raw);
  if (!candidate) return defaultLink;
  if (
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return defaultLink;
  }
  try {
    const parsed = new URL(candidate, 'https://hireable.local');
    if (parsed.origin !== 'https://hireable.local') return defaultLink;
    const normalized = `${parsed.pathname}${parsed.search}`;
    if (parsed.pathname === '/admin-students') {
      return { href: normalized, label: 'Back to students' };
    }
    if (parsed.pathname === '/admin-interviews') {
      return { href: normalized, label: 'Back to viva reviews' };
    }
    return defaultLink;
  } catch {
    return defaultLink;
  }
}

export interface NormalizeStudentDirectoryOptions {
  interviewsError?: string | null;
  verifiedAt?: string | null;
  paymentRecordsByStudent?: ReadonlyMap<string, VerifiedPaymentEvidence | null>;
}

export function normalizeStudentDirectoryRows(
  profilesValue: unknown,
  readinessValue: unknown,
  interviewsValue: unknown,
  options?: NormalizeStudentDirectoryOptions,
): StudentDirectoryRow[] {
  if (!Array.isArray(profilesValue)) return [];
  const profileRows = profilesValue.filter(isRecord).flatMap((row) => {
    const id = readString(row.id);
    if (!id) return [];
    return [{
      id,
      displayName: readString(row.display_name) || readString(row.name) || 'Unnamed student',
      email: readString(row.email),
      targetRole: readString(row.target_role) || 'Not specified',
      onboardingCompletedAt: readString(row.onboarding_completed_at),
      isPremium: row.is_premium === true,
      isPremiumKnown: typeof row.is_premium === 'boolean',
      rawCredits: parseNonNegativeInteger(row.interview_credits),
      createdAt: readString(row.created_at),
      updatedAt: readString(row.updated_at),
    }];
  });

  const studentIdSet = new Set(profileRows.map((row) => row.id));
  const readinessByStudent = new Map<string, { score: number | null; level: string }>();
  if (Array.isArray(readinessValue)) {
    for (const item of readinessValue) {
      if (!isRecord(item)) continue;
      const studentId = readString(item.student_id);
      if (!studentId || !studentIdSet.has(studentId)) continue;
      readinessByStudent.set(studentId, {
        score: parseStrictScore(item.total_score),
        level: readString(item.readiness_level),
      });
    }
  }

  const interviewsByStudent = new Map<string, UnknownRecord[]>();
  if (Array.isArray(interviewsValue)) {
    for (const item of interviewsValue) {
      if (!isRecord(item)) continue;
      const primaryId = readString(item.student_id);
      const fallbackId = readString(item.user_id);
      const ownerId = studentIdSet.has(primaryId)
        ? primaryId
        : studentIdSet.has(fallbackId)
          ? fallbackId
          : '';
      if (!ownerId) continue;
      const bucket = interviewsByStudent.get(ownerId);
      if (bucket) bucket.push(item);
      else interviewsByStudent.set(ownerId, [item]);
    }
  }

  const nameCounts = new Map<string, number>();
  for (const row of profileRows) {
    const key = row.displayName.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return profileRows.map((row): StudentDirectoryRow => {
    const readiness = readinessByStudent.get(row.id);
    const studentInterviews = interviewsByStudent.get(row.id) ?? [];
    const creditRows: InterviewCreditSessionRow[] = studentInterviews.map((item) => ({
      id: typeof item.id === 'string' ? item.id : null,
      status: item.status,
      config: item.config,
      parent_interview_id: item.parent_interview_id,
      abandoned: item.abandoned,
      result_status: item.result_status,
    }));

    const completedRows: Array<{ row: UnknownRecord; completedAt: string; time: number }> = [];
    for (const item of studentInterviews) {
      const status = readString(item.status).toLowerCase();
      const resultStatus = readString(item.result_status).toLowerCase();
      const isAbandoned = item.abandoned === true || readString(item.abandoned).toLowerCase() === 'true';
      const failedOrAbandoned =
        status === 'abandoned' ||
        status === 'error' ||
        status === 'cancelled' ||
        status === 'canceled' ||
        isAbandoned ||
        NON_COUNTABLE_RESULT_STATUSES.has(resultStatus);
      if (status === 'completed' && !failedOrAbandoned) {
        const completedAt = readString(item.completed_at) || readString(item.created_at);
        completedRows.push({ row: item, completedAt, time: timestampMs(completedAt) });
      }
    }
    completedRows.sort((a, b) => b.time - a.time);
    const latest = completedRows[0] ?? null;
    const lastCompletedScore = latest
      ? parseStrictScore(latest.row.admin_score) ?? parseStrictScore(latest.row.interview_score)
      : null;

    const countableLogicalInterviews = countCompletedLogicalInterviews(creditRows);
    const interviewsError = options?.interviewsError ?? null;
    const paymentRecord = options?.paymentRecordsByStudent?.get(row.id) ?? null;
    const entitlement = computeStudentEntitlement({
      isPremium: row.isPremiumKnown ? row.isPremium : null,
      rawCredits: row.rawCredits,
      completedSessions: completedRows.length,
      countableLogicalInterviews,
      interviewsError,
      verifiedAt: options?.verifiedAt ?? null,
      paymentRecord,
    });

    const normalizedNameKey = row.displayName.trim().toLowerCase();
    return {
      ...row,
      readinessScore: readiness?.score ?? null,
      readinessLevel: readiness?.level ?? '',
      totalInterviews: studentInterviews.length,
      completedInterviews: completedRows.length,
      countableLogicalInterviews,
      lastCompletedScore,
      lastCompletedAt: latest?.completedAt ?? '',
      hasDuplicateName: (nameCounts.get(normalizedNameKey) ?? 0) > 1,
      entitlement,
    };
  });
}

export async function resolveStudentDocument(
  rawPath: unknown,
  studentId: string,
  label: string,
  storage: DocumentStorageClientLike,
  ttlSeconds = ADMIN_STUDENT_DOCUMENT_SIGNED_URL_TTL_SECONDS,
): Promise<StudentDocumentStatus> {
  const normalized = normalizeOwnedStoragePath(rawPath, studentId);
  if (normalized.status === 'empty') {
    return {
      status: 'not_provided',
      label,
      bucket: null,
      objectPath: null,
      downloadUrl: null,
      error: null,
    };
  }
  if (normalized.status === 'invalid' || !normalized.objectPath) {
    return {
      status: 'invalid_path',
      label,
      bucket: null,
      objectPath: null,
      downloadUrl: null,
      error: 'Stored document path failed safety or ownership validation.',
    };
  }

  const objectPath = normalized.objectPath;
  const lastSlash = objectPath.lastIndexOf('/');
  const folder = lastSlash >= 0 ? objectPath.slice(0, lastSlash) : '';
  const fileName = lastSlash >= 0 ? objectPath.slice(lastSlash + 1) : objectPath;

  let bucketNotFoundCount = 0;
  let lastError: string | null = null;

  for (const bucket of DOCUMENT_STORAGE_BUCKETS) {
    const bucketClient = storage.from(bucket);
    let exists = true;

    if (bucketClient.list) {
      try {
        const { data, error } = await bucketClient.list(folder, { limit: 100, search: fileName });
        if (error) {
          if (isBucketNotFoundError(error)) {
            bucketNotFoundCount += 1;
            continue;
          }
          lastError = `${label} could not be verified in ${bucket}.`;
          continue;
        }
        const items = data ?? [];
        exists = items.some((item) => item.name === fileName && item.id !== null);
        if (!exists) {
          continue;
        }
      } catch {
        lastError = `${label} could not be verified in ${bucket}.`;
        continue;
      }
    }

    try {
      const { data, error } = await bucketClient.createSignedUrl(objectPath, ttlSeconds, {
        download: fileName,
      });
      if (error) {
        if (isBucketNotFoundError(error)) {
          bucketNotFoundCount += 1;
          continue;
        }
        if (isObjectNotFoundError(error)) {
          continue;
        }
        lastError = `${label} exists in storage, but a download link could not be generated.`;
        continue;
      }
      const signedUrl = data?.signedUrl ? readHttpUrl(data.signedUrl) : null;
      if (!signedUrl) {
        lastError = `${label} download link was invalid.`;
        continue;
      }
      return {
        status: 'available',
        label,
        bucket,
        objectPath,
        downloadUrl: signedUrl,
        error: null,
      };
    } catch {
      lastError = `${label} download link could not be generated.`;
    }
  }

  if (lastError) {
    return {
      status: 'error',
      label,
      bucket: null,
      objectPath,
      downloadUrl: null,
      error: lastError,
    };
  }
  if (bucketNotFoundCount === DOCUMENT_STORAGE_BUCKETS.length) {
    return {
      status: 'error',
      label,
      bucket: null,
      objectPath,
      downloadUrl: null,
      error: 'Document storage buckets are unavailable.',
    };
  }
  return {
    status: 'missing',
    label,
    bucket: null,
    objectPath,
    downloadUrl: null,
    error: 'Document record exists, but the file is missing from storage.',
  };
}
