import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { POST as completePost } from '@/app/api/interview/complete/route';
import InterviewSessionPage from '@/app/(dashboard)/dashboard/interview/session/[id]/page';
import type { LiveKitResultsPayload } from '@/types';

const mockUpdate = vi.fn();
const mockRpc = vi.fn();
const mockGetUser = vi.fn();
const mockSessionMaybeSingle = vi.fn();
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockSearchParamsGet = vi.fn<(key: string) => string | null>(() => null);
const mockSetResults = vi.fn();
const mockAnalyze = vi.fn();
const mockHydrate = vi.fn().mockResolvedValue(undefined);
const mockMarkRound1Completed = vi.fn();
const mockToastError = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastWarning = vi.fn();
const mockToastInfo = vi.fn();

let capturedOnResults: ((payload: LiveKitResultsPayload) => Promise<void>) | null = null;
let capturedTextOnFinish: ((payload: LiveKitResultsPayload) => Promise<void>) | null = null;

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: mockGetUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    rpc: (...args: unknown[]) => mockRpc(...args),
    from: (table: string) => {
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: mockSessionMaybeSingle,
            }),
            or: () => ({
              eq: () => ({
                order: () => ({
                  limit: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => ({
            eq: (col: string, val: string) => ({
              in: (statusCol: string, statusValues: string[]) => ({
                select: () => mockUpdate(payload, col, val, statusCol, statusValues),
              }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({ data: { scores: {} }, error: null }),
            }),
          }),
          update: () => ({
            eq: vi.fn().mockResolvedValue({ error: null }),
          }),
        };
      }
      if (table === 'readiness_scores') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
            }),
          }),
          update: () => ({
            eq: vi.fn().mockResolvedValue({ error: null }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: () => ({ get: mockSearchParamsGet }),
}));

vi.mock('@/lib/supabase-client', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
      }),
    }),
  },
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    user: { id: 'user-1', role: 'student', targetRole: 'Backend Engineer' },
  }),
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: {
    getState: () => ({
      hydrate: mockHydrate,
      analyze: mockAnalyze,
    }),
  },
}));

const mockLiveKitStoreState = {
  isHydrated: true,
  currentInterview: {
    interviewId: 'intv_123',
    roomName: 'room_123',
    serverUrl: 'wss://livekit.example',
    token: 'tok_123',
    targetRole: 'Backend Engineer',
    durationMinutes: 15,
    topics: ['APIs'],
    mode: 'voice' as const,
    provider: 'cloud_api' as const,
    currentQuestion: null,
    transcripts: [],
    draftAnswer: '',
    startedAt: null,
  },
  hydrate: vi.fn(),
  updateCurrentQuestion: vi.fn(),
  addTranscript: vi.fn(),
  updateDraftAnswer: vi.fn(),
  setResults: mockSetResults,
  setCreateError: vi.fn(),
  startInterview: vi.fn(),
  updateSessionConnection: vi.fn(),
};

vi.mock('@/stores/livekit-interview-store', () => ({
  useLiveKitInterviewStore: Object.assign(() => mockLiveKitStoreState, {
    getState: () => mockLiveKitStoreState,
  }),
}));

vi.mock('@/hooks/use-livekit-interview', () => ({
  useLiveKitInterview: (opts: { onResults: (payload: LiveKitResultsPayload) => Promise<void> }) => {
    capturedOnResults = opts.onResults;
    return {
      status: 'connected',
      error: null,
      currentQuestion: null,
      currentGreeting: null,
      transcripts: [],
      isInterviewerSpeaking: false,
      isMicrophoneEnabled: false,
      isPaused: false,
      isSpeakerEnabled: true,
      isAudioPlaybackBlocked: false,
      isSpeechRecognitionSupported: true,
      speechRecognitionError: null,
      microphoneError: null,
      pendingDisputedFacts: [],
      localAudioLevel: 0,
      remoteAudioLevel: 0,
      currentCandidateAnswer: '',
      hasMoreQuestions: true,
      audioContainerRef: { current: null },
      selectedAudioInputId: '',
      selectedAudioOutputId: '',
      audioInputDevices: [],
      audioOutputDevices: [],
      isSinkIdSupported: false,
      getLocalAudioStream: () => null,
      connect: vi.fn().mockResolvedValue(undefined),
      toggleMicrophone: vi.fn().mockResolvedValue(undefined),
      toggleSpeaker: vi.fn(),
      togglePause: vi.fn().mockResolvedValue(undefined),
      enableSpeaker: vi.fn().mockResolvedValue(undefined),
      interruptSpeech: vi.fn(),
      repeatCurrentQuestion: vi.fn(),
      startListeningToCandidate: vi.fn(),
      setCurrentCandidateAnswer: vi.fn(),
      submitCandidateAnswer: vi.fn().mockResolvedValue(undefined),
      sendFinishMessage: vi.fn(),
      resolveDisputedNumber: vi.fn(),
      refreshAudioDevices: vi.fn().mockResolvedValue(undefined),
      selectAudioInputDevice: vi.fn().mockResolvedValue(undefined),
      selectAudioOutputDevice: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

vi.mock('@/hooks/useInterviewRecorder', () => ({
  useInterviewRecorder: () => ({
    status: 'idle',
    chunks: [],
    error: null,
    startRecording: vi.fn().mockResolvedValue(undefined),
    stopAndUpload: vi.fn().mockResolvedValue(undefined),
    discardRecording: vi.fn().mockResolvedValue(undefined),
    setCaptureEnabled: vi.fn(),
  }),
}));

vi.mock('@/lib/round-status', () => ({
  markRound1Completed: (...args: unknown[]) => mockMarkRound1Completed(...args),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
    success: (...args: unknown[]) => mockToastSuccess(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
    info: (...args: unknown[]) => mockToastInfo(...args),
  },
}));

vi.mock('@/components/interview/text-interview-chat', () => ({
  TextInterviewChat: (props: { onFinish: (payload: LiveKitResultsPayload) => Promise<void> }) => {
    capturedTextOnFinish = props.onFinish;
    return React.createElement('div', { 'data-testid': 'text-chat' }, 'Text chat');
  },
}));

function buildResultsPayload(): LiveKitResultsPayload {
  return {
    overallReadinessDelta: 5,
    finalScore: 78,
    summary: 'Solid backend design explanation.',
    categoryScores: [],
    suggestedFixes: [],
    timestamp: 1000,
    transcript: [
      {
        id: 't1',
        speaker: 'student',
        text: 'I used Redis caching with bounded TTLs.',
        final: true,
        timestamp: 1000,
      },
    ],
  };
}

describe('POST /api/interview/complete generated column contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    mockSessionMaybeSingle.mockResolvedValue({
      data: {
        id: 'intv_123',
        user_id: 'user-1',
        student_id: 'user-1',
        target_role: 'Backend Engineer',
        config: { type: 'voice' },
        code_history: null,
        transcript: [{ speaker: 'student', text: 'Used Redis caching.', turn_id: 1 }],
        interview_score: 78,
        viva_scores: { interview_score: 78 },
        result: { interview_score: 78 },
        status: 'in_progress',
        completed_at: null,
      },
      error: null,
    });
    mockUpdate.mockResolvedValue({ data: [{ id: 'intv_123' }], error: null });
    mockRpc.mockResolvedValue({ data: true, error: null });
  });

  it('omits generated interview_score from UPDATE columns and keeps it inside result JSONB', async () => {
    const req = new NextRequest('http://localhost:3000/api/interview/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv_123' }),
    });

    const res = await completePost(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; status: string; finalScore: number };
    expect(body.success).toBe(true);
    expect(body.status).toBe('completed');
    expect(body.finalScore).toBe(78);

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    const [updatePayload, idColumn, idValue, statusColumn, statusValues] = mockUpdate.mock.calls[0] as [
      Record<string, unknown>,
      string,
      string,
      string,
      string[],
    ];
    expect(idColumn).toBe('id');
    expect(idValue).toBe('intv_123');
    expect(statusColumn).toBe('status');
    expect(statusValues).toEqual(['created', 'active', 'in_progress']);
    expect(Object.prototype.hasOwnProperty.call(updatePayload, 'interview_score')).toBe(false);
    expect(updatePayload.status).toBe('completed');
    const resultJson = updatePayload.result as Record<string, unknown>;
    expect(resultJson.interview_score).toBe(78);
    expect(resultJson.contract_version).toBe('2.0.0');
  });

  it('returns 409 without updating when server evaluation score is missing', async () => {
    mockSessionMaybeSingle.mockResolvedValueOnce({
      data: {
        id: 'intv_123',
        user_id: 'user-1',
        student_id: 'user-1',
        target_role: 'Backend Engineer',
        config: { type: 'voice' },
        code_history: null,
        transcript: [],
        interview_score: null,
        viva_scores: {},
        result: {},
        status: 'in_progress',
        completed_at: null,
      },
      error: null,
    });

    const req = new NextRequest('http://localhost:3000/api/interview/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewId: 'intv_123' }),
    });

    const res = await completePost(req);
    expect(res.status).toBe(409);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('InterviewSessionPage failed completion persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnResults = null;
    capturedTextOnFinish = null;
    sessionStorage.clear();
    localStorage.clear();
    mockSearchParamsGet.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows unsaved retry state on voice-mode 500 without caching or navigating, then succeeds on retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Failed to update interview session.' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, status: 'completed', finalScore: 78 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(InterviewSessionPage, { params: { id: 'intv_123' } }));
    await waitFor(() => expect(capturedOnResults).not.toBeNull());

    await act(async () => {
      await capturedOnResults!(buildResultsPayload());
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Interview results not saved yet');
    expect(alert.textContent).toContain('Failed to update interview session.');
    expect(alert.textContent).toContain('1 transcript turns kept for retry');

    expect(sessionStorage.getItem('interview_result_user-1_intv_123')).toBeNull();
    expect(localStorage.getItem('interview_result_user-1_intv_123')).toBeNull();
    expect(mockSetResults).not.toHaveBeenCalled();
    expect(mockMarkRound1Completed).not.toHaveBeenCalled();
    expect(mockAnalyze).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry saving results' }));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith('/dashboard/interview/results/intv_123')
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem('interview_result_user-1_intv_123')).not.toBeNull();
    expect(localStorage.getItem('interview_result_user-1_intv_123')).not.toBeNull();
    expect(mockSetResults).toHaveBeenCalledTimes(1);
    expect(mockMarkRound1Completed).toHaveBeenCalledWith('user-1');
    expect(mockHydrate).toHaveBeenCalledWith('user-1');
    expect(mockAnalyze).toHaveBeenCalledWith('user-1');
  });

  it('shows unsaved retry state on text-mode 409 without caching or navigating', async () => {
    mockSearchParamsGet.mockImplementation((key: string) => (key === 'mode' ? 'text' : null));
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'The server evaluation is not ready. Wait for final scoring before completing the interview.',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    render(React.createElement(InterviewSessionPage, { params: { id: 'intv_123' } }));
    await waitFor(() => expect(capturedTextOnFinish).not.toBeNull());

    await act(async () => {
      await capturedTextOnFinish!(buildResultsPayload());
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Interview results not saved yet');
    expect(alert.textContent).toContain('server evaluation is not ready');
    expect(sessionStorage.getItem('interview_result_user-1_intv_123')).toBeNull();
    expect(localStorage.getItem('interview_result_user-1_intv_123')).toBeNull();
    expect(mockSetResults).not.toHaveBeenCalled();
    expect(mockMarkRound1Completed).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
