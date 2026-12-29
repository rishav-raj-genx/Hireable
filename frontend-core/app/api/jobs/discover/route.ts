import { NextRequest, NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { getOptionalAutomationBaseUrl, serviceRequest } from '@/lib/backend-services';
import { discoverAndCacheJobs } from '@/lib/jsearch-service';

export const runtime = 'nodejs';

const DEFAULT_MAX_DISCOVER_RESULTS = 100;
const MIN_DISCOVER_RESULTS = 1;
const MAX_DISCOVER_RESULTS = 100;

interface DiscoverRequestOptions {
  forceRefresh: boolean;
  queryOverride: string;
  locationsOverride: string[];
  maxResults: number;
}

function parseDiscoverOptions(raw: unknown): DiscoverRequestOptions {
  const defaults: DiscoverRequestOptions = {
    forceRefresh: false,
    queryOverride: '',
    locationsOverride: [],
    maxResults: DEFAULT_MAX_DISCOVER_RESULTS,
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaults;
  const record = raw as Record<string, unknown>;

  const rawQuery = typeof record.query === 'string'
    ? record.query
    : typeof record.role === 'string'
      ? record.role
      : '';

  const rawLocations = Array.isArray(record.locations)
    ? record.locations.filter((loc): loc is string => typeof loc === 'string' && loc.trim().length > 0).map((loc) => loc.trim())
    : typeof record.location === 'string' && record.location.trim().length > 0
      ? [record.location.trim()]
      : [];

  let maxResults = DEFAULT_MAX_DISCOVER_RESULTS;
  if (typeof record.max_results === 'number' && Number.isFinite(record.max_results)) {
    maxResults = Math.min(MAX_DISCOVER_RESULTS, Math.max(MIN_DISCOVER_RESULTS, Math.floor(record.max_results)));
  }

  return {
    forceRefresh: Boolean(record.force_refresh),
    queryOverride: rawQuery.trim().slice(0, 128),
    locationsOverride: rawLocations.slice(0, 20),
    maxResults,
  };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { data: profile, error } = await supabase
      .from('profiles')
      .select('target_role,target_locations,skills,onboarding_completed_at')
      .eq('id', user.id)
      .single();

    if (error || !profile) {
      return NextResponse.json(
        { error: 'Complete your profile before discovering jobs.' },
        { status: 409 },
      );
    }

    let requestOptions: DiscoverRequestOptions = {
      forceRefresh: false,
      queryOverride: '',
      locationsOverride: [],
      maxResults: DEFAULT_MAX_DISCOVER_RESULTS,
    };
    try {
      const body: unknown = await request.json();
      requestOptions = parseDiscoverOptions(body);
    } catch {
      // Body may be empty — that's fine
    }

    const { forceRefresh, queryOverride, locationsOverride, maxResults } = requestOptions;
    const effectiveTargetRole =
      queryOverride || (profile.target_role as string | null)?.trim() || 'Full-Stack Software Engineer';

    const profileSkills = Array.isArray(profile.skills)
      ? (profile.skills as unknown[])
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter(Boolean)
      : [];

    const targetLocations: string[] = Array.isArray(profile.target_locations)
      ? (profile.target_locations as unknown[]).filter(
          (l): l is string => typeof l === 'string' && l.trim().length > 0,
        )
      : [];

    // Always include India/Remote so JSearch has a location context
    const locations = locationsOverride.length > 0
      ? locationsOverride
      : targetLocations.length > 0
        ? targetLocations
        : ['India', 'Remote'];

    // Primary path: Query automation discovery service if configured
    const automationBase = getOptionalAutomationBaseUrl();
    if (automationBase) {
      try {
        const payload = await serviceRequest(`${automationBase}/api/discover-jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            student_id: user.id,
            target_role: effectiveTargetRole,
            locations,
            skills: profileSkills,
            max_results: maxResults,
            force_refresh: forceRefresh,
          }),
          timeoutMs: 25_000,
        });

        const payloadRecord = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;
        const discoveredList = payloadRecord && Array.isArray(payloadRecord.jobs) ? payloadRecord.jobs : [];
        if (discoveredList.length > 0) {
          return NextResponse.json(payload);
        }
      } catch (automationErr) {
        console.warn('Automation service unreachable or timed out; proceeding with direct JSearch engine:', automationErr);
      }
    }

    // Secondary path: Direct JSearch engine with service-role Supabase caching (matches RLS)
    try {
      const serviceClient = createSupabaseServiceClient();
      const freshJobs = await discoverAndCacheJobs({
        supabase: serviceClient,
        studentId: user.id,
        targetRole: effectiveTargetRole,
        skills: profileSkills,
        locations,
        forceRefresh,
      });

      if (freshJobs.length > 0) {
        const capped = freshJobs.slice(0, maxResults);
        return NextResponse.json({
          count: capped.length,
          total_available: freshJobs.length,
          max_results: maxResults,
          jobs: capped,
          freshness: { source: 'jsearch_direct' },
        });
      }
    } catch (directJSearchErr) {
      console.warn('Direct JSearch call failed:', directJSearchErr);
    }

    // Tertiary path: Return only this student's, global (student_id IS NULL), or official MSOT published jobs
    const { data: cachedDbJobs, error: cacheError } = await supabase
      .from('discovered_jobs')
      .select('*')
      .eq('publication_status', 'published')
      .or(`student_id.eq.${user.id},student_id.is.null,is_msot_post.eq.true`)
      .order('relevance_score', { ascending: false })
      .limit(maxResults);

    if (cacheError) {
      return NextResponse.json(
        { error: cacheError.message || 'Failed to read cached jobs.' },
        { status: 502 },
      );
    }

    const rows = cachedDbJobs ?? [];
    return NextResponse.json({
      count: rows.length,
      total_available: rows.length,
      max_results: maxResults,
      jobs: rows,
      freshness: { source: 'supabase_cache' },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Job discovery failed.' },
      { status: 502 },
    );
  }
}
