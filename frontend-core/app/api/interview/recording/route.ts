import { NextRequest, NextResponse } from 'next/server';

import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  INTERVIEW_RECORDING_BUCKET,
  INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS,
  extractInterviewRecordingPath,
  isSignedRecordingUrlExpired,
} from '@/lib/interview-recording';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
};

function readHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const supabase = createServerSessionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const interviewId = request.nextUrl.searchParams.get('interviewId')?.trim() ?? '';
  if (!interviewId) {
    return NextResponse.json(
      { error: 'interviewId is required.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let adminClient: ReturnType<typeof createSupabaseServiceClient>;
  try {
    adminClient = createSupabaseServiceClient();
  } catch {
    return NextResponse.json(
      { error: 'Recording service is not configured.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { data: sessionRecord, error: sessionError } = await adminClient
    .from('interview_sessions')
    .select('id, user_id, student_id, audio_url, result')
    .eq('id', interviewId)
    .maybeSingle();

  if (sessionError) {
    console.error('[Interview Recording] Failed to load session:', sessionError);
    return NextResponse.json(
      { error: 'Unable to load interview recording metadata.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (!sessionRecord) {
    return NextResponse.json(
      { error: 'Interview session not found.' },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const ownerId =
    (typeof sessionRecord.user_id === 'string' && sessionRecord.user_id) ||
    (typeof sessionRecord.student_id === 'string' && sessionRecord.student_id) ||
    '';

  if (ownerId !== user.id) {
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    const profileValue: unknown = profile;
    if (profileError || !hasAdminRole(profileValue)) {
      return NextResponse.json(
        { error: 'You are not authorized to access this interview recording.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  }

  const resultRecord =
    typeof sessionRecord.result === 'object' &&
    sessionRecord.result !== null &&
    !Array.isArray(sessionRecord.result)
      ? (sessionRecord.result as Record<string, unknown>)
      : {};

  const primaryAudio = sessionRecord.audio_url;
  const fallbackAudio = resultRecord.audio_url;
  const objectPath =
    extractInterviewRecordingPath(primaryAudio) ??
    extractInterviewRecordingPath(fallbackAudio);

  if (!objectPath) {
    const externalUrl = readHttpUrl(primaryAudio) ?? readHttpUrl(fallbackAudio);
    if (!externalUrl) {
      return NextResponse.json(
        { error: 'No recording is attached to this interview.', audioUrl: null, audioStatus: 'missing' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    if (isSignedRecordingUrlExpired(externalUrl)) {
      return NextResponse.json(
        { error: 'Interview recording link has expired.', audioUrl: null, audioStatus: 'expired' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { audioUrl: externalUrl, audioStatus: 'available', expiresIn: null },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const { data: signedData, error: signedError } = await adminClient.storage
      .from(INTERVIEW_RECORDING_BUCKET)
      .createSignedUrl(objectPath, INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS);

    const signedUrl = readHttpUrl(signedData?.signedUrl);
    if (signedError || !signedUrl) {
      const message = signedError?.message || 'Recording file could not be signed.';
      const isMissing = /not found|no such/i.test(message);
      return NextResponse.json(
        {
          error: isMissing
            ? 'Interview recording could not be found.'
            : 'Unable to generate a temporary playback URL.',
          audioUrl: null,
          audioStatus: isMissing ? 'expired' : 'error',
        },
        { status: isMissing ? 404 : 502, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        audioUrl: signedUrl,
        audioStatus: 'available',
        expiresIn: INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    console.error('[Interview Recording] Unexpected signing error:', err);
    return NextResponse.json(
      { error: 'Unable to generate a temporary playback URL.', audioUrl: null, audioStatus: 'error' },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const supabase = createServerSessionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const interviewId = request.nextUrl.searchParams.get('interviewId')?.trim() ?? '';
  if (!interviewId) {
    return NextResponse.json(
      { error: 'interviewId is required.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let adminClient: ReturnType<typeof createSupabaseServiceClient>;
  try {
    adminClient = createSupabaseServiceClient();
  } catch {
    return NextResponse.json(
      { error: 'Recording service is not configured.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { data: sessionRecord, error: sessionError } = await adminClient
    .from('interview_sessions')
    .select('id, user_id, student_id, audio_url, result')
    .eq('id', interviewId)
    .maybeSingle();

  if (sessionError) {
    console.error('[Interview Recording] Failed to load session for delete:', sessionError);
    return NextResponse.json(
      { error: 'Unable to load interview recording metadata.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (!sessionRecord) {
    return NextResponse.json(
      { error: 'Interview session not found.' },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const ownerId =
    (typeof sessionRecord.user_id === 'string' && sessionRecord.user_id) ||
    (typeof sessionRecord.student_id === 'string' && sessionRecord.student_id) ||
    '';

  if (ownerId !== user.id) {
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    const profileValue: unknown = profile;
    if (profileError || !hasAdminRole(profileValue)) {
      return NextResponse.json(
        { error: 'You are not authorized to delete this interview recording.' },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  }

  const resultRecord =
    typeof sessionRecord.result === 'object' &&
    sessionRecord.result !== null &&
    !Array.isArray(sessionRecord.result)
      ? (sessionRecord.result as Record<string, unknown>)
      : null;

  const pathsSet = new Set<string>();
  const primaryPath = extractInterviewRecordingPath(sessionRecord.audio_url);
  if (primaryPath) pathsSet.add(primaryPath);
  const fallbackPath = resultRecord ? extractInterviewRecordingPath(resultRecord.audio_url) : null;
  if (fallbackPath) pathsSet.add(fallbackPath);
  const pathsToRemove = Array.from(pathsSet);

  if (pathsToRemove.length > 0) {
    const { error: removeError } = await adminClient.storage
      .from(INTERVIEW_RECORDING_BUCKET)
      .remove(pathsToRemove);

    if (removeError && !/not found|no such/i.test(removeError.message)) {
      console.error('[Interview Recording] Failed to delete storage object:', removeError);
      return NextResponse.json(
        { error: 'Unable to delete interview recording file.' },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }
  }

  const hasResultAudioRef = Boolean(resultRecord && 'audio_url' in resultRecord);
  const updatePayload: Record<string, unknown> = { audio_url: null };
  if (resultRecord && hasResultAudioRef) {
    const nextResult: Record<string, unknown> = { ...resultRecord };
    delete nextResult.audio_url;
    updatePayload.result = nextResult;
  }

  const { error: updateError } = await adminClient
    .from('interview_sessions')
    .update(updatePayload)
    .eq('id', interviewId);

  if (updateError) {
    console.error('[Interview Recording] Failed to clear recording reference:', updateError);
    return NextResponse.json(
      { error: 'Recording file was removed, but clearing the session reference failed. Please retry.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      deleted: true,
      removedObjects: pathsToRemove.length,
      audioUrl: null,
      audioStatus: 'missing',
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
