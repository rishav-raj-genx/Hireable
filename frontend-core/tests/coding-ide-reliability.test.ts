import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FALLBACK_CODING_PROBLEMS } from '@/lib/fallback-coding-problems';
import {
  ROUND2_AVERAGE_SCORE_KEY,
  ROUND2_COMPLETED_KEY,
  ROUND2_EVALUATIONS_KEY,
  buildDraftStorageKey,
  buildRound2StorageKeys,
  clearCodingSession,
  computeAverageCodingScore,
  computeRemainingSeconds,
  extractApiErrorMessage,
  formatCountdown,
  getOrCreateCodingSession,
  persistRound2Summary,
  readCodingDraft,
  removeCodingDraft,
  writeCodingDraft,
} from '@/lib/coding-ide';

const hoisted = vi.hoisted(() => ({
  push: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  analyze: vi.fn(async () => undefined),
  authUser: { id: 'user-118' } as { id: string } | null,
  getUser: vi.fn(),
  sessions: new Map<string, Record<string, unknown>>(),
  upserts: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<Record<string, unknown>>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: hoisted.push,
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

vi.mock('next/dynamic', () => ({
  default: () => {
    return function MockEditor({
      value,
      onChange,
      options,
    }: {
      value?: string;
      onChange?: (val: string | undefined) => void;
      options?: { readOnly?: boolean };
    }) {
      return React.createElement('textarea', {
        'data-testid': 'mock-editor',
        value: value ?? '',
        readOnly: options?.readOnly === true,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          onChange?.(event.target.value);
        },
      });
    };
  },
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: hoisted.toastSuccess,
    error: hoisted.toastError,
    warning: hoisted.toastWarning,
    info: hoisted.toastInfo,
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: Object.assign(
    <T,>(selector: (state: { user: { id: string } | null }) => T): T =>
      selector({ user: hoisted.authUser }),
    {
      getState: () => ({ user: hoisted.authUser }),
    }
  ),
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: {
    getState: () => ({ analyze: hoisted.analyze }),
  },
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { target_role: 'Backend Engineer', scores: {} },
                error: null,
              }),
            }),
          }),
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      }
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            or: () => ({
              eq: () => ({
                limit: async () => ({
                  data: [
                    {
                      id: 'viva_1',
                      config: { type: 'viva', round: 1 },
                      status: 'completed',
                      result: { interview_score: 70 },
                    },
                  ],
                  error: null,
                }),
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => ({
                data: hoisted.sessions.get(val) ?? null,
                error: null,
              }),
            }),
          }),
          upsert: async (row: Record<string, unknown>) => {
            hoisted.upserts.push(row);
            if (typeof row.id === 'string') {
              hoisted.sessions.set(row.id, row);
            }
            return { error: null };
          },
          insert: async (row: Record<string, unknown>) => {
            hoisted.inserts.push(row);
            if (typeof row.id === 'string') {
              hoisted.sessions.set(row.id, row);
            }
            return { error: null };
          },
        };
      }
      return {};
    },
  }),
}));

import { CodingIDE } from '@/components/interview/coding-ide';
import { POST as codingPost } from '@/app/api/interview/coding/route';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('coding-ide helpers (H-109 / #118)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('computes honest null/0 average score and persists without 85 fallback', () => {
    expect(computeAverageCodingScore({})).toBeNull();
    expect(computeAverageCodingScore({ two_sum: { overall_score: 0 } })).toBe(0);
    expect(
      computeAverageCodingScore({
        two_sum: { overall_score: 100 },
        lru_cache: { overall_score: 50 },
      })
    ).toBe(75);

    const round2Keys = buildRound2StorageKeys('user-118');
    window.localStorage.setItem(round2Keys.averageScore, '85');
    persistRound2Summary({}, null, 'user-118');
    expect(window.localStorage.getItem(round2Keys.completed)).toBe('true');
    expect(window.sessionStorage.getItem(round2Keys.completed)).toBe('true');
    expect(window.localStorage.getItem(round2Keys.evaluations)).toBe('{}');
    expect(window.localStorage.getItem(round2Keys.averageScore)).toBeNull();
    expect(window.localStorage.getItem(ROUND2_COMPLETED_KEY)).toBeNull();
    expect(window.localStorage.getItem(ROUND2_EVALUATIONS_KEY)).toBeNull();
    expect(window.localStorage.getItem(ROUND2_AVERAGE_SCORE_KEY)).toBeNull();

    persistRound2Summary({ two_sum: { overall_score: 0 } }, 0, 'user-118');
    expect(window.localStorage.getItem(round2Keys.averageScore)).toBe('0');
  });

  it('persists drafts per problem and language including empty string', () => {
    expect(writeCodingDraft('u1', 'two_sum', 'javascript', 'const a = 1;')).toBe(true);
    expect(writeCodingDraft('u1', 'two_sum', 'python', 'def two_sum(): pass')).toBe(true);
    expect(writeCodingDraft('u1', 'lru_cache', 'javascript', '')).toBe(true);

    expect(readCodingDraft('u1', 'two_sum', 'javascript')).toBe('const a = 1;');
    expect(readCodingDraft('u1', 'two_sum', 'python')).toBe('def two_sum(): pass');
    expect(readCodingDraft('u1', 'lru_cache', 'javascript')).toBe('');

    removeCodingDraft('u1', 'two_sum', 'javascript');
    expect(readCodingDraft('u1', 'two_sum', 'javascript')).toBeNull();
    expect(readCodingDraft('u1', 'two_sum', 'python')).toBe('def two_sum(): pass');
  });

  it('persists coding session deadline and extracts API errors defensively', () => {
    const first = getOrCreateCodingSession('u1', 600, 1_000_000);
    const reloaded = getOrCreateCodingSession('u1', 600, 1_100_000);
    expect(reloaded).toEqual(first);
    expect(computeRemainingSeconds(first.deadlineMs, 1_100_000)).toBe(500);
    expect(formatCountdown(500)).toBe('08:20');

    clearCodingSession('u1');
    const fresh = getOrCreateCodingSession('u1', 600, 1_200_000);
    expect(fresh.deadlineMs).toBe(1_800_000);

    expect(extractApiErrorMessage({ error: 'Forbidden' }, 403)).toBe('Forbidden');
    expect(extractApiErrorMessage({ error: { message: 'Boom' } }, 500)).toBe('Boom');
    expect(extractApiErrorMessage(null, 502)).toBe('Request failed with HTTP 502.');
  });
});

describe('CodingIDE component (H-109 / #118)', () => {
  const twoProblems = FALLBACK_CODING_PROBLEMS.slice(0, 2);

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    hoisted.authUser = { id: 'user-118' };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('autosaves drafts, confirms language switch, and restores drafts across languages and reload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ status: 'ok', problems: twoProblems }))
    );

    const { unmount } = render(React.createElement(CodingIDE));
    const editor = (await screen.findByTestId('mock-editor')) as HTMLTextAreaElement;

    fireEvent.change(editor, { target: { value: 'function twoSum(nums, target) { return [0, 1]; }' } });
    await waitFor(() => {
      expect(
        window.localStorage.getItem(buildDraftStorageKey('user-118', twoProblems[0].id, 'javascript'))
      ).toBe('function twoSum(nums, target) { return [0, 1]; }');
    });

    const select = screen.getByLabelText('Coding language') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'python' } });

    expect(await screen.findByText(/Switch language to Python 3\?/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Keep JavaScript/i }));
    expect(select.value).toBe('javascript');
    expect(editor.value).toBe('function twoSum(nums, target) { return [0, 1]; }');

    fireEvent.change(select, { target: { value: 'python' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Switch language' }));
    expect(select.value).toBe('python');
    expect(editor.value).toBe(twoProblems[0].starter_code.python);

    fireEvent.change(editor, { target: { value: 'def two_sum(nums, target):\n    return [0, 1]' } });
    fireEvent.change(select, { target: { value: 'javascript' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Switch language' }));
    expect(editor.value).toBe('function twoSum(nums, target) { return [0, 1]; }');

    unmount();
    render(React.createElement(CodingIDE));
    const reloadedEditor = (await screen.findByTestId('mock-editor')) as HTMLTextAreaElement;
    expect(reloadedEditor.value).toBe('function twoSum(nums, target) { return [0, 1]; }');

    fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
    expect(reloadedEditor.value).toBe(twoProblems[0].starter_code.javascript);
    expect(readCodingDraft('user-118', twoProblems[0].id, 'javascript')).toBeNull();
  });

  it('supports Ctrl/Cmd+Enter run and Ctrl/Cmd+Shift+Enter submit shortcuts and ignores follow-up textarea', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return jsonResponse({ status: 'ok', problems: twoProblems });
      }
      const parsed = JSON.parse(String(init.body)) as { action: string; session_id?: string };
      if (parsed.action === 'run') {
        return jsonResponse({
          status: 'success',
          test_cases: [{ id: 'tc1', name: 'Standard', passed: true, input: {}, actual: [0, 1], expected: [0, 1] }],
        });
      }
      expect(parsed.session_id).toBeTruthy();
      return jsonResponse({
        status: 'ok',
        result: {
          problem_id: twoProblems[0].id,
          problem_title: twoProblems[0].title,
          overall_score: 90,
          passed_tests: 1,
          total_tests: 1,
          estimated_time_complexity: 'O(N)',
          estimated_space_complexity: 'O(N)',
          optimal_time_complexity: 'O(N)',
          optimal_space_complexity: 'O(N)',
          complexity_comparison: 'Optimal',
          code_quality_feedback: 'Clean',
          strengths: ['Fast'],
          improvement_areas: ['None'],
          interviewer_follow_up: 'What if sorted?',
          optimal_code_diff_note: 'Matches optimal',
        },
        test_cases: [{ id: 'tc1', name: 'Standard', passed: true, input: {}, actual: [0, 1], expected: [0, 1] }],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(CodingIDE));
    const editor = (await screen.findByTestId('mock-editor')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'function twoSum() { return [0, 1]; }' } });

    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[1]?.body ?? '').includes('"action":"run"'))).toBe(true);
    });

    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, shiftKey: true });
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[1]?.body ?? '').includes('"action":"submit"'))).toBe(true);
    });

    const callsBeforeFollowUp = fetchMock.mock.calls.length;
    const followUp = await screen.findByPlaceholderText('Type your reasoning...');
    fireEvent.keyDown(followUp, { key: 'Enter', ctrlKey: true });
    expect(fetchMock.mock.calls.length).toBe(callsBeforeFollowUp);
  });

  it('surfaces HTTP 403 on problem load and HTTP 500 on run/submit without masking errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Round 1 Viva required.' }, 403))
    );

    render(React.createElement(CodingIDE));
    expect(await screen.findByText('Unable to load coding assessment')).toBeTruthy();
    expect(screen.getByText('Round 1 Viva required.')).toBeTruthy();
    cleanup();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init?.method || init.method === 'GET') {
          return jsonResponse({ status: 'ok', problems: twoProblems });
        }
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      })
    );

    render(React.createElement(CodingIDE));
    const editor = (await screen.findByTestId('mock-editor')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'function twoSum() { return [0, 1]; }' } });

    fireEvent.click(screen.getByRole('button', { name: /Run Code/i }));
    expect(await screen.findByText('Request failed with HTTP 502.')).toBeTruthy();
    expect(screen.getByText('Execution service error')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Submit Code/i }));
    expect(await screen.findByText('Submission failed')).toBeTruthy();
  });

  it('records honest null/0 score on manual finalize and auto-submits on countdown expiry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const submitCalls: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (!init?.method || init.method === 'GET') {
          return jsonResponse({ status: 'ok', problems: twoProblems });
        }
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        submitCalls.push(body);
        return jsonResponse({
          status: 'compile_error',
          error: { message: 'SyntaxError: unexpected token' },
          result: {
            problem_id: twoProblems[0].id,
            problem_title: twoProblems[0].title,
            overall_score: 0,
            passed_tests: 0,
            total_tests: 4,
            estimated_time_complexity: 'Compilation Failed',
            estimated_space_complexity: 'Compilation Failed',
            optimal_time_complexity: 'O(N)',
            optimal_space_complexity: 'O(N)',
            complexity_comparison: 'Syntax error',
            code_quality_feedback: 'Fix syntax',
            strengths: [],
            improvement_areas: ['Fix syntax'],
            interviewer_follow_up: 'How do you catch syntax errors in CI?',
            optimal_code_diff_note: 'Ensure valid syntax',
          },
        });
      })
    );

    // Case 1: 0 evaluated problems -> Not scored, no localStorage 85
    const first = render(React.createElement(CodingIDE, { durationSeconds: 300 }));
    await screen.findByTestId('mock-editor');
    fireEvent.click(screen.getByRole('button', { name: /Finalize & Submit Exam/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Submit & Complete Exam/i }));

    const round2Keys = buildRound2StorageKeys('user-118');
    await waitFor(() => {
      expect(screen.getByText('Not scored')).toBeTruthy();
    });
    expect(window.localStorage.getItem(round2Keys.averageScore)).toBeNull();
    first.unmount();

    // Case 2: Countdown expiry auto-submits broken code and records honest 0/100
    render(React.createElement(CodingIDE, { durationSeconds: 2 }));
    const editor = (await screen.findByTestId('mock-editor')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'function broken(' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    await waitFor(() => {
      expect(submitCalls).toHaveLength(1);
      expect(window.localStorage.getItem(round2Keys.averageScore)).toBe('0');
      const dialog = screen.getByRole('alertdialog');
      expect(within(dialog).getByText('0 / 100')).toBeTruthy();
    });
  });
});

describe('POST /api/interview/coding deduplication (H-109 / #118)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.sessions.clear();
    hoisted.upserts.length = 0;
    hoisted.inserts.length = 0;
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'user-118' } },
      error: null,
    });
  });

  it('rejects malformed session_id values with 400', async () => {
    const req = new Request('http://localhost/api/interview/coding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit',
        session_id: 'bad id!',
        problem_id: 'two_sum',
        language: 'javascript',
        code: 'function twoSum(nums, target) { return [0, 1]; }',
      }),
    });
    const res = await codingPost(req);
    expect(res.status).toBe(400);
    expect(hoisted.upserts).toHaveLength(0);
  });

  it('upserts one coding_* row per session and computes honest merged score including 0', async () => {
    const sendSubmit = async (sessionId: string, problemId: string, code: string) => {
      const req = new Request('http://localhost/api/interview/coding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          session_id: sessionId,
          problem_id: problemId,
          language: 'javascript',
          code,
        }),
      });
      const res = await codingPost(req);
      expect(res.status).toBe(200);
      return (await res.json()) as { interview_id: string; result: { overall_score: number } };
    };

    const first = await sendSubmit(
      'session-alpha-1234',
      'two_sum',
      'function twoSum(nums, target) { const seen = new Map(); for (let i = 0; i < nums.length; i++) { const d = target - nums[i]; if (seen.has(d)) return [seen.get(d), i]; seen.set(nums[i], i); } return []; }'
    );
    const second = await sendSubmit(
      'session-alpha-1234',
      'two_sum',
      'function twoSum('
    );
    expect(second.interview_id).toBe(first.interview_id);
    expect(second.result.overall_score).toBe(0);
    expect(hoisted.sessions.size).toBe(1);
    const alphaRow = hoisted.sessions.get(first.interview_id);
    expect((alphaRow?.result as Record<string, unknown>)?.interview_score).toBe(0);
    expect((alphaRow?.viva_scores as Record<string, unknown>)?.overall_score).toBe(0);

    // Submitting a second problem in the same session still reuses the single session row
    const third = await sendSubmit(
      'session-alpha-1234',
      'use_debounce',
      'function debounce(fn, delay) { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); }; }'
    );
    expect(third.interview_id).toBe(first.interview_id);
    expect(hoisted.sessions.size).toBe(1);
    const updatedAlpha = hoisted.sessions.get(first.interview_id);
    const submissions = (updatedAlpha?.viva_scores as { submissions: Record<string, unknown> }).submissions;
    expect(Object.keys(submissions).sort()).toEqual(['two_sum', 'use_debounce']);
    const expectedAvg = Math.round((0 + third.result.overall_score) / 2);
    expect((updatedAlpha?.result as Record<string, unknown>)?.interview_score).toBe(expectedAvg);

    // A separate session_id creates a distinct row
    const otherSession = await sendSubmit(
      'session-beta-5678',
      'two_sum',
      'function twoSum('
    );
    expect(otherSession.interview_id).not.toBe(first.interview_id);
    expect(hoisted.sessions.size).toBe(2);
    expect(hoisted.inserts).toHaveLength(0);
  });
});
