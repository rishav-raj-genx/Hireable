import {
  DOCUMENT_STORAGE_BUCKETS,
  isBucketNotFoundError,
  stripKnownBucketPrefix,
  type StorageErrorLike,
  type StorageListItem,
} from '@/lib/document-storage';
import {
  computeEffectiveFreeCredits,
  countCompletedLogicalInterviews,
  type InterviewCreditSessionRow,
} from '@/lib/interview-credits';

type UnknownRecord = Record<string, unknown>;

export const ADMIN_STUDENT_DOCUMENT_SIGNED_URL_TTL_SECONDS = 900;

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

export function normalizeAccessStatus(
  profile: Pick<StudentProfileView, 'role' | 'isPremium' | 'rawCredits'>,
  interviewSummary: StudentInterviewSummary,
  interviewsError: string | null,
): StudentAccessStatus {
  const tier: 'premium' | 'free' = profile.isPremium ? 'premium' : 'free';
  if (tier === 'premium') {
    return {
      role: profile.role,
      tier,
      rawCredits: profile.rawCredits,
      effectiveFreeCredits: null,
      creditsStatus: 'unlimited',
    };
  }
  if (interviewsError) {
    return {
      role: profile.role,
      tier,
      rawCredits: profile.rawCredits,
      effectiveFreeCredits: null,
      creditsStatus: 'unavailable',
    };
  }
  if (profile.rawCredits === null) {
    return {
      role: profile.role,
      tier,
      rawCredits: null,
      effectiveFreeCredits: null,
      creditsStatus: 'not_set',
    };
  }
  return {
    role: profile.role,
    tier,
    rawCredits: profile.rawCredits,
    effectiveFreeCredits: computeEffectiveFreeCredits(
      profile.rawCredits,
      interviewSummary.countableLogicalInterviews,
    ),
    creditsStatus: 'available',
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
