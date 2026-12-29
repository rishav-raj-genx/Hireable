import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  execFileSync: vi.fn(),
  upserts: [] as Array<Record<string, unknown>>,
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    execFileSync: hoisted.execFileSync,
  };
});

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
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
                data: { id: 'user-62', interview_credits: 3, is_premium: false, scores: {} },
                error: null,
              }),
            }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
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
                      id: 'viva_62',
                      config: { type: 'viva', round: 1 },
                      status: 'completed',
                      result: { interview_score: 75 },
                    },
                  ],
                  error: null,
                }),
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          upsert: async (row: Record<string, unknown>) => {
            hoisted.upserts.push(row);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { POST as codingPost } from '@/app/api/interview/coding/route';

function makeRequest(problemId: string, language: string, code: string, action: 'run' | 'submit' = 'submit'): Request {
  return new Request('http://localhost/api/interview/coding', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action,
      session_id: 'session-issue-62',
      problem_id: problemId,
      language,
      code,
    }),
  });
}

describe('Issue #62: JS behavioral tests and runner error classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.upserts.length = 0;
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'user-62' } }, error: null });
  });

  it('fails stub debounce with empty .cancel() instead of passing type checks', async () => {
    const stub = `
function debounce(fn, delayMs) {
  function debounced(...args) {}
  debounced.cancel = () => {};
  return debounced;
}
`;
    const res = await codingPost(makeRequest('use_debounce', 'javascript', stub));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      test_cases: Array<{ id: string; passed: boolean }>;
      result: { overall_score: number; passed_tests: number; total_tests: number; strengths: string[] };
    };
    expect(body.result.passed_tests).toBe(0);
    expect(body.result.total_tests).toBe(3);
    expect(body.result.overall_score).toBe(0);
    expect(body.result.strengths).toEqual([]);
    expect(body.test_cases.every((tc) => !tc.passed)).toBe(true);
  });

  it('passes valid debounce with coalescing, context forwarding, and cancellation', async () => {
    const valid = `
function debounce(fn, delayMs) {
  let timerId = null;
  function debounced(...args) {
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(() => {
      fn.apply(this, args);
      timerId = null;
    }, delayMs);
  }
  debounced.cancel = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };
  return debounced;
}
`;
    const res = await codingPost(makeRequest('use_debounce', 'javascript', valid));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { overall_score: number; passed_tests: number; total_tests: number };
    };
    expect(body.result.passed_tests).toBe(3);
    expect(body.result.total_tests).toBe(3);
    expect(body.result.overall_score).toBeGreaterThanOrEqual(90);
  });

  it('fails empty and substring-spoofed fetchWithRetry submissions', async () => {
    const empty = `
async function fetchWithRetry(url, options = {}, maxRetries = 3, backoffMs = 200) {
  // for (attempt) Math.pow backoff 404 throw status
}
`;
    const res = await codingPost(makeRequest('fetch_with_retry', 'javascript', empty));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      test_cases: Array<{ id: string; passed: boolean }>;
      result: { overall_score: number; passed_tests: number; total_tests: number };
    };
    expect(body.result.passed_tests).toBe(0);
    expect(body.result.total_tests).toBe(3);
    expect(body.result.overall_score).toBe(0);
    expect(body.test_cases.every((tc) => !tc.passed)).toBe(true);
  });

  it('passes valid fetchWithRetry and fails tc3 when retrying on 404', async () => {
    const valid = `
async function fetchWithRetry(url, options = {}, maxRetries = 3, backoffMs = 200) {
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, options);
      if (res.ok) return res;
      if (res.status >= 400 && res.status < 500) {
        return res;
      }
      throw new Error('HTTP ' + res.status);
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) break;
      await new Promise((resolve) => setTimeout(resolve, backoffMs * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}
`;
    const validRes = await codingPost(makeRequest('fetch_with_retry', 'javascript', valid));
    expect(validRes.status).toBe(200);
    const validBody = (await validRes.json()) as {
      result: { overall_score: number; passed_tests: number; total_tests: number };
    };
    expect(validBody.result.passed_tests).toBe(3);
    expect(validBody.result.overall_score).toBeGreaterThanOrEqual(90);

    const retriesOn404 = valid.replace('if (res.status >= 400 && res.status < 500) {\n        return res;\n      }', '');
    const badRes = await codingPost(makeRequest('fetch_with_retry', 'javascript', retriesOn404));
    expect(badRes.status).toBe(200);
    const badBody = (await badRes.json()) as {
      test_cases: Array<{ id: string; passed: boolean }>;
      result: { passed_tests: number };
    };
    expect(badBody.result.passed_tests).toBe(2);
    expect(badBody.test_cases.find((tc) => tc.id === 'tc3')?.passed).toBe(false);
  });

  it('returns 504 timeout for JS infinite loops without persisting a compile_error score', async () => {
    const infiniteJs = `
function twoSum(nums, target) {
  return [0, 1];
}
while (true) {}
`;
    const res = await codingPost(makeRequest('two_sum', 'javascript', infiniteJs));
    expect(res.status).toBe(504);
    const body = (await res.json()) as { status: string; error: { type: string } };
    expect(body.status).toBe('timeout');
    expect(body.error.type).toBe('TimeoutError');
    expect(hoisted.upserts).toHaveLength(0);
  });

  it('distinguishes Python runner timeout (504) and missing python3 (503) from compile_error', async () => {
    const timeoutErr = Object.assign(new Error('spawnSync python3 ETIMEDOUT'), {
      code: 'ETIMEDOUT',
      killed: true,
      signal: 'SIGTERM',
    });
    hoisted.execFileSync.mockImplementationOnce(() => {
      throw timeoutErr;
    });
    const timeoutRes = await codingPost(
      makeRequest('two_sum', 'python', 'def two_sum(nums, target):\n    while True: pass\n'),
    );
    expect(timeoutRes.status).toBe(504);
    const timeoutBody = (await timeoutRes.json()) as { status: string };
    expect(timeoutBody.status).toBe('timeout');
    expect(hoisted.upserts).toHaveLength(0);

    const missingErr = Object.assign(new Error('spawnSync python3 ENOENT'), {
      code: 'ENOENT',
    });
    hoisted.execFileSync.mockImplementationOnce(() => {
      throw missingErr;
    });
    const unavailableRes = await codingPost(
      makeRequest('two_sum', 'python', 'def two_sum(nums, target):\n    return [0, 1]\n'),
    );
    expect(unavailableRes.status).toBe(503);
    const unavailableBody = (await unavailableRes.json()) as { status: string };
    expect(unavailableBody.status).toBe('runner_unavailable');
    expect(hoisted.upserts).toHaveLength(0);
  });
});
