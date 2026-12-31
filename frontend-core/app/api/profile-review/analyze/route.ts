import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getProfileReviewBaseUrl, serviceRequest } from '@/lib/backend-services';
import { normalizeUserProfile, isRecord } from '@/lib/profile-adapters';
import { createAdminClient } from '@/lib/supabase-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import {
  normalizeLeetCodeStats,
  type LeetCodeStats,
} from '@/lib/leetcode';
import {
  extractLeetCodeHandle,
  normalizeCodingProfileUrl,
  sanitizeUsername,
} from '@/lib/onboarding';
import {
  READINESS_ALGORITHM_VERSION,
  computeWeightedReadiness,
} from '@/lib/readiness-calculator';
import {
  createIdlePillarState,
  encodeNdjsonEvent,
  isAnalysisPillarKey,
  isStreamRequested,
  type AnalysisPillarKey,
  type AnalysisPillarStatus,
  type AnalysisPillarsMap,
  type ProfileAnalysisStreamEvent,
} from '@/lib/profile-analysis-stream';

export const runtime = 'nodejs';
export const maxDuration = 60;

const EXTERNAL_FETCH_TIMEOUT_MS = 8_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = EXTERNAL_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

interface InterviewSessionRow {
  score?: unknown;
  result?: unknown;
  config?: unknown;
  completed_at?: unknown;
  created_at?: unknown;
}

interface ProjectLiveCheckRow {
  is_live?: unknown;
  quality_score?: unknown;
  passed?: unknown;
  console_errors?: unknown;
  mobile_friendly?: unknown;
}

function deriveMockInterviewScore(sessions: InterviewSessionRow[]): number {
  for (const session of sessions) {
    if (typeof session.score === 'number' && Number.isFinite(session.score) && session.score > 0) {
      return Math.round(session.score);
    }
    if (isRecord(session.result) && typeof session.result.interview_score === 'number' && Number.isFinite(session.result.interview_score)) {
      return Math.round(session.result.interview_score);
    }
  }
  return 0;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function fetchCompletedInterviewSessions(
  admin: ReturnType<typeof createAdminClient>,
  studentId: string,
): Promise<InterviewSessionRow[]> {
  try {
    let query: unknown = admin
      .from('interview_sessions')
      .select('score, result, config, completed_at, created_at');

    if (isRecordLike(query) && typeof query.or === 'function') {
      query = (query.or as (filter: string) => unknown)(`student_id.eq.${studentId},user_id.eq.${studentId}`);
    } else if (isRecordLike(query) && typeof query.eq === 'function') {
      query = (query.eq as (col: string, val: string) => unknown)('student_id', studentId);
    }

    if (isRecordLike(query) && typeof query.eq === 'function') {
      query = (query.eq as (col: string, val: string) => unknown)('status', 'completed');
    }
    if (isRecordLike(query) && typeof query.order === 'function') {
      query = (query.order as (col: string, opts: { ascending: boolean }) => unknown)('created_at', { ascending: false });
    }
    if (isRecordLike(query) && typeof query.limit === 'function') {
      query = (query.limit as (count: number) => unknown)(5);
    }

    let response: unknown;
    if (isRecordLike(query) && typeof query.then === 'function') {
      response = await Promise.resolve(query as unknown as PromiseLike<unknown>);
    } else if (isRecordLike(query) && typeof query.maybeSingle === 'function') {
      response = await (query.maybeSingle as () => Promise<unknown>)();
    } else {
      return [];
    }

    if (!isRecordLike(response)) return [];
    if (Array.isArray(response.data)) {
      return response.data.filter(isRecordLike);
    }
    if (isRecordLike(response.data)) {
      return [response.data];
    }
    return [];
  } catch {
    return [];
  }
}

async function fetchProjectLiveChecks(
  admin: ReturnType<typeof createAdminClient>,
  studentId: string,
): Promise<ProjectLiveCheckRow[]> {
  try {
    let query: unknown = admin
      .from('project_live_checks')
      .select('is_live, quality_score, passed, console_errors, mobile_friendly')
      .eq('student_id', studentId);

    if (isRecordLike(query) && typeof query.order === 'function') {
      query = (query.order as (col: string, opts: { ascending: boolean }) => unknown)('created_at', { ascending: false });
    }
    if (isRecordLike(query) && typeof query.limit === 'function') {
      query = (query.limit as (count: number) => unknown)(10);
    }
    if (!isRecordLike(query) || typeof query.then !== 'function') {
      return [];
    }

    const response = await Promise.resolve(query as unknown as PromiseLike<unknown>);
    if (isRecordLike(response) && Array.isArray(response.data)) {
      return response.data.filter(isRecordLike);
    }
    return [];
  } catch {
    return [];
  }
}

function isGitHubNotFoundError(errorText: string | null): boolean {
  if (!errorText) return false;
  const lower = errorText.toLowerCase();
  return lower.includes('not found') || lower.includes('invalid username');
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function extractNumericScore(item: unknown): number {
  if (typeof item === 'number' && Number.isFinite(item)) return item;
  if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    if (typeof rec.raw_score === 'number' && Number.isFinite(rec.raw_score)) return rec.raw_score;
    if (typeof rec.rawScore === 'number' && Number.isFinite(rec.rawScore)) return rec.rawScore;
    if (typeof rec.score === 'number' && Number.isFinite(rec.score)) return rec.score;
  }
  return 0;
}

class AnalysisError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message);
    this.name = 'AnalysisError';
  }
}

function normalizeDocumentPath(rawPath: string | undefined, userId: string): string | null {
  if (!rawPath) return null;
  let cleaned = rawPath.trim();
  if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) {
    try {
      const url = new URL(cleaned);
      const parts = url.pathname.split('candidate-documents/');
      if (parts.length > 1) {
        cleaned = decodeURIComponent(parts[1]);
      } else {
        const segs = url.pathname.split('/').filter(Boolean);
        const userIdx = segs.indexOf(userId);
        if (userIdx !== -1) {
          cleaned = segs.slice(userIdx).join('/');
        }
      }
    } catch {
      // Keep as-is if URL parsing fails
    }
  }
  cleaned = cleaned.split('?')[0].split('#')[0];
  cleaned = cleaned.replace(/^\/+/, '');
  if (cleaned.startsWith('candidate-documents/')) {
    cleaned = cleaned.replace(/^candidate-documents\//, '');
  }
  return cleaned;
}

function requireOwnedPath(path: string | undefined, userId: string, label: string): string {
  if (!path) throw new AnalysisError(`${label} is missing or not provided.`, 400, 'MISSING_PATH');
  const normalized = normalizeDocumentPath(path, userId);
  if (!normalized || !normalized.startsWith(`${userId}/`)) {
    throw new AnalysisError(`${label} path does not belong to the authenticated user.`, 403, 'FORBIDDEN_PATH_TAMPERING');
  }
  return normalized;
}

export interface ProfileScores {
  resume: number;
  projects: number;
  mock_interview: number;
  github: number;
  linkedin: number;
  leetcode: number;
  coding_practice: number;
  co_curricular?: number;
}

type PillarTimestamps = Partial<Record<keyof ProfileScores, string>>;
type PreservedPillarsMap = Partial<Record<keyof ProfileScores, boolean>>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readReviewError(review: Record<string, unknown> | null): string | null {
  if (!review) return null;
  const directError = readNonEmptyString(review.error);
  if (directError) return directError;
  if (review.status === 'error' || review.status === 'unavailable') {
    return readNonEmptyString(review.reason) ?? readNonEmptyString(review.message) ?? 'Pillar review unavailable.';
  }
  if (review.available === false || review.unavailable === true) {
    return readNonEmptyString(review.reason) ?? 'Pillar review unavailable.';
  }
  if (review.rate_limited === true && readNumber(review.score) <= 0) {
    return readNonEmptyString(review.reason) ?? 'Upstream rate limit exceeded.';
  }
  if (review.exists === false) {
    return readNonEmptyString(review.reason) ?? 'Profile data unavailable.';
  }
  return null;
}

function isValidLeetCodeResult(stats: LeetCodeStats | null): boolean {
  return Boolean(stats && stats.exists === true && !stats.error);
}

const CATEGORY_NAMES: Record<keyof ProfileScores, string> = {
  resume: 'Resume',
  projects: 'Projects',
  mock_interview: 'Mock Interview',
  github: 'GitHub',
  linkedin: 'LinkedIn',
  leetcode: 'LeetCode',
  coding_practice: 'LeetCode & Coding',
  co_curricular: 'Co-curricular',
};

const CATEGORY_RECOMMENDATIONS: Record<keyof ProfileScores, string> = {
  resume: 'Add quantified outcomes and role-specific keywords to your resume',
  projects: 'Add deployed projects with live links and complete documentation',
  mock_interview: 'Complete a focused AI mock interview and review the feedback',
  github: 'Pin representative repositories and improve their READMEs',
  linkedin: 'Align your headline, skills, and experience with your target role',
  leetcode: 'Solve more problems on LeetCode with strong Medium/Hard ratio',
  coding_practice: 'Solve more problems on LeetCode with strong Medium/Hard ratio',
  co_curricular: 'Add verified certifications, hackathons, or leadership achievements',
};

const CATEGORY_WEIGHTS: Record<keyof ProfileScores, number> = {
  resume: 0.25,
  projects: 0.25,
  mock_interview: 0.20,
  github: 0.10,
  coding_practice: 0.10,
  leetcode: 0.10,
  linkedin: 0.05,
  co_curricular: 0.05,
};

const CATEGORY_MAX_POINTS: Record<keyof ProfileScores, number> = {
  resume: 25,
  projects: 25,
  mock_interview: 20,
  github: 10,
  coding_practice: 10,
  leetcode: 10,
  linkedin: 5,
  co_curricular: 5,
};

async function computeProjectsScore(
  projects: Array<{
    id?: string;
    title?: string;
    name?: string;
    description?: string;
    repoUrl?: string;
    repositoryUrl?: string;
    githubUrl?: string;
    liveUrl?: string;
  }> | undefined,
  studentId: string,
  admin: ReturnType<typeof createAdminClient>,
  resumeReview?: Record<string, unknown> | null,
  prefetchedLinkChecks?: ProjectLiveCheckRow[],
  resumeError?: string | null,
): Promise<number> {
  if (!projects || projects.length === 0) {
    // Only derive project readiness from a valid, readable resume review with verified project impact.
    if (resumeReview && !resumeError) {
      const resScore =
        typeof resumeReview.score === 'number' && Number.isFinite(resumeReview.score)
          ? resumeReview.score
          : 0;
      if (resScore > 0 && resumeReview.has_project_stack_and_impact === true) {
        return Math.min(95, Math.max(0, Math.round(resScore)));
      }
    }
    return 0;
  }

  let score = 0;
  const count = projects.length;

  // 1. Portfolio depth (up to 30 points)
  if (count >= 3) score += 30;
  else if (count === 2) score += 20;
  else score += 12;

  // 2. Project completeness: repositories, live links, and descriptions (up to 35 points)
  let detailPoints = 0;
  for (const p of projects) {
    let pScore = 0;
    if (p.description && p.description.trim().length >= 30) pScore += 12;
    if (p.repoUrl || p.repositoryUrl || p.githubUrl) pScore += 12;
    if (p.liveUrl) pScore += 11;
    detailPoints += pScore;
  }
  const avgDetail = detailPoints / count;
  score += Math.round(avgDetail);

  // 3. Live link verification results from project_live_checks (up to 35 points)
  try {
    const checks = prefetchedLinkChecks ?? await fetchProjectLiveChecks(admin, studentId);
    if (checks.length > 0) {
      const passing = checks.filter(
        (c) => c.passed || (c.is_live && (Number(c.quality_score) || 0) >= 60)
      );
      if (passing.length > 0) {
        let totalQuality = 0;
        for (const c of passing) {
          let q = Number(c.quality_score) || 60;
          if (Array.isArray(c.console_errors) && c.console_errors.length > 0) {
            q = Math.max(0, q - 20);
          }
          if (c.mobile_friendly === false) {
            q = Math.max(0, q - 20);
          }
          totalQuality += q;
        }
        const avgQuality = totalQuality / passing.length;
        score += Math.round((avgQuality / 100) * 35);
      } else {
        score += 5;
      }
    } else {
      const hasLive = projects.some((p) => Boolean(p.liveUrl));
      if (hasLive) score += 15;
    }
  } catch {
    const hasLive = projects.some((p) => Boolean(p.liveUrl));
    if (hasLive) score += 15;
  }

  return Math.min(100, Math.max(0, score));
}

function extractLeetcodeUsername(raw: string): string {
  return extractLeetCodeHandle(raw);
}

async function computeCodingPracticeScore(
  leetcodeUrl: string | null | undefined,
  currentCodingScore: number,
  existingReview?: unknown,
  completedSessions: InterviewSessionRow[] = [],
  skipExternalFallback = false,
): Promise<{ score: number; review: LeetCodeStats | null; error: string | null; preserved: boolean }> {
  let score = 0;
  const parsedExisting = normalizeLeetCodeStats(
    existingReview,
    leetcodeUrl ? extractLeetcodeUsername(leetcodeUrl) : '',
  );
  let lastError: string | null = parsedExisting && !isValidLeetCodeResult(parsedExisting)
    ? (parsedExisting.error ?? (parsedExisting.exists === false ? 'LeetCode profile unavailable or not found.' : null))
    : null;
  let review: LeetCodeStats | null = parsedExisting && isValidLeetCodeResult(parsedExisting) ? parsedExisting : null;

  // 1. Fetch live LeetCode stats via microservice or direct public GraphQL / mirror
  if (leetcodeUrl && leetcodeUrl.trim().length > 0) {
    const username = extractLeetcodeUsername(leetcodeUrl);
    if (username && !skipExternalFallback) {
      // If we don't have a verified review with solved problems, reach out to the microservice
      if (!review || (review.total_solved === 0 && review.score === 0)) {
        try {
          const response = await serviceRequest(
            `${getProfileReviewBaseUrl()}/review/leetcode/${encodeURIComponent(username)}`,
            { timeoutMs: EXTERNAL_FETCH_TIMEOUT_MS, maxRetries: 1 },
          );
          const serviceReview = normalizeLeetCodeStats(response, username);
          if (serviceReview && isValidLeetCodeResult(serviceReview)) {
            review = serviceReview;
            lastError = null;
          } else if (serviceReview) {
            lastError = serviceReview.error ?? 'LeetCode profile unavailable or not found.';
          }
        } catch (err) {
          lastError = lastError ?? (err instanceof Error ? err.message : 'LeetCode microservice request failed.');
        }
      }

      // If microservice was unreachable or returned 0, try direct LeetCode GraphQL
      if (!review || (review.total_solved === 0 && review.score === 0)) {
        try {
          const gqlRes = await fetchWithTimeout('https://leetcode.com/graphql', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              Referer: `https://leetcode.com/u/${encodeURIComponent(username)}/`,
              Origin: 'https://leetcode.com',
            },
            cache: 'no-store',
            body: JSON.stringify({
              query: `query getUserProfile($username: String!) {
                matchedUser(username: $username) {
                  username
                  submitStatsGlobal {
                    acSubmissionNum { difficulty count }
                  }
                  submitStats {
                    acSubmissionNum { difficulty count }
                  }
                  profile { ranking }
                }
                userContestRanking(username: $username) { rating globalRanking }
              }`,
              variables: { username },
            }),
          });
          if (gqlRes.ok) {
            const directReview = normalizeLeetCodeStats(await gqlRes.json(), username);
            if (directReview && isValidLeetCodeResult(directReview)) {
              review = directReview;
              lastError = null;
            }
          }
        } catch (err) {
          lastError = lastError ?? (err instanceof Error ? err.message : 'LeetCode GraphQL request failed.');
        }
      }

      // If still 0 or blocked by Cloudflare, query resilient public mirror
      if (!review || (review.total_solved === 0 && review.score === 0)) {
        try {
          const mirrorRes = await fetchWithTimeout(
            `https://alfa-leetcode-api.onrender.com/userProfile/${encodeURIComponent(username)}`,
            {
              cache: 'no-store',
              headers: { Accept: 'application/json' },
            },
          );
          if (mirrorRes.ok) {
            const mirrorData = await mirrorRes.json();
            const mirrorReview = normalizeLeetCodeStats(mirrorData, username);
            if (mirrorReview && isValidLeetCodeResult(mirrorReview) && mirrorReview.total_solved > 0) {
              review = mirrorReview;
              lastError = null;
            }
          }
        } catch {
          // Preserve the prior verified score if LeetCode is unavailable.
        }
      }
    }

    if (review) score = review.score;
  }

  let preserved = false;

  // 2. Reuse completed Round 2 Coding Practice sessions loaded once per request
  const codingOnly = completedSessions.filter((s) => {
    const cfg = isRecord(s.config) ? s.config : {};
    const res = isRecord(s.result) ? s.result : {};
    return cfg.type === 'coding' || cfg.round === 2 || Boolean(res.coding_result);
  });

  if (codingOnly.length > 0) {
    const bestSessionScore = Math.max(
      ...codingOnly.map((s) => {
        if (typeof s.score === 'number' && Number.isFinite(s.score)) return s.score;
        const res = isRecord(s.result) ? s.result : {};
        if (typeof res.interview_score === 'number' && Number.isFinite(res.interview_score)) return res.interview_score;
        return 0;
      })
    );
    if (bestSessionScore > 0) {
      score = Math.max(score, Math.round(bestSessionScore));
    }
  } else if (leetcodeUrl && !review && currentCodingScore > 0) {
    score = Math.max(score, currentCodingScore);
    preserved = true;
  }

  return {
    score: Math.min(100, Math.max(0, score)),
    review,
    error: review ? null : lastError,
    preserved,
  };
}

/**
 * Phase 1: Fetch Before Update (parallelized)
 * Loads readiness_scores, candidate_profile_reviews, and interview_sessions once in parallel
 * so untouched or temporarily failing categories preserve valid scores and timestamps.
 */
async function fetchCurrentScores(
  admin: ReturnType<typeof createAdminClient>,
  studentId: string
): Promise<{
  scores: ProfileScores;
  lastSucceededAt: PillarTimestamps;
  completedSessions: InterviewSessionRow[];
}> {
  const scores: ProfileScores = {
    resume: 0,
    projects: 0,
    mock_interview: 0,
    github: 0,
    linkedin: 0,
    leetcode: 0,
    coding_practice: 0,
  };
  const lastSucceededAt: PillarTimestamps = {};

  const loadReadiness = async (): Promise<void> => {
    try {
      const { data: readinessData } = await admin
        .from('readiness_scores')
        .select('breakdown, raw_inputs, total_score, updated_at')
        .eq('student_id', studentId)
        .maybeSingle();

      if (readinessData) {
        const readinessUpdatedAt = readNonEmptyString(
          (readinessData as Record<string, unknown>).updated_at,
        );
        const breakdown = isRecord(readinessData.breakdown) ? readinessData.breakdown : {};
        const rawInputTimestamps =
          isRecord(readinessData.raw_inputs) && isRecord(readinessData.raw_inputs.last_succeeded_at)
            ? readinessData.raw_inputs.last_succeeded_at
            : {};
        const categories: (keyof ProfileScores)[] = [
          'resume',
          'projects',
          'mock_interview',
          'github',
          'linkedin',
          'leetcode',
          'coding_practice',
        ];
        for (const key of categories) {
          const item = breakdown[key];
          const raw = extractNumericScore(item);
          if (raw > 0) scores[key] = Math.round(raw);
          const itemTs = isRecord(item) ? readNonEmptyString(item.last_succeeded_at) : null;
          const rawTs = readNonEmptyString(rawInputTimestamps[key]);
          if (itemTs) {
            lastSucceededAt[key] = itemTs;
          } else if (rawTs) {
            lastSucceededAt[key] = rawTs;
          } else if (raw > 0 && readinessUpdatedAt) {
            lastSucceededAt[key] = readinessUpdatedAt;
          }
        }

        if (isRecord(readinessData.raw_inputs) && isRecord(readinessData.raw_inputs.scores)) {
          const rawScores = readinessData.raw_inputs.scores;
          for (const key of categories) {
            const val = rawScores[key];
            if (!scores[key] && typeof val === 'number' && Number.isFinite(val) && val > 0) {
              scores[key] = Math.round(val);
              if (!lastSucceededAt[key] && readinessUpdatedAt) {
                lastSucceededAt[key] = readinessUpdatedAt;
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('Failed to load existing readiness scores:', err);
    }
  };

  const loadReview = async (): Promise<void> => {
    try {
      const { data: reviewData } = await admin
        .from('candidate_profile_reviews')
        .select('result, completed_at, updated_at')
        .eq('student_id', studentId)
        .maybeSingle();

      if (reviewData && isRecord(reviewData.result)) {
        const res = reviewData.result;
        const reviewRecord = reviewData as Record<string, unknown>;
        const reviewFallbackTs =
          readNonEmptyString(reviewRecord.completed_at) ??
          readNonEmptyString(reviewRecord.updated_at);
        const resultTimestamps = isRecord(res.last_succeeded_at) ? res.last_succeeded_at : {};

        if (isRecord(res.scores)) {
          const s = res.scores;
          const categories: (keyof ProfileScores)[] = ['resume', 'github', 'projects', 'linkedin', 'mock_interview', 'coding_practice', 'leetcode'];
          for (const key of categories) {
            const val = s[key];
            if (!scores[key] && typeof val === 'number' && Number.isFinite(val) && val > 0) {
              scores[key] = Math.round(val);
            }
            const ts = readNonEmptyString(resultTimestamps[key]);
            if (!lastSucceededAt[key] && ts) {
              lastSucceededAt[key] = ts;
            } else if (!lastSucceededAt[key] && (scores[key] ?? 0) > 0 && reviewFallbackTs) {
              lastSucceededAt[key] = reviewFallbackTs;
            }
          }
        }
        const resumeRev = isRecord(res.resume_review) ? res.resume_review : null;
        if (!scores.resume && resumeRev && typeof resumeRev.score === 'number' && Number.isFinite(resumeRev.score)) {
          scores.resume = Math.round(resumeRev.score);
          if (!lastSucceededAt.resume && reviewFallbackTs) lastSucceededAt.resume = reviewFallbackTs;
        }
        const githubRev = isRecord(res.github_review) ? res.github_review : null;
        if (!scores.github && githubRev && typeof githubRev.score === 'number' && Number.isFinite(githubRev.score)) {
          scores.github = Math.round(githubRev.score);
          if (!lastSucceededAt.github && reviewFallbackTs) lastSucceededAt.github = reviewFallbackTs;
        }
        const linkedinRev = isRecord(res.linkedin_review) ? res.linkedin_review : null;
        if (!scores.linkedin && linkedinRev && typeof linkedinRev.score === 'number' && Number.isFinite(linkedinRev.score)) {
          scores.linkedin = Math.round(linkedinRev.score);
          if (!lastSucceededAt.linkedin && reviewFallbackTs) lastSucceededAt.linkedin = reviewFallbackTs;
        }
      }
    } catch (err) {
      console.warn('Failed to load existing review scores:', err);
    }
  };

  const [, , completedSessions] = await Promise.all([
    loadReadiness(),
    loadReview(),
    fetchCompletedInterviewSessions(admin, studentId),
  ]);

  if (scores.leetcode > 0 && !scores.coding_practice) scores.coding_practice = scores.leetcode;
  if (scores.coding_practice > 0 && !scores.leetcode) scores.leetcode = scores.coding_practice;
  if (lastSucceededAt.leetcode && !lastSucceededAt.coding_practice) {
    lastSucceededAt.coding_practice = lastSucceededAt.leetcode;
  }
  if (lastSucceededAt.coding_practice && !lastSucceededAt.leetcode) {
    lastSucceededAt.leetcode = lastSucceededAt.coding_practice;
  }
  if (!scores.mock_interview) {
    scores.mock_interview = deriveMockInterviewScore(completedSessions);
    if (scores.mock_interview > 0 && !lastSucceededAt.mock_interview && completedSessions[0]) {
      const sessionTs =
        readNonEmptyString(completedSessions[0].completed_at) ??
        readNonEmptyString(completedSessions[0].created_at);
      if (sessionTs) lastSucceededAt.mock_interview = sessionTs;
    }
  }

  return { scores, lastSucceededAt, completedSessions };
}

function resolveInternalServiceToken(): string {
  return (
    process.env.INTERNAL_SERVICE_SECRET ||
    process.env.INTERNAL_SERVICE_KEY ||
    process.env.PROFILE_REVIEW_SERVICE_TOKEN ||
    process.env.AUTOMATION_SERVICE_TOKEN ||
    ''
  ).trim();
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return error instanceof Error && error.name === 'AbortError';
}

function readUpstreamAuthError(url: string, statusCode: number, payload: unknown): Error {
  const detail =
    isRecord(payload) && 'detail' in payload
      ? String(payload.detail)
      : `${statusCode}`;
  let origin = url;
  try { origin = new URL(url).origin; } catch {}

  if (detail.includes('Invalid service token')) {
    return new Error(
      `Service request rejected: Upstream microservice (${origin}) reported "Invalid service token". Verify that INTERNAL_SERVICE_SECRET or INTERNAL_SERVICE_KEY in your microservice deployment matches Vercel.`
    );
  }
  if (detail.includes('Service authentication secret is not configured')) {
    return new Error(
      `Service authentication secret is not configured on the microservice (${origin}). Please set INTERNAL_SERVICE_KEY or INTERNAL_SERVICE_SECRET in your backend deployment environment variables (e.g., on Render).`
    );
  }
  return new Error(`Service request failed: ${detail}`);
}

interface DownloadedDocuments {
  validResumePath: string | null;
  resumeBlob: Blob | null;
  resumeAnalysisError: string | null;
  linkedinDownloadData: Blob | null;
  linkedinAnalysisError: string | null;
}

async function downloadCandidateDocuments(
  admin: ReturnType<typeof createAdminClient>,
  studentId: string,
  effectiveResumePath: string | undefined,
  effectiveLinkedinPath: string | undefined,
): Promise<DownloadedDocuments> {
  const downloadResume = async (): Promise<Pick<DownloadedDocuments, 'validResumePath' | 'resumeBlob' | 'resumeAnalysisError'>> => {
    let validResumePath: string | null = null;
    let resumeBlob: Blob | null = null;
    let resumeAnalysisError: string | null = null;
    if (effectiveResumePath) {
      try {
        validResumePath = requireOwnedPath(effectiveResumePath, studentId, 'Resume');
      } catch (pathErr) {
        resumeAnalysisError = pathErr instanceof Error ? pathErr.message : 'Invalid resume path';
      }
    }
    if (validResumePath) {
      for (const bucket of ['candidate-documents', 'resumes']) {
        try {
          const resumeDownload = await admin.storage.from(bucket).download(validResumePath);
          if (!resumeDownload.error && resumeDownload.data) {
            resumeBlob = resumeDownload.data;
            resumeAnalysisError = null;
            break;
          }
          if (resumeDownload.error) {
            resumeAnalysisError = `Resume could not be downloaded: ${resumeDownload.error.message}`;
          }
        } catch (dlErr) {
          resumeAnalysisError = dlErr instanceof Error ? dlErr.message : 'Resume download failed';
        }
      }
    }
    return { validResumePath, resumeBlob, resumeAnalysisError };
  };

  const downloadLinkedin = async (): Promise<Pick<DownloadedDocuments, 'linkedinDownloadData' | 'linkedinAnalysisError'>> => {
    let linkedinDownloadData: Blob | null = null;
    let linkedinAnalysisError: string | null = null;
    if (effectiveLinkedinPath) {
      try {
        const validLinkedinPath = requireOwnedPath(effectiveLinkedinPath, studentId, 'LinkedIn profile');
        for (const bucket of ['candidate-documents', 'resumes']) {
          const linkedinDownload = await admin.storage.from(bucket).download(validLinkedinPath);
          if (!linkedinDownload.error && linkedinDownload.data) {
            linkedinDownloadData = linkedinDownload.data;
            linkedinAnalysisError = null;
            break;
          }
          if (linkedinDownload.error) {
            linkedinAnalysisError = `LinkedIn PDF could not be downloaded: ${linkedinDownload.error.message}`;
          }
        }
      } catch (pathErr) {
        linkedinAnalysisError = pathErr instanceof Error ? pathErr.message : 'Invalid LinkedIn document path';
      }
    }
    return { linkedinDownloadData, linkedinAnalysisError };
  };

  const [resumeRes, linkedinRes] = await Promise.all([downloadResume(), downloadLinkedin()]);
  return { ...resumeRes, ...linkedinRes };
}

function buildAnalysisFormData(
  effectiveGithubUsername: string,
  effectiveLeetcodeUrl: string,
  forceRefresh: boolean,
  docs: DownloadedDocuments,
  effectiveResumeText = '',
  effectiveLinkedinText = '',
  effectiveTargetRole = '',
): FormData {
  const form = new FormData();
  form.append('github_username', effectiveGithubUsername);
  form.append('leetcode_url', effectiveLeetcodeUrl);
  form.append('force_refresh', String(forceRefresh));
  if (effectiveTargetRole.trim()) {
    form.append('target_role', effectiveTargetRole.trim());
  }
  if (docs.resumeBlob) {
    const isResumeDocx = docs.validResumePath ? docs.validResumePath.toLowerCase().endsWith('.docx') : false;
    form.append('resume', docs.resumeBlob, isResumeDocx ? 'resume.docx' : 'resume.pdf');
  }
  if (effectiveResumeText.trim()) {
    form.append('resume_text', effectiveResumeText.trim());
  }
  if (docs.linkedinDownloadData) {
    form.append('linkedin_pdf', docs.linkedinDownloadData, 'linkedin.pdf');
  }
  if (effectiveLinkedinText.trim()) {
    form.append('linkedin_text', effectiveLinkedinText.trim());
  }
  return form;
}

type BreakdownAvailability = 'available' | 'partial' | 'unavailable';

interface ReadinessMatrix {
  totalReadiness: number;
  readinessLevel: 'Placement ready' | 'Almost ready' | 'Not ready';
  breakdown: Record<string, {
    raw_score: number;
    weight: number;
    weighted_points: number;
    max_points: number;
    present: boolean;
    status: BreakdownAvailability;
    last_succeeded_at: string | null;
    preserved: boolean;
    error: string | null;
  }>;
  missingComponents: Array<keyof ProfileScores>;
  preservedPillars: Array<keyof ProfileScores>;
  lastSucceededAt: Record<keyof ProfileScores, string | null>;
  topActions: Array<{
    rank: number;
    category: string;
    action: string;
    potential_point_gain: number;
    description: string;
  }>;
}

function buildReadinessMatrix(
  updatedScores: ProfileScores,
  projectsScore: number,
  options: {
    hasProjects: boolean;
    hasVerifiedResumeProjects: boolean;
    resumeError?: string | null;
    projectsError?: string | null;
    githubError?: string | null;
    githubInspectionStatus?: unknown;
    linkedinError?: string | null;
    leetcodeError?: string | null;
    lastSucceededAt?: PillarTimestamps;
    preservedPillars?: PreservedPillarsMap;
  },
): ReadinessMatrix {
  const coCurricularScore = updatedScores.co_curricular ?? 0;
  const computed = computeWeightedReadiness({
    resume: updatedScores.resume,
    projects: projectsScore,
    mock_interview: updatedScores.mock_interview,
    github: updatedScores.github,
    coding_practice: updatedScores.leetcode,
    linkedin: updatedScores.linkedin,
    co_curricular: coCurricularScore,
  });
  const totalReadiness = computed.total_score;

  const preservedMap = options.preservedPillars ?? {};
  const timestamps = options.lastSucceededAt ?? {};

  const resolveStatus = (
    score: number,
    error: string | null | undefined,
    preserved: boolean,
    isPartial = false,
  ): BreakdownAvailability => {
    if (score <= 0) return 'unavailable';
    if (error && preserved) return 'partial';
    if (error) return 'unavailable';
    return isPartial ? 'partial' : 'available';
  };

  const githubStatus = resolveStatus(
    updatedScores.github,
    options.githubError,
    Boolean(preservedMap.github),
    options.githubInspectionStatus === 'partial',
  );
  const resumePreserved = Boolean(preservedMap.resume);
  const projectsPreserved = Boolean(preservedMap.projects);
  const githubPreserved = Boolean(preservedMap.github);
  const linkedinPreserved = Boolean(preservedMap.linkedin);
  const leetcodePreserved = Boolean(preservedMap.leetcode);
  const codingPreserved = Boolean(preservedMap.coding_practice ?? preservedMap.leetcode);
  const mockPreserved = Boolean(preservedMap.mock_interview);
  const coCurricularPreserved = Boolean(preservedMap.co_curricular);

  const lastSucceededAt: Record<keyof ProfileScores, string | null> = {
    resume: timestamps.resume ?? null,
    projects: timestamps.projects ?? null,
    mock_interview: timestamps.mock_interview ?? null,
    github: timestamps.github ?? null,
    linkedin: timestamps.linkedin ?? null,
    leetcode: timestamps.leetcode ?? null,
    coding_practice: timestamps.coding_practice ?? timestamps.leetcode ?? null,
    co_curricular: timestamps.co_curricular ?? null,
  };

  const breakdown: ReadinessMatrix['breakdown'] = {
    resume: {
      ...computed.category_scores.resume,
      present: updatedScores.resume > 0,
      status: resolveStatus(updatedScores.resume, options.resumeError, resumePreserved),
      last_succeeded_at: lastSucceededAt.resume,
      preserved: resumePreserved,
      error: options.resumeError ?? null,
    },
    projects: {
      ...computed.category_scores.projects,
      present: options.hasProjects || options.hasVerifiedResumeProjects || projectsScore > 0,
      status: resolveStatus(projectsScore, options.projectsError, projectsPreserved),
      last_succeeded_at: lastSucceededAt.projects,
      preserved: projectsPreserved,
      error: options.projectsError ?? null,
    },
    mock_interview: {
      ...computed.category_scores.mock_interview,
      present: updatedScores.mock_interview > 0,
      status: updatedScores.mock_interview > 0 ? 'available' : 'unavailable',
      last_succeeded_at: lastSucceededAt.mock_interview,
      preserved: mockPreserved,
      error: null,
    },
    github: {
      ...computed.category_scores.github,
      present: updatedScores.github > 0,
      status: githubStatus,
      last_succeeded_at: lastSucceededAt.github,
      preserved: githubPreserved,
      error: options.githubError ?? null,
    },
    linkedin: {
      ...computed.category_scores.linkedin,
      present: updatedScores.linkedin > 0,
      status: resolveStatus(updatedScores.linkedin, options.linkedinError, linkedinPreserved),
      last_succeeded_at: lastSucceededAt.linkedin,
      preserved: linkedinPreserved,
      error: options.linkedinError ?? null,
    },
    leetcode: {
      ...computed.category_scores.coding_practice,
      present: updatedScores.leetcode > 0,
      status: resolveStatus(updatedScores.leetcode, options.leetcodeError, leetcodePreserved),
      last_succeeded_at: lastSucceededAt.leetcode,
      preserved: leetcodePreserved,
      error: options.leetcodeError ?? null,
    },
    coding_practice: {
      ...computed.category_scores.coding_practice,
      present: updatedScores.leetcode > 0,
      status: resolveStatus(updatedScores.leetcode, options.leetcodeError, codingPreserved),
      last_succeeded_at: lastSucceededAt.coding_practice,
      preserved: codingPreserved,
      error: options.leetcodeError ?? null,
    },
    co_curricular: {
      ...computed.category_scores.co_curricular,
      present: coCurricularScore > 0,
      status: coCurricularScore > 0 ? 'available' : 'unavailable',
      last_succeeded_at: lastSucceededAt.co_curricular,
      preserved: coCurricularPreserved,
      error: null,
    },
  };

  const readinessLevel: ReadinessMatrix['readinessLevel'] = computed.readiness_level;

  const categories: (keyof ProfileScores)[] = [
    'resume',
    'projects',
    'mock_interview',
    'github',
    'coding_practice',
    'linkedin',
    'co_curricular',
  ];

  const missingComponents = categories.filter((cat) => (updatedScores[cat] ?? 0) <= 0);
  const preservedPillars = (Object.keys(preservedMap) as Array<keyof ProfileScores>)
    .filter((key) => preservedMap[key] === true);

  const topActions = categories
    .map((cat) => {
      const weight = CATEGORY_WEIGHTS[cat];
      const raw = updatedScores[cat] ?? 0;
      const potentialPointGain = Math.round((100 - raw) * weight);
      return {
        category: cat,
        potentialPointGain,
      };
    })
    .filter(({ potentialPointGain }) => potentialPointGain > 0)
    .sort((a, b) => b.potentialPointGain - a.potentialPointGain)
    .slice(0, 5)
    .map(({ category, potentialPointGain }, index) => ({
      rank: index + 1,
      category: CATEGORY_NAMES[category],
      action: CATEGORY_RECOMMENDATIONS[category],
      potential_point_gain: potentialPointGain,
      description: `${CATEGORY_NAMES[category]} currently contributes ${breakdown[category]?.weighted_points ?? 0} of ${breakdown[category]?.max_points ?? 0} points.`,
    }));

  return {
    totalReadiness,
    readinessLevel,
    breakdown,
    missingComponents,
    preservedPillars,
    lastSucceededAt,
    topActions,
  };
}

function buildFinalResponsePayload(
  studentId: string,
  updatedScores: ProfileScores,
  projectsScore: number,
  matrix: ReadinessMatrix,
  finalReviewPayload: Record<string, unknown>,
  completedAt: string,
  forceRefresh: boolean,
): Record<string, unknown> {
  return {
    success: true,
    message: 'Profile updated and scores recalculated successfully.',
    scores: updatedScores,
    projectsScore,
    totalReadiness: matrix.totalReadiness,
    readiness_score: matrix.totalReadiness,
    readiness: {
      student_id: studentId,
      total_score: matrix.totalReadiness,
      readiness_level: matrix.readinessLevel,
      breakdown: matrix.breakdown,
      top_actions: matrix.topActions,
      category_scores: matrix.breakdown,
      is_provisional: matrix.missingComponents.length > 0,
      missing_components: matrix.missingComponents,
      preserved_pillars: matrix.preservedPillars,
      last_succeeded_at: matrix.lastSucceededAt,
      algorithm_version: READINESS_ALGORITHM_VERSION,
      updated_at: completedAt,
    },
    review: finalReviewPayload,
    force_refresh: forceRefresh,
    calculationSource: 'deep_merge_v2',
  };
}

interface StreamAnalyzeContext {
  request: Request;
  admin: ReturnType<typeof createAdminClient>;
  studentId: string;
  profile: NonNullable<ReturnType<typeof normalizeUserProfile>>;
  rawProfile: Record<string, unknown>;
  effectiveResumePath: string | undefined;
  effectiveResumeText: string;
  effectiveLinkedinPath: string | undefined;
  effectiveLinkedinText: string;
  effectiveGithubUsername: string;
  effectiveLeetcodeUrl: string;
  effectiveTargetRole: string;
  hasNonLeetcodeCodingUrl: boolean;
  forceRefresh: boolean;
}

function normalizeUpstreamPillarStatus(value: unknown): AnalysisPillarStatus {
  if (
    value === 'completed' ||
    value === 'error' ||
    value === 'skipped' ||
    value === 'running' ||
    value === 'queued' ||
    value === 'cancelled'
  ) {
    return value;
  }
  return 'error';
}

function buildStreamingResponse(ctx: StreamAnalyzeContext): NextResponse {
  const {
    request,
    admin,
    studentId,
    profile,
    rawProfile,
    effectiveResumePath,
    effectiveResumeText,
    effectiveLinkedinPath,
    effectiveLinkedinText,
    effectiveGithubUsername,
    effectiveLeetcodeUrl,
    effectiveTargetRole,
    hasNonLeetcodeCodingUrl,
    forceRefresh,
  } = ctx;

  const upstreamController = new AbortController();
  let streamClosed = false;
  let cancelled = false;

  const onRequestAbort = () => {
    cancelled = true;
    upstreamController.abort();
  };

  if (request.signal.aborted) {
    onRequestAbort();
  } else {
    request.signal.addEventListener('abort', onRequestAbort, { once: true });
  }

  const isCancelled = () => cancelled || upstreamController.signal.aborted || request.signal.aborted;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ProfileAnalysisStreamEvent): void => {
        if (streamClosed || isCancelled()) return;
        try {
          controller.enqueue(encodeNdjsonEvent(event));
        } catch {
          streamClosed = true;
        }
      };

      const close = (): void => {
        if (streamClosed) return;
        streamClosed = true;
        try {
          controller.close();
        } catch {
          // Stream may already be cancelled by client.
        }
      };

      try {
        const initialPillars: AnalysisPillarsMap = {
          resume: createIdlePillarState(effectiveResumePath ? 'queued' : 'queued'),
          github: createIdlePillarState(
            effectiveGithubUsername ? 'queued' : 'skipped',
            effectiveGithubUsername ? null : 'No GitHub profile linked',
          ),
          leetcode: createIdlePillarState(
            effectiveLeetcodeUrl ? 'queued' : 'skipped',
            effectiveLeetcodeUrl
              ? null
              : hasNonLeetcodeCodingUrl
                ? 'Non-LeetCode coding profile saved; automated stats support LeetCode'
                : 'No LeetCode profile linked',
          ),
          linkedin: createIdlePillarState(
            effectiveLinkedinPath || effectiveLinkedinText ? 'queued' : 'skipped',
            effectiveLinkedinPath || effectiveLinkedinText ? null : 'No LinkedIn PDF or text provided',
          ),
          projects: createIdlePillarState('queued', 'Waiting for resume analysis'),
          mock_interview: createIdlePillarState('queued'),
        };

        emit({
          type: 'started',
          stage: 'preparing',
          message: 'Loading existing scores and candidate documents…',
          pillars: initialPillars,
        });

        const [
          { scores: currentScores, lastSucceededAt: priorTimestamps, completedSessions },
          docs,
          prefetchedLinkChecks,
        ] = await Promise.all([
          fetchCurrentScores(admin, studentId),
          downloadCandidateDocuments(admin, studentId, effectiveResumePath, effectiveLinkedinPath),
          fetchProjectLiveChecks(admin, studentId),
        ]);

        if (isCancelled()) {
          close();
          return;
        }

        const mockInterviewScore = currentScores.mock_interview;

        if (isCancelled()) {
          close();
          return;
        }

        emit({
          type: 'pillar',
          pillar: 'mock_interview',
          status: mockInterviewScore > 0 ? 'completed' : 'skipped',
          score: mockInterviewScore > 0 ? mockInterviewScore : null,
          error: null,
          durationMs: 0,
          message: mockInterviewScore > 0 ? null : 'No completed mock interview yet',
        });

        emit({
          type: 'stage',
          stage: 'analyzing',
          message: 'Evaluating resume and external profiles in parallel…',
        });

        const serviceToken = resolveInternalServiceToken();
        if (!serviceToken) {
          throw new AnalysisError(
            'Server Misconfiguration: INTERNAL_SERVICE_SECRET is missing or evaluated to undefined on the Next.js server.',
            500,
            'SERVER_MISCONFIGURED',
          );
        }

        const baseUrl = getProfileReviewBaseUrl();
        const streamUrl = `${baseUrl}/analyze-profile/stream`;
        const form = buildAnalysisFormData(
          effectiveGithubUsername,
          effectiveLeetcodeUrl,
          forceRefresh,
          docs,
          effectiveResumeText,
          effectiveLinkedinText,
          effectiveTargetRole,
        );

        const timeoutId = setTimeout(() => upstreamController.abort(), 60_000);
        let upstreamResponse: Response | null = null;
        let finalUpstreamReview: Record<string, unknown> | null = null;
        let resumeReview: Record<string, unknown> | null = null;
        let githubReview: Record<string, unknown> | null = null;
        let linkedinReview: Record<string, unknown> | null = null;
        let leetcodeReview: Record<string, unknown> | null = null;
        let resumeError: string | null = docs.resumeAnalysisError;
        let githubError: string | null = null;
        let linkedinError: string | null = docs.linkedinAnalysisError;
        let leetcodeError: string | null = null;
        let usedFallback = false;

        try {
          upstreamResponse = await fetch(streamUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${serviceToken}`,
              Accept: 'application/x-ndjson',
            },
            body: form,
            signal: upstreamController.signal,
            cache: 'no-store',
          });

          if (upstreamResponse.status === 404 || upstreamResponse.status === 405) {
            usedFallback = true;
            const fallbackPayload = await serviceRequest(`${baseUrl}/analyze-profile`, {
              method: 'POST',
              body: buildAnalysisFormData(
                effectiveGithubUsername,
                effectiveLeetcodeUrl,
                forceRefresh,
                docs,
                effectiveResumeText,
                effectiveLinkedinText,
                effectiveTargetRole,
              ),
              timeoutMs: 60_000,
              maxRetries: 1,
            });
            if (isCancelled()) {
              close();
              return;
            }
            if (!isRecord(fallbackPayload)) {
              throw new AnalysisError('AI analyzer returned an invalid response.', 502, 'AI_ANALYZER_FAILED');
            }
            finalUpstreamReview = fallbackPayload;
            resumeReview = isRecord(fallbackPayload.resume_review) ? fallbackPayload.resume_review : null;
            githubReview = isRecord(fallbackPayload.github_review) ? fallbackPayload.github_review : null;
            linkedinReview = isRecord(fallbackPayload.linkedin_review) ? fallbackPayload.linkedin_review : null;
            leetcodeReview = isRecord(fallbackPayload.leetcode_review) ? fallbackPayload.leetcode_review : null;
            resumeError = typeof fallbackPayload.resume_error === 'string' ? fallbackPayload.resume_error : docs.resumeAnalysisError;
            githubError = typeof fallbackPayload.github_error === 'string' ? fallbackPayload.github_error : null;
            linkedinError = typeof fallbackPayload.linkedin_error === 'string' ? fallbackPayload.linkedin_error : docs.linkedinAnalysisError;
            leetcodeError = typeof fallbackPayload.leetcode_error === 'string' ? fallbackPayload.leetcode_error : null;

            const emitFallbackPillar = (
              pillar: 'resume' | 'github' | 'leetcode' | 'linkedin',
              rev: Record<string, unknown> | null,
              err: string | null,
              configured: boolean,
            ) => {
              const status: AnalysisPillarStatus = err ? 'error' : rev ? 'completed' : configured ? 'error' : 'skipped';
              const score = !err && rev ? readNumber(rev.score) : null;
              emit({
                type: 'pillar',
                pillar,
                status,
                score,
                error: err ?? (configured && !rev ? `${pillar} review unavailable.` : null),
                durationMs: null,
                message: null,
                review: status === 'error' ? null : rev,
              });
            };

            emitFallbackPillar('resume', resumeReview, resumeError, true);
            emitFallbackPillar('github', githubReview, githubError, Boolean(effectiveGithubUsername));
            emitFallbackPillar('leetcode', leetcodeReview, leetcodeError, Boolean(effectiveLeetcodeUrl));
            emitFallbackPillar('linkedin', linkedinReview, linkedinError, Boolean(effectiveLinkedinPath || effectiveLinkedinText));
          } else if (!upstreamResponse.ok) {
            const errorPayload: unknown = await upstreamResponse.json().catch(() => null);
            const authErr = readUpstreamAuthError(streamUrl, upstreamResponse.status, errorPayload);
            throw new AnalysisError(
              `AI analyzer failed or timed out: ${authErr.message}`,
              upstreamResponse.status === 504 ? 504 : 502,
              upstreamResponse.status === 504 ? 'AI_ANALYZER_TIMEOUT' : 'AI_ANALYZER_FAILED',
            );
          }
        } catch (err) {
          if (isAbortError(err, upstreamController.signal)) {
            if (isCancelled()) {
              close();
              return;
            }
            throw new AnalysisError('AI analyzer failed or timed out: Service request timed out.', 504, 'AI_ANALYZER_TIMEOUT');
          }
          if (err instanceof AnalysisError) throw err;
          const message = err instanceof Error ? err.message : 'AI analyzer service failure';
          const isTimeout = message.toLowerCase().includes('timed out') || message.toLowerCase().includes('timeout');
          throw new AnalysisError(
            `AI analyzer failed or timed out: ${message}`,
            isTimeout ? 504 : 502,
            isTimeout ? 'AI_ANALYZER_TIMEOUT' : 'AI_ANALYZER_FAILED',
          );
        }

        if (!usedFallback && upstreamResponse) {
          if (!upstreamResponse.body) {
            clearTimeout(timeoutId);
            throw new AnalysisError('Profile analysis stream returned an empty body.', 502, 'STREAM_EMPTY');
          }

          const reader = upstreamResponse.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          try {
            while (true) {
              if (isCancelled()) {
                await reader.cancel().catch(() => {});
                close();
                return;
              }
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';

              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (!line) continue;
                let parsed: unknown;
                try {
                  parsed = JSON.parse(line);
                } catch {
                  throw new AnalysisError('Malformed event received from profile analysis stream.', 502, 'STREAM_MALFORMED');
                }
                if (!isRecord(parsed) || typeof parsed.type !== 'string') {
                  throw new AnalysisError('Invalid event payload received from profile analysis stream.', 502, 'STREAM_INVALID');
                }

                if (parsed.type === 'started' && isRecord(parsed.pillars)) {
                  const pillarKeys: AnalysisPillarKey[] = ['resume', 'github', 'leetcode', 'linkedin'];
                  for (const key of pillarKeys) {
                    const st = normalizeUpstreamPillarStatus(parsed.pillars[key]);
                    if (st === 'running') {
                      emit({
                        type: 'pillar',
                        pillar: key,
                        status: 'running',
                        score: null,
                        error: null,
                        durationMs: null,
                        message: 'Checking…',
                      });
                    }
                  }
                } else if (parsed.type === 'pillar' && isAnalysisPillarKey(parsed.pillar)) {
                  const pillarKey = parsed.pillar;
                  const upstreamData = isRecord(parsed.data) ? parsed.data : null;
                  let errMsg = typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error : null;
                  let status = normalizeUpstreamPillarStatus(parsed.status);
                  const durationMs = typeof parsed.duration_ms === 'number' && Number.isFinite(parsed.duration_ms)
                    ? parsed.duration_ms
                    : null;

                  if (pillarKey === 'resume') {
                    resumeReview = upstreamData;
                    if (docs.resumeAnalysisError && !docs.resumeBlob && !effectiveResumeText) {
                      errMsg = docs.resumeAnalysisError;
                      status = 'error';
                    }
                    resumeError = errMsg;
                  } else if (pillarKey === 'github') {
                    githubReview = upstreamData;
                    githubError = errMsg;
                  } else if (pillarKey === 'leetcode') {
                    leetcodeReview = upstreamData;
                    leetcodeError = errMsg;
                  } else if (pillarKey === 'linkedin') {
                    linkedinReview = upstreamData;
                    if (docs.linkedinAnalysisError && !docs.linkedinDownloadData && !effectiveLinkedinText) {
                      errMsg = docs.linkedinAnalysisError;
                      status = 'error';
                    }
                    linkedinError = errMsg;
                  }

                  const score = status === 'error'
                    ? null
                    : upstreamData && typeof upstreamData.score === 'number' && Number.isFinite(upstreamData.score)
                      ? upstreamData.score
                      : null;

                  emit({
                    type: 'pillar',
                    pillar: pillarKey,
                    status,
                    score,
                    error: errMsg,
                    durationMs,
                    message: status === 'skipped' ? 'Not provided' : null,
                    review: status === 'error' ? null : upstreamData,
                  });
                } else if (parsed.type === 'complete' && isRecord(parsed.result)) {
                  finalUpstreamReview = parsed.result;
                } else if (parsed.type === 'error') {
                  const errText = typeof parsed.error === 'string' ? parsed.error : 'Profile analysis stream failed.';
                  throw new AnalysisError(errText, 502, 'AI_ANALYZER_FAILED');
                }
              }
            }

            if (buffer.trim()) {
              let trailing: unknown;
              try {
                trailing = JSON.parse(buffer.trim());
              } catch {
                throw new AnalysisError('Malformed trailing event received from profile analysis stream.', 502, 'STREAM_MALFORMED');
              }
              if (isRecord(trailing) && trailing.type === 'complete' && isRecord(trailing.result)) {
                finalUpstreamReview = trailing.result;
              } else if (isRecord(trailing) && trailing.type === 'error') {
                const errText = typeof trailing.error === 'string' ? trailing.error : 'Profile analysis stream failed.';
                throw new AnalysisError(errText, 502, 'AI_ANALYZER_FAILED');
              }
            }
          } catch (readErr) {
            if (isAbortError(readErr, upstreamController.signal)) {
              if (isCancelled()) {
                close();
                return;
              }
              throw new AnalysisError('AI analyzer failed or timed out: Service request timed out.', 504, 'AI_ANALYZER_TIMEOUT');
            }
            throw readErr;
          } finally {
            clearTimeout(timeoutId);
          }

          if (!finalUpstreamReview) {
            throw new AnalysisError('Profile analysis stream ended unexpectedly before completing.', 502, 'STREAM_INCOMPLETE');
          }
        } else {
          clearTimeout(timeoutId);
        }

        if (isCancelled()) {
          close();
          return;
        }

        emit({
          type: 'stage',
          stage: 'persisting',
          message: 'Calculating readiness matrix and saving scores…',
        });

        // Use explicit errors and real scores only — never fabricate a passing 70 baseline on failure.
        resumeError = resumeError ?? readReviewError(resumeReview);
        githubError = githubError ?? readReviewError(githubReview);
        linkedinError = linkedinError ?? readReviewError(linkedinReview);
        leetcodeError = leetcodeError ?? readReviewError(leetcodeReview);

        if (!resumeReview && !resumeError && (effectiveResumePath || effectiveResumeText)) {
          resumeError = 'Resume analysis is unavailable.';
        }
        if (!githubReview && !githubError && effectiveGithubUsername) {
          githubError = 'GitHub profile analysis is unavailable.';
        }
        if (!linkedinReview && !linkedinError) {
          if (effectiveLinkedinPath || effectiveLinkedinText) {
            linkedinError = 'LinkedIn profile analysis is unavailable; upload a LinkedIn PDF or edit pasted LinkedIn text and retry.';
          } else if (profile.linkedinUrl) {
            linkedinError = 'LinkedIn URL cannot be automatically verified; upload a LinkedIn PDF or paste LinkedIn text for review.';
          }
        }

        const newResumeScore = resumeReview && !resumeError ? readNumber(resumeReview.score) : null;
        const newGithubScore = githubReview && !githubError ? readNumber(githubReview.score) : null;
        const newLinkedinScore = linkedinReview && !linkedinError ? readNumber(linkedinReview.score) : null;
        const hasVerifiedResumeProjects = Boolean(
          resumeReview &&
          !resumeError &&
          readNumber(resumeReview.score) > 0 &&
          resumeReview.has_project_stack_and_impact === true
        );

        const completedAt = new Date().toISOString();
        const nextTimestamps: PillarTimestamps = { ...priorTimestamps };
        const preservedPillars: PreservedPillarsMap = {};

        const preserveResume =
          typeof newResumeScore !== 'number' &&
          Boolean(effectiveResumePath || effectiveResumeText) &&
          currentScores.resume > 0;
        const preserveGithub =
          (typeof newGithubScore !== 'number' || (Boolean(githubError) && newGithubScore <= 0)) &&
          Boolean(effectiveGithubUsername) &&
          currentScores.github > 0;
        const preserveLinkedin =
          typeof newLinkedinScore !== 'number' &&
          Boolean(effectiveLinkedinPath || effectiveLinkedinText) &&
          currentScores.linkedin > 0;

        if (typeof newResumeScore === 'number') {
          nextTimestamps.resume = completedAt;
        } else if (preserveResume) {
          preservedPillars.resume = true;
        }
        if (typeof newGithubScore === 'number' && newGithubScore > 0) {
          nextTimestamps.github = completedAt;
        } else if (preserveGithub) {
          preservedPillars.github = true;
        }
        if (typeof newLinkedinScore === 'number') {
          nextTimestamps.linkedin = completedAt;
        } else if (preserveLinkedin) {
          preservedPillars.linkedin = true;
        }

        const updatedScores: ProfileScores = {
          resume: typeof newResumeScore === 'number'
            ? newResumeScore
            : (preserveResume ? currentScores.resume : 0),
          projects: currentScores.projects > 0 ? currentScores.projects : 0,
          mock_interview: mockInterviewScore > 0 ? mockInterviewScore : 0,
          github: typeof newGithubScore === 'number' && newGithubScore > 0
            ? newGithubScore
            : (preserveGithub ? currentScores.github : 0),
          linkedin: typeof newLinkedinScore === 'number'
            ? newLinkedinScore
            : (preserveLinkedin ? currentScores.linkedin : 0),
          leetcode: currentScores.leetcode > 0 ? currentScores.leetcode : (currentScores.coding_practice > 0 ? currentScores.coding_practice : 0),
          coding_practice: currentScores.coding_practice > 0 ? currentScores.coding_practice : (currentScores.leetcode > 0 ? currentScores.leetcode : 0),
          co_curricular: extractNumericScore(currentScores.co_curricular ?? rawProfile.co_curricular),
        };

        let candidateProjects = Array.isArray(profile.projects) && profile.projects.length > 0
          ? profile.projects
          : null;

        const extractedFromResume = finalUpstreamReview && Array.isArray(finalUpstreamReview.extracted_projects) &&
          finalUpstreamReview.extracted_projects.length > 0
          ? (finalUpstreamReview.extracted_projects as Array<Record<string, unknown>>)
          : null;

        let extractedProjectsToSave: typeof profile.projects | null = null;
        if (!candidateProjects && extractedFromResume) {
          candidateProjects = extractedFromResume.map((p, idx) => ({
            id: String(p.id || `proj-resume-${idx + 1}`),
            name: String(p.name || p.title || `Project ${idx + 1}`),
            title: String(p.title || p.name || `Project ${idx + 1}`),
            description: String(p.description || 'Engineering project from resume'),
            repositoryUrl: p.repositoryUrl ? String(p.repositoryUrl) : (p.repoUrl ? String(p.repoUrl) : undefined),
            repoUrl: p.repoUrl ? String(p.repoUrl) : (p.repositoryUrl ? String(p.repositoryUrl) : undefined),
            liveUrl: p.liveUrl ? String(p.liveUrl) : undefined,
          }));
          extractedProjectsToSave = candidateProjects;
        }

        const hasProjectsList = Array.isArray(candidateProjects || profile.projects) &&
          (candidateProjects || profile.projects).length > 0;
        let projectsScore = await computeProjectsScore(
          candidateProjects || profile.projects,
          studentId,
          admin,
          resumeReview,
          prefetchedLinkChecks,
          resumeError,
        );
        let projectsError: string | null = null;
        if (!hasProjectsList && resumeError && currentScores.projects > 0) {
          projectsScore = currentScores.projects;
          preservedPillars.projects = true;
          projectsError = 'Projects score preserved because resume analysis failed.';
        } else if (projectsScore > 0 || hasProjectsList || hasVerifiedResumeProjects) {
          nextTimestamps.projects = completedAt;
        }
        updatedScores.projects = projectsScore;

        const codingPractice = await computeCodingPracticeScore(
          effectiveLeetcodeUrl,
          currentScores.coding_practice > 0 ? currentScores.coding_practice : currentScores.leetcode,
          leetcodeError ? null : (leetcodeReview ?? finalUpstreamReview?.leetcode_review),
          completedSessions,
          true,
        );
        updatedScores.coding_practice = codingPractice.score;
        updatedScores.leetcode = codingPractice.score;
        if (!codingPractice.review && !leetcodeError) {
          leetcodeError = codingPractice.error ?? (effectiveLeetcodeUrl ? 'LeetCode profile analysis is unavailable.' : null);
        }
        if (codingPractice.review) {
          nextTimestamps.leetcode = completedAt;
          nextTimestamps.coding_practice = completedAt;
        } else if (codingPractice.preserved) {
          preservedPillars.leetcode = true;
          preservedPillars.coding_practice = true;
        }

        if (isCancelled()) {
          close();
          return;
        }

        const hasProjects = hasProjectsList;
        const hasProjectEvidence = hasProjects || hasVerifiedResumeProjects || projectsScore > 0;
        emit({
          type: 'pillar',
          pillar: 'projects',
          status: hasProjectEvidence ? 'completed' : 'skipped',
          score: hasProjectEvidence ? projectsScore : null,
          error: projectsError,
          durationMs: null,
          message: preservedPillars.projects
            ? projectsError
            : hasProjectEvidence
              ? null
              : resumeError
                ? 'Projects unavailable because resume analysis failed'
                : 'No projects provided',
        });

        const matrix = buildReadinessMatrix(updatedScores, projectsScore, {
          hasProjects,
          hasVerifiedResumeProjects,
          resumeError,
          projectsError,
          githubError,
          githubInspectionStatus: githubReview?.inspection_status,
          linkedinError,
          leetcodeError,
          lastSucceededAt: nextTimestamps,
          preservedPillars,
        });

        const finalReviewPayload: Record<string, unknown> = {
          ...(finalUpstreamReview ?? {}),
          ...(resumeError
            ? { resume_review: null, resume_error: resumeError }
            : resumeReview
              ? { resume_review: resumeReview, resume_error: null }
              : {}),
          ...(githubError
            ? { github_review: null, github_error: githubError }
            : githubReview
              ? { github_review: githubReview, github_error: null }
              : {}),
          ...(linkedinError
            ? { linkedin_review: null, linkedin_error: linkedinError }
            : linkedinReview
              ? { linkedin_review: linkedinReview, linkedin_error: null }
              : {}),
          ...(leetcodeError
            ? { leetcode_review: null, leetcode_error: leetcodeError }
            : codingPractice.review
              ? { leetcode_review: codingPractice.review, leetcode_error: null }
              : {}),
          scores: updatedScores,
          last_succeeded_at: matrix.lastSucceededAt,
          preserved_pillars: matrix.preservedPillars,
          readiness_score: matrix.totalReadiness,
          total_readiness_score: matrix.totalReadiness,
        };

        const [{ error: readinessSaveError }, { error: saveError }] = await Promise.all([
          admin.from('readiness_scores').upsert({
            student_id: studentId,
            total_score: matrix.totalReadiness,
            readiness_level: matrix.readinessLevel,
            breakdown: matrix.breakdown,
            top_actions: matrix.topActions,
            raw_inputs: {
              scores: updatedScores,
              is_provisional: matrix.missingComponents.length > 0,
              missing_components: matrix.missingComponents,
              preserved_pillars: matrix.preservedPillars,
              last_succeeded_at: matrix.lastSucceededAt,
              calculation_source: 'deep_merge_v2',
            },
            algorithm_version: READINESS_ALGORITHM_VERSION,
            updated_at: completedAt,
          }, { onConflict: 'student_id' }),
          admin.from('candidate_profile_reviews').upsert({
            student_id: studentId,
            status: 'completed',
            result: finalReviewPayload,
            error_message: null,
            completed_at: completedAt,
            updated_at: completedAt,
          }, { onConflict: 'student_id' }),
        ]);

        if (readinessSaveError) {
          throw new AnalysisError('Failed to persist readiness score.', 500, 'DATABASE_ERROR');
        }

        if (saveError) {
          throw new AnalysisError('Failed to persist completed profile review.', 500, 'DATABASE_ERROR');
        }

        if (!isCancelled()) {
          try {
            const profileSnapshot: Record<string, unknown> = {
              scores: updatedScores,
              updated_at: completedAt,
            };
            if (extractedProjectsToSave) {
              profileSnapshot.projects = extractedProjectsToSave;
            }
            const { error: profileScoreSaveError } = await admin
              .from('profiles')
              .update(profileSnapshot)
              .eq('id', studentId);

            if (profileScoreSaveError) {
              console.warn('Failed to sync scores column to profiles table, retrying with updated_at only:', profileScoreSaveError.message);
              await admin.from('profiles').update({
                ...(extractedProjectsToSave ? { projects: extractedProjectsToSave } : {}),
                updated_at: completedAt,
              }).eq('id', studentId);
            }
          } catch (profileSaveErr) {
            console.warn('Non-blocking: could not sync scores snapshot to profiles table:', profileSaveErr);
          }
        }

        const payload = buildFinalResponsePayload(
          studentId,
          updatedScores,
          projectsScore,
          matrix,
          finalReviewPayload,
          completedAt,
          forceRefresh,
        );

        emit({
          type: 'complete',
          message: 'Profile updated and scores recalculated successfully.',
          payload,
        });
      } catch (error) {
        if (isCancelled() || isAbortError(error, upstreamController.signal)) {
          close();
          return;
        }
        const errorId = crypto.randomUUID();
        console.warn(`[ProfileAnalysisStreamFailed:${errorId}]`, error);
        const message = error instanceof Error ? error.message : 'Profile analysis failed.';
        const code = error instanceof AnalysisError ? error.code : 'ANALYSIS_FAILED';

        try {
          const failedAt = new Date().toISOString();
          await admin.from('candidate_profile_reviews').upsert({
            student_id: studentId,
            status: 'failed',
            error_message: message,
            updated_at: failedAt,
          }, { onConflict: 'student_id' });
        } catch {
          // Preserve original error event.
        }

        emit({ type: 'error', error: message, code });
      } finally {
        request.signal.removeEventListener('abort', onRequestAbort);
        close();
      }
    },
    cancel() {
      cancelled = true;
      streamClosed = true;
      request.signal.removeEventListener('abort', onRequestAbort);
      upstreamController.abort();
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function POST(request?: Request): Promise<NextResponse> {
  let studentId: string | null = null;
  let admin: ReturnType<typeof createAdminClient>;

  try {
    admin = createAdminClient();
  } catch (error) {
    const errorId = crypto.randomUUID();
    console.warn(`[ProfileAnalysisConfigFailed:${errorId}]`, error);
    return NextResponse.json(
      {
        error: 'Profile analysis is unavailable due to server configuration.',
        code: 'SUPABASE_CONFIG_ERROR',
        errorId,
      },
      { status: 503 },
    );
  }

  try {
    const sessionClient = createServerSessionClient();
    let { data: { user } } = await sessionClient.auth.getUser();

    let bodyData: Record<string, unknown> | null = null;
    if (request) {
      try {
        const text = await request.text();
        if (text.trim()) {
          bodyData = JSON.parse(text) as Record<string, unknown>;
        }
      } catch {
        // Request body might be non-JSON or empty
      }
    }

    const requestedUserId = typeof bodyData?.userId === 'string' ? bodyData.userId.trim() : null;
    const forceRefresh = bodyData?.force_refresh === true || bodyData?.forceRefresh === true;

    const authHeader = request?.headers.get('authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();

    // If cookie session didn't resolve a user, verify bearer token if present
    if (!user && token) {
      try {
        const { data: tokenAuth } = await sessionClient.auth.getUser(token);
        if (tokenAuth?.user) {
          user = tokenAuth.user;
        }
      } catch {
        // Fall back to internal service key check below
      }
    }

    const internalSecret = (
      process.env.INTERNAL_SERVICE_SECRET ||
      process.env.INTERNAL_SERVICE_KEY ||
      ''
    ).trim();
    const isValidInternalSecret = Boolean(
      internalSecret &&
      token &&
      (() => {
        const providedBuf = Buffer.from(token);
        const expectedBuf = Buffer.from(internalSecret);
        return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
      })(),
    );

    if (user) {
      // Standard Supabase session validation: forbid arbitrary userId spoofing
      if (requestedUserId && requestedUserId !== user.id) {
        return NextResponse.json(
          { error: 'Forbidden: Cannot analyze another user profile.', code: 'FORBIDDEN' },
          { status: 403 }
        );
      }
      studentId = user.id;
    } else if (isValidInternalSecret) {
      if (!requestedUserId) {
        return NextResponse.json(
          { error: 'Missing candidate userId for internal service request.', code: 'MISSING_USER_ID' },
          { status: 400 }
        );
      }
      studentId = requestedUserId;
    }

    if (!studentId) {
      return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 });
    }

    const { data: rawProfile, error: profileError } = await admin
      .from('profiles')
      .select('*')
      .eq('id', studentId)
      .single();

    if (profileError) throw new AnalysisError('Failed to load student profile.', 500, 'PROFILE_FETCH_FAILED');
    const profile = normalizeUserProfile(rawProfile as unknown);
    if (!profile) throw new AnalysisError('Failed to parse student profile.', 404, 'PROFILE_NOT_FOUND');
    if (!profile.onboardingCompletedAt) {
      if (forceRefresh) {
        await admin.from('profiles').update({ onboarding_completed_at: new Date().toISOString() }).eq('id', studentId);
      } else {
        return NextResponse.json(
          { error: 'Complete onboarding before starting analysis.', code: 'ONBOARDING_INCOMPLETE' },
          { status: 409 }
        );
      }
    }

    // Apply any explicit profile updates sent in body
    if (bodyData) {
      const updatePayload: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (typeof bodyData.displayName === 'string' && bodyData.displayName.trim()) {
        updatePayload.display_name = bodyData.displayName.trim();
      }
      if (typeof bodyData.targetRole === 'string' && bodyData.targetRole.trim()) {
        updatePayload.target_role = bodyData.targetRole.trim();
      }
      if (typeof bodyData.githubUsername === 'string') {
        updatePayload.github_username = sanitizeUsername(bodyData.githubUsername) || null;
      }
      if (typeof bodyData.leetcodeUrl === 'string') {
        const normalized = normalizeCodingProfileUrl(bodyData.leetcodeUrl);
        if (normalized.error) {
          throw new AnalysisError(normalized.error, 400, 'INVALID_CODING_URL');
        }
        updatePayload.leetcode_url = normalized.url;
      }
      if (typeof bodyData.codingProfileUrl === 'string') {
        const normalized = normalizeCodingProfileUrl(bodyData.codingProfileUrl);
        if (normalized.error) {
          throw new AnalysisError(normalized.error, 400, 'INVALID_CODING_URL');
        }
        updatePayload.coding_profile_url = normalized.url;
      }
      if (typeof bodyData.resumePath === 'string') {
        updatePayload.resume_pdf_path = bodyData.resumePath;
      }
      if (typeof bodyData.linkedinPath === 'string') {
        updatePayload.linkedin_pdf_path = bodyData.linkedinPath;
      }

      if (Object.keys(updatePayload).length > 1) {
        const { error: patchError } = await admin.from('profiles').update(updatePayload).eq('id', studentId);
        if (patchError) {
          throw new AnalysisError('Failed to save profile evidence before analysis.', 500, 'PROFILE_UPDATE_FAILED');
        }
      }
    }

    // Resolve effective document paths, pasted text fallbacks, and usernames
    const effectiveResumePath = (typeof bodyData?.resumePath === 'string' && bodyData.resumePath)
      ? bodyData.resumePath
      : profile.resumePdfPath;

    const effectiveResumeText = (
      typeof bodyData?.resumeText === 'string'
        ? bodyData.resumeText
        : typeof bodyData?.resume_text === 'string'
          ? bodyData.resume_text
          : (profile.resumeText ?? '')
    ).trim();

    const effectiveLinkedinPath = (typeof bodyData?.linkedinPath === 'string' && bodyData.linkedinPath)
      ? bodyData.linkedinPath
      : profile.linkedinPdfPath;

    const effectiveLinkedinText = (
      typeof bodyData?.linkedinText === 'string'
        ? bodyData.linkedinText
        : typeof bodyData?.linkedin_text === 'string'
          ? bodyData.linkedin_text
          : (profile.linkedinText ?? '')
    ).trim();

    const effectiveTargetRole = (
      typeof bodyData?.targetRole === 'string'
        ? bodyData.targetRole
        : typeof bodyData?.target_role === 'string'
          ? bodyData.target_role
          : (profile.targetRole ?? '')
    ).trim();

    const rawGithub = (typeof bodyData?.githubUsername === 'string' && bodyData.githubUsername)
      ? bodyData.githubUsername
      : (profile.githubUsername ?? '');
    const effectiveGithubUsername = sanitizeUsername(rawGithub);

    const rawCodingProfile = typeof bodyData?.leetcodeUrl === 'string'
      ? bodyData.leetcodeUrl
      : typeof bodyData?.codingProfileUrl === 'string'
        ? bodyData.codingProfileUrl
        : profile.leetcodeUrl || profile.codingProfileUrl || '';
    const trimmedCodingProfile = rawCodingProfile.trim();
    const effectiveLeetcodeHandle = extractLeetCodeHandle(trimmedCodingProfile);
    const effectiveLeetcodeUrl = effectiveLeetcodeHandle
      ? (/^https?:\/\//i.test(trimmedCodingProfile)
          ? trimmedCodingProfile
          : `https://leetcode.com/u/${effectiveLeetcodeHandle}`)
      : '';
    const hasNonLeetcodeCodingUrl = Boolean(trimmedCodingProfile && !effectiveLeetcodeUrl);

    if (request && isStreamRequested(request, bodyData)) {
      return buildStreamingResponse({
        request,
        admin,
        studentId,
        profile,
        rawProfile: rawProfile as Record<string, unknown>,
        effectiveResumePath,
        effectiveResumeText,
        effectiveLinkedinPath,
        effectiveLinkedinText,
        effectiveGithubUsername,
        effectiveLeetcodeUrl,
        effectiveTargetRole,
        hasNonLeetcodeCodingUrl,
        forceRefresh,
      });
    }

    // ──────────────────────────────────────────────────────────────────────────
    // PHASE 1: PRESERVE EXISTING SCORES & LOAD INPUTS IN PARALLEL
    // ──────────────────────────────────────────────────────────────────────────
    const [
      { scores: currentScores, lastSucceededAt: priorTimestamps, completedSessions },
      {
        validResumePath,
        resumeBlob,
        resumeAnalysisError: initialResumeError,
        linkedinDownloadData,
        linkedinAnalysisError: initialLinkedinError,
      },
      prefetchedLinkChecks,
    ] = await Promise.all([
      fetchCurrentScores(admin, studentId),
      downloadCandidateDocuments(admin, studentId, effectiveResumePath, effectiveLinkedinPath),
      fetchProjectLiveChecks(admin, studentId),
    ]);
    let linkedinAnalysisError = initialLinkedinError;

    // Attempt AI scoring service invocation (with or without resumeBlob)
    let review: unknown = null;
    try {
      const form = buildAnalysisFormData(
        effectiveGithubUsername,
        effectiveLeetcodeUrl,
        forceRefresh,
        {
          validResumePath,
          resumeBlob,
          resumeAnalysisError: initialResumeError,
          linkedinDownloadData,
          linkedinAnalysisError,
        },
        effectiveResumeText,
        effectiveLinkedinText,
        effectiveTargetRole,
      );
      review = await serviceRequest(`${getProfileReviewBaseUrl()}/analyze-profile`, {
        method: 'POST',
        body: form,
        timeoutMs: 60_000,
        maxRetries: 3,
      });
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : 'AI analyzer service failure';
      const isTimeout = message.toLowerCase().includes('timed out') || message.toLowerCase().includes('timeout');
      throw new AnalysisError(
        `AI analyzer failed or timed out: ${message}`,
        isTimeout ? 504 : 502,
        isTimeout ? 'AI_ANALYZER_TIMEOUT' : 'AI_ANALYZER_FAILED',
      );
    }

    const safeReview = isRecord(review) ? review : {};
    const resumeReview = isRecord(safeReview.resume_review) ? safeReview.resume_review : null;
    let githubReview = isRecord(safeReview.github_review) ? safeReview.github_review : null;
    let linkedinReview = isRecord(safeReview.linkedin_review) ? safeReview.linkedin_review : null;
    const resumeAnalysisError =
      initialResumeError && !resumeBlob && !effectiveResumeText
        ? initialResumeError
        : typeof safeReview.resume_error === 'string' && safeReview.resume_error.trim()
          ? safeReview.resume_error
          : (readReviewError(resumeReview) ?? (effectiveResumeText ? null : initialResumeError));
    let githubAnalysisError =
      typeof safeReview.github_error === 'string' && safeReview.github_error.trim()
        ? safeReview.github_error
        : readReviewError(githubReview);
    linkedinAnalysisError =
      initialLinkedinError && !linkedinDownloadData && !effectiveLinkedinText
        ? initialLinkedinError
        : typeof safeReview.linkedin_error === 'string' && safeReview.linkedin_error.trim()
          ? safeReview.linkedin_error
          : (readReviewError(linkedinReview) ?? (effectiveLinkedinText ? null : linkedinAnalysisError));
    const rawLeetcodeReview = isRecord(safeReview.leetcode_review) ? safeReview.leetcode_review : null;
    const upstreamLeetcodeError =
      typeof safeReview.leetcode_error === 'string' && safeReview.leetcode_error.trim()
        ? safeReview.leetcode_error
        : readReviewError(rawLeetcodeReview);

    const resolveGithubFallback = async (): Promise<{
      review: Record<string, unknown> | null;
      error: string | null;
    }> => {
      if (!effectiveGithubUsername) return { review: githubReview, error: githubAnalysisError };
      if (githubReview && !githubAnalysisError && readNumber(githubReview.score) > 0) {
        return { review: githubReview, error: null };
      }
      if (isGitHubNotFoundError(githubAnalysisError)) {
        return { review: null, error: githubAnalysisError };
      }

      const nextReview: Record<string, unknown> | null = githubAnalysisError ? null : githubReview;
      let nextError: string | null = githubAnalysisError;

      // 1. Retry focused GitHub microservice endpoint with timeout
      try {
        const response = await serviceRequest(
          `${getProfileReviewBaseUrl()}/review/github/${encodeURIComponent(effectiveGithubUsername)}`,
          { timeoutMs: EXTERNAL_FETCH_TIMEOUT_MS, maxRetries: 1 },
        );
        if (isRecord(response) && typeof response.score === 'number' && response.score > 0) {
          return { review: response, error: null };
        }
        if (isRecord(response) && Array.isArray(response.specific_fixes) && response.specific_fixes.length > 0) {
          const reason = String(response.specific_fixes[0]);
          if (isGitHubNotFoundError(reason)) {
            return { review: response, error: reason };
          }
          nextError = reason;
        }
      } catch (err) {
        nextError = err instanceof Error ? err.message : 'GitHub microservice request failed';
      }

      // 2. Direct GitHub REST API fallback (user + repos in parallel, AbortSignal timeout).
      // Never overwrite a previously verified deep GitHub score with a capped partial heuristic.
      if (currentScores.github > 0) {
        return {
          review: null,
          error: nextError ?? 'GitHub deep inspection unavailable; prior verified score preserved.',
        };
      }

      try {
        const ghHeaders: Record<string, string> = {
          'User-Agent': 'Placement-Readiness-Copilot',
          Accept: 'application/vnd.github.v3+json',
          ...(process.env.GITHUB_TOKEN ? { Authorization: `token ${process.env.GITHUB_TOKEN}` } : {}),
        };
        const [ghUserRes, reposRes] = await Promise.all([
          fetchWithTimeout(`https://api.github.com/users/${encodeURIComponent(effectiveGithubUsername)}`, {
            headers: ghHeaders,
            cache: 'no-store',
          }),
          fetchWithTimeout(
            `https://api.github.com/users/${encodeURIComponent(effectiveGithubUsername)}/repos?sort=updated&per_page=6`,
            {
              headers: ghHeaders,
              cache: 'no-store',
            },
          ),
        ]);

        if (ghUserRes.status === 404) {
          return { review: null, error: 'GitHub profile not found or invalid username.' };
        }
        if (ghUserRes.ok) {
          const ghUser = (await ghUserRes.json()) as Record<string, unknown>;
          const publicRepos = typeof ghUser.public_repos === 'number' ? ghUser.public_repos : 0;
          const reposInspected = reposRes.ok;
          let repos: Array<Record<string, unknown>> = [];
          if (reposInspected) {
            const parsedRepos: unknown = await reposRes.json();
            if (Array.isArray(parsedRepos)) {
              repos = parsedRepos.filter(isRecord);
            }
          }

          if (publicRepos === 0 && repos.length === 0) {
            return {
              review: {
                score: 0,
                has_pinned_repos: false,
                has_recent_commit_activity: false,
                has_committed_secrets: false,
                has_unit_tests: false,
                has_ci_cd: false,
                has_architecture_diagrams: false,
                specific_fixes: ['Add public repositories with READMEs, tests, and CI workflows.'],
              },
              error: null,
            };
          }

          const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
          const hasRecentActivity = reposInspected && repos.some((r) => {
            const updatedAt = typeof r.pushed_at === 'string' ? new Date(r.pushed_at).getTime() : 0;
            return updatedAt > ninetyDaysAgo;
          });
          const hasDescriptions = reposInspected && repos.some(
            (r) => typeof r.description === 'string' && r.description.trim().length > 15,
          );
          const hasStars = reposInspected && repos.some((r) => typeof r.stargazers_count === 'number' && r.stargazers_count > 0);

          // Cap heuristic fallback honestly at 50 because repo contents (tests/CI/diagrams/pins/secrets) were not inspected.
          let calculatedScore = 20;
          if (publicRepos >= 3) calculatedScore += 10;
          if (hasRecentActivity) calculatedScore += 10;
          if (hasDescriptions) calculatedScore += 5;
          if (hasStars) calculatedScore += 5;
          calculatedScore = Math.min(50, Math.max(0, calculatedScore));

          return {
            review: {
              score: calculatedScore,
              inspection_status: 'partial',
              unavailable_checks: [
                'pinned_repos',
                'unit_tests',
                'ci_cd',
                'architecture_diagrams',
                'secret_scan',
                ...(reposInspected ? [] : ['recent_commit_activity']),
              ],
              has_pinned_repos: false,
              has_recent_commit_activity: hasRecentActivity,
              has_committed_secrets: false,
              has_unit_tests: false,
              has_ci_cd: false,
              has_architecture_diagrams: false,
              specific_fixes: [
                'Deep repository inspection was unavailable; pinned repos, unit tests, CI workflows (.github/workflows), README architecture diagrams, and secrets were not verified.',
                ...(!reposInspected
                  ? ['Repository list could not be inspected; recent commit activity could not be verified.']
                  : hasRecentActivity
                    ? []
                    : ['Commit code to GitHub regularly within 90 days to demonstrate consistent development velocity.']),
              ],
            },
            error: null,
          };
        }
        nextError = `GitHub API returned HTTP ${ghUserRes.status}`;
      } catch (err) {
        nextError = isAbortError(err)
          ? 'GitHub API request timed out.'
          : (err instanceof Error ? err.message : 'GitHub API request failed.');
      }

      // 3. No fabricated baseline: return honest error and leave score unverified (0 or prior verified score).
      if (!nextReview || readNumber(nextReview.score) === 0) {
        nextError = nextError ?? 'GitHub profile could not be verified or external request timed out.';
      }
      return { review: nextReview, error: nextError };
    };

    const resolveLinkedinFallback = async (): Promise<{
      review: Record<string, unknown> | null;
      error: string | null;
    }> => {
      if (linkedinDownloadData && !linkedinReview) {
        try {
          const linkedinForm = new FormData();
          linkedinForm.append('file', linkedinDownloadData, 'linkedin.pdf');
          if (effectiveTargetRole) {
            linkedinForm.append('target_role', effectiveTargetRole);
          }
          const response = await serviceRequest(`${getProfileReviewBaseUrl()}/review/linkedin`, {
            method: 'POST',
            body: linkedinForm,
            timeoutMs: 15_000,
            maxRetries: 1,
          });
          return { review: isRecord(response) ? response : null, error: null };
        } catch (error) {
          return {
            review: null,
            error: error instanceof Error ? error.message : 'LinkedIn PDF verification failed.',
          };
        }
      }
      return { review: linkedinReview, error: linkedinAnalysisError };
    };

    // Run independent pillar fallbacks (GitHub, LinkedIn, LeetCode) in parallel.
    const [githubFallback, linkedinFallback, codingPractice] = await Promise.all([
      resolveGithubFallback(),
      resolveLinkedinFallback(),
      computeCodingPracticeScore(
        effectiveLeetcodeUrl,
        currentScores.coding_practice > 0 ? currentScores.coding_practice : currentScores.leetcode,
        upstreamLeetcodeError ? null : safeReview.leetcode_review,
        completedSessions,
      ),
    ]);

    const resumeError =
      resumeAnalysisError ??
      (!resumeReview && (effectiveResumePath || effectiveResumeText) ? 'Resume analysis is unavailable.' : null);
    githubReview = githubFallback.review;
    githubAnalysisError =
      githubFallback.error ??
      readReviewError(githubReview) ??
      (!githubReview && effectiveGithubUsername ? 'GitHub profile analysis is unavailable.' : null);
    linkedinReview = linkedinFallback.review;
    linkedinAnalysisError =
      linkedinFallback.error ??
      readReviewError(linkedinReview) ??
      (!linkedinReview && (effectiveLinkedinPath || effectiveLinkedinText)
        ? 'LinkedIn profile analysis is unavailable; upload a LinkedIn PDF or edit pasted LinkedIn text and retry.'
        : !linkedinReview && profile.linkedinUrl
          ? 'LinkedIn URL cannot be automatically verified; upload a LinkedIn PDF or paste LinkedIn text for review.'
          : null);
    const leetcodeError = codingPractice.review
      ? null
      : upstreamLeetcodeError ?? codingPractice.error ?? (effectiveLeetcodeUrl ? 'LeetCode profile analysis is unavailable.' : null);

    const newResumeScore = resumeReview && !resumeError ? readNumber(resumeReview.score) : null;
    const newGithubScore = githubReview && !githubAnalysisError ? readNumber(githubReview.score) : null;
    const newLinkedinScore = linkedinReview && !linkedinAnalysisError ? readNumber(linkedinReview.score) : null;
    const hasVerifiedResumeProjects = Boolean(
      resumeReview &&
      !resumeError &&
      readNumber(resumeReview.score) > 0 &&
      resumeReview.has_project_stack_and_impact === true
    );

    const mockInterviewScore = currentScores.mock_interview;
    const completedAt = new Date().toISOString();
    const nextTimestamps: PillarTimestamps = { ...priorTimestamps };
    const preservedPillars: PreservedPillarsMap = {};

    const preserveResume =
      typeof newResumeScore !== 'number' &&
      Boolean(effectiveResumePath || effectiveResumeText) &&
      currentScores.resume > 0;
    const preserveGithub =
      (typeof newGithubScore !== 'number' || newGithubScore <= 0) &&
      Boolean(effectiveGithubUsername) &&
      currentScores.github > 0;
    const preserveLinkedin =
      typeof newLinkedinScore !== 'number' &&
      Boolean(effectiveLinkedinPath || effectiveLinkedinText) &&
      currentScores.linkedin > 0;

    if (typeof newResumeScore === 'number') {
      nextTimestamps.resume = completedAt;
    } else if (preserveResume) {
      preservedPillars.resume = true;
    }
    if (typeof newGithubScore === 'number' && newGithubScore > 0) {
      nextTimestamps.github = completedAt;
    } else if (preserveGithub) {
      preservedPillars.github = true;
    }
    if (typeof newLinkedinScore === 'number') {
      nextTimestamps.linkedin = completedAt;
    } else if (preserveLinkedin) {
      preservedPillars.linkedin = true;
    }

    // Merge State: preserve untouched or failing verified categories and timestamps.
    // Zero fake passes: only real parsed/calculated scores or preserved verified scores.
    const updatedScores: ProfileScores = {
      resume: (typeof newResumeScore === 'number')
        ? newResumeScore
        : (preserveResume ? currentScores.resume : 0),

      projects: currentScores.projects > 0 ? currentScores.projects : 0,

      mock_interview: mockInterviewScore > 0 ? mockInterviewScore : 0,

      github: (typeof newGithubScore === 'number' && newGithubScore > 0)
        ? newGithubScore
        : (preserveGithub ? currentScores.github : 0),

      linkedin: (typeof newLinkedinScore === 'number')
        ? newLinkedinScore
        : (preserveLinkedin ? currentScores.linkedin : 0),

      leetcode: currentScores.leetcode > 0 ? currentScores.leetcode : (currentScores.coding_practice > 0 ? currentScores.coding_practice : 0),

      coding_practice: currentScores.coding_practice > 0 ? currentScores.coding_practice : (currentScores.leetcode > 0 ? currentScores.leetcode : 0),

      co_curricular: extractNumericScore(currentScores.co_curricular ?? (rawProfile as Record<string, unknown>)?.co_curricular),
    };

    // ──────────────────────────────────────────────────────────────────────────
    // PHASE 2: DERIVED "PROJECTS" RECALCULATION
    // Factor in actual parsed project data and prefetched live-link check results
    // ──────────────────────────────────────────────────────────────────────────
    let candidateProjects = Array.isArray(profile.projects) && profile.projects.length > 0
      ? profile.projects
      : null;

    // If candidate has no manually saved projects, take projects extracted from resume
    const extractedFromResume = Array.isArray((safeReview as Record<string, unknown>).extracted_projects) &&
      ((safeReview as Record<string, unknown>).extracted_projects as unknown[]).length > 0
      ? ((safeReview as Record<string, unknown>).extracted_projects as Array<Record<string, unknown>>)
      : null;

    let extractedProjectsToSave: typeof profile.projects | null = null;
    if (!candidateProjects && extractedFromResume) {
      candidateProjects = extractedFromResume.map((p, idx) => ({
        id: String(p.id || `proj-resume-${idx + 1}`),
        name: String(p.name || p.title || `Project ${idx + 1}`),
        title: String(p.title || p.name || `Project ${idx + 1}`),
        description: String(p.description || 'Engineering project from resume'),
        repositoryUrl: p.repositoryUrl ? String(p.repositoryUrl) : (p.repoUrl ? String(p.repoUrl) : undefined),
        repoUrl: p.repoUrl ? String(p.repoUrl) : (p.repositoryUrl ? String(p.repositoryUrl) : undefined),
        liveUrl: p.liveUrl ? String(p.liveUrl) : undefined,
      }));
      extractedProjectsToSave = candidateProjects;
    }

    const hasProjects = Array.isArray(candidateProjects || profile.projects) &&
      (candidateProjects || profile.projects).length > 0;
    let projectsScore = await computeProjectsScore(
      candidateProjects || profile.projects,
      studentId,
      admin,
      resumeReview,
      prefetchedLinkChecks,
      resumeError,
    );
    let projectsError: string | null = null;
    if (!hasProjects && resumeError && currentScores.projects > 0) {
      projectsScore = currentScores.projects;
      preservedPillars.projects = true;
      projectsError = 'Projects score preserved because resume analysis failed.';
    } else if (projectsScore > 0 || hasProjects || hasVerifiedResumeProjects) {
      nextTimestamps.projects = completedAt;
    }
    updatedScores.projects = projectsScore;

    updatedScores.coding_practice = codingPractice.score;
    updatedScores.leetcode = codingPractice.score;
    if (codingPractice.review) {
      nextTimestamps.leetcode = completedAt;
      nextTimestamps.coding_practice = completedAt;
    } else if (codingPractice.preserved) {
      preservedPillars.leetcode = true;
      preservedPillars.coding_practice = true;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // PHASE 3: MASTER READINESS CALCULATION (CANONICAL 7-CATEGORY 100-POINT MATRIX)
    // Formula: (resume * 0.25) + (projects * 0.25) + (mock * 0.20) + (github * 0.10) + (coding_practice * 0.10) + (linkedin * 0.05) + (co_curricular * 0.05)
    // Math explicitly caps LeetCode's contribution at 10 points.
    // ──────────────────────────────────────────────────────────────────────────
    const matrix = buildReadinessMatrix(updatedScores, projectsScore, {
      hasProjects,
      hasVerifiedResumeProjects,
      resumeError,
      projectsError,
      githubError: githubAnalysisError,
      githubInspectionStatus: githubReview?.inspection_status,
      linkedinError: linkedinAnalysisError,
      leetcodeError,
      lastSucceededAt: nextTimestamps,
      preservedPillars,
    });

    // Persist readiness_scores and candidate_profile_reviews in parallel.
    const finalReviewPayload: Record<string, unknown> = {
      ...(isRecord(review) ? review : {}),
      ...(resumeError
        ? { resume_review: null, resume_error: resumeError }
        : resumeReview
          ? { resume_review: resumeReview, resume_error: null }
          : {}),
      ...(githubAnalysisError
        ? { github_review: null, github_error: githubAnalysisError }
        : githubReview
          ? { github_review: githubReview, github_error: null }
          : {}),
      ...(linkedinAnalysisError
        ? { linkedin_review: null, linkedin_error: linkedinAnalysisError }
        : linkedinReview
          ? { linkedin_review: linkedinReview, linkedin_error: null }
          : {}),
      ...(codingPractice.review
        ? { leetcode_review: codingPractice.review, leetcode_error: null }
        : leetcodeError
          ? { leetcode_review: null, leetcode_error: leetcodeError }
          : {}),
      scores: updatedScores,
      last_succeeded_at: matrix.lastSucceededAt,
      preserved_pillars: matrix.preservedPillars,
      readiness_score: matrix.totalReadiness,
      total_readiness_score: matrix.totalReadiness,
    };

    const [{ error: readinessSaveError }, { error: saveError }] = await Promise.all([
      admin.from('readiness_scores').upsert({
        student_id: studentId,
        total_score: matrix.totalReadiness,
        readiness_level: matrix.readinessLevel,
        breakdown: matrix.breakdown,
        top_actions: matrix.topActions,
        raw_inputs: {
          scores: updatedScores,
          is_provisional: matrix.missingComponents.length > 0,
          missing_components: matrix.missingComponents,
          preserved_pillars: matrix.preservedPillars,
          last_succeeded_at: matrix.lastSucceededAt,
          calculation_source: 'deep_merge_v2',
        },
        algorithm_version: READINESS_ALGORITHM_VERSION,
        updated_at: completedAt,
      }, { onConflict: 'student_id' }),
      admin.from('candidate_profile_reviews').upsert({
        student_id: studentId,
        status: 'completed',
        result: finalReviewPayload,
        error_message: null,
        completed_at: completedAt,
        updated_at: completedAt,
      }, { onConflict: 'student_id' }),
    ]);

    if (readinessSaveError) {
      throw new AnalysisError('Failed to persist readiness score.', 500, 'DATABASE_ERROR');
    }

    if (saveError) {
      throw new AnalysisError('Failed to persist completed profile review.', 500, 'DATABASE_ERROR');
    }

    // Database Commit 3: keep profile snapshot (scores + newly extracted projects) in sync once (non-fatal)
    try {
      const profileSnapshot: Record<string, unknown> = {
        scores: updatedScores,
        updated_at: completedAt,
      };
      if (extractedProjectsToSave) {
        profileSnapshot.projects = extractedProjectsToSave;
      }
      const { error: profileScoreSaveError } = await admin
        .from('profiles')
        .update(profileSnapshot)
        .eq('id', studentId);

      if (profileScoreSaveError) {
        console.warn('Failed to sync scores column to profiles table, retrying with updated_at only:', profileScoreSaveError.message);
        await admin.from('profiles').update({
          ...(extractedProjectsToSave ? { projects: extractedProjectsToSave } : {}),
          updated_at: completedAt,
        }).eq('id', studentId);
      }
    } catch (profileSaveErr) {
      console.warn('Non-blocking: could not sync scores snapshot to profiles table:', profileSaveErr);
    }

    // Frontend Sync: Return complete, recalculated object
    return NextResponse.json(
      buildFinalResponsePayload(
        studentId,
        updatedScores,
        projectsScore,
        matrix,
        finalReviewPayload,
        completedAt,
        forceRefresh,
      ),
    );
  } catch (error) {
    const errorId = crypto.randomUUID();
    console.warn(`[ProfileAnalysisFailed:${errorId}]`, error);
    const message = error instanceof Error ? error.message : 'Profile analysis failed.';

    if (studentId) {
      try {
        const failedAt = new Date().toISOString();
        await admin.from('candidate_profile_reviews').upsert({
          student_id: studentId,
          status: 'failed',
          error_message: message,
          updated_at: failedAt,
        }, { onConflict: 'student_id' });
      } catch {
        // The original analysis error remains the response source of truth.
      }
    }

    return NextResponse.json({
      error: message,
      code: error instanceof AnalysisError ? error.code : 'ANALYSIS_FAILED',
      errorId,
    }, { status: error instanceof AnalysisError ? error.status : 500 });
  }
}
