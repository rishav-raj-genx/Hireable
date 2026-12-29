export type ReadinessCategory =
  | 'resume'
  | 'projects'
  | 'mock_interview'
  | 'github'
  | 'coding_practice'
  | 'linkedin'
  | 'co_curricular';

export type ReadinessLevel = 'Not ready' | 'Almost ready' | 'Placement ready';

export const READINESS_ALGORITHM_VERSION = 'v2.1.0';

interface ScoredEvidence {
  score: number;
  [key: string]: unknown;
}

export interface ReadinessProjectInput {
  name?: string;
  live_url?: string | null;
  repo_url?: string | null;
  live_link_score: number;
  code_quality_score: number;
  documentation_score: number;
  has_readme?: boolean;
  is_live?: boolean;
}

export interface ReadinessCalculationInput {
  student_id: string;
  student_name?: string;
  resume: ScoredEvidence | null;
  projects: ReadinessProjectInput[];
  interview_session_result: unknown;
  github: ScoredEvidence | null;
  coding_practice?: ScoredEvidence | null;
  linkedin: ScoredEvidence | null;
  co_curricular: ScoredEvidence | null;
}

export interface ReadinessScoresInput {
  resume?: number | null;
  projects?: number | null;
  mock_interview?: number | null;
  github?: number | null;
  coding_practice?: number | null;
  leetcode?: number | null;
  linkedin?: number | null;
  co_curricular?: number | null;
}

export interface CategoryScore {
  weight: number;
  raw_score: number;
  weighted_points: number;
  max_points: number;
  present: boolean;
}

interface ReadinessActionPayload {
  rank: number;
  category: string;
  action: string;
  potential_point_gain: number;
  description: string;
}

export interface ComputedReadinessSummary {
  algorithm_version: typeof READINESS_ALGORITHM_VERSION;
  total_score: number;
  readiness_level: ReadinessLevel;
  category_scores: Record<ReadinessCategory, CategoryScore>;
  missing_components: ReadinessCategory[];
}

export interface ReadinessCalculationResult {
  student_id: string;
  algorithm_version: string;
  total_score: number;
  is_provisional: boolean;
  missing_components: ReadinessCategory[];
  readiness_level: ReadinessLevel;
  category_scores: Record<ReadinessCategory, CategoryScore>;
  top_actions: ReadinessActionPayload[];
  is_placement_ready: boolean;
}

export const READINESS_WEIGHT_PERCENTS: Record<ReadinessCategory, number> = {
  resume: 25,
  projects: 25,
  mock_interview: 20,
  github: 10,
  coding_practice: 10,
  linkedin: 5,
  co_curricular: 5,
};

export const READINESS_WEIGHTS: Record<ReadinessCategory, number> = {
  resume: 0.25,
  projects: 0.25,
  mock_interview: 0.2,
  github: 0.1,
  coding_practice: 0.1,
  linkedin: 0.05,
  co_curricular: 0.05,
};

const WEIGHT_SCALE = 10_000;
const PERCENT_DIVISOR = 100;

const CATEGORY_LABELS: Record<ReadinessCategory, string> = {
  resume: 'Resume',
  projects: 'Projects',
  mock_interview: 'Mock Interview',
  github: 'GitHub',
  coding_practice: 'Coding Practice',
  linkedin: 'LinkedIn',
  co_curricular: 'Co-curricular',
};

const CATEGORY_ACTIONS: Record<ReadinessCategory, string> = {
  resume: 'Add quantified outcomes and role-specific keywords to your resume',
  projects: 'Add deployed projects with live links and complete documentation',
  mock_interview: 'Complete a focused AI mock interview and review the feedback',
  github: 'Pin representative repositories and improve their READMEs',
  coding_practice: 'Solve more DSA problems on LeetCode/HackerRank to improve problem-solving speed',
  linkedin: 'Align your headline, skills, and experience with your target role',
  co_curricular: 'Add verified certifications, hackathons, or leadership evidence',
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function toScaledUnits(value: number): number {
  const clamped = clampScore(value);
  const fixed = clamped.toFixed(4);
  const [intPart, fracPart = ''] = fixed.split('.');
  return Number(intPart) * WEIGHT_SCALE + Number(fracPart.padEnd(4, '0'));
}

export function roundHalfUpToInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return -roundHalfUpToInt(-value);
  const scaled = Math.floor(toScaledUnits(value) / (WEIGHT_SCALE / 10));
  return Math.floor((scaled + 5) / 10);
}

function roundHalfUpFromNumerator(numerator: number, divisor: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaledNum = numerator * factor;
  const half = Math.floor(divisor / 2);
  const rounded = Math.floor((scaledNum + half) / divisor);
  return rounded / factor;
}

export function getReadinessLevel(score: number): ReadinessLevel {
  const normalized = roundHalfUpToInt(score);
  if (normalized >= 75) return 'Placement ready';
  if (normalized >= 50) return 'Almost ready';
  return 'Not ready';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalFiniteScore(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return clampScore(value);
  return null;
}

export function computeWeightedReadiness(scores: ReadinessScoresInput): ComputedReadinessSummary {
  const codingScore =
    readOptionalFiniteScore(scores.coding_practice) ??
    readOptionalFiniteScore(scores.leetcode);

  const rawByCategory: Record<ReadinessCategory, number | null> = {
    resume: readOptionalFiniteScore(scores.resume),
    projects: readOptionalFiniteScore(scores.projects),
    mock_interview: readOptionalFiniteScore(scores.mock_interview),
    github: readOptionalFiniteScore(scores.github),
    coding_practice: codingScore,
    linkedin: readOptionalFiniteScore(scores.linkedin),
    co_curricular: readOptionalFiniteScore(scores.co_curricular),
  };

  const categories = Object.keys(READINESS_WEIGHT_PERCENTS) as ReadinessCategory[];
  const missingComponents = categories.filter((category) => {
    const val = rawByCategory[category];
    return val === null;
  });

  let totalNumerator = 0;
  const categoryScores = Object.fromEntries(categories.map((category) => {
    const rawScore = rawByCategory[category] ?? 0;
    const weightPct = READINESS_WEIGHT_PERCENTS[category];
    const weightedNumerator = toScaledUnits(rawScore) * weightPct;
    totalNumerator += weightedNumerator;
    const weightedPoints = roundHalfUpFromNumerator(weightedNumerator, WEIGHT_SCALE * PERCENT_DIVISOR, 2);

    return [category, {
      weight: READINESS_WEIGHTS[category],
      raw_score: rawScore,
      weighted_points: weightedPoints,
      max_points: weightPct,
      present: rawByCategory[category] !== null,
    }];
  })) as Record<ReadinessCategory, CategoryScore>;

  const totalScore = roundHalfUpFromNumerator(totalNumerator, WEIGHT_SCALE * PERCENT_DIVISOR, 0);
  const readinessLevel = getReadinessLevel(totalScore);

  return {
    algorithm_version: READINESS_ALGORITHM_VERSION,
    total_score: totalScore,
    readiness_level: readinessLevel,
    category_scores: categoryScores,
    missing_components: missingComponents,
  };
}

export function buildSynchronizedReadinessUpdate(
  updatedScores: Record<string, unknown>,
  existingReadiness: Record<string, unknown>,
  newMockScore: number,
  updatedAt: string,
): {
  scores: Record<string, unknown>;
  total_score: number;
  readiness_level: ReadinessLevel;
  breakdown: Record<string, unknown>;
  raw_inputs: Record<string, unknown>;
  algorithm_version: typeof READINESS_ALGORITHM_VERSION;
  updated_at: string;
} {
  const existingRawInputs = isRecord(existingReadiness.raw_inputs) ? existingReadiness.raw_inputs : {};
  const existingRawScores = isRecord(existingRawInputs.scores) ? existingRawInputs.scores : {};
  const existingBreakdown = isRecord(existingReadiness.breakdown) ? existingReadiness.breakdown : {};

  const readCategoryRaw = (key: ReadinessCategory, alias?: string): number => {
    const direct = readOptionalFiniteScore(updatedScores[key]);
    if (direct !== null) return direct;
    if (alias) {
      const aliased = readOptionalFiniteScore(updatedScores[alias]);
      if (aliased !== null) return aliased;
    }
    const rawFallback = readOptionalFiniteScore(existingRawScores[key]);
    if (rawFallback !== null) return rawFallback;
    if (alias) {
      const aliasRawFallback = readOptionalFiniteScore(existingRawScores[alias]);
      if (aliasRawFallback !== null) return aliasRawFallback;
    }
    const breakdownEntry = existingBreakdown[key];
    if (isRecord(breakdownEntry)) {
      const bVal = readOptionalFiniteScore(breakdownEntry.raw_score);
      if (bVal !== null) return bVal;
    }
    if (alias && isRecord(existingBreakdown[alias])) {
      const bAlias = readOptionalFiniteScore((existingBreakdown[alias] as Record<string, unknown>).raw_score);
      if (bAlias !== null) return bAlias;
    }
    return 0;
  };

  const codingRaw = readCategoryRaw('coding_practice', 'leetcode');
  const canonicalScores: ReadinessScoresInput = {
    resume: readCategoryRaw('resume'),
    projects: readCategoryRaw('projects'),
    mock_interview: clampScore(newMockScore),
    github: readCategoryRaw('github'),
    coding_practice: codingRaw,
    linkedin: readCategoryRaw('linkedin'),
    co_curricular: readCategoryRaw('co_curricular'),
  };

  const computed = computeWeightedReadiness(canonicalScores);
  const synchronizedScores: Record<string, unknown> = {
    ...updatedScores,
    resume: canonicalScores.resume,
    projects: canonicalScores.projects,
    mock_interview: canonicalScores.mock_interview,
    github: canonicalScores.github,
    coding_practice: canonicalScores.coding_practice,
    leetcode: canonicalScores.coding_practice,
    linkedin: canonicalScores.linkedin,
    co_curricular: canonicalScores.co_curricular,
  };

  const categories = Object.keys(READINESS_WEIGHT_PERCENTS) as ReadinessCategory[];
  const mergedBreakdown: Record<string, unknown> = { ...existingBreakdown };

  for (const category of categories) {
    const rawPrevEntry = existingBreakdown[category];
    const prevEntry: Record<string, unknown> = isRecord(rawPrevEntry) ? rawPrevEntry : {};
    const entryScore = computed.category_scores[category];
    if (category === 'mock_interview') {
      mergedBreakdown[category] = {
        ...prevEntry,
        ...entryScore,
        present: entryScore.raw_score > 0,
        status: entryScore.raw_score > 0 ? 'available' : 'unavailable',
        last_succeeded_at: entryScore.raw_score > 0 ? updatedAt : (prevEntry.last_succeeded_at ?? null),
        preserved: false,
        error: null,
      };
    } else {
      mergedBreakdown[category] = {
        ...prevEntry,
        ...entryScore,
        present: typeof prevEntry.present === 'boolean' ? prevEntry.present : entryScore.raw_score > 0,
      };
    }
  }

  mergedBreakdown.leetcode = {
    ...(isRecord(existingBreakdown.leetcode) ? existingBreakdown.leetcode : {}),
    ...computed.category_scores.coding_practice,
    present: isRecord(existingBreakdown.leetcode) && typeof existingBreakdown.leetcode.present === 'boolean'
      ? existingBreakdown.leetcode.present
      : computed.category_scores.coding_practice.raw_score > 0,
  };

  const missingComponents = categories.filter((category) => {
    const val = canonicalScores[category];
    return typeof val !== 'number' || val <= 0;
  });

  const existingLastSucceeded = isRecord(existingRawInputs.last_succeeded_at)
    ? existingRawInputs.last_succeeded_at
    : {};

  return {
    scores: synchronizedScores,
    total_score: computed.total_score,
    readiness_level: computed.readiness_level,
    breakdown: mergedBreakdown,
    raw_inputs: {
      ...existingRawInputs,
      scores: synchronizedScores,
      is_provisional: missingComponents.length > 0,
      missing_components: missingComponents,
      last_succeeded_at: {
        ...existingLastSucceeded,
        ...(canonicalScores.mock_interview && canonicalScores.mock_interview > 0
          ? { mock_interview: updatedAt }
          : {}),
      },
      calculation_source: 'unified_v2_1_0',
    },
    algorithm_version: READINESS_ALGORITHM_VERSION,
    updated_at: updatedAt,
  };
}

function readInterviewScore(value: unknown): number | null {
  if (!isRecord(value) || value.contract_version !== 'v0') return null;
  return typeof value.interview_score === 'number' && Number.isFinite(value.interview_score)
    ? clampScore(value.interview_score)
    : null;
}

function calculateProjectScore(projects: readonly ReadinessProjectInput[]): number | null {
  if (projects.length === 0) return null;
  const totalNumerator = projects.reduce((sum, project) => sum
    + toScaledUnits(project.live_link_score) * 40
    + toScaledUnits(project.code_quality_score) * 40
    + toScaledUnits(project.documentation_score) * 20, 0);
  return roundHalfUpFromNumerator(totalNumerator, projects.length * WEIGHT_SCALE * PERCENT_DIVISOR, 2);
}

export function calculateReadinessLocally(input: ReadinessCalculationInput): ReadinessCalculationResult {
  const scores: ReadinessScoresInput = {
    resume: input.resume ? clampScore(input.resume.score) : null,
    projects: calculateProjectScore(input.projects),
    mock_interview: readInterviewScore(input.interview_session_result),
    github: input.github ? clampScore(input.github.score) : null,
    coding_practice: input.coding_practice ? clampScore(input.coding_practice.score) : null,
    linkedin: input.linkedin ? clampScore(input.linkedin.score) : null,
    co_curricular: input.co_curricular ? clampScore(input.co_curricular.score) : null,
  };

  const isInterviewProvisional = isRecord(input.interview_session_result) &&
    (input.interview_session_result.is_provisional === true || input.interview_session_result.is_fallback === true);

  const computed = computeWeightedReadiness(scores);
  const categories = Object.keys(READINESS_WEIGHT_PERCENTS) as ReadinessCategory[];
  const topActions = categories
    .map((category) => ({
      category,
      potentialPointGain: roundHalfUpFromNumerator(
        toScaledUnits(100 - computed.category_scores[category].raw_score) * READINESS_WEIGHT_PERCENTS[category],
        WEIGHT_SCALE * PERCENT_DIVISOR,
        2,
      ),
    }))
    .filter(({ potentialPointGain }) => potentialPointGain > 0)
    .sort((left, right) => right.potentialPointGain - left.potentialPointGain)
    .slice(0, 5)
    .map(({ category, potentialPointGain }, index): ReadinessActionPayload => ({
      rank: index + 1,
      category: CATEGORY_LABELS[category],
      action: CATEGORY_ACTIONS[category],
      potential_point_gain: potentialPointGain,
      description: `${CATEGORY_LABELS[category]} currently contributes ${computed.category_scores[category].weighted_points} of ${READINESS_WEIGHT_PERCENTS[category]} points.`,
    }));

  return {
    student_id: input.student_id,
    algorithm_version: computed.algorithm_version,
    total_score: computed.total_score,
    is_provisional: computed.missing_components.length > 0 || isInterviewProvisional,
    missing_components: computed.missing_components,
    readiness_level: computed.readiness_level,
    category_scores: computed.category_scores,
    top_actions: topActions,
    is_placement_ready:
      computed.readiness_level === 'Placement ready' &&
      computed.missing_components.length === 0 &&
      !isInterviewProvisional,
  };
}
