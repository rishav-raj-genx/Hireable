import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/health/route';

const SECRET_DETAIL = 'connect ECONNREFUSED 10.0.0.12:8001';

function getHealth(query = ''): Promise<Response> {
  return GET(new Request(`http://localhost:3000/api/health${query}`));
}

describe('GET /api/health', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv('PROFILE_REVIEW_API_URL', 'http://profile.test');
    vi.stubEnv('INTERVIEW_SERVICE_URL', 'http://interview.test/health');
    vi.stubEnv('AUTOMATION_API_URL', 'http://automation.test/');
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock.mockImplementation(async () => Response.json({ status: 'ok' }));
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(['', '?mode=liveness'])('stays 200 when every backend is down (%j)', async (query) => {
    fetchMock.mockRejectedValue(new Error(SECRET_DETAIL));

    const response = await getHealth(query);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', mode: 'liveness' });
  });

  it('is ready when every backend answers', async () => {
    const response = await getHealth('?mode=readiness');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ok',
      mode: 'readiness',
      ready: true,
      services: {
        profile: { status: 'ok', httpStatus: 200 },
        interview: { status: 'ok', httpStatus: 200 },
        automation: { status: 'ok', httpStatus: 200 },
      },
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'http://profile.test/health',
      'http://interview.test/health',
      'http://automation.test/',
    ]);
  });

  it('answers 503 without the raw error when a backend is unreachable', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('profile')) throw new Error(SECRET_DETAIL);
      return Response.json({ status: 'ok' });
    });

    const response = await getHealth('?mode=readiness');
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text)).toMatchObject({
      status: 'degraded',
      ready: false,
      services: {
        profile: { status: 'error', httpStatus: null, reason: 'unreachable' },
        interview: { status: 'ok' },
      },
    });
    expect(text).not.toContain('ECONNREFUSED');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(SECRET_DETAIL));
  });

  it("answers 503 without a failing backend's response body", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ detail: 'Traceback: db password' }, { status: 500 }),
    );

    const response = await getHealth('?mode=readiness');
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text).services.interview).toEqual({
      status: 'error',
      httpStatus: 500,
      reason: 'unhealthy',
    });
    expect(text).not.toContain('Traceback');
  });

  it('reports configuration problems without naming the variable', async () => {
    vi.stubEnv('INTERVIEW_SERVICE_URL', '');
    vi.stubEnv('AUTOMATION_API_URL', 'not a url');

    const response = await getHealth('?mode=readiness');
    const text = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(text).services).toMatchObject({
      interview: { reason: 'not_configured' },
      automation: { reason: 'invalid_configuration' },
    });
    expect(text).not.toMatch(/_URL/);
  });

  it('rejects an unknown mode', async () => {
    const response = await getHealth('?mode=ready');

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
