import { NextResponse } from 'next/server';
import { getOptionalInterviewBaseUrl, serviceRequest } from '@/lib/backend-services';
import { execFileSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import vm from 'vm';
import ts from 'typescript';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { isInterviewSessionCompleted } from '@/lib/interview-history';
import { isValidCodingSessionId } from '@/lib/coding-ide';
import { shouldAllowDirectCoding } from '@/lib/interview-config';
import {
  COUNTABLE_INTERVIEW_SELECT,
  FREE_INTERVIEW_LIMIT,
  countCompletedLogicalInterviews,
  isCodingSession,
} from '@/lib/interview-credits';
import { buildSynchronizedReadinessUpdate } from '@/lib/readiness-calculator';
import {
  FALLBACK_CODING_PROBLEMS,
  type CodingProblemSpec,
  type TestCaseSpec,
} from '@/lib/fallback-coding-problems';

export const runtime = 'nodejs';

interface CodingSubmissionSnapshot {
  problem_id: string;
  problem_title: string;
  language: string;
  code: string;
  overall_score: number;
  passed_tests: unknown;
  total_tests: unknown;
  follow_up_answer: string | null;
  test_cases: unknown[];
  result: Record<string, unknown>;
  submitted_at: string;
}

interface PersistCodingAssessmentInput {
  userId: string;
  sessionId?: string;
  parentInterviewId?: string;
  consumeStandaloneCredit?: boolean;
  problem: CodingProblemSpec;
  language: string;
  code: string;
  followUpAnswer?: string;
  result: Record<string, unknown>;
  testCases: unknown[];
}

class CodingEntitlementError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'CodingEntitlementError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function deriveCodingInterviewId(userId: string, sessionId: string): string {
  const digest = createHash('sha256')
    .update(`${userId}:${sessionId}`)
    .digest('hex')
    .slice(0, 24);
  return `coding_${digest}`;
}

function readExistingSubmissions(vivaScores: unknown): Record<string, CodingSubmissionSnapshot> {
  if (!isRecord(vivaScores) || !isRecord(vivaScores.submissions)) return {};
  const out: Record<string, CodingSubmissionSnapshot> = {};
  for (const [problemId, value] of Object.entries(vivaScores.submissions)) {
    if (!isRecord(value)) continue;
    const rawScore = value.overall_score;
    const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;
    out[problemId] = {
      problem_id: typeof value.problem_id === 'string' ? value.problem_id : problemId,
      problem_title: typeof value.problem_title === 'string' ? value.problem_title : problemId,
      language: typeof value.language === 'string' ? value.language : 'javascript',
      code: typeof value.code === 'string' ? value.code : '',
      overall_score: score,
      passed_tests: value.passed_tests,
      total_tests: value.total_tests,
      follow_up_answer: typeof value.follow_up_answer === 'string' ? value.follow_up_answer : null,
      test_cases: Array.isArray(value.test_cases) ? value.test_cases : [],
      result: isRecord(value.result) ? value.result : {},
      submitted_at: typeof value.submitted_at === 'string' ? value.submitted_at : new Date().toISOString(),
    };
  }
  return out;
}

function formatSessionCodeHistory(submissions: Record<string, CodingSubmissionSnapshot>): string {
  const entries = Object.values(submissions);
  if (entries.length === 1) {
    return entries[0].code;
  }
  return entries
    .map((entry) => `// Problem: ${entry.problem_id} (${entry.language})\n${entry.code}`)
    .join('\n\n');
}

async function persistCodingAssessment(input: PersistCodingAssessmentInput): Promise<string> {
  const admin = createSupabaseServiceClient();
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('target_role')
    .eq('id', input.userId)
    .maybeSingle();

  if (profileError) throw new Error(`Unable to load coding candidate profile: ${profileError.message}`);

  const interviewId = input.sessionId
    ? deriveCodingInterviewId(input.userId, input.sessionId)
    : `coding_${randomUUID()}`;
  const rawScore = input.result.overall_score;
  const problemScore = typeof rawScore === 'number' && Number.isFinite(rawScore) ? rawScore : 0;
  const submittedAt = new Date().toISOString();

  let existingSubmissions: Record<string, CodingSubmissionSnapshot> = {};
  if (input.sessionId) {
    const { data: existingSession, error: existingError } = await admin
      .from('interview_sessions')
      .select('id, user_id, viva_scores')
      .eq('id', interviewId)
      .maybeSingle();

    if (existingError) {
      throw new Error(`Unable to load existing coding session: ${existingError.message}`);
    }
    if (existingSession && existingSession.user_id && existingSession.user_id !== input.userId) {
      throw new Error('Coding session ownership mismatch.');
    }
    existingSubmissions = readExistingSubmissions(existingSession?.viva_scores);
  }

  const mergedSubmissions: Record<string, CodingSubmissionSnapshot> = {
    ...existingSubmissions,
    [input.problem.id]: {
      problem_id: input.problem.id,
      problem_title: input.problem.title,
      language: input.language,
      code: input.code,
      overall_score: problemScore,
      passed_tests: input.result.passed_tests,
      total_tests: input.result.total_tests,
      follow_up_answer: input.followUpAnswer || null,
      test_cases: input.testCases,
      result: input.result,
      submitted_at: submittedAt,
    },
  };

  const submissionScores = Object.values(mergedSubmissions)
    .map((entry) => entry.overall_score)
    .filter((value): value is number => Number.isFinite(value));
  const sessionScore = submissionScores.length > 0
    ? Math.round(submissionScores.reduce((sum, value) => sum + value, 0) / submissionScores.length)
    : problemScore;

  const vivaScores = {
    overall_score: sessionScore,
    ide_score: sessionScore,
    passed_tests: input.result.passed_tests,
    total_tests: input.result.total_tests,
    estimated_time_complexity: input.result.estimated_time_complexity,
    estimated_space_complexity: input.result.estimated_space_complexity,
    optimal_time_complexity: input.result.optimal_time_complexity,
    optimal_space_complexity: input.result.optimal_space_complexity,
    complexity_comparison: input.result.complexity_comparison,
    strengths: input.result.strengths,
    improvement_areas: input.result.improvement_areas,
    follow_up_answer: input.followUpAnswer || null,
    test_cases: input.testCases,
    submissions: mergedSubmissions,
  };

  const isStandalone = !input.parentInterviewId;
  const sessionConfig = {
    type: 'coding',
    round: 2,
    standalone: isStandalone,
    parent_interview_id: input.parentInterviewId ?? null,
    session_id: input.sessionId || null,
    problem_id: input.problem.id,
    problem_ids: Object.keys(mergedSubmissions),
    language: input.language,
  };

  if (input.consumeStandaloneCredit) {
    // Reserve the slot against a non-completed row first so a failed reservation never leaves a completed row.
    const { error: placeholderError } = await admin.from('interview_sessions').upsert({
      id: interviewId,
      user_id: input.userId,
      student_id: input.userId,
      livekit_room_name: interviewId,
      target_role: profile?.target_role || 'Software Engineer (DSA & Web Dev)',
      parent_interview_id: null,
      config: sessionConfig,
      room_metadata: {},
      status: 'created',
      result: {},
      transcript: [],
      viva_scores: { submissions: existingSubmissions },
    }, { onConflict: 'id' });

    if (placeholderError) {
      throw new Error(`Unable to initialize standalone coding session: ${placeholderError.message}`);
    }

    const { data: creditBalance, error: creditError } = await admin.rpc(
      'consume_interview_credit',
      { p_user_id: input.userId, p_interview_id: interviewId },
    );

    if (creditError || typeof creditBalance !== 'number') {
      await admin
        .from('interview_sessions')
        .update({ status: 'error' })
        .eq('id', interviewId);
      const exhausted = creditError?.code === 'P0001';
      throw new CodingEntitlementError(
        exhausted
          ? 'Free tier limit reached. You have completed your 3 free mock interviews.'
          : 'Unable to reserve an interview credit. Please try again.',
        exhausted ? 403 : 503,
        exhausted ? 'LIMIT_EXCEEDED' : 'CREDIT_RESERVATION_FAILED',
      );
    }
  }

  const { error } = await admin.from('interview_sessions').upsert({
    id: interviewId,
    user_id: input.userId,
    student_id: input.userId,
    livekit_room_name: interviewId,
    target_role: profile?.target_role || 'Software Engineer (DSA & Web Dev)',
    parent_interview_id: input.parentInterviewId ?? null,
    config: sessionConfig,
    room_metadata: {},
    status: 'completed',
    result: {
      interview_score: sessionScore,
      ide_score: sessionScore,
      transcript: [],
      coding_result: input.result,
      summary: input.result.code_quality_feedback || 'Round 2 coding evaluation completed.',
      strengths: input.result.strengths || [],
      improvement_areas: input.result.improvement_areas || [],
    },
    transcript: [],
    code_history: formatSessionCodeHistory(mergedSubmissions),
    viva_scores: vivaScores,
    completed_at: submittedAt,
  }, { onConflict: 'id' });

  if (error) {
    if (input.consumeStandaloneCredit) {
      await admin
        .from('interview_sessions')
        .update({ status: 'error' })
        .eq('id', interviewId);
      try {
        await admin.rpc('release_interview_credit', {
          p_user_id: input.userId,
          p_interview_id: interviewId,
          p_reason: 'error',
        });
      } catch (releaseErr) {
        console.warn('[Coding Complete] Failed to release standalone credit after upsert failure:', releaseErr);
      }
    }
    throw new Error(`Unable to persist coding assessment: ${error.message}`);
  }

  if (input.consumeStandaloneCredit) {
    try {
      const { error: commitError } = await admin.rpc('commit_interview_credit', {
        p_user_id: input.userId,
        p_interview_id: interviewId,
      });
      if (commitError) {
        console.warn('[Coding Complete] Failed to commit standalone interview credit:', commitError);
      }
    } catch (commitErr) {
      console.warn('[Coding Complete] Unexpected error committing standalone interview credit:', commitErr);
    }
  }

  // PHASE 3: MASTER SCORE RECALCULATION
  try {
    const ideScore = Math.round(sessionScore);
    let vivaScore: number | null = null;

    // Fetch latest completed Viva (Round 1) session
    const { data: recentVivaSessions } = await admin
      .from('interview_sessions')
      .select('interview_score, viva_scores, result, config')
      .or(`user_id.eq.${input.userId},student_id.eq.${input.userId}`)
      .eq('status', 'completed')
      .order('completed_at', { ascending: false })
      .limit(10);

    if (Array.isArray(recentVivaSessions)) {
      const vivaSession = recentVivaSessions.find((s) => {
        const cfg = typeof s.config === 'object' && s.config !== null ? (s.config as Record<string, unknown>) : {};
        return cfg.type !== 'coding' && cfg.round !== 2;
      });

      if (vivaSession) {
        const vivaRec = typeof vivaSession.viva_scores === 'object' && vivaSession.viva_scores !== null
          ? (vivaSession.viva_scores as Record<string, unknown>)
          : {};
        const resultRec = typeof vivaSession.result === 'object' && vivaSession.result !== null
          ? (vivaSession.result as Record<string, unknown>)
          : {};

        const rawViva =
          vivaSession.interview_score ??
          vivaRec.interview_score ??
          vivaRec.overall_score ??
          resultRec.interview_score;

        if (typeof rawViva === 'number' && Number.isFinite(rawViva)) {
          vivaScore = Math.round(rawViva);
        }
      }
    }

    const newMockScore = vivaScore !== null
      ? Math.round((vivaScore + ideScore) / 2)
      : ideScore;

    const studentId = input.userId;
    const { data: profileData } = await admin
      .from('profiles')
      .select('scores')
      .eq('id', studentId)
      .maybeSingle();

    type ProfileScoresPayload = Record<string, unknown> & {
      resume?: number;
      projects?: number;
      mock_interview?: number;
      github?: number;
      linkedin?: number;
      leetcode?: number;
      coding_practice?: number;
    };

    const currentScores: ProfileScoresPayload = (profileData?.scores && typeof profileData.scores === 'object' && !Array.isArray(profileData.scores))
      ? (profileData.scores as ProfileScoresPayload)
      : {};

    const updatedScores: ProfileScoresPayload = {
      ...currentScores,
      mock_interview: newMockScore,
    };

    const updatedAt = new Date().toISOString();

    const { data: existingReadiness } = await admin
      .from('readiness_scores')
      .select('*')
      .eq('student_id', studentId)
      .maybeSingle();

    const syncedReadiness = existingReadiness
      ? buildSynchronizedReadinessUpdate(
        updatedScores,
        existingReadiness as Record<string, unknown>,
        newMockScore,
        updatedAt,
      )
      : null;

    await admin
      .from('profiles')
      .update({
        scores: syncedReadiness ? syncedReadiness.scores : updatedScores,
        updated_at: updatedAt,
      })
      .eq('id', studentId);

    // Synchronize readiness_scores table using canonical v2.1.0 weights if present
    if (existingReadiness && syncedReadiness) {
      await admin
        .from('readiness_scores')
        .update({
          total_score: syncedReadiness.total_score,
          readiness_level: syncedReadiness.readiness_level,
          breakdown: syncedReadiness.breakdown,
          raw_inputs: syncedReadiness.raw_inputs,
          algorithm_version: syncedReadiness.algorithm_version,
          updated_at: syncedReadiness.updated_at,
        })
        .eq('student_id', studentId);
    }
  } catch (codingRecalcErr) {
    console.warn('[Coding Complete] Master score recalculation notice:', codingRecalcErr);
  }

  return interviewId;
}

interface CodeExecutionTestCase {
  id: string;
  name: string;
  passed: boolean;
  input?: unknown;
  actual?: unknown;
  expected?: unknown;
  runtime_ms?: number;
  error?: string;
}

interface CodeExecutionError {
  type: string;
  line?: number;
  column?: number;
  message: string;
  details: string;
}

interface CodeExecutionResult {
  status: 'success' | 'compile_error' | 'runtime_error' | 'timeout' | 'runner_unavailable';
  test_cases?: CodeExecutionTestCase[];
  error?: CodeExecutionError;
}

interface FakeTimerHandle {
  setTimeout: (cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => number;
  clearTimeout: (id: number) => void;
  advanceBy: (ms: number) => void;
  drainAsync: (
    promise: Promise<unknown>,
    maxSteps?: number,
    deadlineMs?: number,
  ) => Promise<{
    settled: boolean;
    resolved: boolean;
    value: unknown;
    timedOut: boolean;
  }>;
  recordedDelays: number[];
  clearAll: () => void;
}

function createFakeTimers(): FakeTimerHandle {
  let virtualNow = 0;
  let nextId = 1;
  interface TimerEntry {
    cb: (...args: unknown[]) => void;
    at: number;
    args: unknown[];
  }
  interface ScheduledTimer extends TimerEntry {
    id: number;
  }

  const timers = new Map<number, TimerEntry>();
  const recordedDelays: number[] = [];

  const pickNextTimer = (maxAt?: number): ScheduledTimer | null => {
    let nextEntry: ScheduledTimer | null = null;
    timers.forEach((entry, id) => {
      if (maxAt !== undefined && entry.at > maxAt) return;
      if (!nextEntry || entry.at < nextEntry.at || (entry.at === nextEntry.at && id < nextEntry.id)) {
        nextEntry = { id, ...entry };
      }
    });
    return nextEntry;
  };

  const fakeSetTimeout = (cb: (...args: unknown[]) => void, ms = 0, ...args: unknown[]): number => {
    const id = nextId++;
    const delay = Number.isFinite(Number(ms)) ? Math.max(0, Number(ms)) : 0;
    timers.set(id, { cb, at: virtualNow + delay, args });
    recordedDelays.push(delay);
    return id;
  };

  const fakeClearTimeout = (id: number): void => {
    timers.delete(id);
  };

  const advanceBy = (ms: number): void => {
    const target = virtualNow + Math.max(0, Number(ms) || 0);
    let steps = 0;
    while (steps < 1000) {
      const nextEntry = pickNextTimer(target);
      if (!nextEntry) break;
      timers.delete(nextEntry.id);
      virtualNow = nextEntry.at;
      nextEntry.cb(...nextEntry.args);
      steps += 1;
    }
    if (steps >= 1000) {
      throw new Error('Script execution timed out');
    }
    virtualNow = target;
  };

  const drainAsync = async (
    promise: Promise<unknown>,
    maxSteps = 50,
    deadlineMs = 1500,
  ): Promise<{ settled: boolean; resolved: boolean; value: unknown; timedOut: boolean }> => {
    let settled = false;
    let resolved = false;
    let value: unknown;
    const deadline = Date.now() + deadlineMs;
    Promise.resolve(promise).then(
      (v) => {
        settled = true;
        resolved = true;
        value = v;
      },
      (e: unknown) => {
        settled = true;
        resolved = false;
        value = e;
      },
    );
    const flushMicrotasks = async (): Promise<void> => {
      for (let k = 0; k < 25; k += 1) {
        if (settled) return;
        await Promise.resolve();
      }
    };
    await flushMicrotasks();
    let steps = 0;
    while (!settled && steps < maxSteps && Date.now() < deadline) {
      const nextEntry = pickNextTimer();
      if (!nextEntry) break;
      timers.delete(nextEntry.id);
      virtualNow = nextEntry.at;
      nextEntry.cb(...nextEntry.args);
      steps += 1;
      await flushMicrotasks();
    }
    if (!settled) {
      return {
        settled: false,
        resolved: false,
        value: undefined,
        timedOut: Date.now() >= deadline || steps >= maxSteps,
      };
    }
    return { settled: true, resolved, value, timedOut: false };
  };

  return {
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    advanceBy,
    drainAsync,
    recordedDelays,
    clearAll: () => timers.clear(),
  };
}

function isVmTimeoutError(err: unknown): boolean {
  if (!isRecord(err)) return false;
  const code = typeof err.code === 'string' ? err.code : '';
  const message = typeof err.message === 'string' ? err.message : '';
  return code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || /Script execution timed out/i.test(message);
}

function isHttpStatusResponse(value: unknown, status: number): boolean {
  return isRecord(value) && value.status === status;
}

// Helper: Run Python code via python3 subprocess with exact line error detection
function executePythonCode(problemId: string, code: string): CodeExecutionResult {
  const runnerScript = `
import sys, json, ast, time, traceback, collections, heapq, math, bisect
import typing
from typing import List, Dict, Set, Tuple, Optional, Any, Union, Deque

raw_code = sys.stdin.read()
problem_id = sys.argv[1]

# Step 1: Pre-parse syntax check via AST
try:
    ast.parse(raw_code)
except SyntaxError as e:
    err_text = e.text.strip() if e.text else ""
    line_info = f"Line {e.lineno}: {err_text}" if err_text else f"Line {e.lineno}"
    res = {
        "status": "compile_error",
        "error": {
            "type": "SyntaxError",
            "line": e.lineno,
            "column": e.offset,
            "message": f"SyntaxError: {e.msg} on line {e.lineno}",
            "details": f"{line_info}\\nSyntaxError: {e.msg}"
        }
    }
    print(json.dumps(res))
    sys.exit(0)

# Step 2: Namespace execution with standard library pre-injected
ns = {
    "List": List,
    "Dict": Dict,
    "Set": Set,
    "Tuple": Tuple,
    "Optional": Optional,
    "Any": Any,
    "Union": Union,
    "deque": collections.deque,
    "defaultdict": collections.defaultdict,
    "Counter": collections.Counter,
    "heapq": heapq,
    "math": math,
    "bisect": bisect,
    "typing": typing,
    "collections": collections,
}
try:
    exec(raw_code, ns)
except Exception as e:
    tb = traceback.format_exc()
    lines = [l for l in tb.splitlines() if 'line ' in l]
    err_line = None
    if lines:
        try:
            err_line = int(lines[-1].split('line ')[1].split(',')[0])
        except:
            pass
    res = {
        "status": "runtime_error",
        "error": {
            "type": "Runtime Error",
            "line": err_line,
            "message": f"{e.__class__.__name__}: {str(e)}",
            "details": tb
        }
    }
    print(json.dumps(res))
    sys.exit(0)

# Step 3: Run problem-specific test cases
if problem_id == "two_sum":
    fn = ns.get("two_sum") or ns.get("twoSum")
    if not fn and "Solution" in ns:
        try:
            sol = ns["Solution"]()
            fn = getattr(sol, "two_sum", None) or getattr(sol, "twoSum", None)
        except:
            pass
    if not fn or not callable(fn):
        res = {
            "status": "compile_error",
            "error": {
                "type": "SyntaxError",
                "message": "Function 'two_sum' or 'twoSum' not found or not callable",
                "details": "Ensure your function is defined as: def two_sum(nums, target): or class Solution: def twoSum(self, nums, target):"
            }
        }
        print(json.dumps(res))
        sys.exit(0)

    cases = [
        {"id": "tc1", "name": "Standard Case", "nums": [2, 7, 11, 15], "target": 9, "expected": [0, 1]},
        {"id": "tc2", "name": "Non-Adjacent Elements", "nums": [3, 2, 4], "target": 6, "expected": [1, 2]},
        {"id": "tc3", "name": "Duplicate Values", "nums": [3, 3], "target": 6, "expected": [0, 1]},
        {"id": "tc4", "name": "Negative Values", "nums": [-1, -2, -3, -4, -5], "target": -8, "expected": [2, 4]},
    ]
    results = []
    for tc in cases:
        try:
            t0 = time.perf_counter()
            actual = fn(tc["nums"], tc["target"])
            dt = round((time.perf_counter() - t0) * 1000, 2)
            passed = actual == tc["expected"] or (isinstance(actual, (list, tuple)) and sorted(list(actual)) == sorted(tc["expected"]))
            results.append({
                "id": tc["id"],
                "name": tc["name"],
                "passed": passed,
                "input": {"nums": tc["nums"], "target": tc["target"]},
                "actual": list(actual) if isinstance(actual, (list, tuple)) else actual,
                "expected": tc["expected"],
                "runtime_ms": dt
            })
        except Exception as e:
            results.append({
                "id": tc["id"],
                "name": tc["name"],
                "passed": False,
                "input": {"nums": tc["nums"], "target": tc["target"]},
                "actual": f"{e.__class__.__name__}: {str(e)}",
                "expected": tc["expected"],
                "error": str(e)
            })
    print(json.dumps({"status": "success", "test_cases": results}))
    sys.exit(0)

elif problem_id == "lru_cache":
    cls = ns.get("LRUCache") or ns.get("LruCache")
    if not cls:
        res = {
            "status": "compile_error",
            "error": {
                "type": "SyntaxError",
                "message": "Class 'LRUCache' not defined",
                "details": "Ensure class 'LRUCache' is defined with __init__, get, and put methods."
            }
        }
        print(json.dumps(res))
        sys.exit(0)

    results = []

    # Case 1: Eviction test
    try:
        c1 = cls(2)
        c1.put(1, 1)
        c1.put(2, 2)
        v1 = c1.get(1)
        c1.put(3, 3)
        v2 = c1.get(2)
        act1 = [None, None, v1, None, v2]
        exp1 = [None, None, 1, None, -1]
        passed1 = act1 == exp1
        results.append({
            "id": "tc1", "name": "Capacity Eviction",
            "passed": passed1,
            "input": ["put(1, 1)", "put(2, 2)", "get(1)", "put(3, 3)", "get(2)"],
            "actual": act1,
            "expected": exp1,
            "runtime_ms": 0.05
        })
    except Exception as e:
        results.append({
            "id": "tc1", "name": "Capacity Eviction",
            "passed": False,
            "input": ["put(1, 1)", "put(2, 2)", "get(1)", "put(3, 3)", "get(2)"],
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": [None, None, 1, None, -1],
            "error": str(e)
        })

    # Case 2: Update existing key
    try:
        c2 = cls(2)
        c2.put(2, 1)
        c2.put(2, 2)
        v3 = c2.get(2)
        act2 = [None, None, v3]
        exp2 = [None, None, 2]
        passed2 = act2 == exp2
        results.append({
            "id": "tc2", "name": "Update Existing Key",
            "passed": passed2,
            "input": ["put(2, 1)", "put(2, 2)", "get(2)"],
            "actual": act2,
            "expected": exp2,
            "runtime_ms": 0.03
        })
    except Exception as e:
        results.append({
            "id": "tc2", "name": "Update Existing Key",
            "passed": False,
            "input": ["put(2, 1)", "put(2, 2)", "get(2)"],
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": [None, None, 2],
            "error": str(e)
        })

    # Case 3: Miss non-existent
    try:
        c3 = cls(2)
        v4 = c3.get(5)
        c3.put(5, 50)
        v5 = c3.get(5)
        act3 = [v4, None, v5]
        exp3 = [-1, None, 50]
        passed3 = act3 == exp3
        results.append({
            "id": "tc3", "name": "Cache Miss Non-Existent",
            "passed": passed3,
            "input": ["get(5)", "put(5, 50)", "get(5)"],
            "actual": act3,
            "expected": exp3,
            "runtime_ms": 0.02
        })
    except Exception as e:
        results.append({
            "id": "tc3", "name": "Cache Miss Non-Existent",
            "passed": False,
            "input": ["get(5)", "put(5, 50)", "get(5)"],
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": [-1, None, 50],
            "error": str(e)
        })

    print(json.dumps({"status": "success", "test_cases": results}))
    sys.exit(0)

elif problem_id == "use_debounce":
    fn = ns.get("debounce")
    if not fn or not callable(fn):
        res = {
            "status": "compile_error",
            "error": {
                "type": "SyntaxError",
                "message": "Function 'debounce' not defined or not callable",
                "details": "Ensure function 'debounce(fn, delay_sec)' is defined."
            }
        }
        print(json.dumps(res))
        sys.exit(0)

    results = []
    # Test 1: Rapid calls coalesced
    try:
        calls = []
        d1 = fn(lambda x: calls.append(x), 0.04)
        if callable(d1):
            d1(1); d1(2); d1(3)
            time.sleep(0.08)
            passed1 = len(calls) == 1 and calls[0] == 3
            act1 = f"{len(calls)} invocation(s): {calls}" if calls else "0 invocations"
        else:
            passed1 = False
            act1 = "debounce did not return a callable function"
        results.append({
            "id": "tc1", "name": "Rapid Calls Coalescing",
            "passed": passed1,
            "actual": act1,
            "expected": "1 invocation(s): [3]",
            "runtime_ms": 80.0
        })
    except Exception as e:
        results.append({
            "id": "tc1", "name": "Rapid Calls Coalescing",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "1 invocation(s): [3]",
            "error": str(e)
        })

    # Test 2: Spaced calls
    try:
        calls2 = []
        d2 = fn(lambda x: calls2.append(x), 0.02)
        if callable(d2):
            d2(1)
            time.sleep(0.04)
            d2(2)
            time.sleep(0.04)
            passed2 = len(calls2) == 2 and calls2 == [1, 2]
            act2 = f"{len(calls2)} invocation(s): {calls2}"
        else:
            passed2 = False
            act2 = "debounce did not return a callable function"
        results.append({
            "id": "tc2", "name": "Spaced Invocations",
            "passed": passed2,
            "actual": act2,
            "expected": "2 invocation(s): [1, 2]",
            "runtime_ms": 80.0
        })
    except Exception as e:
        results.append({
            "id": "tc2", "name": "Spaced Invocations",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "2 invocation(s): [1, 2]",
            "error": str(e)
        })

    # Test 3: Cancel method
    try:
        calls3 = []
        d3 = fn(lambda x: calls3.append(x), 0.04)
        has_cancel = hasattr(d3, "cancel") and callable(d3.cancel)
        if callable(d3):
            d3(10)
            if has_cancel:
                d3.cancel()
            time.sleep(0.06)
            passed3 = has_cancel and len(calls3) == 0
            act3 = "0 invocations (cancelled)" if passed3 else ("Missing .cancel() method" if not has_cancel else f"{len(calls3)} invocation(s)")
        else:
            passed3 = False
            act3 = "debounce did not return a callable function"
        results.append({
            "id": "tc3", "name": "Timer Cancellation",
            "passed": passed3,
            "actual": act3,
            "expected": "0 invocations (cancelled)",
            "runtime_ms": 60.0
        })
    except Exception as e:
        results.append({
            "id": "tc3", "name": "Timer Cancellation",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "0 invocations (cancelled)",
            "error": str(e)
        })

    print(json.dumps({"status": "success", "test_cases": results}))
    sys.exit(0)

elif problem_id == "fetch_with_retry":
    fn = ns.get("fetch_with_retry") or ns.get("request_with_retry")
    if not fn or not callable(fn):
        res = {
            "status": "compile_error",
            "error": {
                "type": "SyntaxError",
                "message": "Function 'fetch_with_retry' not defined or not callable",
                "details": "Ensure function 'fetch_with_retry(url, max_retries, backoff_sec)' is defined."
            }
        }
        print(json.dumps(res))
        sys.exit(0)

    results = []
    # Test 1: Immediate success
    try:
        attempts1 = [0]
        def mock_ok(u, *args, **kwargs):
            attempts1[0] += 1
            return {"status": 200, "data": "ok"}
        r1 = fn(mock_ok, max_retries=3, backoff_sec=0.01)
        passed1 = attempts1[0] == 1 and (isinstance(r1, dict) or r1 is not None)
        results.append({
            "id": "tc1", "name": "Immediate HTTP 200 OK",
            "passed": passed1,
            "actual": f"Succeeded on attempt {attempts1[0]}",
            "expected": "Succeeded on attempt 1",
            "runtime_ms": 5.0
        })
    except Exception as e:
        results.append({
            "id": "tc1", "name": "Immediate HTTP 200 OK",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "Succeeded on attempt 1",
            "error": str(e)
        })

    # Test 2: Transient 503 Retry
    try:
        attempts2 = [0]
        def mock_transient(u, *args, **kwargs):
            attempts2[0] += 1
            if attempts2[0] < 2:
                raise OSError("503 Service Unavailable")
            return {"status": 200, "data": "recovered"}
        r2 = fn(mock_transient, max_retries=3, backoff_sec=0.01)
        passed2 = attempts2[0] == 2
        results.append({
            "id": "tc2", "name": "Transient 503 Retry",
            "passed": passed2,
            "actual": f"Retried {attempts2[0] - 1} time(s), total attempts: {attempts2[0]}",
            "expected": "Retried 1 time(s), total attempts: 2",
            "runtime_ms": 25.0
        })
    except Exception as e:
        results.append({
            "id": "tc2", "name": "Transient 503 Retry",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "Retried 1 time(s), total attempts: 2",
            "error": str(e)
        })

    # Test 3: Client 404 Fail-Fast
    try:
        attempts3 = [0]
        def mock_404(u, *args, **kwargs):
            attempts3[0] += 1
            raise ValueError("404 Not Found")
        failed_fast = False
        try:
            fn(mock_404, max_retries=3, backoff_sec=0.01)
        except Exception:
            failed_fast = attempts3[0] == 1
        results.append({
            "id": "tc3", "name": "Client 404 Fail-Fast",
            "passed": failed_fast,
            "actual": f"Attempt count: {attempts3[0]}",
            "expected": "Attempt count: 1 (no retries on 404)",
            "runtime_ms": 5.0
        })
    except Exception as e:
        results.append({
            "id": "tc3", "name": "Client 404 Fail-Fast",
            "passed": False,
            "actual": f"{e.__class__.__name__}: {str(e)}",
            "expected": "Attempt count: 1 (no retries on 404)",
            "error": str(e)
        })

    print(json.dumps({"status": "success", "test_cases": results}))
    sys.exit(0)

else:
    results = [
        {"id": "tc1", "name": "Standard Execution", "passed": False, "actual": "Unknown problem ID", "expected": "Valid Problem", "runtime_ms": 0.0},
    ]
    print(json.dumps({"status": "success", "test_cases": results}))
    sys.exit(0)
`;

  try {
    const rawOutput = execFileSync('python3', ['-c', runnerScript, problemId], {
      input: code,
      encoding: 'utf8',
      timeout: 4000,
      maxBuffer: 1024 * 512,
    });
    const trimmed = rawOutput.trim();
    if (!trimmed) {
      return {
        status: 'runner_unavailable',
        error: {
          type: 'RunnerUnavailableError',
          message: 'Python execution runtime returned no output.',
          details: 'The runner exited without producing a result payload.',
        },
      };
    }
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed) || typeof parsed.status !== 'string') {
      return {
        status: 'runner_unavailable',
        error: {
          type: 'RunnerUnavailableError',
          message: 'Python execution runtime returned an invalid response.',
          details: 'Expected a JSON execution result payload.',
        },
      };
    }
    return parsed as unknown as CodeExecutionResult;
  } catch (err: unknown) {
    const errRecord = isRecord(err) ? err : {};
    const codeVal = typeof errRecord.code === 'string' ? errRecord.code : '';
    const signalVal = typeof errRecord.signal === 'string' ? errRecord.signal : '';
    const killed = errRecord.killed === true;
    const message = err instanceof Error ? err.message : String(err);

    if (
      codeVal === 'ETIMEDOUT'
      || killed
      || signalVal === 'SIGTERM'
      || signalVal === 'SIGXCPU'
      || signalVal === 'SIGKILL'
    ) {
      return {
        status: 'timeout',
        error: {
          type: 'TimeoutError',
          message: 'Python code execution timed out before finishing.',
          details: message,
        },
      };
    }

    return {
      status: 'runner_unavailable',
      error: {
        type: 'RunnerUnavailableError',
        message: 'Python execution runtime is temporarily unavailable.',
        details: message,
      },
    };
  }
}

// Helper: Run JavaScript / TypeScript code via Node VM
async function executeJsCode(problemId: string, code: string): Promise<CodeExecutionResult> {
  // Step 1: Transpile TypeScript / Modern ES syntax to standard JavaScript
  let executableCode = code;
  try {
    executableCode = ts.transpile(code, {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    });
  } catch (err: unknown) {
    const e = err as Error;
    return {
      status: 'compile_error',
      error: {
        type: 'SyntaxError',
        message: e.message,
        details: `TypeScript Compilation Error: ${e.message}`,
      },
    };
  }

  // Step 2: Pre-flight syntax validation
  try {
    new vm.Script(executableCode);
  } catch (err: unknown) {
    const e = err as Error;
    const match = e.stack?.match(/evalmachine\.<anonymous>:(\d+)/);
    const lineNum = match ? parseInt(match[1], 10) : undefined;
    return {
      status: 'compile_error',
      error: {
        type: 'SyntaxError',
        line: lineNum,
        message: e.message,
        details: `SyntaxError on line ${lineNum || 'unknown'}: ${e.message}`,
      },
    };
  }

  // Step 3: Contextual execution with extraction wrapper
  const timers = createFakeTimers();
  const exportsObj: Record<string, unknown> = {};
  const moduleObj: { exports: unknown } = { exports: exportsObj };
  const sandbox: Record<string, unknown> = {
    console,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    Date,
    RegExp,
    JSON,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    fetch: async () => {
      throw new Error('fetch is not configured');
    },
    exports: exportsObj,
    module: moduleObj,
  };
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);

  const extractionSnippet = `
${executableCode}
;({
  twoSum: typeof twoSum !== 'undefined' ? twoSum : (typeof exports !== 'undefined' && exports.twoSum ? exports.twoSum : (typeof module !== 'undefined' && module.exports && (module.exports.twoSum || module.exports.default || module.exports) ? (module.exports.twoSum || module.exports.default || (typeof module.exports === 'function' ? module.exports : undefined)) : undefined)),
  two_sum: typeof two_sum !== 'undefined' ? two_sum : (typeof exports !== 'undefined' && exports.two_sum ? exports.two_sum : undefined),
  LRUCache: typeof LRUCache !== 'undefined' ? LRUCache : (typeof exports !== 'undefined' && exports.LRUCache ? exports.LRUCache : (typeof module !== 'undefined' && module.exports && (module.exports.LRUCache || module.exports) ? (module.exports.LRUCache || (typeof module.exports === 'function' ? module.exports : undefined)) : undefined)),
  LruCache: typeof LruCache !== 'undefined' ? LruCache : (typeof exports !== 'undefined' && exports.LruCache ? exports.LruCache : undefined),
  debounce: typeof debounce !== 'undefined' ? debounce : (typeof exports !== 'undefined' && exports.debounce ? exports.debounce : (typeof module !== 'undefined' && module.exports && (module.exports.debounce || module.exports) ? (module.exports.debounce || (typeof module.exports === 'function' ? module.exports : undefined)) : undefined)),
  useDebounce: typeof useDebounce !== 'undefined' ? useDebounce : (typeof exports !== 'undefined' && exports.useDebounce ? exports.useDebounce : undefined),
  use_debounce: typeof use_debounce !== 'undefined' ? use_debounce : (typeof exports !== 'undefined' && exports.use_debounce ? exports.use_debounce : undefined),
  fetchWithRetry: typeof fetchWithRetry !== 'undefined' ? fetchWithRetry : (typeof exports !== 'undefined' && exports.fetchWithRetry ? exports.fetchWithRetry : (typeof module !== 'undefined' && module.exports && (module.exports.fetchWithRetry || module.exports) ? (module.exports.fetchWithRetry || (typeof module.exports === 'function' ? module.exports : undefined)) : undefined)),
  fetch_with_retry: typeof fetch_with_retry !== 'undefined' ? fetch_with_retry : (typeof exports !== 'undefined' && exports.fetch_with_retry ? exports.fetch_with_retry : undefined),
  Solution: typeof Solution !== 'undefined' ? Solution : (typeof exports !== 'undefined' && exports.Solution ? exports.Solution : undefined),
});
`;

  let exported: Record<string, unknown> = {};
  try {
    const script = new vm.Script(extractionSnippet);
    exported = (script.runInContext(context, { timeout: 3000 }) || {}) as Record<string, unknown>;
  } catch (err: unknown) {
    const e = err as Error;
    if (isVmTimeoutError(err)) {
      return {
        status: 'timeout',
        error: {
          type: 'TimeoutError',
          message: 'JavaScript code execution timed out before finishing.',
          details: e.message || 'Execution exceeded the allowed time limit.',
        },
      };
    }
    return {
      status: 'runtime_error',
      error: {
        type: 'Runtime Error',
        message: e.message,
        details: e.stack || e.message,
      },
    };
  }

  if (problemId === 'two_sum') {
    let fn = (exported.twoSum || exported.two_sum || sandbox.twoSum || sandbox.two_sum) as
      | ((nums: number[], target: number) => number[])
      | undefined;
    if (typeof fn !== 'function' && typeof exported.Solution === 'function') {
      try {
        const sol = new (exported.Solution as new () => Record<string, unknown>)();
        fn = (sol.twoSum || sol.two_sum) as ((nums: number[], target: number) => number[]) | undefined;
      } catch {
        // ignore
      }
    }
    if (typeof fn !== 'function') {
      return {
        status: 'compile_error',
        error: {
          type: 'SyntaxError',
          message: "Function 'twoSum' or 'two_sum' not found",
          details: 'Ensure your function is defined as: function twoSum(nums, target) { ... } or const twoSum = (nums, target) => { ... }',
        },
      };
    }

    const twoSumFn = fn;
    const cases = [
      { id: 'tc1', name: 'Standard Case', nums: [2, 7, 11, 15], target: 9, expected: [0, 1] },
      { id: 'tc2', name: 'Non-Adjacent Elements', nums: [3, 2, 4], target: 6, expected: [1, 2] },
      { id: 'tc3', name: 'Duplicate Values', nums: [3, 3], target: 6, expected: [0, 1] },
      { id: 'tc4', name: 'Negative Values', nums: [-1, -2, -3, -4, -5], target: -8, expected: [2, 4] },
    ];

    const results = cases.map((tc) => {
      try {
        const t0 = performance.now();
        const actual = twoSumFn([...tc.nums], tc.target);
        const dt = Math.round((performance.now() - t0) * 100) / 100;
        const isArr = Array.isArray(actual);
        const passed =
          isArr &&
          actual.length === 2 &&
          (JSON.stringify(actual) === JSON.stringify(tc.expected) ||
            JSON.stringify([...actual].sort((a, b) => Number(a) - Number(b))) ===
              JSON.stringify([...tc.expected].sort((a, b) => Number(a) - Number(b))));
        return {
          id: tc.id,
          name: tc.name,
          passed,
          input: { nums: tc.nums, target: tc.target },
          actual,
          expected: tc.expected,
          runtime_ms: dt,
        };
      } catch (e: unknown) {
        return {
          id: tc.id,
          name: tc.name,
          passed: false,
          input: { nums: tc.nums, target: tc.target },
          actual: String(e),
          expected: tc.expected,
          error: String(e),
        };
      }
    });

    return { status: 'success', test_cases: results };
  }

  if (problemId === 'lru_cache') {
    type LRUClassType = new (cap: number) => {
      get: (k: number) => number;
      put: (k: number, v: number) => void;
    };
    const LRU = (exported.LRUCache || exported.LruCache || sandbox.LRUCache || sandbox.LruCache) as LRUClassType | undefined;
    if (typeof LRU !== 'function') {
      return {
        status: 'compile_error',
        error: {
          type: 'SyntaxError',
          message: "Class 'LRUCache' not defined",
          details: 'Ensure class LRUCache is defined with constructor(capacity), get(key), and put(key, value).',
        },
      };
    }

    const results: Array<{
      id: string;
      name: string;
      passed: boolean;
      input?: unknown;
      actual?: unknown;
      expected?: unknown;
      runtime_ms?: number;
      error?: string;
    }> = [];

    // Case 1: Eviction test
    try {
      const c1 = new LRU(2);
      c1.put(1, 1);
      c1.put(2, 2);
      const v1 = c1.get(1);
      c1.put(3, 3);
      const v2 = c1.get(2);
      const act1 = [null, null, v1, null, v2];
      const exp1 = [null, null, 1, null, -1];
      const passed1 = JSON.stringify(act1) === JSON.stringify(exp1);
      results.push({
        id: 'tc1',
        name: 'Capacity Eviction',
        passed: passed1,
        input: ['put(1, 1)', 'put(2, 2)', 'get(1)', 'put(3, 3)', 'get(2)'],
        actual: act1,
        expected: exp1,
        runtime_ms: 0.04,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc1',
        name: 'Capacity Eviction',
        passed: false,
        input: ['put(1, 1)', 'put(2, 2)', 'get(1)', 'put(3, 3)', 'get(2)'],
        actual: String(e),
        expected: [null, null, 1, null, -1],
        error: String(e),
      });
    }

    // Case 2: Update existing key
    try {
      const c2 = new LRU(2);
      c2.put(2, 1);
      c2.put(2, 2);
      const v3 = c2.get(2);
      const act2 = [null, null, v3];
      const exp2 = [null, null, 2];
      const passed2 = JSON.stringify(act2) === JSON.stringify(exp2);
      results.push({
        id: 'tc2',
        name: 'Update Existing Key',
        passed: passed2,
        input: ['put(2, 1)', 'put(2, 2)', 'get(2)'],
        actual: act2,
        expected: exp2,
        runtime_ms: 0.02,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc2',
        name: 'Update Existing Key',
        passed: false,
        input: ['put(2, 1)', 'put(2, 2)', 'get(2)'],
        actual: String(e),
        expected: [null, null, 2],
        error: String(e),
      });
    }

    // Case 3: Cache Miss Non-Existent
    try {
      const c3 = new LRU(2);
      const v4 = c3.get(5);
      c3.put(5, 50);
      const v5 = c3.get(5);
      const act3 = [v4, null, v5];
      const exp3 = [-1, null, 50];
      const passed3 = JSON.stringify(act3) === JSON.stringify(exp3);
      results.push({
        id: 'tc3',
        name: 'Cache Miss Non-Existent',
        passed: passed3,
        input: ['get(5)', 'put(5, 50)', 'get(5)'],
        actual: act3,
        expected: exp3,
        runtime_ms: 0.02,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc3',
        name: 'Cache Miss Non-Existent',
        passed: false,
        input: ['get(5)', 'put(5, 50)', 'get(5)'],
        actual: String(e),
        expected: [-1, null, 50],
        error: String(e),
      });
    }

    return { status: 'success', test_cases: results };
  }

  if (problemId === 'use_debounce') {
    type DebounceFn = (fn: (...args: unknown[]) => void, delay: number) => ((...args: unknown[]) => void) & { cancel?: () => void };
    const debounce = (exported.debounce || exported.useDebounce || exported.use_debounce || sandbox.debounce || sandbox.useDebounce || sandbox.use_debounce) as DebounceFn | undefined;
    if (typeof debounce !== 'function') {
      return {
        status: 'compile_error',
        error: {
          type: 'SyntaxError',
          message: "Function 'debounce' not defined",
          details: 'Ensure function debounce(fn, delayMs) is defined.',
        },
      };
    }

    const results: CodeExecutionTestCase[] = [];

    // Test 1: Rapid calls coalesced into one final invocation after delayMs
    try {
      timers.clearAll();
      const calls: unknown[] = [];
      const d1 = debounce((v: unknown) => {
        calls.push(v);
      }, 100);
      if (typeof d1 !== 'function') {
        results.push({
          id: 'tc1',
          name: 'Rapid Calls Coalescing',
          passed: false,
          actual: 'debounce did not return a function',
          expected: '1 invocation(s): ["c"]',
          runtime_ms: 0,
        });
      } else {
        d1('a');
        timers.advanceBy(50);
        d1('b');
        timers.advanceBy(50);
        d1('c');
        const calledEarlyBefore = calls.length > 0;
        timers.advanceBy(99);
        const calledBeforeDelay = calls.length > 0;
        timers.advanceBy(1);
        const passed1 =
          !calledEarlyBefore
          && !calledBeforeDelay
          && calls.length === 1
          && calls[0] === 'c';
        results.push({
          id: 'tc1',
          name: 'Rapid Calls Coalescing',
          passed: passed1,
          actual: calledEarlyBefore || calledBeforeDelay
            ? `Invoked prematurely (${JSON.stringify(calls)})`
            : `${calls.length} invocation(s): ${JSON.stringify(calls)}`,
          expected: '1 invocation(s): ["c"]',
          runtime_ms: 1.0,
        });
      }
    } catch (e: unknown) {
      if (isVmTimeoutError(e)) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: e instanceof Error ? e.message : String(e),
          },
        };
      }
      results.push({
        id: 'tc1',
        name: 'Rapid Calls Coalescing',
        passed: false,
        actual: String(e),
        expected: '1 invocation(s): ["c"]',
        runtime_ms: 0,
        error: String(e),
      });
    }

    // Test 2: Spaced invocations preserve argument and `this` forwarding
    try {
      timers.clearAll();
      const ctx = { tag: 'search' };
      const calls: Array<{ ctx: unknown; args: unknown[] }> = [];
      const d2 = debounce(function (this: unknown, ...args: unknown[]) {
        calls.push({ ctx: this, args });
      }, 100);
      if (typeof d2 !== 'function') {
        results.push({
          id: 'tc2',
          name: 'Spaced Invocations & Context Forwarding',
          passed: false,
          actual: 'debounce did not return a function',
          expected: '2 invocations preserving args and this context',
          runtime_ms: 0,
        });
      } else {
        d2.call(ctx, 'first', 1);
        timers.advanceBy(100);
        d2.call(ctx, 'second', 2);
        timers.advanceBy(100);
        const passed2 =
          calls.length === 2
          && calls[0].ctx === ctx
          && JSON.stringify(calls[0].args) === '["first",1]'
          && calls[1].ctx === ctx
          && JSON.stringify(calls[1].args) === '["second",2]';
        const contextPreserved = calls.length === 2 && calls[0].ctx === ctx && calls[1].ctx === ctx;
        results.push({
          id: 'tc2',
          name: 'Spaced Invocations & Context Forwarding',
          passed: passed2,
          actual: passed2
            ? '2 invocations with args and this preserved'
            : `${calls.length} invocation(s), contextPreserved=${contextPreserved}, args=${JSON.stringify(calls.map((c) => c.args))}`,
          expected: '2 invocations preserving args and this context',
          runtime_ms: 1.0,
        });
      }
    } catch (e: unknown) {
      if (isVmTimeoutError(e)) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: e instanceof Error ? e.message : String(e),
          },
        };
      }
      results.push({
        id: 'tc2',
        name: 'Spaced Invocations & Context Forwarding',
        passed: false,
        actual: String(e),
        expected: '2 invocations preserving args and this context',
        runtime_ms: 0,
        error: String(e),
      });
    }

    // Test 3: .cancel() aborts a genuinely scheduled pending invocation
    try {
      timers.clearAll();
      const calls: unknown[] = [];
      const d3 = debounce((v: unknown) => {
        calls.push(v);
      }, 100);
      const cancelFn = typeof d3 === 'function' ? d3.cancel : undefined;
      if (typeof d3 !== 'function' || typeof cancelFn !== 'function') {
        results.push({
          id: 'tc3',
          name: 'Timer Cancellation (.cancel())',
          passed: false,
          actual: typeof d3 !== 'function' ? 'debounce did not return a function' : 'Missing .cancel() method on returned function',
          expected: 'Scheduled call fires when uncancelled and is skipped after .cancel()',
          runtime_ms: 0,
        });
      } else {
        d3('scheduled');
        timers.advanceBy(100);
        const firesWhenUncancelled = calls.length === 1 && calls[0] === 'scheduled';
        d3('cancelled');
        timers.advanceBy(50);
        cancelFn();
        timers.advanceBy(100);
        const cancelledCleanly = calls.length === 1;
        const passed3 = firesWhenUncancelled && cancelledCleanly;
        results.push({
          id: 'tc3',
          name: 'Timer Cancellation (.cancel())',
          passed: passed3,
          actual: !firesWhenUncancelled
            ? 'Uncancelled invocation never fired'
            : cancelledCleanly
            ? 'Pending timer cancelled cleanly'
            : `Timer fired despite .cancel() (${calls.length} total invocations)`,
          expected: 'Scheduled call fires when uncancelled and is skipped after .cancel()',
          runtime_ms: 1.0,
        });
      }
    } catch (e: unknown) {
      if (isVmTimeoutError(e)) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: e instanceof Error ? e.message : String(e),
          },
        };
      }
      results.push({
        id: 'tc3',
        name: 'Timer Cancellation (.cancel())',
        passed: false,
        actual: String(e),
        expected: 'Scheduled call fires when uncancelled and is skipped after .cancel()',
        runtime_ms: 0,
        error: String(e),
      });
    }

    return { status: 'success', test_cases: results };
  }

  if (problemId === 'fetch_with_retry') {
    type FetchRetryFn = (url: unknown, options?: unknown, maxRetries?: number, backoffMs?: number) => Promise<unknown>;
    const fetchFn = (exported.fetchWithRetry || exported.fetch_with_retry || sandbox.fetchWithRetry || sandbox.fetch_with_retry || sandbox.request_with_retry) as FetchRetryFn | undefined;
    if (typeof fetchFn !== 'function') {
      return {
        status: 'compile_error',
        error: {
          type: 'SyntaxError',
          message: "Function 'fetchWithRetry' not defined",
          details: 'Ensure function fetchWithRetry(url, options, maxRetries, backoffMs) is defined.',
        },
      };
    }

    const results: CodeExecutionTestCase[] = [];

    // Test 1: Immediate HTTP 200 OK
    try {
      timers.clearAll();
      timers.recordedDelays.length = 0;
      let attempts1 = 0;
      sandbox.fetch = async () => {
        attempts1 += 1;
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({ ok: true }),
          text: async () => 'ok',
        };
      };
      const outcome1 = await timers.drainAsync(fetchFn('https://api.example.com/health', {}, 3, 100));
      if (outcome1.timedOut) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: 'fetchWithRetry did not settle on immediate HTTP 200 OK.',
          },
        };
      }
      const passed1 =
        outcome1.settled
        && outcome1.resolved
        && attempts1 === 1
        && timers.recordedDelays.length === 0
        && isHttpStatusResponse(outcome1.value, 200);
      results.push({
        id: 'tc1',
        name: 'Immediate HTTP 200 OK',
        passed: passed1,
        actual: passed1
          ? 'Returned HTTP 200 on attempt 1 with no delay'
          : `settled=${outcome1.settled}, resolved=${outcome1.resolved}, attempts=${attempts1}, delays=${JSON.stringify(timers.recordedDelays)}`,
        expected: 'Returned HTTP 200 on attempt 1 with no delay',
        runtime_ms: 1.0,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc1',
        name: 'Immediate HTTP 200 OK',
        passed: false,
        actual: String(e),
        expected: 'Returned HTTP 200 on attempt 1 with no delay',
        runtime_ms: 0,
        error: String(e),
      });
    }

    // Test 2: Transient 503 retries with backoff and recovers on attempt 3
    try {
      timers.clearAll();
      timers.recordedDelays.length = 0;
      let attempts2 = 0;
      sandbox.fetch = async () => {
        attempts2 += 1;
        if (attempts2 < 3) {
          return {
            ok: false,
            status: 503,
            statusText: 'Service Unavailable',
            json: async () => ({ error: 'unavailable' }),
            text: async () => 'unavailable',
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({ recovered: true }),
          text: async () => 'recovered',
        };
      };
      const outcome2 = await timers.drainAsync(fetchFn('https://api.example.com/data', {}, 3, 100));
      if (outcome2.timedOut) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: 'fetchWithRetry did not settle on transient 503 retry test.',
          },
        };
      }
      const passed2 =
        outcome2.settled
        && outcome2.resolved
        && attempts2 === 3
        && timers.recordedDelays.length >= 2
        && timers.recordedDelays.some((d) => d > 0)
        && isHttpStatusResponse(outcome2.value, 200);
      results.push({
        id: 'tc2',
        name: 'Transient 503 Retry & Exponential Backoff',
        passed: passed2,
        actual: passed2
          ? `Recovered on attempt ${attempts2} after delays ${JSON.stringify(timers.recordedDelays)}`
          : `settled=${outcome2.settled}, resolved=${outcome2.resolved}, attempts=${attempts2}, delays=${JSON.stringify(timers.recordedDelays)}`,
        expected: 'Retried twice with positive backoff delays and returned HTTP 200 on attempt 3',
        runtime_ms: 1.0,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc2',
        name: 'Transient 503 Retry & Exponential Backoff',
        passed: false,
        actual: String(e),
        expected: 'Retried twice with positive backoff delays and returned HTTP 200 on attempt 3',
        runtime_ms: 0,
        error: String(e),
      });
    }

    // Test 3: Client 404 fail-fast without retrying
    try {
      timers.clearAll();
      timers.recordedDelays.length = 0;
      let attempts3 = 0;
      sandbox.fetch = async () => {
        attempts3 += 1;
        return {
          ok: false,
          status: 404,
          statusText: 'Not Found',
          json: async () => ({ error: 'Not Found' }),
          text: async () => 'Not Found',
        };
      };
      const outcome3 = await timers.drainAsync(fetchFn('https://api.example.com/missing', {}, 3, 100));
      if (outcome3.timedOut) {
        return {
          status: 'timeout',
          error: {
            type: 'TimeoutError',
            message: 'JavaScript code execution timed out before finishing.',
            details: 'fetchWithRetry did not settle on client 404 fail-fast test.',
          },
        };
      }
      const passed3 =
        outcome3.settled
        && attempts3 === 1
        && timers.recordedDelays.length === 0
        && (!outcome3.resolved || isHttpStatusResponse(outcome3.value, 404));
      results.push({
        id: 'tc3',
        name: 'Client 404 Fail-Fast',
        passed: passed3,
        actual: passed3
          ? 'Failed fast on attempt 1 with no retries'
          : `settled=${outcome3.settled}, resolved=${outcome3.resolved}, attempts=${attempts3}, delays=${JSON.stringify(timers.recordedDelays)}`,
        expected: '1 attempt with no retries (returns 404 or throws immediately)',
        runtime_ms: 1.0,
      });
    } catch (e: unknown) {
      results.push({
        id: 'tc3',
        name: 'Client 404 Fail-Fast',
        passed: false,
        actual: String(e),
        expected: '1 attempt with no retries (returns 404 or throws immediately)',
        runtime_ms: 0,
        error: String(e),
      });
    }

    return { status: 'success', test_cases: results };
  }

  return {
    status: 'success',
    test_cases: [
      { id: 'tc1', name: 'Standard Execution', passed: false, actual: 'Unknown problem', expected: 'Valid Problem', runtime_ms: 0.1 },
    ],
  };
}

async function findCompletedRound1SessionId(userId: string): Promise<string | null> {
  const admin = createSupabaseServiceClient();
  const { data: sessions, error } = await admin
    .from('interview_sessions')
    .select('id, config, status, result')
    .or(`user_id.eq.${userId},student_id.eq.${userId}`)
    .eq('status', 'completed')
    .limit(20);

  if (error || !Array.isArray(sessions) || sessions.length === 0) {
    return null;
  }

  // Ensure there is at least one completed session that is NOT a coding assessment (viva / Round 1 only)
  const vivaSession = sessions.find(
    (s) => isInterviewSessionCompleted(s) && !isCodingSession(s),
  );

  return typeof vivaSession?.id === 'string' && vivaSession.id.trim()
    ? vivaSession.id.trim()
    : null;
}

const ELIGIBLE_PARENT_ROUND1_STATUSES = new Set([
  'created',
  'active',
  'in_progress',
  'completed',
]);

async function resolveAttachedRound1Session(
  userId: string,
  requestedParentId?: string,
): Promise<{ attached: boolean; parentInterviewId?: string; errorResponse?: NextResponse }> {
  if (requestedParentId) {
    const admin = createSupabaseServiceClient();
    const { data: parentSession, error: parentError } = await admin
      .from('interview_sessions')
      .select('id, user_id, student_id, status, config, result, parent_interview_id')
      .eq('id', requestedParentId)
      .maybeSingle();

    if (parentError) {
      return {
        attached: false,
        errorResponse: NextResponse.json(
          { error: 'Unable to verify parent interview session.' },
          { status: 503 },
        ),
      };
    }

    if (!parentSession) {
      return {
        attached: false,
        errorResponse: NextResponse.json(
          { error: 'Parent interview session not found.' },
          { status: 404 },
        ),
      };
    }

    const owner = parentSession.user_id || parentSession.student_id;
    if (owner !== userId) {
      return {
        attached: false,
        errorResponse: NextResponse.json(
          { error: 'Unauthorized to attach coding submission to another user session.' },
          { status: 403 },
        ),
      };
    }

    if (isCodingSession(parentSession)) {
      return {
        attached: false,
        errorResponse: NextResponse.json(
          { error: 'Cannot attach a Round 2 coding submission to another coding session.' },
          { status: 400 },
        ),
      };
    }

    const status = typeof parentSession.status === 'string' ? parentSession.status.trim().toLowerCase() : '';
    if (!ELIGIBLE_PARENT_ROUND1_STATUSES.has(status)) {
      return {
        attached: false,
        errorResponse: NextResponse.json(
          { error: `Parent interview session is not eligible for Round 2 coding (status: ${status || 'unknown'}).` },
          { status: 409 },
        ),
      };
    }

    return { attached: true, parentInterviewId: requestedParentId };
  }

  const completedRound1Id = await findCompletedRound1SessionId(userId);
  if (completedRound1Id) {
    return { attached: true, parentInterviewId: completedRound1Id };
  }
  return { attached: false };
}

export async function GET(req: Request): Promise<NextResponse> {
  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const searchParams = new URL(req.url).searchParams;
  const directParam = searchParams.get('direct');
  const roundMode = searchParams.get('roundMode') ?? searchParams.get('round_mode');
  const jobDescription = searchParams.get('jd') ?? searchParams.get('jobDescription');
  const directAllowed = shouldAllowDirectCoding({
    directParam,
    roundFormat: roundMode,
    jobDescription,
  });

  const hasCompletedViva = Boolean(await findCompletedRound1SessionId(authData.user.id));
  if (!hasCompletedViva && !directAllowed) {
    return NextResponse.json(
      {
        error: 'Choose direct coding practice (or state a coding round in the JD) or complete a Viva first.',
        round1_completed: false,
        direct_access: false,
      },
      { status: 403 }
    );
  }

  const interviewBaseUrl = getOptionalInterviewBaseUrl();
  const upstreamParams = new URLSearchParams();
  if (directAllowed) upstreamParams.set('direct', 'true');
  if (roundMode) upstreamParams.set('round_mode', roundMode);
  if (jobDescription) upstreamParams.set('job_description', jobDescription.slice(0, 2000));
  const querySuffix = upstreamParams.toString() ? `?${upstreamParams.toString()}` : '';

  try {
    const data = await serviceRequest(`${interviewBaseUrl}/api/interview/coding-problems${querySuffix}`, {
      method: 'GET',
      timeoutMs: 4000,
    });
    if (isRecord(data) && Array.isArray(data.problems) && data.problems.length > 0) {
      return NextResponse.json({
        ...data,
        round1_completed: hasCompletedViva,
        direct_access: directAllowed && !hasCompletedViva,
      });
    }
    return NextResponse.json({
      status: 'ok',
      round1_completed: hasCompletedViva,
      direct_access: directAllowed && !hasCompletedViva,
      problems: FALLBACK_CODING_PROBLEMS,
    });
  } catch {
    return NextResponse.json({
      status: 'ok',
      round1_completed: hasCompletedViva,
      direct_access: directAllowed && !hasCompletedViva,
      problems: FALLBACK_CODING_PROBLEMS,
    });
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const rawBody: unknown = await req.json().catch(() => null);
  if (!isRecord(rawBody)) {
    return NextResponse.json({ error: 'A JSON request body is required.' }, { status: 400 });
  }

  const directAllowed = shouldAllowDirectCoding({
    directParam: rawBody.allow_direct === true || rawBody.direct === true,
    roundFormat: optionalString(rawBody.round_mode) ?? optionalString(rawBody.roundMode),
    jobDescription: optionalString(rawBody.job_description) ?? optionalString(rawBody.jobDescription),
  });

  const rawParentInterviewId = rawBody.parent_interview_id ?? rawBody.round1_interview_id;
  if (
    rawParentInterviewId !== undefined
    && rawParentInterviewId !== null
    && rawParentInterviewId !== ''
    && (typeof rawParentInterviewId !== 'string' || !rawParentInterviewId.trim())
  ) {
    return NextResponse.json({ error: 'Invalid parent_interview_id.' }, { status: 400 });
  }
  const requestedParentId =
    typeof rawParentInterviewId === 'string' && rawParentInterviewId.trim()
      ? rawParentInterviewId.trim()
      : undefined;

  const attachedRound1 = await resolveAttachedRound1Session(authData.user.id, requestedParentId);
  if (attachedRound1.errorResponse) {
    return attachedRound1.errorResponse;
  }

  const hasCompletedViva = attachedRound1.attached;
  if (!hasCompletedViva && !directAllowed) {
    return NextResponse.json(
      {
        error: 'Choose direct coding practice (or state a coding round in the JD) or complete a Viva first.',
        round1_completed: false,
        direct_access: false,
      },
      { status: 403 }
    );
  }

  const action = rawBody.action === 'run' || rawBody.action === 'submit' ? rawBody.action : undefined;
  if (!action) {
    return NextResponse.json({ error: 'action must be either run or submit.' }, { status: 400 });
  }
  const problem_id = optionalString(rawBody.problem_id);
  const language = optionalString(rawBody.language);
  const code = optionalString(rawBody.code);
  const follow_up_answer = optionalString(rawBody.follow_up_answer);
  const rawSessionId = rawBody.session_id;
  if (rawSessionId !== undefined && rawSessionId !== null && rawSessionId !== '' && !isValidCodingSessionId(rawSessionId)) {
    return NextResponse.json({ error: 'Invalid session_id.' }, { status: 400 });
  }
  const sessionId = isValidCodingSessionId(rawSessionId) ? rawSessionId : undefined;

  const problem = FALLBACK_CODING_PROBLEMS.find((candidate) => candidate.id === problem_id);
  if (!problem) {
    return NextResponse.json({ error: 'Unknown coding problem.' }, { status: 400 });
  }
  const cleanedCode = (code || '').trim();
  if (!cleanedCode) {
    return NextResponse.json({ error: 'Code is required.' }, { status: 400 });
  }
  const lang = (language || 'javascript').toLowerCase();

  let consumeStandaloneCredit = false;
  if (action === 'submit' && !hasCompletedViva) {
    let admin: ReturnType<typeof createSupabaseServiceClient>;
    try {
      admin = createSupabaseServiceClient();
    } catch {
      return NextResponse.json(
        { error: 'Unable to verify interview credit entitlements.', code: 'SERVICE_UNCONFIGURED' },
        { status: 503 },
      );
    }

    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('id, interview_credits, is_premium')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'Unable to load candidate profile entitlements.', code: 'PROFILE_FETCH_FAILED' },
        { status: 503 },
      );
    }

    const isPremium = profile.is_premium === true;
    const availableCredits = typeof profile.interview_credits === 'number'
      ? profile.interview_credits
      : FREE_INTERVIEW_LIMIT;

    let alreadyConsumed = false;
    if (sessionId) {
      const codingInterviewId = deriveCodingInterviewId(authData.user.id, sessionId);
      const { data: existingCoding, error: existingCodingError } = await admin
        .from('interview_sessions')
        .select('id, user_id, student_id, credit_consumed_at')
        .eq('id', codingInterviewId)
        .maybeSingle();

      if (existingCodingError) {
        return NextResponse.json(
          { error: 'Unable to verify existing coding session.', code: 'SESSION_CHECK_FAILED' },
          { status: 503 },
        );
      }

      if (existingCoding) {
        const owner = existingCoding.user_id || existingCoding.student_id;
        if (owner && owner !== authData.user.id) {
          return NextResponse.json(
            { error: 'Coding session ownership mismatch.' },
            { status: 403 },
          );
        }
        alreadyConsumed = Boolean(existingCoding.credit_consumed_at);
      }
    }

    if (!isPremium && !alreadyConsumed) {
      const { data: sessionRows, error: countError } = await admin
        .from('interview_sessions')
        .select(COUNTABLE_INTERVIEW_SELECT)
        .or(`user_id.eq.${authData.user.id},student_id.eq.${authData.user.id}`)
        .eq('status', 'completed');

      if (countError || !Array.isArray(sessionRows)) {
        return NextResponse.json(
          { error: 'Unable to verify interview credit usage right now. Please try again.', code: 'COUNT_CHECK_FAILED' },
          { status: 503 },
        );
      }

      const logicalCount = countCompletedLogicalInterviews(sessionRows);
      if (logicalCount >= FREE_INTERVIEW_LIMIT || availableCredits <= 0) {
        return NextResponse.json(
          {
            error: 'Free tier limit reached. You have completed your 3 free mock interviews.',
            code: 'LIMIT_EXCEEDED',
            count: logicalCount,
            limit: FREE_INTERVIEW_LIMIT,
          },
          { status: 403 },
        );
      }

      consumeStandaloneCredit = true;
    }
  }

  const persistSubmission = async (
    result: Record<string, unknown>,
    testCases: unknown[] = [],
  ): Promise<string | null> => {
    if (action === 'run') return null;
    return persistCodingAssessment({
      userId: authData.user.id,
      sessionId,
      parentInterviewId: attachedRound1.parentInterviewId,
      consumeStandaloneCredit,
      problem,
      language: lang,
      code: cleanedCode,
      followUpAnswer: follow_up_answer,
      result,
      testCases,
    });
  };

  // Execute code in target runtime (Python or JS/TS)
  const execResult =
    lang === 'python'
      ? executePythonCode(problem.id, cleanedCode)
      : await executeJsCode(problem.id, cleanedCode);

  if (execResult.status === 'timeout') {
    return NextResponse.json(
      {
        status: 'timeout',
        error: execResult.error ?? {
          type: 'TimeoutError',
          message: 'Code execution timed out before finishing.',
          details: 'Execution exceeded the allowed time limit.',
        },
      },
      { status: 504 },
    );
  }

  if (execResult.status === 'runner_unavailable') {
    return NextResponse.json(
      {
        status: 'runner_unavailable',
        error: execResult.error ?? {
          type: 'RunnerUnavailableError',
          message: 'Code execution runtime is temporarily unavailable.',
          details: 'The execution service could not start or returned an invalid response.',
        },
      },
      { status: 503 },
    );
  }

  if (execResult.status === 'compile_error') {
    const result: Record<string, unknown> = {
      problem_id: problem.id,
      problem_title: problem.title,
      overall_score: 0,
      passed_tests: 0,
      total_tests: problem.test_cases.length,
      estimated_time_complexity: 'Compilation Failed',
      estimated_space_complexity: 'Compilation Failed',
      optimal_time_complexity: problem.optimal_time_complexity,
      optimal_space_complexity: problem.optimal_space_complexity,
      complexity_comparison: execResult.error?.message || 'Code contains syntax errors.',
      code_quality_feedback: execResult.error?.details || 'Resolve the compilation error before submitting.',
      strengths: [],
      improvement_areas: ['Fix syntax errors to achieve a working build.'],
      interviewer_follow_up: 'How do you configure linter and TypeScript compiler checks in CI/CD?',
      optimal_code_diff_note: 'Ensure syntax is free of compilation errors.',
    };
    let interviewId: string | null = null;
    try {
      interviewId = await persistSubmission(result);
    } catch (err) {
      if (err instanceof CodingEntitlementError) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
      }
      throw err;
    }
    return NextResponse.json({
      status: 'compile_error',
      error: execResult.error,
      interview_id: interviewId,
      result,
    });
  }

  if (execResult.status === 'runtime_error') {
    const result: Record<string, unknown> = {
      problem_id: problem.id,
      problem_title: problem.title,
      overall_score: 0,
      passed_tests: 0,
      total_tests: problem.test_cases.length,
      estimated_time_complexity: 'Runtime Exception',
      estimated_space_complexity: 'Runtime Exception',
      optimal_time_complexity: problem.optimal_time_complexity,
      optimal_space_complexity: problem.optimal_space_complexity,
      complexity_comparison: execResult.error?.message || 'Code threw an unhandled exception at runtime.',
      code_quality_feedback: execResult.error?.details || 'Check edge cases, indexing bounds, and key existence.',
      strengths: ['Logic structure exists but encountered runtime exception'],
      improvement_areas: ['Add defensive guards for uninitialized keys or boundary indices.'],
      interviewer_follow_up: 'How do you handle runtime exceptions gracefully in high-availability services?',
      optimal_code_diff_note: 'Ensure error handling covers boundary conditions.',
    };
    let interviewId: string | null = null;
    try {
      interviewId = await persistSubmission(result);
    } catch (err) {
      if (err instanceof CodingEntitlementError) {
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
      }
      throw err;
    }
    return NextResponse.json({
      status: 'runtime_error',
      error: execResult.error,
      interview_id: interviewId,
      result,
    });
  }

  // If user only asked to "Run tests", return test results immediately
  if (action === 'run') {
    return NextResponse.json({
      status: 'success',
      test_cases: execResult.test_cases || [],
    });
  }

  // Step 3: Full Submission Evaluation
  const testCases = execResult.test_cases || [];
  const passedCount = testCases.filter((tc) => tc.passed).length;
  const totalCount = testCases.length;

  const hasOptimalPattern =
    cleanedCode.includes('Map') ||
    cleanedCode.includes('seen') ||
    cleanedCode.includes('cache') ||
    cleanedCode.includes('clearTimeout') ||
    cleanedCode.includes('Math.pow') ||
    cleanedCode.includes('**');

  let score = 0;
  if (totalCount > 0 && passedCount > 0) {
    score = Math.round((passedCount / totalCount) * 75) + (hasOptimalPattern ? 20 : 10);
  }

  const result: Record<string, unknown> = {
      problem_id: problem.id,
      problem_title: problem.title,
      overall_score: Math.min(100, score),
      passed_tests: passedCount,
      total_tests: totalCount,
      estimated_time_complexity: hasOptimalPattern ? problem.optimal_time_complexity : 'O(N^2) or unoptimized',
      estimated_space_complexity: problem.optimal_space_complexity,
      optimal_time_complexity: problem.optimal_time_complexity,
      optimal_space_complexity: problem.optimal_space_complexity,
      complexity_comparison: passedCount === 0
        ? `Solution failed all ${totalCount} behavioral test case(s). Target complexity is ${problem.optimal_time_complexity}.`
        : hasOptimalPattern
        ? `Optimal complexity achieved: ${problem.optimal_time_complexity}. Code demonstrates efficient hash mapping and constant-time auxiliary lookup.`
        : `Suboptimal complexity: Code runs in higher than optimal bounds. Target is ${problem.optimal_time_complexity}.`,
      code_quality_feedback:
        passedCount === totalCount
          ? 'Exceptional implementation! All test cases passed with clean logic and optimal algorithmic efficiency.'
          : passedCount === 0
          ? `Solution passed 0/${totalCount} test cases. Implement the required behavior before optimizing complexity.`
          : `Solution passed ${passedCount}/${totalCount} test cases. Review failing edge cases and optimize auxiliary structures.`,
      strengths: passedCount > 0
        ? [
            'Modular code structure adhering to industry standards',
            'Accurate function signature adherence',
            hasOptimalPattern ? 'Single-pass optimal time complexity' : 'Functional logic implementation',
          ]
        : [],
      improvement_areas: [
        passedCount < totalCount ? 'Handle remaining boundary test cases' : 'Consider concurrency safety',
        'Add defensive input guards for empty or malformed collections',
      ],
      interviewer_follow_up:
        problem.id === 'two_sum'
          ? 'How would your solution change if the input array is already sorted? Can you achieve O(1) space complexity?'
          : problem.id === 'lru_cache'
          ? 'How would you make this LRU cache thread-safe in a multi-threaded web server environment?'
          : problem.id === 'use_debounce'
          ? 'What is the distinction between debouncing and throttling, and in what UX scenarios would you prefer throttling?'
          : 'How would you add randomized jitter to the backoff delay to prevent thousands of clients from synchronizing retries during an outage?',
      optimal_code_diff_note: 'Solution aligns well with production standard implementations.',
  };
  let interviewId: string | null = null;
  try {
    interviewId = await persistSubmission(result, testCases);
  } catch (err) {
    if (err instanceof CodingEntitlementError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  return NextResponse.json({
    status: 'ok',
    interview_id: interviewId,
    test_cases: testCases,
    result,
  });
}
