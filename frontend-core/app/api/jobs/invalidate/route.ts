/**
 * POST /api/jobs/invalidate
 *
 * Called when a student saves a new target_role on their profile.
 * Deletes unreferenced discovered jobs scoped to that student so the
 * next visit to the jobs page triggers a fresh discovery query while
 * preserving official MSOT posts and application_tracker.job_id history.
 */
import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';

export const runtime = 'nodejs';

const ID_CHUNK_SIZE = 200;

interface DiscoveredJobIdRow {
  id?: string | null;
}

interface ApplicationJobIdRow {
  job_id?: string | null;
}

function chunkIds(ids: readonly string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

export async function POST(): Promise<NextResponse> {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    // Use the service role client to inspect tracker references and invalidate owned cache rows.
    const serviceClient = createSupabaseServiceClient();
    const { data: jobRows, error: jobsError } = await serviceClient
      .from('discovered_jobs')
      .select('id')
      .eq('student_id', user.id)
      .eq('is_msot_post', false);

    if (jobsError) {
      return NextResponse.json(
        { success: false, error: jobsError.message || 'Failed to read cached jobs.' },
        { status: 500 },
      );
    }

    const candidateIds = ((jobRows ?? []) as DiscoveredJobIdRow[])
      .map((row) => row.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    const referencedIds = new Set<string>();
    for (const batch of chunkIds(candidateIds, ID_CHUNK_SIZE)) {
      const { data: trackerRows, error: trackerError } = await serviceClient
        .from('application_tracker')
        .select('job_id')
        .in('job_id', batch);

      if (trackerError) {
        return NextResponse.json(
          { success: false, error: trackerError.message || 'Failed to verify application history.' },
          { status: 500 },
        );
      }

      for (const row of (trackerRows ?? []) as ApplicationJobIdRow[]) {
        if (typeof row.job_id === 'string' && row.job_id.length > 0) {
          referencedIds.add(row.job_id);
        }
      }
    }

    const deletableIds = candidateIds.filter((id) => !referencedIds.has(id));
    for (const batch of chunkIds(deletableIds, ID_CHUNK_SIZE)) {
      const { error: deleteError } = await serviceClient
        .from('discovered_jobs')
        .delete()
        .eq('student_id', user.id)
        .eq('is_msot_post', false) // Never delete official MSOT posts
        .in('id', batch);

      if (deleteError) {
        return NextResponse.json(
          { success: false, error: deleteError.message || 'Failed to invalidate job cache.' },
          { status: 500 },
        );
      }
    }

    revalidatePath('/dashboard/jobs');
    revalidatePath('/jobs');

    return NextResponse.json({
      success: true,
      studentId: user.id,
      deletedCount: deletableIds.length,
      preservedCount: candidateIds.length - deletableIds.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to invalidate job cache.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

