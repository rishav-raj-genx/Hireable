import { isInterviewRecord, parseInterviewRecord } from '@/lib/interview-history';

export const FREE_INTERVIEW_LIMIT = 3;

export const COUNTABLE_INTERVIEW_SELECT =
  'id, status, config, parent_interview_id, abandoned:result->>is_abandoned, result_status:result->>session_status';

const NON_COUNTABLE_RESULT_STATUSES: ReadonlySet<string> = new Set([
  'abandoned',
  'cancelled',
  'canceled',
  'failed',
]);

export interface InterviewCreditSessionRow {
  id?: string | null;
  status?: unknown;
  config?: unknown;
  result?: unknown;
  parent_interview_id?: unknown;
  abandoned?: unknown;
  result_status?: unknown;
}

function normalizeToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isTruthyFlag(value: unknown): boolean {
  return value === true || normalizeToken(value) === 'true';
}

function readConfigRecord(value: unknown): Record<string, unknown> {
  return isInterviewRecord(value) ? value : parseInterviewRecord(value);
}

/**
 * Returns true when an interview_sessions row represents any coding session
 * (standalone direct coding or Round 2 coding sub-row).
 */
export function isCodingSession(row: InterviewCreditSessionRow): boolean {
  const config = readConfigRecord(row.config);
  const type = normalizeToken(config.type);
  const isRoundTwo = row.config !== null && (config.round === 2 || normalizeToken(config.round) === '2');
  return type === 'coding' || isRoundTwo;
}

/**
 * Returns true when an interview_sessions row is a Round 2 coding sub-row
 * (either linked to a parent interview or a non-standalone coding row).
 * Explicit `config.standalone = true` rows without a parent are counted as
 * their own logical interview when completed.
 */
export function isRound2CodingSubRow(row: InterviewCreditSessionRow): boolean {
  const config = readConfigRecord(row.config);
  const parentId =
    typeof row.parent_interview_id === 'string' && row.parent_interview_id.trim()
      ? row.parent_interview_id.trim()
      : typeof config.parent_interview_id === 'string' && config.parent_interview_id.trim()
      ? config.parent_interview_id.trim()
      : '';

  if (parentId) return true;
  if (isTruthyFlag(config.standalone)) return false;

  return isCodingSession(row);
}

/**
 * Shared predicate for counting free-tier logical interviews.
 * Counts only completed Round 1 / standalone interviews; excludes error,
 * abandoned, created, in-progress rows, and Round 2 coding sub-rows.
 */
export function isCountableLogicalInterview(row: InterviewCreditSessionRow): boolean {
  if (normalizeToken(row.status) !== 'completed') {
    return false;
  }

  const result = parseInterviewRecord(row.result);
  const resultStatus = normalizeToken(row.result_status ?? result.session_status);
  if (NON_COUNTABLE_RESULT_STATUSES.has(resultStatus)) {
    return false;
  }

  const isAbandoned = row.abandoned !== undefined ? row.abandoned : result.is_abandoned;
  if (isTruthyFlag(isAbandoned)) {
    return false;
  }

  return !isRound2CodingSubRow(row);
}

export function countCompletedLogicalInterviews(
  rows: readonly InterviewCreditSessionRow[],
): number {
  let count = 0;
  for (const row of rows) {
    if (isCountableLogicalInterview(row)) {
      count += 1;
    }
  }
  return count;
}

export function computeEffectiveFreeCredits(
  rawCredits: number | null | undefined,
  completedLogicalCount: number,
): number {
  const safeRawCredits =
    typeof rawCredits === 'number' && Number.isFinite(rawCredits)
      ? rawCredits
      : FREE_INTERVIEW_LIMIT;
  const safeCount =
    Number.isFinite(completedLogicalCount)
      ? Math.max(0, Math.floor(completedLogicalCount))
      : 0;
  return Math.max(0, Math.min(safeRawCredits, FREE_INTERVIEW_LIMIT - safeCount));
}
