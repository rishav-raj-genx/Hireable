import React from 'react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { compileInterviewResults } from '@/lib/voice-speech-engine';
import type { LiveKitResultsPayload } from '@/types';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionFrom: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
  createRoom: vi.fn(),
  deleteRoom: vi.fn(),
  createDispatch: vi.fn(),
  toJwt: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setResults: vi.fn(),
  markRound1Completed: vi.fn(),
  analyze: vi.fn(),
  hydrate: vi.fn().mockResolvedValue(undefined),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  capturedOnResults: null as ((payload: LiveKitResultsPayload) => Promise<void>) | null,
  fallbackState: {
    isBrowserFallback: false,
    remoteAgentUnavailable: false,
    fallbackNotice: null as string | null,
  },
}));

vi.mock('livekit-server-sdk', () => ({
  AccessToken: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.addGrant = vi.fn();
    this.toJwt = hoisted.toJwt;
  }),
  RoomServiceClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.createRoom = hoisted.createRoom;
    this.deleteRoom = hoisted.deleteRoom;
  }),
  AgentDispatchClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.createDispatch = hoisted.createDispatch;
  }),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: hoisted.getUser },
    from: hoisted.sessionFrom,
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: hoisted.adminFrom,
    rpc: hoisted.adminRpc,
  }),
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: hoisted.push, replace: hoisted.replace }),
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    user: { id: 'student-54', role: 'student', targetRole: 'Accounts Intern' },
  }),
}));

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: {
    getState: () => ({
      hydrate: hoisted.hydrate,
      analyze: hoisted.analyze,
    }),
  },
}));

const mockStoreState = {
  isHydrated: true,
  currentInterview: {
    interviewId: 'intv_54',
    roomName: 'room_54',
    serverUrl: 'wss://livekit.example',
    token: 'tok_54',
    targetRole: 'Accounts Intern',
    durationMinutes: 15,
    topics: ['Reconciliation'],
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
  setResults: hoisted.setResults,
  setCreateError: vi.fn(),
  startInterview: vi.fn(),
  updateSessionConnection: vi.fn(),
};

vi.mock('@/stores/livekit-interview-store', () => ({
  useLiveKitInterviewStore: Object.assign(() => mockStoreState, {
    getState: () => mockStoreState,
  }),
}));

vi.mock('@/hooks/use-livekit-interview', () => ({
  useLiveKitInterview: (opts: { onResults: (payload: LiveKitResultsPayload) => Promise<void> }) => {
    hoisted.capturedOnResults = opts.onResults;
    return {
      status: 'connected',
      error: null,
      isBrowserFallback: hoisted.fallbackState.isBrowserFallback,
      remoteAgentUnavailable: hoisted.fallbackState.remoteAgentUnavailable,
      fallbackNotice: hoisted.fallbackState.fallbackNotice,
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
  markRound1Completed: (...args: unknown[]) => hoisted.markRound1Completed(...args),
}));

vi.mock('@/lib/toast', () => ({
  toast: {
    error: (...args: unknown[]) => hoisted.toastError(...args),
    success: (...args: unknown[]) => hoisted.toastSuccess(...args),
    warning: (...args: unknown[]) => hoisted.toastWarning(...args),
    info: (...args: unknown[]) => hoisted.toastInfo(...args),
  },
}));

import InterviewSessionPage from '@/app/(dashboard)/dashboard/interview/session/[id]/page';

describe('Issue #54: honest browser fallback scoring', () => {
  it('never fabricates 58/100 scores or canned engineering praise on empty/whitespace transcripts', () => {
    const empty = compileInterviewResults('Accounts Intern', []);
    expect(empty.finalScore).toBe(0);
    expect(empty.overallReadinessDelta).toBe(0);
    expect(empty.categoryScores).toEqual([]);
    expect(empty.isFallback).toBe(true);
    expect(empty.isProvisional).toBe(true);
    expect(empty.evaluationMode).toBe('browser_voice_fallback');
    expect(empty.summary).toMatch(/No candidate responses were recorded/i);
    expect(JSON.stringify(empty)).not.toMatch(/O\(N\)|asynchronous|component lifecycle|memory semantics|Saga|2PC|solid conceptual command/i);

    const whitespaceOnly = compileInterviewResults('Accounts Intern', [
      { id: 't1', speaker: 'student', text: '   ', final: true, timestamp: 1000 },
      { id: 't2', speaker: 'interviewer', text: 'Please introduce yourself.', final: true, timestamp: 2000 },
    ]);
    expect(whitespaceOnly.finalScore).toBe(0);
    expect(whitespaceOnly.categoryScores).toEqual([]);
    expect(whitespaceOnly.isFallback).toBe(true);
    expect(whitespaceOnly.isProvisional).toBe(true);
  });

  it('marks non-empty fallback results provisional without fabricated praise or engineering jargon', () => {
    const fallback = compileInterviewResults('Accounts Intern', [
      {
        id: 't1',
        speaker: 'student',
        text: 'I reconciled monthly bank statements and resolved duplicate vendor invoices before month end close.',
        final: true,
        timestamp: 1000,
      },
    ]);
    expect(fallback.isFallback).toBe(true);
    expect(fallback.isProvisional).toBe(true);
    expect(fallback.evaluationMode).toBe('browser_voice_fallback');
    expect(fallback.overallReadinessDelta).toBe(0);
    expect(fallback.summary).toContain('1 candidate response');
    expect(fallback.categoryScores.every((cat) => cat.strengths.length === 0)).toBe(true);
    expect(JSON.stringify(fallback)).not.toMatch(/O\(N\)|asynchronous|component lifecycle|memory semantics|Saga|2PC/i);
  });
});

describe('Issue #54: /api/interview/start worker dispatch and fail-closed rollback', () => {
  const savedKey = process.env.LIVEKIT_API_KEY;
  const savedSecret = process.env.LIVEKIT_API_SECRET;
  const savedUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;
  const savedAgent = process.env.MOCK_INTERVIEW_AGENT_NAME;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.LIVEKIT_API_KEY = 'lk-key';
    process.env.LIVEKIT_API_SECRET = 'lk-secret';
    process.env.NEXT_PUBLIC_LIVEKIT_URL = 'wss://test.livekit.cloud';
    delete process.env.MOCK_INTERVIEW_AGENT_NAME;

    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'student-54', email: 's@example.com' } },
      error: null,
    });
    hoisted.toJwt.mockResolvedValue('header.payload.sig');
    hoisted.createRoom.mockResolvedValue({});
    hoisted.deleteRoom.mockResolvedValue({});
    hoisted.createDispatch.mockResolvedValue({});
    hoisted.adminRpc.mockResolvedValue({ data: 2, error: null });
  });

  afterEach(() => {
    process.env.LIVEKIT_API_KEY = savedKey;
    process.env.LIVEKIT_API_SECRET = savedSecret;
    process.env.NEXT_PUBLIC_LIVEKIT_URL = savedUrl;
    if (savedAgent === undefined) delete process.env.MOCK_INTERVIEW_AGENT_NAME;
    else process.env.MOCK_INTERVIEW_AGENT_NAME = savedAgent;
  });

  function setupTables(updateSpy = vi.fn().mockResolvedValue({ error: null })) {
    hoisted.adminFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: 'student-54',
                  display_name: 'Asha',
                  interview_credits: 3,
                  is_premium: false,
                  skills: [],
                  projects: [],
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            or: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          }),
          insert: async () => ({ error: null }),
          update: (payload: Record<string, unknown>) => ({
            eq: () => updateSpy(payload),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });
    return updateSpy;
  }

  it('dispatches mock-interview worker with room metadata on voice start', async () => {
    setupTables();
    const { POST } = await import('@/app/api/interview/start/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Accounts Intern', mode: 'voice' }),
      }),
    );

    expect(res.status).toBe(200);
    expect(hoisted.createDispatch).toHaveBeenCalledTimes(1);
    const [roomName, agentName, opts] = hoisted.createDispatch.mock.calls[0] as [
      string,
      string,
      { metadata: string },
    ];
    expect(roomName).toMatch(/^interview_student-54_/);
    expect(agentName).toBe('mock-interview');
    expect(JSON.parse(opts.metadata).targetRole).toBe('Accounts Intern');
    expect(hoisted.adminRpc).toHaveBeenCalledTimes(1);
  });

  it('fails closed with no credit deducted when worker dispatch fails', async () => {
    const updateSpy = setupTables();
    hoisted.createDispatch.mockRejectedValueOnce(new Error('no worker available'));
    const { POST } = await import('@/app/api/interview/start/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Accounts Intern', mode: 'voice' }),
      }),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('WORKER_DISPATCH_FAILED');
    expect(hoisted.deleteRoom).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith({ status: 'error' });
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
  });

  it('fails closed with no credit deducted when LiveKit room creation fails', async () => {
    const updateSpy = setupTables();
    hoisted.createRoom.mockRejectedValueOnce(new Error('room create failed'));
    const { POST } = await import('@/app/api/interview/start/route');
    const res = await POST(
      new NextRequest('http://localhost:3000/api/interview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRole: 'Accounts Intern', mode: 'voice' }),
      }),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('ROOM_CREATE_FAILED');
    expect(hoisted.createDispatch).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith({ status: 'error' });
    expect(hoisted.adminRpc).not.toHaveBeenCalled();
  });
});

describe('Issue #54: session page fallback notice and non-completion guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.capturedOnResults = null;
    hoisted.fallbackState = {
      isBrowserFallback: true,
      remoteAgentUnavailable: true,
      fallbackNotice: 'Live AI interviewer did not join.',
    };
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows unavailable/fallback alert banner and never marks fallback results completed or unlocks Round 2', async () => {
    render(React.createElement(InterviewSessionPage, { params: { id: 'intv_54' } }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      /Live AI interviewer unavailable — provisional browser fallback active/i,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Live AI interviewer did not join.');

    const fallbackResults = compileInterviewResults('Accounts Intern', []);
    await act(async () => {
      await hoisted.capturedOnResults?.(fallbackResults);
    });

    expect(fetch).not.toHaveBeenCalled();
    expect(hoisted.markRound1Completed).not.toHaveBeenCalled();
    expect(hoisted.analyze).not.toHaveBeenCalled();
    expect(hoisted.setResults).toHaveBeenCalledWith(fallbackResults, 'student-54');
    expect(hoisted.toastWarning).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith('/dashboard/interview/results/intv_54');
  });
});
