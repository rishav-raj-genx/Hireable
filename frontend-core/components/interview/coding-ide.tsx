'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Code2,
  Loader2,
  PhoneOff,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/lib/toast';
import { useAuthStore } from '@/stores/auth-store';
import { useProfileStore } from '@/stores/profile-store';
import { CodingIDESkeleton } from '@/components/interview/coding-ide-skeleton';
import {
  FALLBACK_CODING_PROBLEMS,
  type ProblemSpec,
} from '@/lib/fallback-coding-problems';
import {
  CODING_LANGUAGE_LABELS,
  DEFAULT_CODING_DURATION_SECONDS,
  DRAFT_AUTOSAVE_DEBOUNCE_MS,
  clearCodingSession,
  computeAverageCodingScore,
  computeRemainingSeconds,
  extractApiErrorMessage,
  formatCountdown,
  getOrCreateCodingSession,
  getStarterCode,
  persistRound2Summary,
  removeCodingDraft,
  resolveInitialCode,
  writeCodingDraft,
  type CodingLanguage,
  type CodingSessionState,
} from '@/lib/coding-ide';

export type { ProblemSpec };

// Dynamically import Monaco Editor to avoid SSR window issues
const Editor = dynamic(() => import('@monaco-editor/react'), {
  ssr: false,
  loading: () => (
    <div className="flex h-[520px] w-full items-center justify-center bg-[#1a1310] text-stone-400">
      <Loader2 className="mr-2 h-5 w-5 animate-spin text-red-400" /> Loading editor...
    </div>
  ),
});

export interface EvaluationResult {
  problem_id: string;
  problem_title: string;
  overall_score: number;
  passed_tests: number;
  total_tests: number;
  estimated_time_complexity: string;
  estimated_space_complexity: string;
  optimal_time_complexity: string;
  optimal_space_complexity: string;
  complexity_comparison: string;
  code_quality_feedback: string;
  strengths: string[];
  improvement_areas: string[];
  interviewer_follow_up: string;
  optimal_code_diff_note: string;
}

interface TestCaseExecutionResult {
  id?: string;
  name?: string;
  passed: boolean;
  message?: string;
  input?: unknown;
  actual?: unknown;
  expected?: unknown;
  runtime_ms?: number;
  error?: string;
}

interface CompileErrorState {
  type?: 'Compile Error' | 'Runtime Error' | 'SyntaxError';
  line?: number;
  column?: number;
  message: string;
  details?: string;
}

interface MonacoEditorLike {
  addCommand: (keybinding: number, handler: () => void) => void;
}

interface MonacoLike {
  KeyMod: {
    CtrlCmd: number;
    Shift: number;
  };
  KeyCode: {
    Enter: number;
  };
}

interface CodingIDEProps {
  durationSeconds?: number;
  directAccess?: boolean;
  roundMode?: string;
  jobDescription?: string;
}

interface CodingApiPayload {
  status?: string;
  problems?: ProblemSpec[];
  test_cases?: TestCaseExecutionResult[];
  result?: EvaluationResult;
  error?: string | {
    line?: number;
    column?: number;
    message?: string;
    details?: string;
  };
}

function isCodingApiPayload(value: unknown): value is CodingApiPayload {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Client-side empty check; real syntax errors and compilation diagnostics are handled by the execution engine
function validateCodeSyntax(
  code: string,
  _lang?: CodingLanguage
): { valid: boolean; error?: CompileErrorState } {
  const trimmed = code.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: {
        type: 'SyntaxError',
        message: 'Empty solution provided',
        details: 'Please write your code implementation before running tests or submitting.',
      },
    };
  }

  return { valid: true };
}

// Markdown parser helper for rich problem spec
function renderMarkdownContent(content: string) {
  if (!content) return null;
  const sections = content.split('\n\n');

  return (
    <div className="space-y-4 text-xs leading-relaxed text-stone-300">
      {sections.map((sec, idx) => {
        const trimmed = sec.trim();
        if (trimmed.startsWith('### ')) {
          return (
            <h3 key={idx} className="pt-2 text-sm font-bold text-stone-100 border-b border-stone-800 pb-1">
              {trimmed.replace('### ', '')}
            </h3>
          );
        }
        if (trimmed.startsWith('- **') || trimmed.startsWith('- ')) {
          const items = trimmed.split('\n').filter(Boolean);
          return (
            <ul key={idx} className="space-y-1.5 pl-2">
              {items.map((it, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-1 h-1.5 w-1.5 rounded-full bg-[#D93829] shrink-0" />
                  <span className="text-stone-300 font-sans">
                    {it.replace(/^- \*\*(.*?)\*\*/, '$1:').replace(/^- /, '')}
                  </span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={idx} className="text-stone-300">
            {trimmed}
          </p>
        );
      })}
    </div>
  );
}

export function CodingIDE({
  durationSeconds = DEFAULT_CODING_DURATION_SECONDS,
  directAccess = false,
  roundMode,
  jobDescription,
}: CodingIDEProps) {
  const router = useRouter();
  const userId = useAuthStore((state) => state.user?.id);
  const scopeKey = userId || 'guest';

  const [problems, setProblems] = useState<ProblemSpec[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<'All' | 'DSA' | 'Web Development'>('All');
  const [activeProblem, setActiveProblem] = useState<ProblemSpec | null>(null);
  const [language, setLanguage] = useState<CodingLanguage>('javascript');
  const [code, setCode] = useState<string>('');
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [pendingLanguage, setPendingLanguage] = useState<CodingLanguage | null>(null);

  const [sessionState, setSessionState] = useState<CodingSessionState | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(durationSeconds);
  const [isExpired, setIsExpired] = useState(false);

  const [isRunningTests, setIsRunningTests] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [compileError, setCompileError] = useState<CompileErrorState | null>(null);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [questionsError, setQuestionsError] = useState<string | null>(null);
  const [usingFallbackProblems, setUsingFallbackProblems] = useState(false);
  const [questionsReloadNonce, setQuestionsReloadNonce] = useState(0);
  const [testOutput, setTestOutput] = useState<TestCaseExecutionResult[] | null>(null);
  const [selectedTestCaseIndex, setSelectedTestCaseIndex] = useState(0);

  const [evaluation, setEvaluation] = useState<EvaluationResult | null>(null);
  const [evaluatedProblems, setEvaluatedProblems] = useState<Record<string, EvaluationResult>>({});
  const [followUpAnswer, setFollowUpAnswer] = useState('');
  const [followUpSubmitted, setFollowUpSubmitted] = useState(false);
  const [isAutoAdvancing, setIsAutoAdvancing] = useState(false);

  const [activeTab, setActiveTab] = useState<'problem' | 'ai_review'>('problem');
  const [isConsoleOpen, setIsConsoleOpen] = useState(true);
  const [showEndInterviewDialog, setShowEndInterviewDialog] = useState(false);
  const [isInterviewCompleted, setIsInterviewCompleted] = useState(false);
  const [isLoadingQuestions, setIsLoadingQuestions] = useState(true);
  const [isFinalizing, setIsFinalizing] = useState(false);

  const activeProblemRef = useRef<ProblemSpec | null>(null);
  const languageRef = useRef<CodingLanguage>('javascript');
  const codeRef = useRef<string>('');
  const sessionRef = useRef<CodingSessionState | null>(null);
  const evaluatedProblemsRef = useRef<Record<string, EvaluationResult>>({});
  const isDirtyDraftRef = useRef(false);
  const runInFlightRef = useRef(false);
  const submitInFlightRef = useRef(false);
  const finalizeInFlightRef = useRef(false);
  const hasAutoSubmittedRef = useRef(false);
  const runTestsRef = useRef<() => Promise<void>>(async () => {});
  const submitSolutionRef = useRef<() => Promise<void>>(async () => {});
  const timerExpiryRef = useRef<() => Promise<void>>(async () => {});
  const dialogsOpenRef = useRef(false);
  const completedRef = useRef(false);
  const expiredRef = useRef(false);

  useEffect(() => {
    activeProblemRef.current = activeProblem;
    languageRef.current = language;
    codeRef.current = code;
    sessionRef.current = sessionState;
    evaluatedProblemsRef.current = evaluatedProblems;
    dialogsOpenRef.current = showEndInterviewDialog || pendingLanguage !== null;
    completedRef.current = isInterviewCompleted;
    expiredRef.current = isExpired;
  }, [
    activeProblem,
    language,
    code,
    sessionState,
    evaluatedProblems,
    showEndInterviewDialog,
    pendingLanguage,
    isInterviewCompleted,
    isExpired,
  ]);

  const flushDraft = useCallback(
    (targetProblem: ProblemSpec | null = activeProblemRef.current, targetLang: CodingLanguage = languageRef.current, targetCode: string = codeRef.current) => {
      if (!targetProblem) return;
      const saved = writeCodingDraft(scopeKey, targetProblem.id, targetLang, targetCode);
      isDirtyDraftRef.current = false;
      setDraftStatus(saved ? 'saved' : 'error');
    },
    [scopeKey]
  );

  // Debounced autosave per (scopeKey, problemId, language)
  useEffect(() => {
    if (!activeProblem || !isDirtyDraftRef.current) return;
    setDraftStatus('saving');
    const timeoutId = window.setTimeout(() => {
      const saved = writeCodingDraft(scopeKey, activeProblem.id, language, code);
      isDirtyDraftRef.current = false;
      setDraftStatus(saved ? 'saved' : 'error');
    }, DRAFT_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [scopeKey, activeProblem, language, code]);

  // Flush unsaved draft before tab hide / reload
  useEffect(() => {
    const handleFlush = () => {
      if (isDirtyDraftRef.current) {
        flushDraft();
      }
    };
    window.addEventListener('beforeunload', handleFlush);
    window.addEventListener('pagehide', handleFlush);
    return () => {
      window.removeEventListener('beforeunload', handleFlush);
      window.removeEventListener('pagehide', handleFlush);
    };
  }, [flushDraft]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 8000);

    const initializeProblems = (loaded: ProblemSpec[], isFallback: boolean) => {
      setProblems(loaded);
      setUsingFallbackProblems(isFallback);
      setQuestionsError(null);
      const initial = loaded[0];
      setActiveProblem(initial);
      const restored = resolveInitialCode(scopeKey, initial, languageRef.current);
      isDirtyDraftRef.current = false;
      setCode(restored);
      const initialSession = getOrCreateCodingSession(scopeKey, durationSeconds);
      sessionRef.current = initialSession;
      setSessionState(initialSession);
      setRemainingSeconds(computeRemainingSeconds(initialSession.deadlineMs));
      setIsLoadingQuestions(false);
    };

    const loadQuestions = async () => {
      try {
        setIsLoadingQuestions(true);
        setQuestionsError(null);
        const query = new URLSearchParams();
        if (directAccess) query.set('direct', '1');
        if (roundMode) query.set('roundMode', roundMode);
        if (jobDescription) query.set('jd', jobDescription.slice(0, 1500));
        const suffix = query.toString() ? `?${query.toString()}` : '';
        const res = await fetch(`/api/interview/coding${suffix}`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const payload: unknown = await res.json().catch(() => null);
        if (!active) return;

        if (!res.ok) {
          const message = extractApiErrorMessage(payload, res.status);
          if (res.status === 401 || res.status === 403) {
            setQuestionsError(message);
            setIsLoadingQuestions(false);
            toast.error(message);
            return;
          }
          throw new Error(message);
        }

        if (isCodingApiPayload(payload) && Array.isArray(payload.problems) && payload.problems.length > 0) {
          initializeProblems(payload.problems, false);
          return;
        }
        throw new Error('Coding service returned no problems.');
      } catch (err: unknown) {
        if (!active) return;
        console.warn('Coding questions fetch timed out or failed. Falling back to local problem bank:', err);
        initializeProblems(FALLBACK_CODING_PROBLEMS, true);
        toast.warning('Live problem bank unavailable; loaded offline fallback problems.');
      }
    };

    void loadQuestions();

    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [scopeKey, durationSeconds, questionsReloadNonce, directAccess, roundMode, jobDescription]);

  const handleSelectProblem = (prob: ProblemSpec) => {
    if (activeProblem && isDirtyDraftRef.current) {
      flushDraft(activeProblem, language, code);
    }
    activeProblemRef.current = prob;
    setActiveProblem(prob);
    const restored = resolveInitialCode(scopeKey, prob, language);
    codeRef.current = restored;
    setCode(restored);
    isDirtyDraftRef.current = false;
    setDraftStatus('idle');
    setCompileError(null);
    setExecutionError(null);
    setTestOutput(null);
    setSelectedTestCaseIndex(0);
    setEvaluation(evaluatedProblems[prob.id] || null);
    setFollowUpAnswer('');
    setFollowUpSubmitted(false);
    setIsAutoAdvancing(false);
    setActiveTab('problem');
  };

  const currentProblemIndex = problems.findIndex((p) => p.id === activeProblem?.id);
  const hasNextProblem = currentProblemIndex >= 0 && currentProblemIndex < problems.length - 1;
  const hasPrevProblem = currentProblemIndex > 0;

  const handleNextProblem = () => {
    if (hasNextProblem) {
      const nextProb = problems[currentProblemIndex + 1];
      handleSelectProblem(nextProb);
      toast.info(`Loaded next question: ${nextProb.title}`);
    }
  };

  const handlePrevProblem = () => {
    if (hasPrevProblem) {
      const prevProb = problems[currentProblemIndex - 1];
      handleSelectProblem(prevProb);
      toast.info(`Loaded challenge: ${prevProb.title}`);
    }
  };

  const applyLanguageSwitch = (newLang: CodingLanguage) => {
    if (activeProblem) {
      flushDraft(activeProblem, language, code);
    }
    languageRef.current = newLang;
    setLanguage(newLang);
    const restored = resolveInitialCode(scopeKey, activeProblem, newLang);
    codeRef.current = restored;
    setCode(restored);
    isDirtyDraftRef.current = false;
    setDraftStatus('idle');
    setCompileError(null);
    setExecutionError(null);
    setTestOutput(null);
    setPendingLanguage(null);
  };

  const handleLanguageChange = (newLang: CodingLanguage) => {
    if (newLang === language) return;
    if (activeProblem) {
      flushDraft(activeProblem, language, code);
      const starter = getStarterCode(activeProblem, language);
      if (code !== starter) {
        setPendingLanguage(newLang);
        return;
      }
    }
    applyLanguageSwitch(newLang);
  };

  const handleCancelLanguageSwitch = () => {
    setPendingLanguage(null);
  };

  const handleReset = () => {
    if (activeProblem) {
      removeCodingDraft(scopeKey, activeProblem.id, language);
      setCode(getStarterCode(activeProblem, language));
      isDirtyDraftRef.current = false;
      setDraftStatus('idle');
      setCompileError(null);
      setExecutionError(null);
      setTestOutput(null);
      toast.info('Starter code reset.');
    }
  };

  // Run Tests with LeetCode-grade real code execution and error diagnostics
  const handleRunTests = async () => {
    const currentProblem = activeProblemRef.current;
    const currentLang = languageRef.current;
    const currentCode = codeRef.current;
    if (!currentProblem || runInFlightRef.current || submitInFlightRef.current || completedRef.current || expiredRef.current) {
      return;
    }

    flushDraft(currentProblem, currentLang, currentCode);
    setCompileError(null);
    setExecutionError(null);
    setIsRunningTests(true);
    runInFlightRef.current = true;
    setIsConsoleOpen(true);

    // Step 1: Pre-flight syntax validation
    const syntaxCheck = validateCodeSyntax(currentCode, currentLang);
    if (!syntaxCheck.valid && syntaxCheck.error) {
      setCompileError(syntaxCheck.error);
      setTestOutput(null);
      setIsRunningTests(false);
      runInFlightRef.current = false;
      toast.error(syntaxCheck.error.message);
      return;
    }

    // Step 2: Execute real test cases via /api/interview/coding
    try {
      const res = await fetch('/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run',
          problem_id: currentProblem.id,
          language: currentLang,
          code: currentCode,
          allow_direct: directAccess,
          round_mode: roundMode,
          job_description: jobDescription,
        }),
      });

      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = extractApiErrorMessage(payload, res.status);
        setExecutionError(message);
        setTestOutput(null);
        toast.error(message);
        return;
      }

      if (!isCodingApiPayload(payload)) {
        const message = 'Unexpected response from code execution service.';
        setExecutionError(message);
        setTestOutput(null);
        toast.error(message);
        return;
      }

      if (payload.status === 'compile_error' || payload.status === 'runtime_error') {
        const errObj = typeof payload.error === 'object' && payload.error !== null ? payload.error : undefined;
        const errMsg = typeof payload.error === 'string'
          ? payload.error
          : (errObj?.message || 'Code execution error');
        const errPayload: CompileErrorState = {
          type: payload.status === 'runtime_error' ? 'Runtime Error' : 'Compile Error',
          line: errObj?.line,
          column: errObj?.column,
          message: errMsg,
          details: errObj?.details || errMsg,
        };
        setCompileError(errPayload);
        setTestOutput(null);
        toast.error(`${errPayload.type}: ${errPayload.message}`);
        return;
      }

      if (payload.status === 'success' && Array.isArray(payload.test_cases)) {
        setTestOutput(payload.test_cases);
        setCompileError(null);
        const passedCount = payload.test_cases.filter((tc: TestCaseExecutionResult) => tc.passed).length;
        if (passedCount === payload.test_cases.length) {
          toast.success(`Accepted! All ${passedCount}/${payload.test_cases.length} test cases passed.`);
        } else {
          toast.warning(`Wrong Answer: ${passedCount}/${payload.test_cases.length} test cases passed.`);
        }
        return;
      }

      const fallbackMessage = extractApiErrorMessage(payload, res.status);
      setExecutionError(fallbackMessage);
      setTestOutput(null);
      toast.error(fallbackMessage);
    } catch {
      const message = 'Could not connect to code execution service.';
      setExecutionError(message);
      setTestOutput(null);
      toast.error(message);
    } finally {
      runInFlightRef.current = false;
      setIsRunningTests(false);
    }
  };

  // Submit Solution (formerly "Review and compare")
  const handleSubmitSolution = async (options?: { allowWhenExpired?: boolean }): Promise<EvaluationResult | null> => {
    const currentProblem = activeProblemRef.current;
    const currentLang = languageRef.current;
    const currentCode = codeRef.current;
    const allowWhenExpired = options?.allowWhenExpired === true;
    if (
      !currentProblem ||
      submitInFlightRef.current ||
      runInFlightRef.current ||
      completedRef.current ||
      (!allowWhenExpired && expiredRef.current)
    ) {
      return null;
    }

    flushDraft(currentProblem, currentLang, currentCode);
    setCompileError(null);
    setExecutionError(null);
    setIsEvaluating(true);
    submitInFlightRef.current = true;
    setIsConsoleOpen(true);
    setActiveTab('ai_review');

    // Syntax pre-check before submission
    const syntaxCheck = validateCodeSyntax(currentCode, currentLang);
    if (!syntaxCheck.valid && syntaxCheck.error) {
      setCompileError(syntaxCheck.error);
      submitInFlightRef.current = false;
      setIsEvaluating(false);
      toast.error(syntaxCheck.error.message);
      return null;
    }

    try {
      const res = await fetch('/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          session_id: sessionRef.current?.sessionId,
          problem_id: currentProblem.id,
          language: currentLang,
          code: currentCode,
          allow_direct: directAccess,
          round_mode: roundMode,
          job_description: jobDescription,
        }),
      });

      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = extractApiErrorMessage(payload, res.status);
        setExecutionError(message);
        toast.error(message);
        return null;
      }

      if (!isCodingApiPayload(payload)) {
        const message = 'Unexpected response from evaluation service.';
        setExecutionError(message);
        toast.error(message);
        return null;
      }

      if (payload.status === 'compile_error' || payload.status === 'runtime_error') {
        const errObj = typeof payload.error === 'object' && payload.error !== null ? payload.error : undefined;
        const errMsg = typeof payload.error === 'string'
          ? payload.error
          : (errObj?.message || 'Compilation Error');
        setCompileError({
          type: payload.status === 'runtime_error' ? 'Runtime Error' : 'Compile Error',
          line: errObj?.line,
          column: errObj?.column,
          message: errMsg,
          details: errObj?.details || payload.result?.code_quality_feedback,
        });
        if (payload.result) {
          setEvaluation(payload.result);
          setEvaluatedProblems((prev) => {
            const next = { ...prev, [currentProblem.id]: payload.result! };
            evaluatedProblemsRef.current = next;
            return next;
          });
        }
        toast.error('Code failed execution: ' + errMsg);
        return payload.result ?? null;
      }

      if (payload.result) {
        setEvaluation(payload.result);
        setEvaluatedProblems((prev) => {
          const next = { ...prev, [currentProblem.id]: payload.result! };
          evaluatedProblemsRef.current = next;
          return next;
        });
        if (Array.isArray(payload.test_cases)) {
          setTestOutput(payload.test_cases);
        }
        toast.success(`Evaluation complete! Score: ${payload.result.overall_score}/100`);
        return payload.result;
      }

      const message = extractApiErrorMessage(payload, res.status);
      setExecutionError(message);
      toast.error(message);
      return null;
    } catch {
      const message = 'Failed to communicate with evaluation service.';
      setExecutionError(message);
      toast.error(message);
      return null;
    } finally {
      submitInFlightRef.current = false;
      setIsEvaluating(false);
    }
  };

  // Submit interviewer follow-up with automatic advancement
  const handleSendFollowUp = () => {
    if (!followUpAnswer.trim()) return;
    setFollowUpSubmitted(true);
    setIsAutoAdvancing(true);

    if (hasNextProblem) {
      toast.success('Response recorded! Advancing to the next question in 2 seconds...');
      setTimeout(() => {
        handleNextProblem();
      }, 2000);
    } else {
      // Completed all questions in the bank!
      toast.success('Response recorded! Round 2 coding assessment is complete.');
      setTimeout(() => {
        void handleFinalizeAssessment();
      }, 1500);
    }
  };

  // End Interview / Finalize Round 2
  const handleFinalizeAssessment = async (
    overrideEvaluations?: Record<string, EvaluationResult>
  ) => {
    if (finalizeInFlightRef.current) return;
    finalizeInFlightRef.current = true;
    setIsFinalizing(true);
    try {
      flushDraft();
      const snapshot = overrideEvaluations ?? evaluatedProblemsRef.current;
      const computedAvg = computeAverageCodingScore(snapshot);
      const currentUserId = useAuthStore.getState().user?.id;
      persistRound2Summary(snapshot, computedAvg, currentUserId);
      clearCodingSession(scopeKey);

      if (currentUserId) {
        await useProfileStore.getState().analyze(currentUserId).catch(() => null);
      }
      setIsInterviewCompleted(true);
      setShowEndInterviewDialog(false);
      toast.success('Round 2 coding assessment saved and completed!');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Error finalizing assessment.');
    } finally {
      finalizeInFlightRef.current = false;
      setIsFinalizing(false);
    }
  };

  const handleTimerExpiry = async () => {
    flushDraft();
    toast.warning('Time expired! Submitting your Round 2 coding assessment...');
    const currentProblem = activeProblemRef.current;
    const currentLang = languageRef.current;
    const currentCode = codeRef.current;
    let latestEvaluations = evaluatedProblemsRef.current;

    if (
      currentProblem &&
      !latestEvaluations[currentProblem.id] &&
      currentCode.trim() &&
      currentCode !== getStarterCode(currentProblem, currentLang) &&
      !submitInFlightRef.current &&
      !runInFlightRef.current
    ) {
      const submitted = await handleSubmitSolution({ allowWhenExpired: true });
      if (submitted) {
        latestEvaluations = {
          ...latestEvaluations,
          [currentProblem.id]: submitted,
        };
      }
    }

    await handleFinalizeAssessment(latestEvaluations);
  };

  useEffect(() => {
    runTestsRef.current = handleRunTests;
    submitSolutionRef.current = async () => {
      await handleSubmitSolution();
    };
    timerExpiryRef.current = handleTimerExpiry;
  });

  // Countdown enforcement with persisted deadline & automatic expiry submit
  useEffect(() => {
    if (!sessionState || isInterviewCompleted) return;

    const tick = () => {
      const nextRemaining = computeRemainingSeconds(sessionState.deadlineMs);
      setRemainingSeconds(nextRemaining);
      if (nextRemaining <= 0 && !hasAutoSubmittedRef.current) {
        hasAutoSubmittedRef.current = true;
        setIsExpired(true);
        void timerExpiryRef.current();
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [sessionState, isInterviewCompleted]);

  // Global keyboard shortcuts: Ctrl/Cmd+Enter (Run) and Ctrl/Cmd+Shift+Enter (Submit)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
      if (dialogsOpenRef.current || completedRef.current || expiredRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.dataset?.shortcutIgnore === 'true') return;
      event.preventDefault();
      if (event.shiftKey) {
        void submitSolutionRef.current();
      } else {
        void runTestsRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleEditorMount = useCallback((editor: unknown, monaco: unknown) => {
    const editorApi = editor as MonacoEditorLike | null;
    const monacoApi = monaco as MonacoLike | null;
    if (!editorApi?.addCommand || !monacoApi?.KeyMod || !monacoApi?.KeyCode) return;

    editorApi.addCommand(monacoApi.KeyMod.CtrlCmd | monacoApi.KeyCode.Enter, () => {
      if (dialogsOpenRef.current || completedRef.current || expiredRef.current) return;
      void runTestsRef.current();
    });
    editorApi.addCommand(
      monacoApi.KeyMod.CtrlCmd | monacoApi.KeyMod.Shift | monacoApi.KeyCode.Enter,
      () => {
        if (dialogsOpenRef.current || completedRef.current || expiredRef.current) return;
        void submitSolutionRef.current();
      }
    );
  }, []);

  const filteredProblems = problems.filter((p) => {
    if (selectedCategory === 'All') return true;
    return p.category === selectedCategory;
  });

  const totalEvaluatedCount = Object.keys(evaluatedProblems).length;
  const averageScore = useMemo(() => computeAverageCodingScore(evaluatedProblems), [evaluatedProblems]);

  if (isLoadingQuestions) {
    return <CodingIDESkeleton />;
  }

  if (questionsError) {
    return (
      <div className="rounded-2xl border border-red-900/60 bg-red-950/30 p-6 text-center space-y-4">
        <AlertTriangle className="mx-auto h-7 w-7 text-red-400" />
        <div className="space-y-1">
          <h2 className="text-base font-bold text-stone-100">Unable to load coding assessment</h2>
          <p className="text-xs text-stone-300">{questionsError}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <Button
            variant="outline"
            onClick={() => setQuestionsReloadNonce((n) => n + 1)}
            className="border-stone-700 bg-stone-900 text-stone-200 hover:bg-stone-800 text-xs"
          >
            Retry
          </Button>
          <Button
            onClick={() => router.push('/dashboard/interview')}
            className="bg-[#D93829] hover:bg-[#C22F21] text-white text-xs font-semibold"
          >
            Back to Interview Studio
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Header: Category Filter, Problem Pills, and End Interview Action */}
      <div className="flex flex-col gap-4 rounded-2xl border border-stone-800 bg-[#28201E] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant="outline"
            className={`cursor-pointer px-3 py-1.5 text-xs transition-colors ${
              selectedCategory === 'All'
                ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                : 'border-stone-800 bg-stone-900 text-stone-400 hover:text-stone-200'
            }`}
            onClick={() => setSelectedCategory('All')}
          >
            All challenges ({problems.length})
          </Badge>
          <Badge
            variant="outline"
            className={`cursor-pointer px-3 py-1.5 text-xs transition-colors ${
              selectedCategory === 'DSA'
                ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                : 'border-stone-800 bg-stone-900 text-stone-400 hover:text-stone-200'
            }`}
            onClick={() => setSelectedCategory('DSA')}
          >
            DSA algorithms
          </Badge>
          <Badge
            variant="outline"
            className={`cursor-pointer px-3 py-1.5 text-xs transition-colors ${
              selectedCategory === 'Web Development'
                ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                : 'border-stone-800 bg-stone-900 text-stone-400 hover:text-stone-200'
            }`}
            onClick={() => setSelectedCategory('Web Development')}
          >
            Web development
          </Badge>
        </div>

        {/* Action Controls: Countdown Timer, Progress Badge & Prominent Finalize Exam Button */}
        <div className="flex flex-wrap items-center gap-2.5">
          {usingFallbackProblems && (
            <Badge
              variant="outline"
              className="border-amber-800/70 bg-amber-950/40 font-mono text-[11px] text-amber-300 px-3 py-1.5"
            >
              Offline fallback problems
            </Badge>
          )}
          <Badge
            variant="outline"
            data-testid="coding-timer"
            className={`font-mono text-[11px] px-3 py-1.5 flex items-center gap-1.5 ${
              remainingSeconds <= 60
                ? 'border-red-800 bg-red-950/50 text-red-400'
                : remainingSeconds <= 300
                ? 'border-amber-800 bg-amber-950/40 text-amber-300'
                : 'border-stone-800 bg-stone-900/90 text-stone-300'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>{isExpired ? '00:00 (Expired)' : formatCountdown(remainingSeconds)}</span>
          </Badge>
          <Badge
            variant="outline"
            className="border-stone-800 bg-stone-900/90 font-mono text-[11px] text-stone-300 px-3 py-1.5"
          >
            {totalEvaluatedCount} of {problems.length} evaluated
          </Badge>
          <Button
            size="sm"
            onClick={() => setShowEndInterviewDialog(true)}
            disabled={isFinalizing}
            className="h-9 px-4 rounded-xl bg-[#D93829] hover:bg-[#C22F21] text-white text-xs font-bold shadow-lg shadow-red-950/40 flex items-center gap-1.5 transition-all active:scale-[0.98] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" /> Finalize &amp; Submit Exam
          </Button>
        </div>
      </div>

      {/* Problem Selection Pills with Solved Badges */}
      <div className="flex flex-wrap items-center gap-2">
        {filteredProblems.map((prob) => {
          const isEvaluated = Boolean(evaluatedProblems[prob.id]);
          const isSelected = activeProblem?.id === prob.id;
          return (
            <button
              key={prob.id}
              onClick={() => handleSelectProblem(prob)}
              className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-all ${
                isSelected
                  ? 'border-[#D93829] bg-[#D93829]/15 text-stone-100 shadow-sm'
                  : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
              }`}
            >
              {isEvaluated && <Check className="h-3.5 w-3.5 text-orange-400" />}
              <span>{prob.title}</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                  prob.difficulty === 'Easy'
                    ? 'border border-orange-900/40 bg-orange-950/40 text-orange-400'
                    : prob.difficulty === 'Medium'
                    ? 'border border-amber-900/40 bg-amber-950/40 text-amber-300'
                    : 'border border-red-900/40 bg-red-950/40 text-red-300'
                }`}
              >
                {prob.difficulty}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main IDE Workspace: Problem Spec on Left, HackerRank / Judge0 Code Workspace on Right */}
      <div className="grid gap-6 lg:grid-cols-12 items-start">
        {/* Left Column (5 cols on lg): Problem Spec & AI Feedback Hub */}
        <div className="lg:col-span-5 flex flex-col rounded-2xl border border-stone-800 bg-stone-900 overflow-hidden shadow-md shadow-black/40">
          {/* Navigation Tabs Header */}
          <div className="flex border-b border-stone-800 bg-stone-950 p-1.5">
            <button
              onClick={() => setActiveTab('problem')}
              className={`flex-1 rounded-xl py-2 text-xs font-semibold transition-all ${
                activeTab === 'problem'
                  ? 'border border-stone-700 bg-stone-800 text-stone-100 shadow-sm'
                  : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              Problem description
            </button>
            <button
              onClick={() => setActiveTab('ai_review')}
              className={`flex-1 rounded-xl py-2 text-xs font-semibold transition-all ${
                activeTab === 'ai_review'
                  ? 'border border-stone-700 bg-stone-800 text-stone-100 shadow-sm'
                  : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              AI review & score {evaluation ? `(${evaluation.overall_score}/100)` : ''}
            </button>
          </div>

          {/* Tab Content Container */}
          <div className="flex-1 overflow-y-auto p-6 text-sm max-h-[820px]">
            {/* TAB 1: Detailed Problem Spec with Full Markdown */}
            {activeTab === 'problem' && activeProblem && (
              <div className="space-y-5">
                <div className="flex items-center justify-between border-b border-stone-800/80 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-stone-100">{activeProblem.title}</h2>
                    <span className="text-xs text-stone-400">{activeProblem.category}</span>
                  </div>
                  <Badge
                    variant="outline"
                    className={`font-mono text-xs ${
                      activeProblem.difficulty === 'Easy'
                        ? 'border-orange-800 bg-orange-950/40 text-orange-400'
                        : activeProblem.difficulty === 'Medium'
                        ? 'border-amber-800 bg-amber-950/40 text-amber-300'
                        : 'border-red-800 bg-red-950/40 text-red-300'
                    }`}
                  >
                    {activeProblem.difficulty}
                  </Badge>
                </div>

                {/* Rich Description */}
                <div>
                  {renderMarkdownContent(activeProblem.description)}
                </div>

                {/* Constraints */}
                <div className="rounded-xl border border-stone-800 bg-stone-900/60 p-4">
                  <h3 className="font-mono text-[11px] font-bold uppercase tracking-wider text-stone-400">Constraints</h3>
                  <ul className="mt-2.5 space-y-1.5 text-xs text-stone-300">
                    {activeProblem.constraints.map((c, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#D93829]" />
                        <code className="font-mono text-stone-200">{c}</code>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Target Complexities */}
                <div>
                  <h3 className="font-mono text-[11px] font-bold uppercase tracking-wider text-stone-400">Target complexities</h3>
                  <div className="mt-2.5 grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-3.5">
                      <span className="text-stone-400 text-[11px]">Optimal Time</span>
                      <p className="font-mono font-bold text-stone-200 mt-0.5">{activeProblem.optimal_time_complexity}</p>
                    </div>
                    <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-3.5">
                      <span className="text-stone-400 text-[11px]">Optimal Space</span>
                      <p className="font-mono font-bold text-stone-200 mt-0.5">{activeProblem.optimal_space_complexity}</p>
                    </div>
                  </div>
                </div>

                {/* Sample Test Case 0 (HackerRank Style) */}
                {activeProblem.test_cases && activeProblem.test_cases.length > 0 && (
                  <div className="rounded-xl border border-stone-800 bg-stone-900/60 p-4 space-y-3 font-mono text-xs">
                    <h3 className="font-mono text-[11px] font-bold uppercase tracking-wider text-stone-400">Sample Test Case 0</h3>
                    <div>
                      <span className="text-[10px] uppercase text-stone-400 font-semibold">Sample Input</span>
                      <pre className="mt-1 rounded-lg border border-stone-800 bg-stone-950 p-2.5 text-stone-200 overflow-x-auto whitespace-pre-wrap">
                        {JSON.stringify(
                          activeProblem.test_cases[0].input ||
                          activeProblem.test_cases[0].operations ||
                          activeProblem.test_cases[0].scenario,
                          null,
                          2
                        )}
                      </pre>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-stone-400 font-semibold">Sample Output</span>
                      <pre className="mt-1 rounded-lg border border-stone-800 bg-stone-950 p-2.5 text-stone-200 overflow-x-auto whitespace-pre-wrap">
                        {JSON.stringify(activeProblem.test_cases[0].expected, null, 2)}
                      </pre>
                    </div>
                    {Boolean(activeProblem.test_cases[0].explanation) && (
                      <p className="font-sans text-xs text-stone-400 pt-1">
                        <span className="font-semibold text-stone-300">Explanation: </span>
                        {String(activeProblem.test_cases[0].explanation)}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: AI Review & Score */}
            {activeTab === 'ai_review' && (
              <div className="space-y-5">
                {isEvaluating ? (
                  <div className="flex h-64 flex-col items-center justify-center text-center">
                    <Loader2 className="h-8 w-8 animate-spin text-red-400" />
                    <h4 className="mt-3 font-semibold text-stone-200">Evaluating solution...</h4>
                    <p className="mt-1 text-xs text-stone-400">Analyzing time and space complexity, edge cases, and code structure.</p>
                  </div>
                ) : evaluation ? (
                  <div className="space-y-5">
                    {executionError && (
                      <div className="rounded-xl border border-red-800/80 bg-red-950/50 p-3 text-xs text-red-200">
                        <div className="flex items-center gap-1.5 font-semibold text-red-400">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>Submission failed</span>
                        </div>
                        <p className="mt-1">{executionError}</p>
                      </div>
                    )}
                    {/* Score & Summary Banner */}
                    <div className="rounded-xl border border-stone-800 bg-stone-900 p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Round 2 score</p>
                          <h3 className="text-2xl font-bold text-stone-100">{evaluation.overall_score} / 100</h3>
                        </div>
                        <div className="rounded-full border border-stone-700 bg-stone-800 px-3 py-1 font-mono text-xs font-semibold text-stone-200">
                          {evaluation.passed_tests}/{evaluation.total_tests} tests passed
                        </div>
                      </div>
                      <p className="mt-2.5 text-xs leading-relaxed text-stone-300">{evaluation.code_quality_feedback}</p>
                    </div>

                    {/* Complexity Benchmark */}
                    <div>
                      <h4 className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">Complexity benchmark</h4>
                      <div className="mt-2 grid grid-cols-2 gap-3 text-xs">
                        <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-3">
                          <span className="text-stone-400 text-[11px]">Your time complexity</span>
                          <p className="font-mono font-bold text-stone-200">{evaluation.estimated_time_complexity}</p>
                          <span className="text-[10px] text-stone-400">Optimal: {evaluation.optimal_time_complexity}</span>
                        </div>
                        <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-3">
                          <span className="text-stone-400 text-[11px]">Your space complexity</span>
                          <p className="font-mono font-bold text-stone-200">{evaluation.estimated_space_complexity}</p>
                          <span className="text-[10px] text-stone-400">Optimal: {evaluation.optimal_space_complexity}</span>
                        </div>
                      </div>
                      <p className="mt-2 text-xs text-stone-300">{evaluation.complexity_comparison}</p>
                    </div>

                    {/* Strengths & Improvements */}
                    <div className="space-y-3">
                      <div>
                        <h4 className="text-xs font-semibold text-stone-200">Key strengths</h4>
                        <ul className="mt-1 space-y-1 text-xs text-stone-400">
                          {evaluation.strengths.map((s, i) => (
                            <li key={i} className="flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-orange-400 shrink-0" />
                              {s}
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div>
                        <h4 className="text-xs font-semibold text-stone-200">Optimization areas</h4>
                        <ul className="mt-1 space-y-1 text-xs text-stone-400">
                          {evaluation.improvement_areas.map((imp, i) => (
                            <li key={i} className="flex items-center gap-1.5">
                              <ChevronRight className="h-3.5 w-3.5 text-stone-400 shrink-0" />
                              {imp}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {/* Interviewer Follow-Up Question & Automatic Progression */}
                    <div className="rounded-xl border border-stone-800 bg-stone-900/60 p-4">
                      <div className="flex items-center gap-2 text-stone-300">
                        <Brain className="h-4 w-4 text-red-400" />
                        <h4 className="font-semibold text-xs uppercase tracking-wider">Interviewer follow-up</h4>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-stone-300">{evaluation.interviewer_follow_up}</p>

                      {followUpSubmitted ? (
                        <div className="mt-3 space-y-3">
                          <div className="rounded-lg border border-stone-800 bg-stone-900 p-2.5 text-xs text-stone-300">
                            <p className="font-semibold text-stone-200">Response recorded:</p>
                            <p className="mt-1 italic text-stone-400">&quot;{followUpAnswer}&quot;</p>
                          </div>
                          {isAutoAdvancing && (
                            <div className="flex items-center gap-2 text-xs text-stone-400 animate-pulse">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-red-400" />
                              <span>Advancing to next challenge...</span>
                            </div>
                          )}
                          {hasNextProblem && (
                            <Button
                              onClick={handleNextProblem}
                              className="w-full bg-[#D93829] hover:bg-[#C22F21] text-white text-xs font-semibold py-2 rounded-lg flex items-center justify-center gap-1.5 shadow-md"
                            >
                              Advance to Next Coding Problem <ArrowRight className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="mt-3 space-y-2">
                          <textarea
                            rows={2}
                            data-shortcut-ignore="true"
                            value={followUpAnswer}
                            onChange={(e) => setFollowUpAnswer(e.target.value)}
                            placeholder="Type your reasoning..."
                            className="w-full rounded-lg border border-stone-800 bg-stone-900 p-2 text-xs text-stone-200 placeholder:text-stone-400 focus:outline-none focus:ring-1 focus:ring-[#D93829]"
                          />
                          <Button
                            size="sm"
                            disabled={!followUpAnswer.trim() || isAutoAdvancing}
                            onClick={handleSendFollowUp}
                            className="w-full rounded-lg bg-[#D93829] text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] disabled:opacity-50"
                          >
                            {isAutoAdvancing ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="mr-1.5 h-3.5 w-3.5" />
                            )}
                            <span>Submit response</span>
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : executionError ? (
                  <div className="rounded-xl border border-red-800/80 bg-red-950/50 p-4 text-xs text-red-200 space-y-2">
                    <div className="flex items-center gap-2 font-semibold text-red-400">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>Submission failed</span>
                    </div>
                    <p>{executionError}</p>
                  </div>
                ) : (
                  <div className="flex h-64 flex-col items-center justify-center text-center text-stone-400">
                    <Brain className="h-7 w-7 text-stone-400" />
                    <p className="mt-2 text-xs">Click &quot;Submit Code&quot; in the editor action bar to receive structured AI evaluation and complexity feedback on your solution.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column (7 cols on lg): HackerRank / Judge0 Code Editor & Execution Console */}
        <div className="lg:col-span-7 flex flex-col rounded-2xl border border-stone-800 bg-[#1a1310] overflow-hidden shadow-xl">
          {/* Editor Header Bar: Clean & Uncongested */}
          <div className="flex flex-wrap items-center justify-between border-b border-stone-800 bg-stone-950 px-5 py-3 gap-2">
            <div className="flex items-center gap-3">
              <Code2 className="h-4 w-4 text-red-400" />
              <span className="font-mono text-xs font-semibold text-stone-200 truncate max-w-[220px]">
                {activeProblem ? activeProblem.title : 'Code editor'}
              </span>
              <div className="h-4 w-px bg-stone-800" />
              <select
                aria-label="Coding language"
                value={language}
                onChange={(e) => handleLanguageChange(e.target.value as CodingLanguage)}
                disabled={isExpired || isInterviewCompleted}
                className="rounded-lg border border-stone-800 bg-stone-900 px-3 py-1.5 text-xs font-mono text-stone-300 focus:outline-none focus:ring-1 focus:ring-[#D93829] disabled:opacity-50"
              >
                <option value="javascript">JavaScript (Node.js)</option>
                <option value="typescript">TypeScript</option>
                <option value="python">Python 3</option>
              </select>
            </div>

            <div className="flex items-center gap-2.5">
              <Badge variant="outline" className="border-stone-800 bg-stone-900/80 text-[11px] font-mono text-stone-400">
                {draftStatus === 'saving'
                  ? 'Saving draft...'
                  : draftStatus === 'saved'
                  ? 'Draft saved'
                  : draftStatus === 'error'
                  ? 'Draft save failed'
                  : isRunningTests
                  ? 'Running...'
                  : isEvaluating
                  ? 'Evaluating...'
                  : 'Ready'}
              </Badge>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleReset}
                disabled={isExpired || isInterviewCompleted}
                className="h-8 text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200 disabled:opacity-50"
                title="Reset to default code template"
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Reset
              </Button>
            </div>
          </div>

          {/* Monaco Editor Container */}
          <div className="h-[460px] w-full">
            <Editor
              height="100%"
              language={language === 'python' ? 'python' : 'javascript'}
              value={code}
              onMount={handleEditorMount}
              onChange={(val) => {
                const nextCode = val ?? '';
                isDirtyDraftRef.current = true;
                codeRef.current = nextCode;
                setCode(nextCode);
                if (compileError) setCompileError(null);
                if (executionError) setExecutionError(null);
                if (testOutput) setTestOutput(null);
              }}
              theme="vs-dark"
              options={{
                readOnly: isExpired || isInterviewCompleted,
                fontSize: 13,
                fontFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                lineNumbers: 'on',
                automaticLayout: true,
                tabSize: 2,
                cursorBlinking: 'smooth',
                padding: { top: 14, bottom: 14 },
              }}
            />
          </div>

          {/* Dedicated HackerRank / Judge0 Bottom Action Bar (Uncongested, Spacious) */}
          <div className="flex flex-wrap items-center justify-between border-t border-stone-800 bg-stone-950 px-6 py-3.5 gap-3">
            {/* Left: Console toggle & Status pill */}
            <div className="flex items-center gap-3">
              <button
                onClick={() => setIsConsoleOpen((prev) => !prev)}
                className="flex items-center gap-2 rounded-lg border border-stone-800 bg-stone-900 px-3 py-1.5 text-xs font-mono text-stone-300 hover:border-stone-700 hover:text-stone-100 transition-colors"
              >
                <Terminal className="h-3.5 w-3.5 text-stone-400" />
                <span>Console</span>
                <span className="text-[10px] text-stone-400">{isConsoleOpen ? '▲' : '▼'}</span>
              </button>

              {executionError ? (
                <span className="flex items-center gap-1.5 text-xs font-mono font-medium text-red-400">
                  <AlertTriangle className="h-3.5 w-3.5" /> Request Error
                </span>
              ) : compileError ? (
                <span className="flex items-center gap-1.5 text-xs font-mono font-medium text-red-400">
                  <AlertTriangle className="h-3.5 w-3.5" /> Compile Error
                </span>
              ) : testOutput ? (
                <span className="flex items-center gap-1.5 text-xs font-mono font-medium text-orange-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {testOutput.filter((t) => t.passed).length}/{testOutput.length} Tests Passed
                </span>
              ) : (
                <span className="hidden sm:inline-block text-[11px] text-stone-400 font-mono">
                  Live Sandbox • Node & Python
                </span>
              )}
            </div>

            {/* Right: Spacious Action Buttons with Next/Prev and Finalize */}
            <div className="flex flex-wrap items-center gap-2.5">
              {hasPrevProblem && (
                <Button
                  variant="outline"
                  onClick={handlePrevProblem}
                  className="h-10 px-3 rounded-xl border border-stone-800 bg-stone-900 hover:bg-stone-800 text-stone-300 font-medium text-xs flex items-center gap-1 transition-all"
                  title="Previous challenge"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Prev</span>
                </Button>
              )}

              <Button
                variant="outline"
                onClick={handleRunTests}
                disabled={isRunningTests || isEvaluating || isExpired || isInterviewCompleted}
                title="Run Code (Ctrl+Enter / ⌘+Enter)"
                className="h-10 px-4 sm:px-5 rounded-xl border border-stone-700 bg-stone-900 hover:bg-stone-800 text-stone-200 font-semibold text-xs flex items-center gap-2 shadow-sm transition-all hover:border-stone-600 active:scale-[0.98] disabled:opacity-50"
              >
                {isRunningTests ? (
                  <Loader2 className="h-4 w-4 animate-spin text-orange-400" />
                ) : (
                  <Play className="h-4 w-4 text-orange-400 fill-orange-600/20" />
                )}
                <span>Run Code</span>
                <span className="hidden md:inline font-mono text-[10px] text-stone-400">Ctrl+↵</span>
              </Button>

              <Button
                onClick={() => void handleSubmitSolution()}
                disabled={isEvaluating || isRunningTests || isExpired || isInterviewCompleted}
                title="Submit Code (Ctrl+Shift+Enter / ⌘+Shift+Enter)"
                className="h-10 px-5 sm:px-6 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center gap-2 shadow-md shadow-black/40 transition-all active:scale-[0.98] disabled:opacity-50"
              >
                {isEvaluating ? (
                  <Loader2 className="h-4 w-4 animate-spin text-white" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                <span>Submit Code</span>
                <span className="hidden md:inline font-mono text-[10px] text-red-100">Ctrl+⇧+↵</span>
              </Button>

              {hasNextProblem ? (
                <Button
                  variant="outline"
                  onClick={handleNextProblem}
                  className="h-10 px-4 rounded-xl border border-stone-700 bg-stone-900 hover:bg-stone-800 text-stone-200 font-semibold text-xs flex items-center gap-1.5 transition-all"
                >
                  <span>Next</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button
                  onClick={() => setShowEndInterviewDialog(true)}
                  className="h-10 px-5 rounded-xl bg-[#D93829] hover:bg-[#C22F21] text-white font-bold text-xs flex items-center gap-1.5 shadow-lg shadow-red-950/40 transition-all active:scale-[0.98]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Finalize &amp; Submit Exam</span>
                </Button>
              )}
            </div>
          </div>

          {/* HackerRank / Judge0 Test Results & Console Drawer */}
          {isConsoleOpen && (
            <div className="border-t border-stone-800 bg-[#140e0b] p-5 space-y-4">
              {executionError ? (
                /* HTTP / Execution Service Error Banner */
                <div className="rounded-xl border border-red-800/80 bg-red-950/60 p-4 space-y-2 text-xs text-red-200 shadow-xl">
                  <div className="flex items-center gap-2 font-bold text-red-400">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
                    <span className="text-sm font-semibold tracking-wide">Execution service error</span>
                  </div>
                  <p className="font-medium text-stone-200">{executionError}</p>
                  <p className="text-[11px] text-stone-400">
                    Your draft is saved locally. Please retry once the issue is resolved.
                  </p>
                </div>
              ) : compileError ? (
                /* Compile / Runtime Error Terminal */
                <div className="rounded-xl border border-red-800/80 bg-red-950/60 p-4 space-y-2.5 font-mono text-xs text-red-200 shadow-xl">
                  <div className="flex items-center justify-between border-b border-red-900/60 pb-2">
                    <div className="flex items-center gap-2 font-bold text-red-400">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
                      <span className="text-sm font-semibold tracking-wide">
                        {compileError.type || 'Compilation Error'}
                      </span>
                    </div>
                    {typeof compileError.line === 'number' && (
                      <Badge variant="outline" className="border-red-800 bg-red-900/50 text-red-300 font-mono text-[11px]">
                        Line {compileError.line}{typeof compileError.column === 'number' ? `:${compileError.column}` : ''}
                      </Badge>
                    )}
                  </div>
                  <p className="font-semibold text-stone-200">{compileError.message}</p>
                  {compileError.details && (
                    <pre className="whitespace-pre-wrap rounded-lg bg-stone-950/90 p-3.5 text-[11px] text-red-300 font-mono border border-red-900/50 overflow-x-auto">
                      {compileError.details}
                    </pre>
                  )}
                  <p className="text-[11px] text-stone-400 font-sans">
                    Fix the error above in your code and click &quot;Run Code&quot; to test again.
                  </p>
                </div>
              ) : testOutput ? (
                /* Test Execution Results (HackerRank & Judge0 Format) */
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-800 pb-3">
                    <div className="flex items-center gap-2">
                      {testOutput.every((t) => t.passed) ? (
                        <span className="flex items-center gap-1.5 text-xs font-bold text-orange-400">
                          <CheckCircle2 className="h-4 w-4 text-orange-400" />
                          Accepted ({testOutput.length}/{testOutput.length} test cases passed)
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5 text-xs font-bold text-red-400">
                          <XCircle className="h-4 w-4 text-red-400" />
                          Wrong Answer ({testOutput.filter((t) => t.passed).length}/{testOutput.length} passed)
                        </span>
                      )}
                    </div>

                    {/* Test Case Selectors */}
                    <div className="flex flex-wrap gap-1.5">
                      {testOutput.map((tc, idx) => (
                        <button
                          key={idx}
                          onClick={() => setSelectedTestCaseIndex(idx)}
                          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-mono transition-colors ${
                            selectedTestCaseIndex === idx
                              ? 'border-stone-600 bg-stone-800 text-stone-100 font-bold'
                              : 'border-stone-800 bg-stone-900/70 text-stone-400 hover:text-stone-200'
                          }`}
                        >
                          {tc.passed ? (
                            <CheckCircle2 className="h-3 w-3 text-orange-400" />
                          ) : (
                            <XCircle className="h-3 w-3 text-red-400" />
                          )}
                          <span>Case {idx}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Selected Case Inspection */}
                  {testOutput[selectedTestCaseIndex] && (
                    <div className="rounded-xl border border-stone-800 bg-stone-900/70 p-4 space-y-3 font-mono text-xs">
                      <div className="flex items-center justify-between border-b border-stone-800 pb-2">
                        <span className="font-bold text-stone-200">
                          {testOutput[selectedTestCaseIndex].name || `Test Case ${selectedTestCaseIndex}`}
                        </span>
                        <div className="flex items-center gap-2">
                          {typeof testOutput[selectedTestCaseIndex].runtime_ms === 'number' && (
                            <span className="text-[10px] text-stone-400">
                              {testOutput[selectedTestCaseIndex].runtime_ms} ms
                            </span>
                          )}
                          <Badge
                            variant="outline"
                            className={
                              testOutput[selectedTestCaseIndex].passed
                                ? 'border-orange-800 bg-orange-950/40 text-orange-400'
                                : 'border-red-800 bg-red-950/40 text-red-300'
                            }
                          >
                            {testOutput[selectedTestCaseIndex].passed ? 'Accepted' : 'Wrong Answer'}
                          </Badge>
                        </div>
                      </div>

                      {/* Input */}
                      <div>
                        <span className="text-[10px] font-semibold text-stone-400 uppercase tracking-wider">Input (stdin)</span>
                        <pre className="mt-1 rounded-lg border border-stone-800 bg-stone-950 p-2.5 text-stone-200 whitespace-pre-wrap overflow-x-auto">
                          {JSON.stringify(testOutput[selectedTestCaseIndex].input, null, 2)}
                        </pre>
                      </div>

                      {/* Output */}
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <span className="text-[10px] font-semibold text-stone-400 uppercase tracking-wider">Your Output</span>
                          <pre className={`mt-1 rounded-lg border p-2.5 whitespace-pre-wrap overflow-x-auto ${
                            testOutput[selectedTestCaseIndex].passed
                              ? 'border-orange-900/60 bg-orange-950/30 text-orange-300'
                              : 'border-red-900/60 bg-red-950/30 text-red-200'
                          }`}>
                            {testOutput[selectedTestCaseIndex].error ? (
                              <span className="text-red-400">{testOutput[selectedTestCaseIndex].error}</span>
                            ) : (
                              JSON.stringify(testOutput[selectedTestCaseIndex].actual, null, 2)
                            )}
                          </pre>
                        </div>
                        <div>
                          <span className="text-[10px] font-semibold text-stone-400 uppercase tracking-wider">Expected Output</span>
                          <pre className="mt-1 rounded-lg border border-stone-800 bg-stone-950 p-2.5 text-stone-200 whitespace-pre-wrap overflow-x-auto">
                            {JSON.stringify(testOutput[selectedTestCaseIndex].expected, null, 2)}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* Idle Helper State */
                <div className="rounded-xl border border-dashed border-stone-800 bg-stone-950/40 p-5 text-center">
                  <Terminal className="mx-auto h-5 w-5 text-stone-400" />
                  <p className="mt-2 text-xs text-stone-400 font-sans">
                    Click <span className="font-semibold text-stone-200">&quot;Run Code&quot;</span> to compile and test with sample inputs, or <span className="font-semibold text-orange-400">&quot;Submit Code&quot;</span> for full AI evaluation and scoring.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Confirmation Dialog: Switch Coding Language */}
      <AlertDialog
        open={pendingLanguage !== null}
        onOpenChange={(open) => {
          if (!open) handleCancelLanguageSwitch();
        }}
      >
        <AlertDialogContent className="border border-stone-800 bg-[#28201E] max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-stone-100 text-base">
              Switch language to {pendingLanguage ? CODING_LANGUAGE_LABELS[pendingLanguage] : ''}?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-stone-400 text-xs leading-relaxed">
              Your current {CODING_LANGUAGE_LABELS[language]} code is saved as a draft. Switching languages will load your saved{' '}
              {pendingLanguage ? CODING_LANGUAGE_LABELS[pendingLanguage] : ''} draft or its starter template.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex flex-col sm:flex-row gap-2">
            <AlertDialogCancel
              onClick={handleCancelLanguageSwitch}
              className="border-stone-800 text-stone-300 hover:bg-stone-800"
            >
              Keep {CODING_LANGUAGE_LABELS[language]}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingLanguage) {
                  applyLanguageSwitch(pendingLanguage);
                }
              }}
              className="bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold"
            >
              Switch language
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmation Dialog: Finalize All Answers & Submit Coding Exam */}
      <AlertDialog open={showEndInterviewDialog} onOpenChange={setShowEndInterviewDialog}>
        <AlertDialogContent className="border border-stone-800 bg-[#28201E] max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-stone-100 flex items-center gap-2 text-lg">
              <Sparkles className="h-5 w-5 text-red-400" /> Finalize &amp; Submit Coding Exam?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-stone-400 text-xs leading-relaxed">
              You are about to submit your Round 2 technical assessment solutions. All code executions, test results, and algorithmic complexity evaluations will be permanently recorded into your final evaluation.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {/* Breakdown of challenges in this session */}
          <div className="my-3 space-y-2 rounded-xl border border-stone-800 bg-stone-900/80 p-3.5 text-xs">
            <div className="flex items-center justify-between border-b border-stone-800/80 pb-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-stone-400">Challenge</span>
              <span className="font-mono text-[11px] uppercase tracking-wider text-stone-400">Score &middot; Status</span>
            </div>
            {problems.map((p) => {
              const evalRes = evaluatedProblems[p.id];
              return (
                <div key={p.id} className="flex items-center justify-between py-1 border-b border-stone-800/40 last:border-0">
                  <div className="flex items-center gap-1.5">
                    {evalRes ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-stone-600" />
                    )}
                    <span className="text-stone-200 font-medium">{p.title}</span>
                  </div>
                  {evalRes ? (
                    <Badge variant="outline" className="border-emerald-800 bg-emerald-950/40 text-emerald-300 font-mono text-[10px]">
                      {evalRes.overall_score}/100 Evaluated
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="border-stone-800 bg-stone-900 text-stone-400 font-mono text-[10px]">
                      Pending Evaluation
                    </Badge>
                  )}
                </div>
              );
            })}
          </div>

          <AlertDialogFooter className="flex flex-col sm:flex-row gap-2">
            <AlertDialogCancel className="border-stone-800 text-stone-300 hover:bg-stone-800">
              Continue Coding
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isFinalizing}
              onClick={() => void handleFinalizeAssessment()}
              className="bg-[#D93829] hover:bg-[#C22F21] text-white font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {isFinalizing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Submit &amp; Complete Exam</span>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Final Completion Modal: Automatic on completing all problems */}
      <AlertDialog open={isInterviewCompleted} onOpenChange={setIsInterviewCompleted}>
        <AlertDialogContent className="border border-stone-800 bg-stone-900 shadow-md shadow-black/40 text-center max-w-md">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-orange-950/60 border border-orange-800 text-orange-400">
            <Sparkles className="h-7 w-7" />
          </div>
          <AlertDialogHeader className="text-center">
            <AlertDialogTitle className="text-xl font-bold text-stone-100 text-center">
              Round 2 Coding Assessment Complete!
            </AlertDialogTitle>
            <AlertDialogDescription className="text-stone-300 text-xs leading-relaxed text-center">
              Congratulations! You have completed all coding challenges. Your algorithm solutions, time & space complexities, and edge case handling have been synthesized.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="my-2 rounded-xl border border-stone-800 bg-stone-950/80 p-4 text-center">
            <span className="text-[11px] font-mono uppercase tracking-wider text-stone-400">Overall Coding Score</span>
            <p className="text-3xl font-bold text-orange-400 mt-1">
              {averageScore === null ? 'Not scored' : `${averageScore} / 100`}
            </p>
            <p className="text-[11px] text-stone-400 mt-1">{totalEvaluatedCount} challenges evaluated</p>
          </div>

          <AlertDialogFooter className="flex flex-col sm:flex-row gap-2 mt-2">
            <Button
              onClick={() => router.push('/dashboard/interview')}
              className="w-full bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold"
            >
              View Interview Results & Report <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
