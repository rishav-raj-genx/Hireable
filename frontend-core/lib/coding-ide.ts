import type { ProblemSpec } from '@/lib/fallback-coding-problems';

export type CodingLanguage = 'javascript' | 'typescript' | 'python';

export const CODING_LANGUAGE_LABELS: Record<CodingLanguage, string> = {
  javascript: 'JavaScript (Node.js)',
  typescript: 'TypeScript',
  python: 'Python 3',
};

export const DEFAULT_CODING_DURATION_SECONDS = 45 * 60;
export const DRAFT_AUTOSAVE_DEBOUNCE_MS = 400;

export const ROUND2_COMPLETED_KEY = 'interview_round2_completed';
export const ROUND2_EVALUATIONS_KEY = 'interview_round2_evaluations';
export const ROUND2_AVERAGE_SCORE_KEY = 'interview_round2_average_score';

const STORAGE_PREFIX = 'hireable_coding_ide_v1';
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export interface CodingSessionState {
  sessionId: string;
  deadlineMs: number;
}

export interface ScoredCodingEvaluation {
  overall_score: number;
}

function getLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function isValidCodingSessionId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SESSION_ID_RE.test(value);
}

function generateSessionId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const timestamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 12);
  return `sess_${timestamp}_${rand}`;
}

export function buildDraftStorageKey(
  scopeKey: string,
  problemId: string,
  language: CodingLanguage
): string {
  return `${STORAGE_PREFIX}:draft:${scopeKey}:${problemId}:${language}`;
}

export function buildSessionStorageKey(scopeKey: string): string {
  return `${STORAGE_PREFIX}:session:${scopeKey}`;
}

export function readCodingDraft(
  scopeKey: string,
  problemId: string,
  language: CodingLanguage
): string | null {
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    return storage.getItem(buildDraftStorageKey(scopeKey, problemId, language));
  } catch {
    return null;
  }
}

export function writeCodingDraft(
  scopeKey: string,
  problemId: string,
  language: CodingLanguage,
  code: string
): boolean {
  const storage = getLocalStorage();
  if (!storage) return false;
  try {
    storage.setItem(buildDraftStorageKey(scopeKey, problemId, language), code);
    return true;
  } catch {
    return false;
  }
}

export function removeCodingDraft(
  scopeKey: string,
  problemId: string,
  language: CodingLanguage
): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(buildDraftStorageKey(scopeKey, problemId, language));
  } catch {
    // Ignore storage cleanup errors
  }
}

export function getStarterCode(
  problem: Pick<ProblemSpec, 'starter_code'> | null | undefined,
  language: CodingLanguage
): string {
  if (!problem?.starter_code) return '';
  return problem.starter_code[language] ?? '';
}

export function resolveInitialCode(
  scopeKey: string,
  problem: ProblemSpec | null | undefined,
  language: CodingLanguage
): string {
  if (!problem) return '';
  const draft = readCodingDraft(scopeKey, problem.id, language);
  if (draft !== null) return draft;
  return (
    problem.starter_code?.[language] ||
    Object.values(problem.starter_code || {})[0] ||
    ''
  );
}

export function getOrCreateCodingSession(
  scopeKey: string,
  durationSeconds: number = DEFAULT_CODING_DURATION_SECONDS,
  nowMs: number = Date.now()
): CodingSessionState {
  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? durationSeconds
    : DEFAULT_CODING_DURATION_SECONDS;
  const fallbackState: CodingSessionState = {
    sessionId: generateSessionId(),
    deadlineMs: nowMs + Math.round(safeDuration * 1000),
  };

  const storage = getLocalStorage();
  if (!storage) return fallbackState;

  const key = buildSessionStorageKey(scopeKey);
  try {
    const raw = storage.getItem(key);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        const record = parsed as Record<string, unknown>;
        if (
          isValidCodingSessionId(record.sessionId) &&
          typeof record.deadlineMs === 'number' &&
          Number.isFinite(record.deadlineMs)
        ) {
          return {
            sessionId: record.sessionId,
            deadlineMs: record.deadlineMs,
          };
        }
      }
    }
  } catch {
    // Fall through to create a fresh session
  }

  try {
    storage.setItem(key, JSON.stringify(fallbackState));
  } catch {
    // Proceed with in-memory session state when storage is unavailable
  }

  return fallbackState;
}

export function clearCodingSession(scopeKey: string): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(buildSessionStorageKey(scopeKey));
  } catch {
    // Ignore storage cleanup errors
  }
}

export function computeRemainingSeconds(
  deadlineMs: number,
  nowMs: number = Date.now()
): number {
  if (!Number.isFinite(deadlineMs)) return 0;
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

export function formatCountdown(remainingSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(Number.isFinite(remainingSeconds) ? remainingSeconds : 0));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function computeAverageCodingScore(
  evaluations: Record<string, ScoredCodingEvaluation>
): number | null {
  const scores = Object.values(evaluations)
    .map((entry) => entry.overall_score)
    .filter((score): score is number => typeof score === 'number' && Number.isFinite(score));
  if (scores.length === 0) return null;
  const total = scores.reduce((sum, score) => sum + score, 0);
  return Math.round(total / scores.length);
}

export function buildInterviewResultStorageKey(userId: string, interviewId: string): string {
  const safeUser = userId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeInterview = interviewId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `interview_result_${safeUser}_${safeInterview}`;
}

export interface ScopedRound2Keys {
  completed: string;
  evaluations: string;
  averageScore: string;
}

export function buildRound2StorageKeys(userId: string): ScopedRound2Keys {
  const safeUser = userId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    completed: `interview_round2_${safeUser}_completed`,
    evaluations: `interview_round2_${safeUser}_evaluations`,
    averageScore: `interview_round2_${safeUser}_average_score`,
  };
}

export function persistRound2Summary(
  evaluations: Record<string, unknown>,
  averageScore: number | null,
  userId?: string | null
): void {
  const cleanUserId = userId?.trim();
  if (!cleanUserId) return;

  const local = getLocalStorage();
  const session = getSessionStorage();
  if (!local && !session) return;

  const keys = buildRound2StorageKeys(cleanUserId);

  if (local) {
    try {
      local.setItem(keys.completed, 'true');
      local.setItem(keys.evaluations, JSON.stringify(evaluations));
      if (averageScore === null || !Number.isFinite(averageScore)) {
        local.removeItem(keys.averageScore);
      } else {
        local.setItem(keys.averageScore, String(Math.round(averageScore)));
      }
    } catch {
      // Ignore storage access errors
    }
  }

  if (session) {
    try {
      session.setItem(keys.completed, 'true');
    } catch {
      // Ignore storage access errors
    }
  }
}

export function readRound2Summary(userId?: string | null): {
  completed: boolean;
  evaluations: Record<string, { overall_score?: number; title?: string }> | null;
  averageScore: number | null;
} {
  const cleanUserId = userId?.trim();
  if (!cleanUserId) {
    return { completed: false, evaluations: null, averageScore: null };
  }

  const keys = buildRound2StorageKeys(cleanUserId);
  const local = getLocalStorage();
  const session = getSessionStorage();

  let completed = false;
  let evaluations: Record<string, { overall_score?: number; title?: string }> | null = null;
  let averageScore: number | null = null;

  try {
    completed =
      local?.getItem(keys.completed) === 'true' ||
      session?.getItem(keys.completed) === 'true';
  } catch {
    completed = false;
  }

  try {
    const rawEvaluations = local?.getItem(keys.evaluations);
    if (rawEvaluations) {
      const parsed: unknown = JSON.parse(rawEvaluations);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        evaluations = parsed as Record<string, { overall_score?: number; title?: string }>;
      }
    }
  } catch {
    evaluations = null;
  }

  try {
    const rawScore = local?.getItem(keys.averageScore);
    if (rawScore !== null && rawScore !== undefined && rawScore.trim() !== '') {
      const parsedScore = Number.parseInt(rawScore, 10);
      if (Number.isFinite(parsedScore)) {
        averageScore = parsedScore;
      }
    }
  } catch {
    averageScore = null;
  }

  return { completed, evaluations, averageScore };
}

export function extractApiErrorMessage(payload: unknown, status: number): string {
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error.trim();
    }
    if (
      typeof record.error === 'object' &&
      record.error !== null &&
      !Array.isArray(record.error)
    ) {
      const nestedMessage = (record.error as Record<string, unknown>).message;
      if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
        return nestedMessage.trim();
      }
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
  }
  return `Request failed with HTTP ${status}.`;
}
