import {
  INTERVIEW_RECORDING_BUCKET,
  INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS,
  clampRecordingSignedUrlTtl,
  extractInterviewRecordingPath,
  isSignedRecordingUrlExpired,
} from '@/lib/interview-recording';

type UnknownRecord = Record<string, unknown>;

export const LOW_CONFIDENCE_THRESHOLD = 0.65;
export const ADMIN_INTERVIEW_PAGE_SIZE = 25;
export const ADMIN_INTERVIEW_FILTER_BATCH_LIMIT = 500;
export const ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS = INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS;

export { extractInterviewRecordingPath };
export const isSignedUrlExpired = isSignedRecordingUrlExpired;

export type AdminInterviewStatus =
  | 'completed'
  | 'in_progress'
  | 'created'
  | 'abandoned'
  | 'error';

export type AdminInterviewStatusFilter = 'all' | AdminInterviewStatus;
export type AdminInterviewModeFilter = 'all' | 'voice' | 'text' | 'coding';
export type AdminInterviewReviewFilter = 'all' | 'needs_review' | 'standard' | 'uncalibrated';
export type RecordingConsentStatus = 'granted' | 'declined' | 'unknown';

export interface CodingTestSummary {
  passed: number;
  total: number;
}

export interface InterviewRoundScore {
  label: string;
  score: number;
}

export interface FacultyVivaSummaryCounts {
  completed: number;
  active: number;
  failedOrAbandoned: number;
  needsReview: number;
}

export interface StudentInterviewHistoryItem {
  id: string;
  targetRole: string;
  company: string;
  mode: string;
  durationMinutes: number | null;
  status: AdminInterviewStatus;
  rawStatus: string;
  score: number | null;
  codingTests: CodingTestSummary | null;
  recordedAt: string;
  isRoundTwo: boolean;
}

export const ADMIN_INTERVIEW_COLUMNS = [
  'id',
  'student_id',
  'user_id',
  'target_role',
  'status',
  'config',
  'parent_interview_id',
  'result',
  'transcript',
  'code_history',
  'viva_scores',
  'interview_score',
  'audio_url',
  'completed_at',
  'created_at',
  'original_ai_score',
  'score_override_reason',
  'score_overridden_by_name',
  'score_overridden_at',
  'admin_score',
  'admin_feedback',
  'admin_scored_by_name',
  'admin_scored_at',
].join(',');

export interface VivaTranscriptTurn {
  id: string;
  speaker: 'ai' | 'student';
  text: string;
  timestampSeconds: number;
}

export interface VivaRubricScore {
  key: string;
  label: string;
  score: number;
  feedback: string;
  strengths: string[];
  improvementAreas: string[];
  evidence: string[];
}

export interface VivaScoreOverride {
  reason: string;
  facultyName: string;
  overriddenAt: string;
}

export interface VivaScoreOverrideHistoryEntry {
  id: string;
  interviewId: string;
  previousScore: number;
  overrideScore: number;
  reason: string;
  facultyId: string;
  facultyName: string;
  createdAt: string;
}

export interface FacultyVivaRecord {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  targetRole: string;
  company: string;
  mode: string;
  modeKey: Exclude<AdminInterviewModeFilter, 'all'> | 'other';
  durationMinutes: number | null;
  sessionStatus: AdminInterviewStatus;
  rawStatus: string;
  isRoundTwo: boolean;
  roundScores: InterviewRoundScore[];
  codingTests: CodingTestSummary | null;
  profileHref: string;
  aiScore: number;
  effectiveScore: number;
  hasAiScore: boolean;
  adminScore: number | null;
  adminFeedback: string;
  aiConfidence: number | null;
  needsReview: boolean;
  completedAt: string;
  createdAt: string;
  summary: string;
  strengths: string[];
  improvementAreas: string[];
  evidence: string[];
  transcript: VivaTranscriptTurn[];
  codeHistory: string | null;
  audioUrl: string | null;
  audioPath?: string | null;
  audioStatus?: 'available' | 'expired' | 'missing' | 'no_consent';
  audioConsent: RecordingConsentStatus;
  rubric: VivaRubricScore[];
  override: VivaScoreOverride | null;
  overrideHistory: VivaScoreOverrideHistoryEntry[];
}

interface CandidateIdentity {
  id: string;
  displayName: string;
  email: string;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (isRecord(item)) {
        return readString(item.quote ?? item.text ?? item.excerpt ?? item.summary ?? item.note);
      }
      return '';
    })
    .filter((item) => item.length > 0);
}

function parseJsonRecord(value: unknown): UnknownRecord {
  if (isRecord(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function normalizeNonNegativeInt(value: unknown): number | null {
  const parsed = readNumber(value);
  if (parsed === null || parsed < 0) return null;
  return Math.floor(parsed);
}

const SAFE_STUDENT_FILTER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function formatAdminDateTimeUtc(value: string): string {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  const formatted = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(date);
  return `${formatted} UTC`;
}

export function formatInterviewStatusLabel(status: AdminInterviewStatus): string {
  switch (status) {
    case 'completed':
      return 'Completed';
    case 'in_progress':
      return 'In progress';
    case 'created':
      return 'Created';
    case 'abandoned':
      return 'Abandoned';
    default:
      return 'Failed / Error';
  }
}

export function parseAdminInterviewStatusFilter(raw: unknown): AdminInterviewStatusFilter {
  const value = readString(Array.isArray(raw) ? raw[0] : raw).toLowerCase();
  if (
    value === 'all' ||
    value === 'completed' ||
    value === 'in_progress' ||
    value === 'created' ||
    value === 'abandoned' ||
    value === 'error'
  ) {
    return value;
  }
  return 'completed';
}

export function parseAdminInterviewModeFilter(raw: unknown): AdminInterviewModeFilter {
  const value = readString(Array.isArray(raw) ? raw[0] : raw).toLowerCase();
  if (value === 'voice' || value === 'text' || value === 'coding') return value;
  return 'all';
}

export function parseAdminInterviewReviewFilter(raw: unknown): AdminInterviewReviewFilter {
  const value = readString(Array.isArray(raw) ? raw[0] : raw).toLowerCase();
  if (value === 'needs_review' || value === 'standard' || value === 'uncalibrated') return value;
  return 'all';
}

export function parseAdminInterviewStudentId(raw: unknown): {
  studentId: string | null;
  invalid: boolean;
} {
  const value = readString(Array.isArray(raw) ? raw[0] : raw);
  if (!value) return { studentId: null, invalid: false };
  if (!SAFE_STUDENT_FILTER_ID_PATTERN.test(value)) {
    return { studentId: null, invalid: true };
  }
  return { studentId: value, invalid: false };
}

export function buildAdminInterviewsHref(params: {
  page?: number;
  status?: AdminInterviewStatusFilter;
  mode?: AdminInterviewModeFilter;
  review?: AdminInterviewReviewFilter;
  studentId?: string | null;
}): string {
  const search = new URLSearchParams();
  if (params.studentId) search.set('studentId', params.studentId);
  if (params.status && params.status !== 'completed') search.set('status', params.status);
  if (params.mode && params.mode !== 'all') search.set('mode', params.mode);
  if (params.review && params.review !== 'all') search.set('review', params.review);
  if (params.page && params.page > 1) search.set('page', String(params.page));
  const qs = search.toString();
  return qs ? `/admin-interviews?${qs}` : '/admin-interviews';
}

export function readSessionStatus(
  rawStatus: unknown,
  resultRecord: UnknownRecord,
): { status: AdminInterviewStatus; rawStatus: string } {
  const statusToken = readString(rawStatus).toLowerCase();
  const resultStatus = readString(resultRecord.session_status).toLowerCase();
  const isAbandoned =
    resultRecord.is_abandoned === true ||
    readString(resultRecord.is_abandoned).toLowerCase() === 'true';

  if (
    statusToken === 'abandoned' ||
    statusToken === 'cancelled' ||
    statusToken === 'canceled' ||
    isAbandoned ||
    resultStatus === 'abandoned' ||
    resultStatus === 'cancelled' ||
    resultStatus === 'canceled'
  ) {
    return { status: 'abandoned', rawStatus: statusToken || resultStatus || 'abandoned' };
  }
  if (
    statusToken === 'error' ||
    statusToken === 'failed' ||
    resultStatus === 'error' ||
    resultStatus === 'failed'
  ) {
    return { status: 'error', rawStatus: statusToken || resultStatus || 'error' };
  }
  if (statusToken === 'in_progress' || statusToken === 'active') {
    return { status: 'in_progress', rawStatus: statusToken };
  }
  if (statusToken === 'created') {
    return { status: 'created', rawStatus: statusToken };
  }
  if (statusToken === 'completed' || statusToken === 'complete' || statusToken === 'finished') {
    return { status: 'completed', rawStatus: statusToken };
  }
  return { status: 'error', rawStatus: statusToken || 'unknown' };
}

function readRecordingConsent(
  config: UnknownRecord,
  result: UnknownRecord,
  vivaScores: UnknownRecord,
): RecordingConsentStatus {
  const candidates: unknown[] = [
    config.recording_consent,
    config.recordingConsent,
    result.recording_consent,
    result.recordingConsent,
    vivaScores.recording_consent,
    vivaScores.recordingConsent,
  ];
  for (const candidate of candidates) {
    if (candidate === false) return 'declined';
    if (candidate === true) return 'granted';
    if (typeof candidate === 'string') {
      const token = candidate.trim().toLowerCase();
      if (token === 'declined' || token === 'withdrawn' || token === 'revoked' || token === 'false' || token === 'denied') {
        return 'declined';
      }
      if (token === 'granted' || token === 'accepted' || token === 'true') {
        return 'granted';
      }
    }
  }
  return 'unknown';
}

function readSessionCompany(config: UnknownRecord, result: UnknownRecord): string {
  const job = isRecord(config.job) ? config.job : isRecord(result.job) ? result.job : {};
  return (
    readString(config.targetCompany) ||
    readString(config.target_company) ||
    readString(result.targetCompany) ||
    readString(result.target_company) ||
    readString(result.company) ||
    readString(job.company) ||
    'Not specified'
  );
}

function readSessionMode(
  config: UnknownRecord,
  result: UnknownRecord,
  vivaScores: UnknownRecord,
): { mode: string; modeKey: Exclude<AdminInterviewModeFilter, 'all'> | 'other'; isRoundTwo: boolean } {
  const rawType = readString(config.type).toLowerCase();
  const rawMode =
    readString(config.mode) ||
    readString(result.mode) ||
    readString(vivaScores.mode);
  const modeToken = rawMode.toLowerCase();
  const rawRoundFormat = readString(config.roundFormat ?? config.round_format).toLowerCase();
  const isRoundTwo =
    rawType === 'coding' || config.round === 2 || readString(config.round) === '2';

  if (rawType === 'coding' || modeToken === 'coding' || modeToken === 'coding_only') {
    return { mode: 'Coding', modeKey: 'coding', isRoundTwo };
  }
  if (modeToken === 'text' || modeToken === 'text_only' || modeToken === 'chat') {
    return { mode: 'Text', modeKey: 'text', isRoundTwo };
  }
  if (
    modeToken === 'voice' ||
    modeToken === 'audio' ||
    modeToken === 'hosted_api' ||
    modeToken === 'ollama_local' ||
    modeToken === 'livekit'
  ) {
    const label =
      rawRoundFormat === 'viva_then_coding'
        ? 'Voice + Coding'
        : modeToken === 'ollama_local'
          ? 'Voice (Local)'
          : 'Voice';
    return { mode: label, modeKey: 'voice', isRoundTwo };
  }
  if (rawMode) {
    return { mode: titleCase(rawMode), modeKey: 'other', isRoundTwo };
  }
  return { mode: 'Not recorded', modeKey: 'other', isRoundTwo };
}

function readSessionDurationMinutes(
  config: UnknownRecord,
  result: UnknownRecord,
  vivaScores: UnknownRecord,
): number | null {
  const candidates: unknown[] = [
    config.durationMinutes,
    config.duration_minutes,
    config.target_duration_minutes,
    result.duration_minutes,
    result.durationMinutes,
    vivaScores.duration_minutes,
    vivaScores.durationMinutes,
  ];
  for (const candidate of candidates) {
    const parsed = readNumber(candidate);
    if (parsed !== null && parsed > 0) return Math.round(parsed);
  }
  return null;
}

function readCodingTestSummary(
  vivaScores: UnknownRecord,
  result: UnknownRecord,
): CodingTestSummary | null {
  const directPassed = normalizeNonNegativeInt(
    vivaScores.passed_tests ?? result.passed_tests ?? result.testsPassed,
  );
  const directTotal = normalizeNonNegativeInt(
    vivaScores.total_tests ?? result.total_tests ?? result.totalTests,
  );
  if (directPassed !== null && directTotal !== null && directTotal > 0) {
    return { passed: Math.min(directPassed, directTotal), total: directTotal };
  }

  const submissions = isRecord(vivaScores.submissions)
    ? vivaScores.submissions
    : isRecord(result.submissions)
      ? result.submissions
      : null;
  if (!submissions) return null;

  let passed = 0;
  let total = 0;
  for (const value of Object.values(submissions)) {
    if (!isRecord(value)) continue;
    const subPassed = normalizeNonNegativeInt(value.passed_tests);
    const subTotal = normalizeNonNegativeInt(value.total_tests);
    if (subPassed === null || subTotal === null || subTotal <= 0) continue;
    passed += Math.min(subPassed, subTotal);
    total += subTotal;
  }
  return total > 0 ? { passed, total } : null;
}

function readRoundScores(
  vivaScores: UnknownRecord,
  result: UnknownRecord,
): InterviewRoundScore[] {
  const scores: InterviewRoundScore[] = [];
  const vivaScore = readNumber(vivaScores.viva_score ?? result.viva_score ?? vivaScores.round_1_score);
  if (vivaScore !== null) {
    scores.push({ label: 'Viva (Round 1)', score: clampScore(vivaScore) });
  }
  const codingScore = readNumber(
    vivaScores.coding_score ?? result.coding_score ?? vivaScores.ide_score ?? result.ide_score ?? vivaScores.round_2_score,
  );
  if (codingScore !== null) {
    scores.push({ label: 'Coding (Round 2)', score: clampScore(codingScore) });
  }
  return scores;
}

export function summarizeFacultyVivas(
  records: ReadonlyArray<FacultyVivaRecord>,
): FacultyVivaSummaryCounts {
  let completed = 0;
  let active = 0;
  let failedOrAbandoned = 0;
  let needsReview = 0;

  for (const record of records) {
    if (record.sessionStatus === 'completed') completed += 1;
    else if (record.sessionStatus === 'in_progress' || record.sessionStatus === 'created') active += 1;
    else failedOrAbandoned += 1;
    if (record.needsReview) needsReview += 1;
  }

  return { completed, active, failedOrAbandoned, needsReview };
}

export function matchesAdminInterviewFilters(
  record: FacultyVivaRecord,
  filters: {
    mode?: AdminInterviewModeFilter;
    review?: AdminInterviewReviewFilter;
  },
): boolean {
  if (filters.mode && filters.mode !== 'all' && record.modeKey !== filters.mode) {
    return false;
  }
  if (filters.review === 'needs_review' && !record.needsReview) return false;
  if (filters.review === 'standard' && (record.needsReview || record.aiConfidence === null)) {
    return false;
  }
  if (filters.review === 'uncalibrated' && (record.needsReview || record.aiConfidence !== null)) {
    return false;
  }
  return true;
}

export function normalizeStudentInterviewHistory(value: unknown): StudentInterviewHistoryItem[] {
  if (!Array.isArray(value)) return [];
  const items: Array<{ item: StudentInterviewHistoryItem; sortMs: number }> = value.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const id = readString(raw.id);
    if (!id) return [];
    const config = parseJsonRecord(raw.config);
    const result = parseJsonRecord(raw.result);
    const vivaScores = isRecord(raw.viva_scores) ? raw.viva_scores : {};
    const statusInfo = readSessionStatus(raw.status, result);
    const modeInfo = readSessionMode(config, result, vivaScores);
    const hasParent = Boolean(
      readString(raw.parent_interview_id) || readString(config.parent_interview_id),
    );
    const rawScore =
      readNumber(raw.admin_score) ??
      readNumber(raw.interview_score) ??
      readNumber(vivaScores.interview_score) ??
      readNumber(result.interview_score ?? result.finalScore);
    const recordedAt =
      readString(raw.completed_at) || readString(raw.created_at);
    const sortMs = recordedAt ? new Date(recordedAt).getTime() : 0;

    return [{
      item: {
        id,
        targetRole: readString(raw.target_role) || 'Role unavailable',
        company: readSessionCompany(config, result),
        mode: modeInfo.mode,
        durationMinutes: readSessionDurationMinutes(config, result, vivaScores),
        status: statusInfo.status,
        rawStatus: statusInfo.rawStatus,
        score: rawScore === null ? null : clampScore(rawScore),
        codingTests: readCodingTestSummary(vivaScores, result),
        recordedAt,
        isRoundTwo: modeInfo.isRoundTwo || hasParent,
      },
      sortMs: Number.isFinite(sortMs) ? sortMs : 0,
    }];
  });

  items.sort((first, second) => second.sortMs - first.sortMs);
  return items.map((entry) => entry.item);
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

export function parseAdminInterviewPage(rawPage: unknown): number {
  const raw = Array.isArray(rawPage) ? rawPage[0] : rawPage;
  const parsed = typeof raw === 'string' ? Number.parseInt(raw, 10) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.floor(parsed);
}

function resolveInitialAudioState(
  rawPrimary: unknown,
  rawFallback: unknown,
  nowMs: number,
  consent: RecordingConsentStatus,
): { audioUrl: string | null; audioPath: string | null; audioStatus: 'available' | 'expired' | 'missing' | 'no_consent' } {
  if (consent === 'declined') {
    return { audioUrl: null, audioPath: null, audioStatus: 'no_consent' };
  }

  const primaryCandidate = readString(rawPrimary);
  const rawCandidate = primaryCandidate || readString(rawFallback);
  if (!rawCandidate) {
    return { audioUrl: null, audioPath: null, audioStatus: 'missing' };
  }

  const audioPath = extractInterviewRecordingPath(rawPrimary) ?? extractInterviewRecordingPath(rawFallback);
  const httpUrl = readHttpUrl(rawPrimary) ?? readHttpUrl(rawFallback);

  if (httpUrl) {
    if (isSignedUrlExpired(httpUrl, nowMs)) {
      return { audioUrl: null, audioPath, audioStatus: 'expired' };
    }
    return { audioUrl: httpUrl, audioPath, audioStatus: 'available' };
  }

  if (audioPath) {
    return { audioUrl: null, audioPath, audioStatus: 'expired' };
  }

  return { audioUrl: null, audioPath: null, audioStatus: 'missing' };
}

export interface SignedUrlStorageBucket {
  createSignedUrl: (
    path: string,
    expiresIn: number,
  ) => Promise<{ data: { signedUrl: string } | null; error: { message?: string } | null }>;
}

export async function resolveInterviewAudioUrls(
  records: FacultyVivaRecord[],
  bucket: SignedUrlStorageBucket,
  ttlSeconds = ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS,
): Promise<FacultyVivaRecord[]> {
  const effectiveTtl = clampRecordingSignedUrlTtl(ttlSeconds);
  return Promise.all(
    records.map(async (record): Promise<FacultyVivaRecord> => {
      if (record.audioConsent === 'declined' || record.audioStatus === 'no_consent') {
        return { ...record, audioUrl: null, audioPath: null, audioStatus: 'no_consent' };
      }
      if (!record.audioPath || (record.audioUrl && record.audioStatus === 'available')) {
        return record;
      }

      try {
        const { data, error } = await bucket.createSignedUrl(record.audioPath, effectiveTtl);
        const signedUrl = data?.signedUrl ? readHttpUrl(data.signedUrl) : null;
        if (error || !signedUrl) {
          return { ...record, audioUrl: null, audioStatus: 'expired' };
        }
        return { ...record, audioUrl: signedUrl, audioStatus: 'available' };
      } catch {
        return { ...record, audioUrl: null, audioStatus: 'expired' };
      }
    }),
  );
}

function normalizeConfidence(value: unknown): number | null {
  const confidence = readNumber(value);
  if (confidence === null) return null;
  const normalized = confidence > 1 ? confidence / 100 : confidence;
  return Math.min(1, Math.max(0, normalized));
}

function titleCase(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function normalizeTranscript(value: unknown): VivaTranscriptTurn[] {
  const parsed = typeof value === 'string'
    ? (() => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          return [];
        }
      })()
    : value;
  if (!Array.isArray(parsed)) return [];
  const turns = parsed.flatMap((item, index): VivaTranscriptTurn[] => {
    if (!isRecord(item)) return [];
    const speakerValue = readString(item.speaker ?? item.role);
    const speaker = speakerValue === 'student' ? 'student' : speakerValue === 'ai' || speakerValue === 'interviewer' ? 'ai' : null;
    const text = readString(item.text ?? item.content ?? item.message);
    const timestampSeconds = readNumber(item.timestamp_sec ?? item.timestampSeconds ?? item.timestamp);
    if (!speaker || !text) return [];
    return [{
      id: readString(item.id) || `turn-${index}`,
      speaker,
      text,
      timestampSeconds: Math.max(0, timestampSeconds ?? 0),
    }];
  });

  const firstTimestamp = turns.find((turn) => turn.timestampSeconds > 0)?.timestampSeconds;
  if (firstTimestamp === undefined || firstTimestamp < 100_000_000) return turns;
  const milliseconds = firstTimestamp > 100_000_000_000;
  return turns.map((turn) => ({
    ...turn,
    timestampSeconds: Math.max(
      0,
      (turn.timestampSeconds - firstTimestamp) / (milliseconds ? 1000 : 1),
    ),
  }));
}

function normalizeRubric(result: UnknownRecord): VivaRubricScore[] {
  const dimensions = result.dimensions;
  if (isRecord(dimensions)) {
    return Object.entries(dimensions).flatMap(([key, value]): VivaRubricScore[] => {
      if (!isRecord(value)) return [];
      const score = readNumber(value.score);
      if (score === null) return [];
      return [{
        key,
        label: titleCase(key),
        score: clampScore(score),
        feedback: readString(value.feedback),
        strengths: readStringArray(value.strengths),
        improvementAreas: readStringArray(value.improvement_areas ?? value.critiques),
        evidence: readStringArray(value.evidence),
      }];
    });
  }

  if (!Array.isArray(result.categoryScores)) return [];
  return result.categoryScores.flatMap((value, index): VivaRubricScore[] => {
    if (!isRecord(value)) return [];
    const score = readNumber(value.score);
    if (score === null) return [];
    const category = readString(value.category) || `Category ${index + 1}`;
    return [{
      key: category.toLowerCase().replace(/\s+/g, '_'),
      label: category,
      score: clampScore(score),
      feedback: readString(value.feedback),
      strengths: readStringArray(value.strengths),
      improvementAreas: readStringArray(value.critiques ?? value.improvement_areas),
      evidence: readStringArray(value.evidence),
    }];
  });
}

function normalizeCandidates(value: unknown): Map<string, CandidateIdentity> {
  if (!Array.isArray(value)) return new Map();
  const candidates = value.flatMap((item): CandidateIdentity[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.id);
    if (!id) return [];
    return [{ id, displayName: readString(item.display_name), email: readString(item.email) }];
  });
  return new Map(candidates.map((candidate) => [candidate.id, candidate]));
}

export function collectInterviewStudentIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.flatMap((item): string[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.student_id) || readString(item.user_id);
    return id ? [id] : [];
  });
  return Array.from(new Set(ids));
}

export function normalizeOverrideHistory(value: unknown): Map<string, VivaScoreOverrideHistoryEntry[]> {
  const grouped = new Map<string, VivaScoreOverrideHistoryEntry[]>();
  if (!Array.isArray(value)) return grouped;

  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = readString(item.id);
    const interviewId = readString(item.interview_id);
    const previousScore = readNumber(item.previous_score);
    const overrideScore = readNumber(item.override_score);
    const reason = readString(item.reason);
    const facultyId = readString(item.faculty_id);
    const facultyName = readString(item.faculty_name) || 'MSOT Staff';
    const createdAt = readString(item.created_at);
    if (!id || !interviewId || previousScore === null || overrideScore === null || !reason) continue;

    const entry: VivaScoreOverrideHistoryEntry = {
      id,
      interviewId,
      previousScore: Math.min(100, Math.max(0, previousScore)),
      overrideScore: Math.min(100, Math.max(0, overrideScore)),
      reason,
      facultyId,
      facultyName,
      createdAt,
    };
    const existing = grouped.get(interviewId);
    if (existing) existing.push(entry);
    else grouped.set(interviewId, [entry]);
  }

  Array.from(grouped.values()).forEach((entries) => {
    entries.sort((first: VivaScoreOverrideHistoryEntry, second: VivaScoreOverrideHistoryEntry) => {
      const firstTime = new Date(first.createdAt).getTime();
      const secondTime = new Date(second.createdAt).getTime();
      const safeFirst = Number.isFinite(firstTime) ? firstTime : 0;
      const safeSecond = Number.isFinite(secondTime) ? secondTime : 0;
      return safeSecond - safeFirst;
    });
  });

  return grouped;
}

export function normalizeFacultyVivas(
  sessionsValue: unknown,
  profilesValue: unknown,
  overridesValue?: unknown,
  nowMs = Date.now(),
): FacultyVivaRecord[] {
  if (!Array.isArray(sessionsValue)) return [];
  const candidates = normalizeCandidates(profilesValue);
  const overrideHistoryByInterview = normalizeOverrideHistory(overridesValue);

  return sessionsValue.flatMap((item): FacultyVivaRecord[] => {
    if (!isRecord(item)) return [];
    const id = readString(item.id);
    const studentId = readString(item.student_id) || readString(item.user_id);
    const targetRole = readString(item.target_role) || 'Target role unavailable';
    const rawResult = item.result;
    const result = isRecord(rawResult)
      ? rawResult
      : typeof rawResult === 'string'
        ? (() => {
            try {
              const parsed = JSON.parse(rawResult);
              return isRecord(parsed) ? parsed : null;
            } catch {
              return null;
            }
          })()
        : null;
    const resultRecord = result ?? {};
    const vivaScoresRecord = isRecord(item.viva_scores) ? item.viva_scores : {};
    const configRecord = parseJsonRecord(item.config);
    const statusInfo = readSessionStatus(item.status, resultRecord);
    const modeInfo = readSessionMode(configRecord, resultRecord, vivaScoresRecord);
    const hasParent = Boolean(
      readString(item.parent_interview_id) || readString(configRecord.parent_interview_id),
    );
    const company = readSessionCompany(configRecord, resultRecord);
    const durationMinutes = readSessionDurationMinutes(
      configRecord,
      resultRecord,
      vivaScoresRecord,
    );
    const roundScores = readRoundScores(vivaScoresRecord, resultRecord);
    const codingTests = readCodingTestSummary(vivaScoresRecord, resultRecord);
    const audioConsent = readRecordingConsent(configRecord, resultRecord, vivaScoresRecord);
    const resultAiScore = readNumber(item.interview_score)
      ?? readNumber(vivaScoresRecord.interview_score)
      ?? readNumber(resultRecord.interview_score ?? resultRecord.finalScore);
    if (!id || !studentId) return [];

    const joinedProfile = isRecord(item.profiles)
      ? item.profiles
      : Array.isArray(item.profiles) && isRecord(item.profiles[0])
        ? item.profiles[0]
        : null;

    const candidate = candidates.get(studentId);
    const studentName =
      readString(joinedProfile?.name) ||
      readString(joinedProfile?.display_name) ||
      candidate?.displayName ||
      `Candidate ${studentId.slice(0, 8)}`;
    const studentEmail =
      readString(joinedProfile?.email) ||
      candidate?.email ||
      '';

    const aiScoreValue = readNumber(item.original_ai_score) ?? resultAiScore;
    const adminScore = readNumber(item.admin_score);
    const legacyOverriddenAt = readString(item.score_overridden_at);
    const effectiveScore = adminScore
      ?? (legacyOverriddenAt ? resultAiScore : aiScoreValue)
      ?? 0;
    const aiConfidence = normalizeConfidence(
      vivaScoresRecord.ai_confidence
      ?? vivaScoresRecord.confidence
      ?? resultRecord.ai_confidence
      ?? resultRecord.confidence,
    );
    const overriddenAt = readString(item.admin_scored_at) || legacyOverriddenAt;
    const adminFeedback = readString(item.admin_feedback) || readString(item.score_override_reason);
    const rubric = normalizeRubric(vivaScoresRecord);
    const sessionTranscript = normalizeTranscript(item.transcript);
    const resultTranscript = normalizeTranscript(resultRecord.transcript);
    const audioState = resolveInitialAudioState(
      item.audio_url,
      resultRecord.audio_url,
      nowMs,
      audioConsent,
    );
    const strengths = readStringArray(
      vivaScoresRecord.strengths ?? resultRecord.strengths,
    );
    const improvementAreas = readStringArray(
      vivaScoresRecord.improvement_areas ??
      vivaScoresRecord.improvementAreas ??
      resultRecord.improvement_areas ??
      resultRecord.improvementAreas,
    );
    const evidence = readStringArray(
      vivaScoresRecord.evidence ?? resultRecord.evidence,
    );

    return [{
      id,
      studentId,
      studentName,
      studentEmail,
      targetRole,
      company,
      mode: modeInfo.mode,
      modeKey: modeInfo.modeKey,
      durationMinutes,
      sessionStatus: statusInfo.status,
      rawStatus: statusInfo.rawStatus,
      isRoundTwo: modeInfo.isRoundTwo || hasParent,
      roundScores,
      codingTests,
      profileHref: `/admin-students/${encodeURIComponent(studentId)}`,
      aiScore: clampScore(aiScoreValue ?? 0),
      effectiveScore: clampScore(effectiveScore),
      hasAiScore: aiScoreValue !== null,
      adminScore: adminScore === null ? null : clampScore(adminScore),
      adminFeedback,
      aiConfidence,
      needsReview: aiConfidence !== null && aiConfidence < LOW_CONFIDENCE_THRESHOLD,
      completedAt: readString(item.completed_at) || readString(item.created_at),
      createdAt: readString(item.created_at),
      summary: readString(vivaScoresRecord.summary) || readString(resultRecord.summary),
      strengths,
      improvementAreas,
      evidence,
      transcript: sessionTranscript.length > 0 ? sessionTranscript : resultTranscript,
      codeHistory: readString(item.code_history) || readString(resultRecord.code_history) || null,
      audioUrl: audioState.audioUrl,
      audioPath: audioState.audioPath,
      audioStatus: audioState.audioStatus,
      audioConsent,
      rubric: rubric.length > 0 ? rubric : normalizeRubric(resultRecord),
      override: overriddenAt ? {
        reason: adminFeedback,
        facultyName: readString(item.admin_scored_by_name)
          || readString(item.score_overridden_by_name)
          || 'MSOT Staff',
        overriddenAt,
      } : null,
      overrideHistory: overrideHistoryByInterview.get(id) ?? [],
    }];
  });
}
