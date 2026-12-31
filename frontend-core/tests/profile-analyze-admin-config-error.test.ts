import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/profile-review/analyze/route';

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: vi.fn(),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: vi.fn(),
}));

const SECRET_LOOKING_VALUE = 'sk-live-do-not-leak-this-service-role-value';

describe('POST /api/profile-review/analyze admin client config failure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns structured 503 JSON without leaking env or secrets when createAdminClient fails', async () => {
    const { createAdminClient } = await import('@/lib/supabase-server');
    const { createServerSessionClient } = await import('@/lib/supabase-session-server');

    vi.mocked(createAdminClient).mockImplementation(() => {
      throw new Error(
        `[supabase-server] Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. leaked=${SECRET_LOOKING_VALUE}`,
      );
    });

    const req = new Request('http://localhost:3000/api/profile-review/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'user-123' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(503);

    const raw = await res.text();
    expect(raw).not.toContain(SECRET_LOOKING_VALUE);
    expect(raw).not.toContain('SUPABASE_SERVICE_ROLE_KEY');

    const body = JSON.parse(raw) as { error?: unknown; code?: unknown; errorId?: unknown };
    expect(typeof body.error).toBe('string');
    expect((body.error as string).trim().length).toBeGreaterThan(0);
    expect(body.code).toBe('SUPABASE_CONFIG_ERROR');
    expect(typeof body.errorId).toBe('string');
    expect((body.errorId as string).length).toBeGreaterThan(0);

    expect(createServerSessionClient).not.toHaveBeenCalled();
  });
});
