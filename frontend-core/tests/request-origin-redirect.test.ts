import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as callbackGet } from '@/app/auth/callback/route';
import { buildRequestOrigin } from '@/lib/request-origin';
import { middleware } from '@/middleware';
import { createMiddlewareSessionClient } from '@/lib/supabase-session-server';

vi.mock('@/lib/supabase-session-server', () => ({
  createMiddlewareSessionClient: vi.fn(),
}));

describe('buildRequestOrigin', () => {
  it('preserves 127.0.0.1 host header when request.url is normalized to localhost', () => {
    const request = new Request('http://localhost:3019/dashboard/tracker', {
      headers: { host: '127.0.0.1:3019' },
    });

    expect(buildRequestOrigin(request)).toBe('http://127.0.0.1:3019');
  });

  it('preserves localhost host and supports bracketed IPv6 loopback', () => {
    const localhostReq = new Request('http://localhost:3019/dashboard/tracker', {
      headers: { host: 'localhost:3019' },
    });
    const ipv6Req = new Request('http://localhost:3019/dashboard/tracker', {
      headers: { host: '[::1]:3019' },
    });

    expect(buildRequestOrigin(localhostReq)).toBe('http://localhost:3019');
    expect(buildRequestOrigin(ipv6Req)).toBe('http://[::1]:3019');
  });

  it('uses valid x-forwarded-host and x-forwarded-proto behind a reverse proxy', () => {
    const request = new Request('http://localhost:3019/auth/callback', {
      headers: {
        host: '127.0.0.1:3019',
        'x-forwarded-host': 'app.hireable.example',
        'x-forwarded-proto': 'https',
      },
    });

    expect(buildRequestOrigin(request)).toBe('https://app.hireable.example');
  });

  it('rejects comma-separated, credential-bearing, path-bearing, and out-of-range host headers', () => {
    const badForwardedValues = [
      'app.hireable.example, evil.example',
      'evil.example@app.hireable.example',
      'app.hireable.example/path',
      'app.hireable.example:99999',
      'app.hireable.example:0',
      'bad host',
      '[999::zzz]:3019',
    ];

    for (const badHost of badForwardedValues) {
      const reqWithGoodHost = new Request('http://localhost:3019/auth/callback', {
        headers: {
          host: '127.0.0.1:3019',
          'x-forwarded-host': badHost,
        },
      });
      expect(buildRequestOrigin(reqWithGoodHost)).toBe('http://127.0.0.1:3019');
    }

    const reqWithOnlyBadHost = new Request('http://localhost:3019/auth/callback', {
      headers: { host: 'evil.example@127.0.0.1:3019' },
    });
    expect(buildRequestOrigin(reqWithOnlyBadHost)).toBe('http://localhost:3019');
  });

  it('rejects malformed or non-http(s) x-forwarded-proto values', () => {
    for (const badProto of ['javascript', 'https, http', 'ftp', 'https:']) {
      const request = new Request('http://localhost:3019/auth/callback', {
        headers: {
          host: '127.0.0.1:3019',
          'x-forwarded-proto': badProto,
        },
      });
      expect(buildRequestOrigin(request)).toBe('http://127.0.0.1:3019');
    }
  });

  it('falls back to request.url origin when host headers are absent', () => {
    const request = new Request('https://fallback.example/auth/callback');
    expect(buildRequestOrigin(request)).toBe('https://fallback.example');
  });
});

describe('H-003 redirect host preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves 127.0.0.1 host on middleware guest redirect when request.url is normalized to localhost', async () => {
    vi.mocked(createMiddlewareSessionClient).mockImplementation(() => {
      throw new Error('No Supabase config in guest test');
    });

    const request = new NextRequest('http://localhost:3019/dashboard/tracker', {
      headers: { host: '127.0.0.1:3019' },
    });

    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://127.0.0.1:3019/auth?redirectTo=%2Fdashboard%2Ftracker'
    );
  });

  it('preserves 127.0.0.1 host and copied cookies on middleware redirectWithCookies', async () => {
    vi.mocked(createMiddlewareSessionClient).mockImplementation((_req, sourceResponse) => {
      sourceResponse.cookies.set('sb-refresh-token', 'refreshed-value', {
        httpOnly: true,
        path: '/',
      });

      const mockClient = {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            data: { user: { id: 'student-1' } },
            error: null,
          }),
        },
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { role: 'student', onboarding_completed_at: null },
                error: null,
              }),
            }),
          }),
        }),
      };

      return mockClient as unknown as ReturnType<typeof createMiddlewareSessionClient>;
    });

    const request = new NextRequest('http://localhost:3019/dashboard/tracker', {
      headers: { host: '127.0.0.1:3019' },
    });

    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://127.0.0.1:3019/auth?mode=signup&resume=1'
    );
    expect(response.cookies.get('sb-refresh-token')?.value).toBe('refreshed-value');
    expect(response.cookies.get('sb-refresh-token')?.httpOnly).toBe(true);
  });

  it('preserves localhost host on middleware guest redirect', async () => {
    vi.mocked(createMiddlewareSessionClient).mockImplementation(() => {
      throw new Error('No Supabase config in guest test');
    });

    const request = new NextRequest('http://localhost:3019/dashboard/tracker', {
      headers: { host: 'localhost:3019' },
    });

    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://localhost:3019/auth?redirectTo=%2Fdashboard%2Ftracker'
    );
  });

  it('preserves 127.0.0.1 host on /auth/callback error redirect', async () => {
    const request = new Request('http://localhost:3019/auth/callback', {
      headers: { host: '127.0.0.1:3019' },
    });

    const response = await callbackGet(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'http://127.0.0.1:3019/auth?error=could_not_authenticate'
    );
  });

  it('uses x-forwarded-host and x-forwarded-proto on /auth/callback redirect behind a proxy', async () => {
    const request = new Request('http://localhost:3019/auth/callback', {
      headers: {
        host: '127.0.0.1:3019',
        'x-forwarded-host': 'app.hireable.example',
        'x-forwarded-proto': 'https',
      },
    });

    const response = await callbackGet(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      'https://app.hireable.example/auth?error=could_not_authenticate'
    );
  });
});
