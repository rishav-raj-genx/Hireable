import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import { hasAdminRole } from '@/lib/admin-dashboard';
import { DISCOVERED_JOB_COLUMNS } from '@/lib/discovered-jobs';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const runtime = 'nodejs';

interface ModerateJobBody {
  jobId?: unknown;
  action?: unknown;
  reason?: unknown;
}

const MAX_HIDDEN_REASON_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function revalidateFeedPaths(): void {
  try {
    revalidatePath('/dashboard/jobs');
    revalidatePath('/jobs');
    revalidatePath('/admin-jobs');
  } catch {
    // Non-fatal in environments without Next.js incremental cache context.
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const sessionClient = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await sessionClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const serviceClient = createSupabaseServiceClient();
    const { data: profile, error: profileError } = await serviceClient
      .from('profiles')
      .select('id, role, display_name, email')
      .eq('id', user.id)
      .maybeSingle();

    const profileValue: unknown = profile;
    if (profileError || !hasAdminRole(profileValue)) {
      return NextResponse.json({ error: 'MSOT admin access required.' }, { status: 403 });
    }

    const rawBody: unknown = await request.json().catch(() => null);
    const body: ModerateJobBody = isRecord(rawBody) ? rawBody : {};
    const jobId = readTrimmed(body.jobId);
    const action = readTrimmed(body.action).toLowerCase();
    const reason = readTrimmed(body.reason).slice(0, MAX_HIDDEN_REASON_LENGTH);

    if (!jobId) {
      return NextResponse.json({ error: 'jobId is required.' }, { status: 400 });
    }
    if (action !== 'hide' && action !== 'restore') {
      return NextResponse.json({ error: 'action must be "hide" or "restore".' }, { status: 400 });
    }
    if (action === 'hide' && !reason) {
      return NextResponse.json(
        { error: 'A moderation reason is required to hide and suppress a job.' },
        { status: 400 },
      );
    }

    const { data: existing, error: existingError } = await serviceClient
      .from('discovered_jobs')
      .select('id, title, company, publication_status, is_msot_post, hidden_reason, hidden_at, suppressed_from_refresh')
      .eq('id', jobId)
      .maybeSingle();

    if (existingError) {
      return NextResponse.json({ error: 'Could not load job record for moderation.' }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Job listing not found.' }, { status: 404 });
    }

    const nowIso = new Date().toISOString();
    const updatePayload =
      action === 'hide'
        ? {
            publication_status: 'unpublished',
            hidden_reason: reason,
            hidden_by: user.id,
            hidden_at: nowIso,
            suppressed_from_refresh: true,
            updated_at: nowIso,
          }
        : {
            publication_status: 'published',
            hidden_reason: null,
            hidden_by: null,
            hidden_at: null,
            suppressed_from_refresh: false,
            updated_at: nowIso,
          };

    const { data: updatedJob, error: updateError } = await serviceClient
      .from('discovered_jobs')
      .update(updatePayload)
      .eq('id', jobId)
      .select(DISCOVERED_JOB_COLUMNS)
      .maybeSingle();

    if (updateError || !updatedJob) {
      return NextResponse.json(
        { error: updateError?.message || 'Failed to update job moderation status.' },
        { status: 500 },
      );
    }

    revalidateFeedPaths();

    const actorName =
      readTrimmed(profile?.display_name)
      || readTrimmed(profile?.email).split('@')[0]
      || 'MSOT Staff';
    const title = readTrimmed(existing.title) || 'Job listing';
    const company = readTrimmed(existing.company);
    const previousStatus = readTrimmed(existing.publication_status) || null;
    const summary =
      action === 'hide'
        ? `Hidden & suppressed "${title}"${company ? ` at ${company}` : ''}: ${reason}`
        : `Restored "${title}"${company ? ` at ${company}` : ''} and lifted refresh suppression.`;

    let warning: string | null = null;
    const { error: auditError } = await serviceClient.from('msot_job_audit_logs').insert({
      job_id: jobId,
      action: action === 'hide' ? 'unpublished' : 'restored',
      previous_status: previousStatus,
      next_status: action === 'hide' ? 'unpublished' : 'published',
      actor_id: user.id,
      actor_name: actorName,
      summary,
      changes: {
        moderation_action: action,
        hidden_reason: action === 'hide' ? reason : null,
        suppressed_from_refresh: action === 'hide',
      },
    });
    if (auditError) {
      warning = 'Job updated and cache invalidated, but audit log could not be recorded.';
    }

    return NextResponse.json({
      success: true,
      job: updatedJob,
      ...(warning ? { warning } : {}),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to moderate job listing.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
