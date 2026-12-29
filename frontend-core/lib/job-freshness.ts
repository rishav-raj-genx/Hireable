export const JOBS_STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export interface ProfileMatchCriteria {
  targetRole?: string | null;
  skills?: ReadonlyArray<string | null | undefined> | null;
  targetLocations?: ReadonlyArray<string | null | undefined> | null;
}

export interface JobFreshnessRecord {
  last_checked_at?: string | null;
  lastCheckedAt?: string | null;
}

export interface JobsCacheFreshness {
  lastCheckedAt: string | null;
  ageMs: number | null;
  ageLabel: string;
  isStale: boolean;
}

function normalizeTokenList(values: ReadonlyArray<string | null | undefined> | null | undefined): string[] {
  if (!Array.isArray(values)) return [];
  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const normalized = value.trim().toLowerCase();
    if (normalized.length > 0) unique.add(normalized);
  }
  return Array.from(unique).sort();
}

export function buildProfileMatchKey(criteria: ProfileMatchCriteria | null | undefined): string {
  const role = typeof criteria?.targetRole === 'string'
    ? criteria.targetRole.trim().toLowerCase()
    : '';
  const skills = normalizeTokenList(criteria?.skills);
  const targetLocations = normalizeTokenList(criteria?.targetLocations);
  return JSON.stringify([role, skills, targetLocations]);
}

export function hasProfileMatchCriteriaChanged(
  previous: ProfileMatchCriteria | null | undefined,
  next: ProfileMatchCriteria | null | undefined,
): boolean {
  return buildProfileMatchKey(previous) !== buildProfileMatchKey(next);
}

export function formatRelativeAgeLabel(ageMs: number): string {
  const clamped = Math.max(0, ageMs);
  if (clamped < 60_000) return 'just now';
  const minutes = Math.floor(clamped / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(clamped / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(clamped / 86_400_000);
  return `${days}d ago`;
}

export function resolveJobsCacheFreshness(
  jobs: ReadonlyArray<JobFreshnessRecord>,
  nowMs: number = Date.now(),
  staleThresholdMs: number = JOBS_STALE_THRESHOLD_MS,
): JobsCacheFreshness {
  let latestMs: number | null = null;
  let latestIso: string | null = null;

  for (const job of jobs) {
    const candidate = job.last_checked_at ?? job.lastCheckedAt ?? null;
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) continue;
    if (latestMs === null || parsed > latestMs) {
      latestMs = parsed;
      latestIso = trimmed;
    }
  }

  if (latestMs === null || latestIso === null) {
    return {
      lastCheckedAt: null,
      ageMs: null,
      ageLabel: 'check time unavailable',
      isStale: false,
    };
  }

  const ageMs = Math.max(0, nowMs - latestMs);
  return {
    lastCheckedAt: latestIso,
    ageMs,
    ageLabel: formatRelativeAgeLabel(ageMs),
    isStale: ageMs >= staleThresholdMs,
  };
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return error instanceof Error && error.name === 'AbortError';
}
