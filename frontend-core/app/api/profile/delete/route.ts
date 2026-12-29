import { NextResponse } from 'next/server';
import { purgeUserStorageObjects } from '@/lib/document-storage';
import { createAdminClient } from '@/lib/supabase-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const runtime = 'nodejs';

interface ProfilePathsRow {
  resume_pdf_path?: string | null;
  linkedin_pdf_path?: string | null;
}

export async function DELETE() {
  try {
    const sessionClient = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await sessionClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const admin = createAdminClient();
    const { data: profileRow, error: profileError } = await admin
      .from('profiles')
      .select('resume_pdf_path, linkedin_pdf_path')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError) {
      return NextResponse.json(
        { error: profileError.message || 'Unable to read account profile before deletion.' },
        { status: 500 },
      );
    }

    const typedProfile = (profileRow ?? null) as ProfilePathsRow | null;
    const extraDocumentPaths = [
      typedProfile?.resume_pdf_path,
      typedProfile?.linkedin_pdf_path,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

    // Remove physical objects through the Storage API before database cascade deletion.
    const purgeResult = await purgeUserStorageObjects(admin.storage, user.id, extraDocumentPaths);
    if (purgeResult.error) {
      return NextResponse.json({ error: purgeResult.error }, { status: 502 });
    }

    const { error: rpcError } = await sessionClient.rpc('delete_user_account');
    if (rpcError) {
      return NextResponse.json(
        { error: rpcError.message || 'Failed to delete account data.' },
        { status: 500 },
      );
    }

    try {
      await sessionClient.auth.signOut();
    } catch {
      // Account and auth user are already deleted; client sign-out clears remaining local state.
    }

    return NextResponse.json({
      success: true,
      removedStorageObjects: purgeResult.removedCount,
      skippedBuckets: purgeResult.skippedBuckets,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to delete account.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
