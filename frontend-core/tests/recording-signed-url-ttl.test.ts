import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS,
  normalizeFacultyVivas,
  resolveInterviewAudioUrls,
} from '@/lib/admin-interviews';
import {
  INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS,
  clampRecordingSignedUrlTtl,
} from '@/lib/interview-recording';
import { InterviewAuditPlayer } from '@/components/interview/interview-audit-player';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  adminFrom: vi.fn(),
  createSignedUrl: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.adminFrom,
    storage: {
      from: () => ({
        createSignedUrl: hoisted.createSignedUrl,
      }),
    },
  }),
}));

const OWNER_ID = '00000000-0000-0000-0000-000000000014';
const OTHER_ID = '00000000-0000-0000-0000-000000000099';
const ADMIN_ID = '00000000-0000-0000-0000-0000000000aa';

function makeJwtWithExp(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('Issue #14: interview recording signed URL TTL and on-demand minting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://proj.supabase.co/storage/v1/object/sign/interview_recordings/u/r.webm?token=fresh' },
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('caps signed URL TTLs at 900 seconds (15 minutes) and removes 7-day signing from useInterviewRecorder', () => {
    expect(INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS).toBe(900);
    expect(INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(900);
    expect(ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS).toBe(900);
    expect(ADMIN_AUDIO_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(900);
    expect(clampRecordingSignedUrlTtl(60 * 60 * 24 * 7)).toBe(900);
    expect(clampRecordingSignedUrlTtl(300)).toBe(300);
    expect(clampRecordingSignedUrlTtl(0)).toBe(900);
    expect(clampRecordingSignedUrlTtl(undefined)).toBe(900);

    const recorderSource = readFileSync(
      join(process.cwd(), 'hooks/useInterviewRecorder.ts'),
      'utf8',
    );
    expect(recorderSource).not.toContain('createSignedUrl');
    expect(recorderSource).not.toContain('60 * 60 * 24 * 7');
    expect(recorderSource).not.toContain('604800');
    expect(recorderSource).toContain('update({ audio_url: objectPath })');
  });

  it('clamps TTL to <= 900 seconds in resolveInterviewAudioUrls', async () => {
    const [record] = normalizeFacultyVivas(
      [
        {
          id: 'intv_14',
          user_id: OWNER_ID,
          student_id: OWNER_ID,
          target_role: 'Backend Engineer',
          status: 'completed',
          audio_url: `${OWNER_ID}/intv_14-rec.webm`,
          result: { interview_score: 80 },
        },
      ],
      [],
    );

    const createSignedUrl = vi.fn(async () => ({
      data: { signedUrl: 'https://proj.supabase.co/storage/v1/object/sign/interview_recordings/ok.webm?token=t' },
      error: null,
    }));
    const resolved = await resolveInterviewAudioUrls([record], { createSignedUrl }, 604800);
    expect(createSignedUrl).toHaveBeenCalledWith(`${OWNER_ID}/intv_14-rec.webm`, 900);
    expect(resolved[0].audioStatus).toBe('available');
  });

  it('rejects unauthenticated (401), missing interviewId (400), and unauthorized other-user (403) callers', async () => {
    const { GET } = await import('@/app/api/interview/recording/route');

    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'expired' } });
    const unauthRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_14'));
    expect(unauthRes.status).toBe(401);
    expect(hoisted.createSignedUrl).not.toHaveBeenCalled();

    hoisted.getUser.mockResolvedValue({ data: { user: { id: OTHER_ID } }, error: null });
    const badReqRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording'));
    expect(badReqRes.status).toBe(400);
    expect(hoisted.createSignedUrl).not.toHaveBeenCalled();

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'intv_14',
                  user_id: OWNER_ID,
                  student_id: OWNER_ID,
                  audio_url: `${OWNER_ID}/intv_14-rec.webm`,
                  result: {},
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { role: 'student' }, error: null }),
          }),
        }),
      };
    });

    const forbiddenRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_14'));
    expect(forbiddenRes.status).toBe(403);
    expect(hoisted.createSignedUrl).not.toHaveBeenCalled();
  });

  it('mints 900s no-store signed URLs on demand for owner and admin, including legacy expired signed URLs', async () => {
    const expiredLegacyUrl = `https://proj.supabase.co/storage/v1/object/sign/interview_recordings/${OWNER_ID}/intv_14-legacy.webm?token=${makeJwtWithExp(1_700_000_000)}`;
    let sessionAudioUrl: string | null = expiredLegacyUrl;
    let callerRole = 'student';

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'intv_14',
                  user_id: OWNER_ID,
                  student_id: OWNER_ID,
                  audio_url: sessionAudioUrl,
                  result: {},
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { role: callerRole }, error: null }),
          }),
        }),
      };
    });

    const { GET } = await import('@/app/api/interview/recording/route');

    // Owner re-signs legacy expired Supabase signed URL with 900s TTL
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: OWNER_ID } }, error: null });
    const ownerRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_14'));
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.headers.get('cache-control')).toBe('no-store, private');
    const ownerBody = (await ownerRes.json()) as { audioUrl: string; expiresIn: number; audioStatus: string };
    expect(ownerBody).toMatchObject({ expiresIn: 900, audioStatus: 'available' });
    expect(ownerBody.expiresIn).toBeLessThanOrEqual(900);
    expect(hoisted.createSignedUrl).toHaveBeenCalledWith(`${OWNER_ID}/intv_14-legacy.webm`, 900);

    // Admin mints 900s URL for stored object path
    sessionAudioUrl = `${OWNER_ID}/intv_14-rec.webm`;
    callerRole = 'admin';
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: ADMIN_ID } }, error: null });
    const adminRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_14'));
    expect(adminRes.status).toBe(200);
    expect(hoisted.createSignedUrl).toHaveBeenCalledWith(`${OWNER_ID}/intv_14-rec.webm`, 900);

    // Missing recording degrades cleanly to 404
    sessionAudioUrl = null;
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: OWNER_ID } }, error: null });
    const missingRes = await GET(new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_14'));
    expect(missingRes.status).toBe(404);
    expect(await missingRes.json()).toMatchObject({ audioUrl: null, audioStatus: 'missing' });
  });

  it('degrades gracefully on expired/missing/error playback in InterviewAuditPlayer and exposes refresh action', () => {
    const onRefreshAudio = vi.fn();
    const transcript = [
      { id: 't1', speaker: 'student' as const, text: 'I designed an idempotent queue.', timestamp: 12, final: true },
    ];

    render(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'expired',
        onRefreshAudio,
        transcript,
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/15-minute link/i);
    expect(screen.getByText('I designed an idempotent queue.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Refresh audio link/i }));
    expect(onRefreshAudio).toHaveBeenCalledTimes(1);

    cleanup();
    render(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'missing',
        transcript,
      }),
    );
    expect(screen.getByText(/Voice audio recording was not captured/i)).toBeInTheDocument();
    expect(screen.getByText('I designed an idempotent queue.')).toBeInTheDocument();
  });
});
