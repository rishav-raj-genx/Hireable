import { NextRequest, NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { getInternalServiceToken, getProfileReviewBaseUrl } from '@/lib/backend-services';
import { normalizeGitHubMetadata, parseGitHubRepoUrl } from '@/lib/github-repo';

interface GitHubImportRequestBody {
  url?: string;
  forceRefresh?: boolean;
}

export const runtime = 'nodejs';
export const maxDuration = 30;

const UPSTREAM_TIMEOUT_MS = 15_000;

function extractUpstreamError(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null) {
    const record = payload as Record<string, unknown>;
    if (typeof record.detail === 'string' && record.detail.trim()) return record.detail.trim();
    if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
  }
  return fallback;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const supabase = createServerSessionClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as GitHubImportRequestBody | null;
  const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
  const parsed = parseGitHubRepoUrl(rawUrl);

  if (!parsed) {
    return NextResponse.json(
      { error: 'Enter a valid public GitHub repository URL (https://github.com/owner/repo).' },
      { status: 400 },
    );
  }

  let baseUrl: string;
  try {
    baseUrl = getProfileReviewBaseUrl();
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Profile review service URL is not configured.' },
      { status: 500 },
    );
  }

  const serviceToken = getInternalServiceToken();
  if (!serviceToken) {
    return NextResponse.json(
      { error: 'Server misconfiguration: INTERNAL_SERVICE_SECRET is not configured.' },
      { status: 500 },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamResponse = await fetch(`${baseUrl}/github/repo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${serviceToken}`,
      },
      body: JSON.stringify({
        url: parsed.canonicalUrl,
        force_refresh: body?.forceRefresh === true,
      }),
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const payload: unknown = await upstreamResponse.json().catch(() => null);
    if (!upstreamResponse.ok) {
      const statusCode =
        upstreamResponse.status >= 400 && upstreamResponse.status < 600
          ? upstreamResponse.status
          : 502;
      const errorMessage = extractUpstreamError(
        payload,
        `GitHub repository import failed (${upstreamResponse.status}).`,
      );
      return NextResponse.json({ error: errorMessage }, { status: statusCode });
    }

    const metadata = normalizeGitHubMetadata(payload);
    if (!metadata) {
      return NextResponse.json(
        { error: 'Upstream service returned incomplete repository metadata.' },
        { status: 502 },
      );
    }

    return NextResponse.json(metadata, { status: 200 });
  } catch (err: unknown) {
    clearTimeout(timeout);
    if (err instanceof Error && err.name === 'AbortError') {
      return NextResponse.json(
        { error: 'Timed out while fetching repository metadata from GitHub.' },
        { status: 504 },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to reach the GitHub metadata service.' },
      { status: 502 },
    );
  }
}
