import React from 'react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { LiveKitResultsPayload } from '@/types';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  adminFrom: vi.fn(),
  storageRemove: vi.fn(),
  browserUpload: vi.fn(),
  browserUpdate: vi.fn(),
  browserGetUser: vi.fn(),
  browserFrom: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParamsGet: vi.fn<(key: string) => string | null>(() => null),
  livekitStatus: 'connected' as string,
  capturedOnResults: null as ((payload: LiveKitResultsPayload) => Promise<void>) | null,
  recorderState: {
    status: 'idle' as string,
    chunks: [] as Blob[],
    error: null as string | null,
    startRecording: vi.fn(async () => undefined),
    stopAndUpload: vi.fn(async () => null as string | null),
    discardRecording: vi.fn(async () => undefined),
    setCaptureEnabled: vi.fn(),
  },
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
  storeState: {
    isHydrated: true,
    currentInterview: {
      interviewId: 'intv_15',
      roomName: 'room-15',
      targetRole: 'Backend Engineer',
      serverUrl: 'wss://livekit.example.com',
      token: 'tok-15',
      durationMinutes: 15,
      topics: ['APIs'],
      mode: 'voice' as const,
      provider: 'cloud_api' as const,
      currentQuestion: {
        id: 'q1',
        questionNumber: 1,
        totalQuestions: 2,
        text: 'How do you design idempotent APIs?',
      },
      transcripts: [],
      draftAnswer: '',
      startedAt: new Date().toISOString(),
      results: null,
    },
    hydrate: vi.fn(),
    startInterview: vi.fn(),
    updateSessionConnection: vi.fn(),
    updateCurrentQuestion: vi.fn(),
    addTranscript: vi.fn(),
    updateDraftAnswer: vi.fn(),
    setResults: vi.fn(),
    setCreateError: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push, replace: hoisted.replace }),
  useSearchParams: () => ({ get: hoisted.searchParamsGet }),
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
        remove: hoisted.storageRemove,
        createSignedUrl: vi.fn(),
      }),
    },
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  getSupabaseBrowserClient: () => ({
    storage: {
      from: () => ({
        upload: hoisted.browserUpload,
        remove: hoisted.storageRemove,
      }),
    },
    from: () => ({
      update: hoisted.browserUpdate,
    }),
  }),
  supabase: {
    auth: { getUser: hoisted.browserGetUser },
    from: hoisted.browserFrom,
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (s: { user: { id: string; displayName: string; targetRole: string } }) => unknown) => {
    const state = { user: { id: 'user-15', displayName: 'Student', targetRole: 'Backend Engineer' } };
    return typeof selector === 'function' ? selector(state) : state;
  },
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: {
    getState: () => ({
      hydrate: vi.fn(async () => undefined),
      analyze: vi.fn(async () => undefined),
    }),
  },
}));

vi.mock('@/stores/livekit-interview-store', () => {
  const hook = () => hoisted.storeState;
  hook.getState = () => hoisted.storeState;
  return { useLiveKitInterviewStore: hook };
});

vi.mock('@/hooks/use-livekit-interview', () => ({
  useLiveKitInterview: (opts: { onResults?: (payload: LiveKitResultsPayload) => Promise<void> }) => {
    hoisted.capturedOnResults = opts.onResults ?? null;
    return {
      status: hoisted.livekitStatus,
      error: null,
      currentGreeting: null,
      currentQuestion: hoisted.storeState.currentInterview.currentQuestion,
      transcripts: [],
      currentCandidateAnswer: '',
      isInterviewerSpeaking: false,
      isMicrophoneEnabled: true,
      isSpeakerEnabled: true,
      isAudioPlaybackBlocked: false,
      isPaused: false,
      hasMoreQuestions: true,
      localAudioLevel: 0,
      remoteAudioLevel: 0,
      audioContainerRef: { current: null },
      microphoneError: null,
      speechRecognitionError: null,
      isSpeechRecognitionSupported: true,
      pendingDisputedFacts: [],
      audioInputDevices: [],
      audioOutputDevices: [],
      selectedAudioInputId: '',
      selectedAudioOutputId: '',
      isSinkIdSupported: true,
      connect: vi.fn(async () => undefined),
      toggleMicrophone: vi.fn(async () => undefined),
      toggleSpeaker: vi.fn(),
      enableSpeaker: vi.fn(async () => undefined),
      togglePause: vi.fn(async () => undefined),
      interruptSpeech: vi.fn(),
      repeatCurrentQuestion: vi.fn(),
      startListeningToCandidate: vi.fn(),
      getLocalAudioStream: vi.fn(() => null),
      setCurrentCandidateAnswer: vi.fn(),
      submitCandidateAnswer: vi.fn(async () => undefined),
      sendFinishMessage: vi.fn(),
      resolveDisputedNumber: vi.fn(),
      refreshAudioDevices: vi.fn(async () => undefined),
      selectAudioInputDevice: vi.fn(async () => undefined),
      selectAudioOutputDevice: vi.fn(async () => undefined),
    };
  },
}));

vi.mock('@/hooks/useInterviewRecorder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useInterviewRecorder')>();
  return {
    ...actual,
    useInterviewRecorder: () => hoisted.recorderState,
  };
});

vi.mock('@/lib/round-status', () => ({
  markRound1Completed: vi.fn(),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    success: (...args: unknown[]) => hoisted.toastSuccess(...args),
    error: (...args: unknown[]) => hoisted.toastError(...args),
    info: (...args: unknown[]) => hoisted.toastInfo(...args),
    warning: (...args: unknown[]) => hoisted.toastWarning(...args),
  },
}));

import { useInterviewRecorder } from '@/hooks/useInterviewRecorder';
import { InterviewAuditPlayer } from '@/components/interview/interview-audit-player';
import InterviewSessionPage from '@/app/(dashboard)/dashboard/interview/session/[id]/page';
import InterviewHistoryPage from '@/app/(dashboard)/dashboard/interviews/page';

const OWNER_ID = '00000000-0000-0000-0000-000000000015';
const OTHER_ID = '00000000-0000-0000-0000-000000000099';
const ADMIN_ID = '00000000-0000-0000-0000-0000000000aa';

function buildResultsPayload(): LiveKitResultsPayload {
  return {
    overallReadinessDelta: 4,
    finalScore: 81,
    summary: 'Clear explanation of idempotency keys.',
    categoryScores: [],
    suggestedFixes: [],
    timestamp: 1000,
    transcript: [
      { id: 't1', speaker: 'student', text: 'Use an idempotency key header.', final: true, timestamp: 1000 },
    ],
  };
}

describe('Issue #15: recording consent, discard, and deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.livekitStatus = 'connected';
    hoisted.capturedOnResults = null;
    hoisted.searchParamsGet.mockReturnValue(null);
    hoisted.recorderState = {
      status: 'idle',
      chunks: [],
      error: null,
      startRecording: vi.fn(async () => undefined),
      stopAndUpload: vi.fn(async () => null),
      discardRecording: vi.fn(async () => undefined),
      setCaptureEnabled: vi.fn(),
    };
    hoisted.browserFrom.mockImplementation(() => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        or: () => ({ order: async () => ({ data: [], error: null }) }),
      }),
    }));
    hoisted.browserGetUser.mockResolvedValue({ data: { user: { id: 'user-15' } }, error: null });
    hoisted.storageRemove.mockResolvedValue({ data: [], error: null });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('discardRecording stops MediaRecorder, drops trailing chunks, preserves shared stream, and skips upload', async () => {
    const actualMod = await vi.importActual<typeof import('@/hooks/useInterviewRecorder')>(
      '@/hooks/useInterviewRecorder',
    );
    const originalMediaRecorder = globalThis.MediaRecorder;
    const stopTrackSpy = vi.fn();
    const sharedTrack = {
      id: 'shared-1',
      readyState: 'live',
      enabled: true,
      stop: stopTrackSpy,
    } as unknown as MediaStreamTrack;
    const sharedStream = {
      getAudioTracks: () => [sharedTrack],
      getTracks: () => [sharedTrack],
    } as unknown as MediaStream;

    let dataListener: ((event: BlobEvent) => void) | null = null;
    const stopSpy = vi.fn(() => {
      // Simulate browser flushing a trailing chunk asynchronously during stop()
      dataListener?.({ data: new Blob(['trailing'], { type: 'audio/webm' }) } as BlobEvent);
    });

    class MockMediaRecorder {
      public state: RecordingState = 'inactive';
      public mimeType = 'audio/webm';
      static isTypeSupported = () => true;
      public addEventListener = (type: string, cb: EventListenerOrEventListenerObject) => {
        if (type === 'dataavailable' && typeof cb === 'function') {
          dataListener = cb as (event: BlobEvent) => void;
        }
      };
      public start = vi.fn(() => {
        this.state = 'recording';
      });
      public stop = () => {
        this.state = 'inactive';
        stopSpy();
      };
    }
    globalThis.MediaRecorder = MockMediaRecorder as unknown as typeof MediaRecorder;

    try {
      const { result } = renderHook(() =>
        actualMod.useInterviewRecorder({
          interviewId: 'intv_15',
          userId: 'user-15',
          getExternalStream: () => sharedStream,
        }),
      );
      expect(typeof useInterviewRecorder).toBe('function');

      await act(async () => {
        await result.current.startRecording();
      });
      act(() => {
        dataListener?.({ data: new Blob(['chunk-1'], { type: 'audio/webm' }) } as BlobEvent);
      });
      expect(result.current.status).toBe('recording');
      expect(result.current.chunks).toHaveLength(1);

      await act(async () => {
        await result.current.discardRecording();
      });
      expect(stopSpy).toHaveBeenCalledTimes(1);
      expect(stopTrackSpy).not.toHaveBeenCalled();
      expect(result.current.chunks).toHaveLength(0);
      expect(result.current.status).toBe('idle');

      const uploaded = await result.current.stopAndUpload();
      expect(uploaded).toBeNull();
      expect(hoisted.browserUpload).not.toHaveBeenCalled();
    } finally {
      globalThis.MediaRecorder = originalMediaRecorder;
    }
  });

  it('never starts MediaRecorder on connect without affirmative consent and finishes cleanly when declined', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, status: 'completed', finalScore: 81 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(InterviewSessionPage, { params: { id: 'intv_15' } }));

    const consentCheckbox = screen.getByRole('checkbox', {
      name: /record my microphone audio/i,
    }) as HTMLInputElement;
    expect(consentCheckbox.checked).toBe(false);
    expect(hoisted.recorderState.startRecording).not.toHaveBeenCalled();

    const statusBadge = screen.getByRole('status');
    expect(statusBadge).toHaveAttribute('aria-live', 'polite');
    expect(statusBadge).toHaveTextContent(/not recording/i);

    // Decline recording explicitly
    fireEvent.click(screen.getByRole('button', { name: /practice without recording/i }));
    expect(screen.getByText(/no audio is being captured or uploaded/i)).toBeInTheDocument();
    expect(hoisted.recorderState.discardRecording).toHaveBeenCalled();

    // Completing the interview succeeds without calling stopAndUpload
    await waitFor(() => expect(hoisted.capturedOnResults).not.toBeNull());
    await act(async () => {
      await hoisted.capturedOnResults!(buildResultsPayload());
    });
    expect(hoisted.recorderState.stopAndUpload).not.toHaveBeenCalled();
    expect(hoisted.push).toHaveBeenCalledWith('/dashboard/interview/results/intv_15');
  });

  it('starts recording when consent is granted, announces active capture, and discards on mid-session withdrawal', async () => {
    const { rerender } = render(React.createElement(InterviewSessionPage, { params: { id: 'intv_15' } }));
    const checkbox = screen.getByRole('checkbox', { name: /record my microphone audio/i });
    expect(hoisted.recorderState.startRecording).not.toHaveBeenCalled();

    fireEvent.click(checkbox);
    await waitFor(() => expect(hoisted.recorderState.startRecording).toHaveBeenCalledTimes(1));

    // Simulate recorder actively capturing audio
    hoisted.recorderState = {
      ...hoisted.recorderState,
      status: 'recording',
      chunks: [new Blob(['voice'], { type: 'audio/webm' })],
    };
    rerender(React.createElement(InterviewSessionPage, { params: { id: 'intv_15' } }));

    const activeStatus = screen.getByRole('status');
    expect(activeStatus).toHaveAttribute('aria-live', 'polite');
    expect(activeStatus).toHaveTextContent(/recording audio/i);

    // Withdraw consent mid-session
    fireEvent.click(screen.getByRole('button', { name: /stop & discard recording/i }));
    expect(hoisted.recorderState.discardRecording).toHaveBeenCalled();
    expect(screen.getByText(/no audio is being captured or uploaded/i)).toBeInTheDocument();

    hoisted.recorderState = {
      ...hoisted.recorderState,
      status: 'idle',
      chunks: [],
    };
    rerender(React.createElement(InterviewSessionPage, { params: { id: 'intv_15' } }));
    expect(screen.getByRole('status')).toHaveTextContent(/not recording/i);

    // Surface error when consent is granted and recorder reports error
    fireEvent.click(screen.getByRole('button', { name: /enable recording/i }));
    hoisted.recorderState = {
      ...hoisted.recorderState,
      status: 'error',
      error: 'Microphone permission denied.',
    };
    rerender(React.createElement(InterviewSessionPage, { params: { id: 'intv_15' } }));
    expect(screen.getByRole('alert')).toHaveTextContent(/microphone permission denied/i);
  });

  it('DELETE /api/interview/recording enforces auth, removes storage objects, clears DB refs, and handles storage failures', async () => {
    const { DELETE } = await import('@/app/api/interview/recording/route');

    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'unauth' } });
    const unauth = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(unauth.status).toBe(401);

    hoisted.getUser.mockResolvedValue({ data: { user: { id: OTHER_ID } }, error: null });
    const badReq = await DELETE(new NextRequest('http://localhost:3000/api/interview/recording', { method: 'DELETE' }));
    expect(badReq.status).toBe(400);

    const updateEq = vi.fn(async () => ({ error: null }));
    const updateFn = vi.fn(() => ({ eq: updateEq }));
    let sessionRow: Record<string, unknown> = {
      id: 'intv_15',
      user_id: OWNER_ID,
      student_id: OWNER_ID,
      audio_url: `${OWNER_ID}/intv_15-a.webm`,
      result: { finalScore: 81, audio_url: `${OWNER_ID}/intv_15-b.webm` },
    };
    let callerRole = 'student';

    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: sessionRow, error: null }) }),
          }),
          update: updateFn,
        };
      }
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { role: callerRole }, error: null }) }),
        }),
      };
    });

    const forbidden = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(forbidden.status).toBe(403);
    expect(hoisted.storageRemove).not.toHaveBeenCalled();

    // Storage failure preserves DB reference (502)
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: OWNER_ID } }, error: null });
    hoisted.storageRemove.mockResolvedValueOnce({ data: null, error: { message: 'upstream timeout' } });
    const storageFail = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(storageFail.status).toBe(502);
    expect(updateFn).not.toHaveBeenCalled();

    // Owner deletes both deduplicated storage paths and clears DB columns
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: OWNER_ID } }, error: null });
    hoisted.storageRemove.mockResolvedValueOnce({ data: [], error: null });
    const ownerDelete = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(ownerDelete.status).toBe(200);
    expect(ownerDelete.headers.get('cache-control')).toBe('no-store, private');
    expect(hoisted.storageRemove).toHaveBeenCalledWith([
      `${OWNER_ID}/intv_15-a.webm`,
      `${OWNER_ID}/intv_15-b.webm`,
    ]);
    expect(updateFn).toHaveBeenCalledWith({
      audio_url: null,
      result: { finalScore: 81 },
    });

    // Admin can delete when storage object is already missing
    sessionRow = {
      id: 'intv_15',
      user_id: OWNER_ID,
      student_id: OWNER_ID,
      audio_url: `${OWNER_ID}/intv_15-gone.webm`,
      result: { finalScore: 81 },
    };
    callerRole = 'admin';
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: ADMIN_ID } }, error: null });
    hoisted.storageRemove.mockResolvedValueOnce({ data: null, error: { message: 'Object not found' } });
    const adminDelete = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(adminDelete.status).toBe(200);
    expect(updateFn).toHaveBeenLastCalledWith({ audio_url: null });

    // Idempotent when already cleared
    sessionRow = {
      id: 'intv_15',
      user_id: OWNER_ID,
      student_id: OWNER_ID,
      audio_url: null,
      result: { finalScore: 81 },
    };
    hoisted.storageRemove.mockClear();
    hoisted.getUser.mockResolvedValueOnce({ data: { user: { id: OWNER_ID } }, error: null });
    const alreadyDeleted = await DELETE(
      new NextRequest('http://localhost:3000/api/interview/recording?interviewId=intv_15', { method: 'DELETE' }),
    );
    expect(alreadyDeleted.status).toBe(200);
    expect(hoisted.storageRemove).not.toHaveBeenCalled();
    expect(await alreadyDeleted.json()).toMatchObject({ deleted: true, removedObjects: 0, audioStatus: 'missing' });
  });

  it('shows confirmed delete action in InterviewAuditPlayer and hides it when missing', async () => {
    const onDeleteAudio = vi.fn(async () => undefined);
    const { rerender } = render(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: null,
        audioStatus: 'missing',
        onDeleteAudio,
        transcript: [],
      }),
    );
    expect(screen.queryByRole('button', { name: /delete recording/i })).not.toBeInTheDocument();

    rerender(
      React.createElement(InterviewAuditPlayer, {
        audioUrl: 'https://proj.supabase.co/storage/v1/object/sign/interview_recordings/u/r.webm?token=t',
        audioStatus: 'available',
        onDeleteAudio,
        transcript: [],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /delete recording/i }));
    fireEvent.click(screen.getByRole('button', { name: /delete permanently/i }));
    await waitFor(() => expect(onDeleteAudio).toHaveBeenCalledTimes(1));
  });

  it('deletes a saved recording from InterviewHistoryPage and hides the button after success', async () => {
    hoisted.browserFrom.mockImplementation(() => ({
      select: () => ({
        or: () => ({
          order: async () => ({
            data: [
              {
                id: 'intv_15',
                target_role: 'Backend Engineer',
                status: 'completed',
                completed_at: '2026-12-20T10:00:00.000Z',
                started_at: '2026-12-20T09:45:00.000Z',
                created_at: '2026-12-20T09:45:00.000Z',
                audio_url: 'user-15/intv_15-rec.webm',
                result: { summary: 'Strong fundamentals.', interview_score: 84 },
                config: { type: 'live_audio', topics: ['APIs'] },
              },
              {
                id: 'intv_16',
                target_role: 'Frontend Engineer',
                status: 'completed',
                completed_at: '2026-12-21T10:00:00.000Z',
                started_at: '2026-12-21T09:45:00.000Z',
                created_at: '2026-12-21T09:45:00.000Z',
                audio_url: null,
                result: { summary: 'Good React answers.', interview_score: 80 },
                config: { type: 'live_audio', topics: ['React'] },
              },
            ],
            error: null,
          }),
        }),
      }),
    }));

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ deleted: true, removedObjects: 1, audioUrl: null, audioStatus: 'missing' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(InterviewHistoryPage));

    const deleteButtons = await screen.findAllByRole('button', { name: /delete recording/i });
    expect(deleteButtons).toHaveLength(1);

    fireEvent.click(deleteButtons[0]);
    fireEvent.click(screen.getByRole('button', { name: /delete permanently/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/interview/recording?interviewId=intv_15',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /delete recording/i })).not.toBeInTheDocument(),
    );
    expect(hoisted.toastSuccess).toHaveBeenCalledWith('Interview recording deleted.');
  });
});
