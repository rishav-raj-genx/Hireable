'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Brain,
  Mic,
  MicOff,
  PhoneOff,
  Clock,
  AlertCircle,
  Loader2,
  Volume2,
  VolumeX,
  Radio,
  ArrowRight,
  Sparkles,
  Pause,
  Play,
  Hand,
  ShieldCheck,
  MicOff as RecorderOffIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useLiveKitInterview } from '@/hooks/use-livekit-interview';
import { useInterviewRecorder } from '@/hooks/useInterviewRecorder';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';
import { useInterviewStore } from '@/stores/interview-store';
import { useAuthStore } from '@/stores/auth-store';
import { useProfileStore } from '@/stores/profile-store';
import { toast } from '@/lib/toast';
import { supabase } from '@/lib/supabase-client';
import { buildInterviewResultStorageKey } from '@/lib/coding-ide';
import { markRound1Completed } from '@/lib/round-status';
import { normalizeRoundFormat } from '@/lib/interview-config';
import type { RoundFormat } from '@/types';
import type {
  LiveKitQuestionPayload,
  LiveKitTranscriptPayload,
  LiveKitGreetingPayload,
  LiveKitResultsPayload,
  LiveKitErrorPayload,
} from '@/types';
import { normalizeInterviewResult } from '@/lib/interview-result-adapter';
import { AudioWaveform } from '@/components/interview/audio-waveform';
import { CountdownTimer } from '@/components/interview/countdown-timer';
import { TranscriptDrawer } from '@/components/interview/transcript-drawer';
import { TextInterviewChat } from '@/components/interview/text-interview-chat';

function readCompletionStatus(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('status' in value)) return '';
  return typeof value.status === 'string' ? value.status.trim().toLowerCase() : '';
}

function readCompletionError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('error' in value)) return null;
  return typeof value.error === 'string' && value.error.trim() ? value.error.trim() : null;
}

type RecordingConsentState = 'undecided' | 'granted' | 'declined';

export default function InterviewSessionPage({ params }: { params: { id: string } }) {
  const { id } = params;
  const router = useRouter();
  const { user } = useAuthStore();
  const liveKitStore = useLiveKitInterviewStore();

  const [connectionAttempted, setConnectionAttempted] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const [recordingConsent, setRecordingConsent] = useState<RecordingConsentState>('undecided');
  const [unsavedCompletion, setUnsavedCompletion] = useState<{
    payload: LiveKitResultsPayload;
    transcript: LiveKitResultsPayload['transcript'];
    errorMessage: string;
    isRetrying: boolean;
  } | null>(null);
  const finishTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const isLiveKitId = id.startsWith('intv_');

  const handleGreeting = useCallback((_p: LiveKitGreetingPayload) => {}, []);
  const handleQuestion = useCallback((p: LiveKitQuestionPayload) => {
    liveKitStore.updateCurrentQuestion(p);
  }, [liveKitStore]);
  const handleTranscript = useCallback((p: LiveKitTranscriptPayload) => {
    liveKitStore.addTranscript({
      id: p.id || `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      speaker: p.speaker,
      text: p.text,
      final: p.final,
      timestamp: p.timestamp,
    });
  }, [liveKitStore]);

  const handleRecordingError = useCallback((message: string) => {
    toast.error(`Interview audio was not saved: ${message}`);
  }, []);

  const getExternalStreamRef = useRef<() => MediaStream | null>(() => null);
  const selectedAudioInputIdRef = useRef<string | undefined>(undefined);
  const getExternalStream = useCallback(() => getExternalStreamRef.current(), []);

  const {
    status: recordingStatus,
    chunks: recordingChunks,
    error: recordingError,
    startRecording,
    stopAndUpload,
    discardRecording,
    setCaptureEnabled,
  } = useInterviewRecorder({
    interviewId: id,
    userId: user?.id,
    deviceId: selectedAudioInputIdRef.current,
    getExternalStream,
    onError: handleRecordingError,
  });

  const isRecordingGranted = recordingConsent === 'granted';
  const isRecordingActive = isRecordingGranted && recordingStatus === 'recording';

  const handleRecordingConsentChange = useCallback((checked: boolean) => {
    if (checked) {
      setRecordingConsent('granted');
      return;
    }
    setRecordingConsent('declined');
    void discardRecording();
    toast.info('Recording stopped. Pending audio was discarded and will not be uploaded.');
  }, [discardRecording]);

  const handleDeclineRecording = useCallback(() => {
    setRecordingConsent('declined');
    void discardRecording();
    toast.info('Practicing without recording. No audio will be captured or uploaded.');
  }, [discardRecording]);

  const finalizeRecording = useCallback(async () => {
    if (recordingConsent !== 'granted') {
      await discardRecording();
      return;
    }
    try {
      await stopAndUpload();
    } catch {
      // The recorder reports a user-facing error and must not block result navigation.
    }
  }, [discardRecording, recordingConsent, stopAndUpload]);

  const [sessionMeta, setSessionMeta] = useState<{
    targetRole?: string;
    topics?: string[];
    mode?: string;
    durationMinutes?: number;
    difficulty?: 'easy' | 'medium' | 'hard' | 'adaptive';
    experienceLevel?: string;
    roundFormat?: RoundFormat;
    includeCoding?: boolean;
    jobId?: string;
    targetCompany?: string;
    companyType?: string;
    customInstructions?: string;
    jobDescription?: string;
    jobLocation?: string;
    requiredSkills?: string[];
    startedAt?: string;
  } | null>(null);

  const persistCompletion = useCallback(async (
    resultsPayload: LiveKitResultsPayload,
    transcriptTurns: LiveKitResultsPayload['transcript'],
  ) => {
    const isFallbackOrProvisional = Boolean(
      resultsPayload.isFallback || resultsPayload.isProvisional,
    );
    if (isFallbackOrProvisional) {
      const hasStudentResponse = (transcriptTurns ?? []).some(
        (turn) => turn.speaker === 'student' && typeof turn.text === 'string' && turn.text.trim().length > 0,
      );
      setUnsavedCompletion(null);
      if (typeof window !== 'undefined' && user?.id) {
        const resultStorageKey = buildInterviewResultStorageKey(user.id, id);
        sessionStorage.setItem(resultStorageKey, JSON.stringify(resultsPayload));
        localStorage.setItem(resultStorageKey, JSON.stringify(resultsPayload));
      }
      liveKitStore.setResults(resultsPayload, user?.id);
      toast.warning(
        hasStudentResponse
          ? 'Live AI interviewer did not join. Saved as a provisional browser fallback preview — this session was not marked completed and does not unlock Round 2.'
          : 'No live AI interviewer joined and no answer was spoken. This session was not marked completed.',
      );
      router.push(`/dashboard/interview/results/${id}`);
      return;
    }

    try {
      const response = await fetch('/api/interview/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          interviewId: id,
          transcript: transcriptTurns,
          vivaScores: resultsPayload,
          result: resultsPayload,
          status: 'completed',
        }),
      });
      const completionPayload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const errorMessage =
          readCompletionError(completionPayload)
          ?? 'Interview completion could not be persisted.';
        setUnsavedCompletion({
          payload: resultsPayload,
          transcript: transcriptTurns,
          errorMessage,
          isRetrying: false,
        });
        toast.error(errorMessage);
        return;
      }

      const vivaCompleted = readCompletionStatus(completionPayload) === 'completed';
      setUnsavedCompletion(null);

      if (typeof window !== 'undefined' && user?.id) {
        const resultStorageKey = buildInterviewResultStorageKey(user.id, id);
        sessionStorage.setItem(resultStorageKey, JSON.stringify(resultsPayload));
        localStorage.setItem(resultStorageKey, JSON.stringify(resultsPayload));
      }
      liveKitStore.setResults(resultsPayload, user?.id);
      if (vivaCompleted) {
        markRound1Completed(user?.id);
        if (user?.id) {
          const profileStore = useProfileStore.getState();
          void profileStore.hydrate(user.id);
          void profileStore.analyze(user.id);
        }
        toast.success(
          sessionMeta?.roundFormat === 'viva_then_coding' || sessionMeta?.includeCoding === true
            ? 'Interview completed. Coding IDE round is ready.'
            : 'Interview completed. Your results are ready.'
        );
      } else {
        toast.warning('Interview ended without a completed score. Review the session status.');
      }
      router.push(`/dashboard/interview/results/${id}`);
    } catch (saveErr) {
      const errorMessage = saveErr instanceof Error
        ? saveErr.message
        : 'Interview completion could not be persisted.';
      setUnsavedCompletion({
        payload: resultsPayload,
        transcript: transcriptTurns,
        errorMessage,
        isRetrying: false,
      });
      toast.error(errorMessage);
    }
  }, [id, liveKitStore, router, sessionMeta?.includeCoding, sessionMeta?.roundFormat, user?.id]);

  const handleResults = useCallback(async (p: LiveKitResultsPayload) => {
    if (finishTimeoutRef.current) {
      clearTimeout(finishTimeoutRef.current);
      finishTimeoutRef.current = null;
    }
    setIsFinishing(false);
    await finalizeRecording();

    const transcriptTurns = p.transcript && p.transcript.length > 0
      ? p.transcript
      : liveKitStore.currentInterview?.transcripts || [];

    await persistCompletion(p, transcriptTurns);
  }, [finalizeRecording, liveKitStore.currentInterview?.transcripts, persistCompletion]);

  const handleRetryCompletion = useCallback(async () => {
    if (!unsavedCompletion || unsavedCompletion.isRetrying) return;
    setUnsavedCompletion((prev) => (prev ? { ...prev, isRetrying: true } : null));
    await persistCompletion(unsavedCompletion.payload, unsavedCompletion.transcript);
  }, [persistCompletion, unsavedCompletion]);

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const { data } = await supabase
          .from('interview_sessions')
          .select('target_role, job_id, config, room_metadata, started_at, created_at')
          .eq('id', id)
          .maybeSingle();

        if (data) {
          const cfg = (data.config && typeof data.config === 'object') ? data.config as Record<string, unknown> : {};
          const meta = (data.room_metadata && typeof data.room_metadata === 'object') ? data.room_metadata as Record<string, unknown> : {};
          const job = (meta.job && typeof meta.job === 'object') ? meta.job as Record<string, unknown> : {};
          const topics = Array.isArray(cfg.topics) ? (cfg.topics as string[]) : [];
          const resolvedCompany =
            typeof cfg.targetCompany === 'string' && cfg.targetCompany.trim()
              ? cfg.targetCompany.trim()
              : typeof meta.targetCompany === 'string' && meta.targetCompany.trim()
              ? meta.targetCompany.trim()
              : typeof job.company === 'string' && job.company.trim() && job.company !== 'Target Company'
              ? job.company.trim()
              : undefined;
          setSessionMeta({
            targetRole: data.target_role || undefined,
            topics,
            mode: typeof cfg.mode === 'string' ? cfg.mode : undefined,
            durationMinutes: typeof cfg.durationMinutes === 'number' ? cfg.durationMinutes : undefined,
            difficulty: cfg.difficulty === 'easy' || cfg.difficulty === 'medium' || cfg.difficulty === 'hard' || cfg.difficulty === 'adaptive'
              ? cfg.difficulty
              : undefined,
            experienceLevel: typeof cfg.experienceLevel === 'string' ? cfg.experienceLevel : undefined,
            roundFormat: normalizeRoundFormat(cfg.roundFormat ?? cfg.round_format),
            includeCoding: typeof cfg.includeCoding === 'boolean'
              ? cfg.includeCoding
              : typeof cfg.include_coding === 'boolean'
              ? cfg.include_coding
              : undefined,
            jobId:
              typeof data.job_id === 'string' && data.job_id.trim()
                ? data.job_id.trim()
                : typeof cfg.jobId === 'string' && cfg.jobId.trim()
                ? cfg.jobId.trim()
                : typeof meta.jobId === 'string' && meta.jobId.trim()
                ? meta.jobId.trim()
                : typeof job.id === 'string' && job.id.trim()
                ? job.id.trim()
                : undefined,
            targetCompany: resolvedCompany,
            companyType:
              typeof cfg.companyType === 'string' && cfg.companyType.trim()
                ? cfg.companyType.trim()
                : typeof meta.companyType === 'string' && meta.companyType.trim()
                ? meta.companyType.trim()
                : undefined,
            customInstructions:
              typeof cfg.customInstructions === 'string' && cfg.customInstructions.trim()
                ? cfg.customInstructions.trim()
                : typeof meta.customInstructions === 'string' && meta.customInstructions.trim()
                ? meta.customInstructions.trim()
                : undefined,
            jobDescription:
              typeof cfg.jobDescription === 'string' && cfg.jobDescription.trim()
                ? cfg.jobDescription.trim()
                : typeof meta.jobDescription === 'string' && meta.jobDescription.trim()
                ? meta.jobDescription.trim()
                : typeof job.description === 'string' && job.description.trim()
                ? job.description.trim()
                : undefined,
            jobLocation:
              typeof job.location === 'string' && job.location.trim()
                ? job.location.trim()
                : undefined,
            requiredSkills: Array.isArray(job.requiredSkills)
              ? job.requiredSkills.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
              : undefined,
            startedAt:
              typeof data.started_at === 'string' && !Number.isNaN(Date.parse(data.started_at))
                ? data.started_at
                : typeof data.created_at === 'string' && !Number.isNaN(Date.parse(data.created_at))
                ? data.created_at
                : undefined,
          });
        }
      } catch {
        // safe fallback
      }
    })();
  }, [id]);

  const searchParams = useSearchParams();
  const queryMode = searchParams.get('mode');
  const isTextMode =
    queryMode === 'text' ||
    liveKitStore.currentInterview?.mode === 'text' ||
    sessionMeta?.mode === 'text';

  const effectiveTargetRole =
    liveKitStore.currentInterview?.targetRole ||
    sessionMeta?.targetRole ||
    user?.targetRole ||
    'Software Engineer';

  const effectiveTopics =
    liveKitStore.currentInterview?.topics ||
    sessionMeta?.topics ||
    [];

  const handleError = useCallback((p: LiveKitErrorPayload) => {
    toast.error(p.message);
  }, []);

  const livekit = useLiveKitInterview({
    targetRole: effectiveTargetRole,
    topics: effectiveTopics,
    userId: user?.id,
    roundFormat: sessionMeta?.roundFormat,
    includeCoding: sessionMeta?.includeCoding,
    onGreeting: handleGreeting,
    onQuestion: handleQuestion,
    onTranscript: handleTranscript,
    onResults: handleResults,
    onError: handleError,
  });

  getExternalStreamRef.current = livekit.getLocalAudioStream;
  selectedAudioInputIdRef.current = livekit.selectedAudioInputId || undefined;

  const [isTranscribingChunk, setIsTranscribingChunk] = useState(false);

  const handleTranscribeRecordedAudio = useCallback(async () => {
    if (!recordingChunks || recordingChunks.length === 0) {
      toast.info('No audio chunks captured yet. Please speak into your microphone first.');
      return;
    }
    setIsTranscribingChunk(true);
    toast.info('Processing audio with AI Whisper...');
    try {
      const audioBlob = new Blob([...recordingChunks], { type: 'audio/webm' });
      const formData = new FormData();
      formData.append('audio', audioBlob, 'candidate_response.webm');

      const res = await fetch('/api/interview/transcribe', {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        text?: string;
        error?: string;
        code?: string;
      } | null;
      if (res.ok && data?.success && data.text) {
        livekit.setCurrentCandidateAnswer((prev: string) => (prev ? `${prev} ${data.text}` : data.text || ''));
        toast.success('Audio transcribed successfully with AI Whisper!');
      } else {
        const message =
          data?.error ||
          (res.status === 503
            ? 'Server speech-to-text is unavailable.'
            : `Speech transcription failed (${res.status}).`);
        toast.error(message);
      }
    } catch {
      toast.error('Failed to communicate with transcription service.');
    } finally {
      setIsTranscribingChunk(false);
    }
  }, [livekit, recordingChunks]);

  useEffect(() => {
    if (livekit.status === 'connected' || livekit.status === 'active') {
      if (recordingConsent === 'granted') {
        void startRecording().catch(() => {
          // Surfaced through useInterviewRecorder error state and onError toast.
        });
      } else {
        void discardRecording();
      }
      return;
    }
    if (livekit.status === 'disconnected' || livekit.status === 'error') {
      if (recordingConsent === 'granted') {
        void stopAndUpload().catch(() => {
          // Surfaced through useInterviewRecorder error state and onError toast.
        });
      } else {
        void discardRecording();
      }
    }
  }, [livekit.status, recordingConsent, startRecording, stopAndUpload, discardRecording]);

  useEffect(() => {
    setCaptureEnabled(livekit.isMicrophoneEnabled && !livekit.isPaused);
  }, [livekit.isMicrophoneEnabled, livekit.isPaused, setCaptureEnabled]);

  useEffect(() => {
    if (!isLiveKitId || livekit.status === 'idle') return;
    useLiveKitInterviewStore.getState().updateDraftAnswer(livekit.currentCandidateAnswer);
  }, [isLiveKitId, livekit.currentCandidateAnswer, livekit.status]);

  useEffect(() => {
    if (!isLiveKitId) router.replace('/dashboard/interview');
  }, [isLiveKitId, router]);

  const handleFinishInterview = useCallback(async () => {
    if (isFinishing) return;
    setIsFinishing(true);

    livekit.sendFinishMessage();
    void finalizeRecording();
    toast.info('Finishing interview and compiling results...');

    finishTimeoutRef.current = setTimeout(() => {
      setIsFinishing(false);
      toast.error('The interview is still being finalized. Your transcript is saved; retry shortly.');
    }, 20_000);
  }, [finalizeRecording, isFinishing, livekit]);

  // Connect to LiveKit room using stored session data, or mint a fresh token via /api/interview/resume after reload
  useEffect(() => {
    if (!isLiveKitId || connectionAttempted || isTextMode) return;
    if (!user) return;

    setConnectionAttempted(true);
    const storeApi = useLiveKitInterviewStore.getState();
    if (!storeApi.isHydrated) {
      storeApi.hydrate();
    }
    const stored = useLiveKitInterviewStore.getState().currentInterview;

    (async () => {
      try {
        if (stored && stored.interviewId === id && stored.serverUrl && stored.token) {
          await livekit.connect(
            {
              serverUrl: stored.serverUrl,
              roomName: stored.roomName,
              token: stored.token,
              interviewId: stored.interviewId,
            },
            {
              currentQuestion: stored.currentQuestion,
              transcripts: stored.transcripts,
              draftAnswer: stored.draftAnswer,
            }
          );
          return;
        }

        const resumeResponse = await fetch('/api/interview/resume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ interviewId: id }),
        });
        const resumePayload: unknown = await resumeResponse.json().catch(() => null);
        if (!resumeResponse.ok || typeof resumePayload !== 'object' || resumePayload === null) {
          const message =
            readCompletionError(resumePayload) ??
            'Session data not found. Please configure your interview again.';
          throw new Error(message);
        }

        const data = resumePayload as {
          interviewId: string;
          roomName: string;
          serverUrl: string;
          token: string;
          targetRole?: string;
          durationMinutes?: number;
          config?: { topics?: string[]; mode?: 'voice' | 'text'; provider?: 'cloud_api' | 'ollama_local' };
          transcript?: Array<{ speaker?: string; text?: string; turn_id?: number }>;
        };

        if (!stored || stored.interviewId !== id) {
          liveKitStore.startInterview(
            data.interviewId,
            data.roomName,
            data.targetRole || effectiveTargetRole,
            data.serverUrl,
            data.token,
            data.durationMinutes || 15,
            Array.isArray(data.config?.topics) ? data.config?.topics ?? [] : [],
            data.config?.mode,
            data.config?.provider
          );
        } else {
          liveKitStore.updateSessionConnection(data.serverUrl, data.token, data.roomName);
        }

        const preservedTranscripts =
          stored && stored.interviewId === id && stored.transcripts.length > 0
            ? stored.transcripts
            : Array.isArray(data.transcript)
            ? data.transcript.map((turn, idx) => ({
                id: `resumed_${turn.turn_id ?? idx + 1}`,
                speaker: turn.speaker === 'student' ? ('student' as const) : ('interviewer' as const),
                text: String(turn.text || ''),
                final: true,
                timestamp: Date.now() + idx,
              }))
            : [];

        await livekit.connect(
          {
            serverUrl: data.serverUrl,
            roomName: data.roomName,
            token: data.token,
            interviewId: data.interviewId,
          },
          {
            currentQuestion: stored && stored.interviewId === id ? stored.currentQuestion : null,
            transcripts: preservedTranscripts,
            draftAnswer: stored && stored.interviewId === id ? stored.draftAnswer : '',
          }
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to connect to interview';
        liveKitStore.setCreateError(message);
        toast.error(message);
      }
    })();
  }, [isLiveKitId, connectionAttempted, isTextMode, user, livekit, liveKitStore, id, effectiveTargetRole]);

  const currentInterview = liveKitStore.currentInterview;
  const status = livekit.status;
  const currentQuestion = livekit.currentQuestion || currentInterview?.currentQuestion;
  const transcripts = livekit.transcripts.length > 0 ? livekit.transcripts : currentInterview?.transcripts || [];

  const startListening = livekit.startListeningToCandidate;
  const isInterviewerSpeaking = livekit.isInterviewerSpeaking;
  const isMicrophoneEnabled = livekit.isMicrophoneEnabled;
  const isPaused = livekit.isPaused;
  const hasCurrentQuestion = Boolean(currentQuestion);

  useEffect(() => {
    if (
      isLiveKitId &&
      !isPaused &&
      hasCurrentQuestion &&
      isMicrophoneEnabled
    ) {
      void startListening();
    }
  }, [
    isLiveKitId,
    isPaused,
    hasCurrentQuestion,
    isMicrophoneEnabled,
    startListening,
  ]);

  // Only persisted LiveKit session IDs are valid.
  if (!isLiveKitId) {
    return null;
  }

  if (unsavedCompletion) {
    const retainedTurns = unsavedCompletion.transcript?.length ?? 0;
    return (
      <div className="mx-auto max-w-2xl">
        <Card role="alert" className="rounded-2xl border border-amber-900/50 bg-amber-950/20 shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-14 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-amber-900/50 bg-amber-950/40">
              <AlertCircle className="h-7 w-7 text-amber-400" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-stone-100">
                Interview results not saved yet
              </h2>
              <p className="max-w-md text-xs text-stone-300">
                {unsavedCompletion.errorMessage}
              </p>
              <p className="max-w-md text-[11px] text-stone-400">
                Your session has not been marked completed on the server
                {retainedTurns > 0 ? ` (${retainedTurns} transcript turns kept for retry)` : ''}.
                Retry saving before leaving this page.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <Button
                type="button"
                disabled={unsavedCompletion.isRetrying}
                onClick={() => void handleRetryCompletion()}
                className="bg-[#D93829] text-xs font-semibold text-white hover:bg-[#C22F21] disabled:opacity-60"
              >
                {unsavedCompletion.isRetrying && (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                )}
                {unsavedCompletion.isRetrying ? 'Retrying save…' : 'Retry saving results'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => router.push('/dashboard/interview')}
                className="border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
              >
                Back to interviews
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => router.push('/dashboard')}
                className="text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200"
              >
                Return to dashboard
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (isTextMode) {
    return (
      <div className="mx-auto max-w-4xl space-y-6">
        <TextInterviewChat
          interviewId={id}
          targetRole={effectiveTargetRole}
          durationMinutes={liveKitStore.currentInterview?.durationMinutes || sessionMeta?.durationMinutes || 15}
          topics={effectiveTopics}
          difficulty={sessionMeta?.difficulty ?? liveKitStore.currentInterview?.difficulty}
          experienceLevel={sessionMeta?.experienceLevel ?? liveKitStore.currentInterview?.experienceLevel}
          jobId={sessionMeta?.jobId ?? liveKitStore.currentInterview?.jobId}
          targetCompany={sessionMeta?.targetCompany ?? liveKitStore.currentInterview?.targetCompany}
          companyType={sessionMeta?.companyType ?? liveKitStore.currentInterview?.companyType}
          customInstructions={sessionMeta?.customInstructions ?? liveKitStore.currentInterview?.customInstructions}
          jobDescription={sessionMeta?.jobDescription ?? liveKitStore.currentInterview?.jobDescription}
          jobLocation={sessionMeta?.jobLocation}
          candidateName={user?.displayName || undefined}
          userId={user?.id}
          startedAt={sessionMeta?.startedAt ?? liveKitStore.currentInterview?.startedAt ?? undefined}
          onFinish={async (resultsPayload) => {
            await persistCompletion(resultsPayload, resultsPayload.transcript || []);
          }}
          onAbandon={() => {
            router.push('/dashboard/interview');
          }}
        />
      </div>
    );
  }

  // Finishing state display
  if (isFinishing) {
    return (
      <div className="mx-auto max-w-2xl">
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-stone-800 bg-stone-900">
              <Loader2 className="h-7 w-7 text-red-400 animate-spin" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="text-base font-semibold text-stone-100">Generating your interview results</h2>
              <p className="text-xs text-stone-400 max-w-md">
                The AI interviewer is analyzing your performance, transcript, and answers to compile your readiness score...
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Connection state display
  if (status === 'connecting' || status === 'idle') {
    return (
      <div className="mx-auto max-w-2xl">
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-stone-800 bg-stone-900">
              <Loader2 className="h-7 w-7 text-red-400 animate-spin" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="text-base font-semibold text-stone-100">Connecting to your interview</h2>
              <p className="text-xs text-stone-400">
                Establishing real-time audio connection with the AI interviewer...
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="mx-auto max-w-2xl">
        <Card className="rounded-2xl border border-red-900/40 bg-red-950/20 shadow-none">
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-red-900/40 bg-red-950/40">
              <AlertCircle className="h-7 w-7 text-red-400" />
            </div>
            <div className="text-center space-y-1">
              <h2 className="text-base font-semibold text-stone-100">Connection failed</h2>
              <p className="text-xs text-stone-400 max-w-md">
                {livekit.error || 'Could not connect to the interview room. Please check your internet connection and try again.'}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  liveKitStore.setCreateError(null);
                  setConnectionAttempted(false);
                }}
                className="border-amber-800/60 bg-amber-950/30 text-xs text-amber-200 hover:bg-amber-900/40"
              >
                Reconnect &amp; resume
              </Button>
              <Button
                variant="outline"
                onClick={() => router.push('/dashboard/interview')}
                className="border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
              >
                Back to configure
              </Button>
              <Button
                onClick={() => router.push('/dashboard')}
                className="bg-[#D93829] text-xs font-semibold text-white hover:bg-[#C22F21]"
              >
                Return to dashboard
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-stone-800 bg-stone-900 text-red-400">
            <Brain className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold text-stone-100">Live mock interview</h1>
            <p className="text-xs text-stone-400">
              {currentInterview?.targetRole || 'Interview'} &middot; Audio session
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {currentInterview?.startedAt && (
            <CountdownTimer
              startedAt={currentInterview.startedAt}
              durationMinutes={currentInterview.durationMinutes || 15}
              isPaused={livekit.isPaused}
              onExpire={() => void handleFinishInterview()}
            />
          )}
          <Badge
            role="status"
            aria-live="polite"
            aria-atomic="true"
            variant="outline"
            className={
              recordingStatus === 'recording' || recordingStatus === 'uploading'
                ? 'border-red-900/40 bg-red-950/30 text-xs text-red-300'
                : recordingStatus === 'error' && isRecordingGranted
                ? 'border-amber-900/40 bg-amber-950/30 text-xs text-amber-300'
                : 'border-stone-800 bg-stone-900 text-xs text-stone-400'
            }
          >
            <span
              aria-hidden="true"
              className={`mr-1.5 h-1.5 w-1.5 rounded-full ${
                recordingStatus === 'recording'
                  ? 'bg-red-400 animate-pulse'
                  : recordingStatus === 'uploading'
                  ? 'bg-red-400'
                  : recordingStatus === 'error' && isRecordingGranted
                  ? 'bg-amber-400'
                  : 'bg-stone-500'
              }`}
            />
            {recordingStatus === 'recording'
              ? 'Recording audio'
              : recordingStatus === 'uploading'
              ? 'Saving audio'
              : recordingStatus === 'requesting_permission'
              ? 'Starting recording'
              : recordingStatus === 'error' && isRecordingGranted
              ? 'Recording error'
              : 'Not recording'}
          </Badge>
          <ConnectionStatusBadge status={status} />
        </div>
      </div>

      {/* Explicit Recording Consent Control */}
      <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
        <CardContent className="space-y-3 p-4">
          {recordingConsent === 'undecided' ? (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-stone-100">
                    Optional audio recording consent
                  </p>
                  <p className="text-xs leading-relaxed text-stone-300">
                    We only record your microphone audio if you opt in. Saved recordings are used for
                    playback review and faculty audit. Declining does not block taking or completing
                    this interview — your transcript and scores still work.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pl-7">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-stone-200">
                  <input
                    id="recording-consent-checkbox"
                    type="checkbox"
                    checked={false}
                    onChange={(e) => handleRecordingConsentChange(e.target.checked)}
                    className="h-4 w-4 rounded border-stone-600 bg-stone-900 accent-[#D93829] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D93829]"
                  />
                  <span>Record my microphone audio for this interview</span>
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDeclineRecording}
                  className="h-8 border-stone-700 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
                >
                  Practice without recording
                </Button>
              </div>
            </div>
          ) : recordingConsent === 'declined' ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-stone-300">
                <RecorderOffIcon className="h-4 w-4 shrink-0 text-stone-400" aria-hidden="true" />
                <span>
                  Practice without recording — no audio is being captured or uploaded.
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleRecordingConsentChange(true)}
                className="h-8 border-stone-700 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
              >
                Enable recording
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-stone-200">
                <input
                  id="recording-consent-checkbox"
                  type="checkbox"
                  checked={true}
                  onChange={(e) => handleRecordingConsentChange(e.target.checked)}
                  className="h-4 w-4 rounded border-stone-600 bg-stone-900 accent-[#D93829] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D93829]"
                />
                <span>
                  Recording consent granted — uncheck to stop capture and discard unuploaded audio.
                </span>
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleRecordingConsentChange(false)}
                className="h-8 border-red-900/50 bg-red-950/30 text-xs text-red-200 hover:bg-red-900/40"
              >
                Stop &amp; discard recording
              </Button>
            </div>
          )}

          {isRecordingGranted && recordingError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-200"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span>{recordingError}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {(livekit.isBrowserFallback || livekit.remoteAgentUnavailable) && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold text-amber-100">
              Live AI interviewer unavailable — provisional browser fallback active
            </p>
            <p className="leading-relaxed text-amber-200/90">
              {livekit.fallbackNotice ||
                'No remote AI agent joined this room. Results from browser fallback are marked provisional and will not mark the session completed or unlock Round 2.'}
            </p>
          </div>
        </div>
      )}

      {/* Interviewer Speaking Indicator */}
      <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
        <CardContent className="flex items-center justify-between p-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-xl border border-stone-800 transition-colors ${
                livekit.isInterviewerSpeaking ? 'bg-[#D93829]/20 text-red-400' : 'bg-stone-900 text-stone-400'
              }`}
            >
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-medium text-stone-100">
                {livekit.isPaused
                  ? 'Interview paused'
                  : livekit.isInterviewerSpeaking
                  ? 'Interviewer is speaking'
                  : 'Listening to your response'}
              </p>
              <p className="text-xs text-stone-400">
                {livekit.isPaused
                  ? 'Audio capture and timer are paused. Resume whenever you are ready.'
                  : currentQuestion
                  ? `Question ${currentQuestion.questionNumber} of ${currentQuestion.totalQuestions}`
                  : 'Waiting for the interviewer...'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {livekit.isInterviewerSpeaking && !livekit.isPaused && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => livekit.interruptSpeech('manual_turn_handoff')}
                className="h-8 border-amber-800/70 bg-amber-950/40 text-xs text-amber-200 hover:bg-amber-900/50"
              >
                <Hand className="mr-1.5 h-3.5 w-3.5" /> Interrupt &amp; Speak
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void livekit.togglePause()}
              className={`h-8 text-xs ${
                livekit.isPaused
                  ? 'border-emerald-700 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-900/50'
                  : 'border-stone-700 bg-stone-900 text-stone-200 hover:bg-stone-800'
              }`}
            >
              {livekit.isPaused ? (
                <>
                  <Play className="mr-1.5 h-3.5 w-3.5" /> Resume
                </>
              ) : (
                <>
                  <Pause className="mr-1.5 h-3.5 w-3.5" /> Pause
                </>
              )}
            </Button>
            {currentQuestion && (
              <Badge variant="outline" className="border-stone-700 bg-stone-800 font-mono text-[11px] text-stone-300">
                Q{currentQuestion.questionNumber}
              </Badge>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Current Question & Candidate Response Card */}
      {currentQuestion && (
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="p-6 md:p-8 space-y-5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                Question {currentQuestion.questionNumber} of {currentQuestion.totalQuestions}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={livekit.repeatCurrentQuestion}
                className="text-xs text-stone-300 border-stone-700 bg-stone-900/60 hover:bg-stone-800"
              >
                <Volume2 className="mr-1.5 h-3.5 w-3.5" /> Replay Question Voice
              </Button>
            </div>

            <h2 className="text-base font-semibold leading-relaxed text-stone-100">
              {currentQuestion.text}
            </h2>

            {/* Candidate Response Section - Live Voice & Verbal Viva Canvas */}
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-stone-300">
                    <Mic className="h-3.5 w-3.5 text-red-400" /> Verbal Response (Speech-To-Text Transcribed Live)
                  </span>
                  {livekit.currentCandidateAnswer && (
                    <button
                      type="button"
                      onClick={() => {
                        livekit.setCurrentCandidateAnswer('');
                        toast.info('Response cleared. You can speak or edit your answer again.');
                      }}
                      className="text-[11px] text-stone-400 hover:text-stone-200 underline ml-1"
                    >
                      Clear Answer
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {livekit.isInterviewerSpeaking ? (
                    <span className="flex items-center gap-1.5 text-xs text-amber-300">
                      <Volume2 className="h-3.5 w-3.5 animate-pulse" /> AI Interviewer speaking...
                    </span>
                  ) : livekit.isMicrophoneEnabled ? (
                    <div className="flex items-center gap-2 rounded-lg border border-orange-900/60 bg-orange-950/40 px-3 py-1 text-xs text-orange-400">
                      <span className="relative flex h-2 w-2">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-orange-500"></span>
                      </span>
                      <span>Listening &middot; Speak aloud</span>
                    </div>
                  ) : (
                    <span className="text-xs text-stone-400">Microphone muted</span>
                  )}
                  <Button
                    type="button"
                    variant={livekit.isMicrophoneEnabled ? 'outline' : 'default'}
                    size="sm"
                    onClick={async () => {
                      if (!livekit.isMicrophoneEnabled) {
                        await livekit.toggleMicrophone();
                      }
                      livekit.startListeningToCandidate();
                      toast.info('Microphone active! Speak naturally — your voice is transcribing live.');
                    }}
                    className={`h-7 rounded-lg px-2.5 text-[11px] font-semibold transition-colors ${
                      livekit.isMicrophoneEnabled
                        ? 'border-orange-800 bg-orange-950/40 text-orange-400 hover:bg-orange-900/50'
                        : 'bg-[#D93829] hover:bg-[#C22F21] text-white'
                    }`}
                  >
                    <Mic className="mr-1 h-3.5 w-3.5" />
                    {livekit.isMicrophoneEnabled ? 'Voice Input Active' : 'Enable Microphone'}
                  </Button>
                </div>
              </div>

              {/* Actionable Microphone Permission / Device Recovery Notice */}
              {livekit.microphoneError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-900/50 bg-red-950/30 p-3 text-xs text-red-200"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                    <span>{livekit.microphoneError}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void livekit.refreshAudioDevices()}
                      className="h-6 border-red-800 bg-red-950/50 text-[10px] text-red-100 hover:bg-red-900/60"
                    >
                      Refresh Devices
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void livekit.toggleMicrophone()}
                      className="h-6 border-red-700 bg-red-900/40 text-[10px] text-red-100 hover:bg-red-800/60"
                    >
                      Retry Microphone
                    </Button>
                  </div>
                </div>
              )}

              {/* Status and Diagnostics Notice (Non-blocking) */}
              {(livekit.speechRecognitionError || !livekit.isSpeechRecognitionSupported) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-900/40 bg-amber-950/30 p-2.5 text-xs text-amber-300">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      {!livekit.isSpeechRecognitionSupported
                        ? isRecordingActive
                          ? 'Browser Web Speech API not supported. Audio recording is active for review — type or answer below.'
                          : 'Browser Web Speech API not supported and audio recording is off. You can type your answers below.'
                        : isRecordingActive
                        ? `Audio recording is active for review. Browser cloud speech STT reported: ${livekit.speechRecognitionError}. You can speak or edit your answer directly below.`
                        : `Audio recording is off. Browser cloud speech STT reported: ${livekit.speechRecognitionError}. You can speak or edit your answer directly below.`}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      livekit.startListeningToCandidate();
                      toast.info('Re-starting speech recognition...');
                    }}
                    className="h-6 text-[10px] text-amber-200 border-amber-800 bg-amber-900/40 hover:bg-amber-800/50"
                  >
                    Retry Voice STT
                  </Button>
                </div>
              )}

              {/* Disambiguate close numbers (e.g. fifteen vs fifty) returned across STT alternatives */}
              {livekit.pendingDisputedFacts.length > 0 && (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-800/50 bg-amber-950/30 p-2.5 text-xs text-amber-200"
                >
                  <span>Did you mean one of these numbers?</span>
                  <div className="flex flex-wrap gap-1.5">
                    {(livekit.pendingDisputedFacts[0].alternatives ?? []).map((option) => (
                      <Button
                        key={option}
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => livekit.resolveDisputedNumber(option)}
                        className="h-6 border-amber-700 bg-amber-900/40 px-2 text-[11px] text-amber-100 hover:bg-amber-800/60"
                      >
                        {option}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {/* Real-time Voice & Text Viva Response Area */}
              <div className="relative rounded-xl border border-stone-800 bg-stone-950/80 p-3.5 transition-colors focus-within:border-[#D93829]/70">
                <div className="flex items-center justify-between border-b border-stone-800/60 pb-2 mb-2.5">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="border-stone-800 bg-stone-900/80 font-mono text-[10px] text-stone-300">
                      Oral Viva &middot; Live Voice Canvas
                    </Badge>
                    {livekit.isMicrophoneEnabled && !livekit.isInterviewerSpeaking && (
                      <span className="flex items-center gap-1.5 text-[10px] text-orange-400 font-mono">
                        <span className="h-1.5 w-1.5 rounded-full bg-orange-400 animate-pulse" />
                        Live Voice-to-Text Active
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isTranscribingChunk || !recordingChunks || recordingChunks.length === 0}
                      onClick={handleTranscribeRecordedAudio}
                      className="h-6 text-[10px] text-stone-300 hover:text-white border border-stone-800 bg-stone-900/60 hover:bg-stone-800 px-2"
                      title="Transcribe recorded candidate audio with AI Whisper"
                    >
                      {isTranscribingChunk ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin text-amber-400" />
                      ) : (
                        <Sparkles className="mr-1 h-3 w-3 text-amber-400" />
                      )}
                      Sync Voice (Whisper AI)
                    </Button>
                    <span className="text-[10px] text-stone-400 font-mono">
                      {livekit.currentCandidateAnswer
                        ? `${livekit.currentCandidateAnswer.split(/\s+/).filter(Boolean).length} words`
                        : 'Speak or type to answer'}
                    </span>
                  </div>
                </div>

                <textarea
                  value={livekit.currentCandidateAnswer}
                  onChange={(e) => livekit.setCurrentCandidateAnswer(e.target.value)}
                  placeholder="Speak your response into the microphone... Your voice will transcribe here in real time. You can also edit or type directly at any time."
                  rows={4}
                  className="flex w-full bg-transparent p-1 text-sm font-medium text-stone-100 placeholder:text-stone-400 focus:outline-none resize-none leading-relaxed"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-stone-400">
                  {isRecordingActive
                    ? 'Audio recording is active; you can withdraw consent and discard it at any time.'
                    : 'Audio recording is off — only your transcript and responses are saved.'}
                </span>
                <Button
                  onClick={() => void livekit.submitCandidateAnswer(livekit.currentCandidateAnswer)}
                  disabled={!livekit.currentCandidateAnswer.trim()}
                  className="bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold text-xs px-5 py-2 rounded-xl shadow-lg disabled:opacity-50"
                >
                  {livekit.hasMoreQuestions ? (
                    <>
                      Submit Verbal Answer <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Submit &amp; Complete Viva <Sparkles className="ml-1.5 h-3.5 w-3.5" />
                    </>
                  )}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Greeting */}
      {livekit.currentGreeting && !currentQuestion && (
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="p-6 space-y-2.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">
              Interviewer greeting
            </div>
            <h2 className="text-base font-semibold leading-relaxed text-stone-100">
              {livekit.currentGreeting}
            </h2>
          </CardContent>
        </Card>
      )}

      <div className="flex justify-end">
        <TranscriptDrawer transcripts={transcripts} />
      </div>

      <div ref={livekit.audioContainerRef} className="sr-only" aria-hidden="true" />
      <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="icon"
              onClick={livekit.toggleMicrophone}
              className={`h-11 w-11 rounded-full transition-colors ${
                livekit.isMicrophoneEnabled
                  ? 'border-[#D93829] bg-[#D93829] text-white hover:bg-[#C22F21]'
                  : 'border-stone-800 bg-stone-900 text-stone-400 hover:bg-stone-800 hover:text-stone-200'
              }`}
            >
              {livekit.isMicrophoneEnabled ? (
                <Mic className="h-5 w-5" />
              ) : (
                <MicOff className="h-5 w-5" />
              )}
            </Button>
            <AudioWaveform level={livekit.localAudioLevel} label="Microphone input level" />
            <div>
              <p className="text-xs font-semibold text-stone-200">
                {livekit.isMicrophoneEnabled ? 'Microphone on' : 'Microphone muted'}
              </p>
              <p className="text-[11px] text-stone-400">
                {livekit.isMicrophoneEnabled ? 'Speak naturally to answer' : 'Unmute to speak'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <AudioWaveform level={livekit.remoteAudioLevel} label="Interviewer audio level" />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void livekit.togglePause()}
              aria-label={livekit.isPaused ? 'Resume interview' : 'Pause interview'}
              className="border-stone-700 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
            >
              {livekit.isPaused ? <Play className="mr-1.5 h-3.5 w-3.5" /> : <Pause className="mr-1.5 h-3.5 w-3.5" />}
              {livekit.isPaused ? 'Resume' : 'Pause'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={livekit.toggleSpeaker}
              aria-label={livekit.isSpeakerEnabled ? 'Mute interviewer audio' : 'Enable interviewer audio'}
              className="text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200"
            >
              {livekit.isSpeakerEnabled ? <Volume2 className="mr-1.5 h-3.5 w-3.5" /> : <VolumeX className="mr-1.5 h-3.5 w-3.5" />}
              {livekit.isSpeakerEnabled ? 'Speaker on' : 'Speaker off'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {livekit.isAudioPlaybackBlocked && (
        <div role="status" className="flex items-center justify-between gap-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
          <span>Allow audio playback to hear the interviewer.</span>
          <Button onClick={() => void livekit.enableSpeaker()}>
            <Volume2 className="mr-2 h-4 w-4" />
            Enable interviewer audio
          </Button>
        </div>
      )}

      {/* Audio Input / Output Device Selection */}
      <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2">
          <label className="space-y-1 text-xs text-stone-300">
            <span className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Microphone Input</span>
            <select
              aria-label="Select microphone input"
              value={livekit.selectedAudioInputId}
              onChange={(e) => void livekit.selectAudioInputDevice(e.target.value)}
              className="flex h-9 w-full rounded-lg border border-stone-700 bg-stone-900 px-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
            >
              <option value="">Default microphone</option>
              {livekit.audioInputDevices.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-stone-300">
            <span className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Speaker Output</span>
            <select
              aria-label="Select speaker output"
              value={livekit.selectedAudioOutputId}
              disabled={!livekit.isSinkIdSupported}
              onChange={(e) => void livekit.selectAudioOutputDevice(e.target.value)}
              className="flex h-9 w-full rounded-lg border border-stone-700 bg-stone-900 px-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none disabled:opacity-50"
            >
              <option value="">Default speaker</option>
              {livekit.audioOutputDevices.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
            {!livekit.isSinkIdSupported && (
              <span className="block text-[10px] text-stone-400">
                Speaker switching is not supported by this browser; using system default output.
              </span>
            )}
          </label>
        </CardContent>
      </Card>

      {/* End Interview */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs text-stone-400">
          <Clock className="h-3.5 w-3.5 text-stone-400" />
          <span>Automatic finish at the configured duration</span>
        </div>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" className="text-xs text-stone-400 hover:bg-stone-800 hover:text-red-300">
              <PhoneOff className="mr-1.5 h-3.5 w-3.5" />
              End interview
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent className="rounded-xl border border-stone-800 bg-[#28201E] text-stone-200 shadow-lg shadow-black/50">
            <AlertDialogHeader>
              <AlertDialogTitle className="text-base font-bold text-stone-100">End this interview?</AlertDialogTitle>
              <AlertDialogDescription className="text-xs text-stone-400">
                The interviewer will generate your final results. You can also let the interview
                complete automatically after all questions are asked.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="border-stone-800 bg-stone-900 text-stone-300 hover:bg-stone-800">
                Continue interview
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={isFinishing}
                onClick={handleFinishInterview}
                className="bg-[#D93829] text-xs font-semibold text-white hover:bg-[#C22F21] inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {isFinishing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Finish and view results</span>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}

function ConnectionStatusBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; color: string }> = {
    connected: { label: 'Connected', color: 'border-stone-700 bg-stone-800 text-stone-200' },
    active: { label: 'Active', color: 'border-stone-700 bg-stone-800 text-stone-200' },
    connecting: { label: 'Connecting', color: 'border-amber-900/40 bg-amber-950/30 text-amber-300' },
    disconnected: { label: 'Disconnected', color: 'border-stone-800 bg-stone-900 text-stone-400' },
    error: { label: 'Error', color: 'border-red-900/40 bg-red-950/30 text-red-300' },
    idle: { label: 'Idle', color: 'border-stone-800 bg-stone-900 text-stone-400' },
    disconnecting: { label: 'Disconnecting', color: 'border-amber-900/40 bg-amber-950/30 text-amber-300' },
  };
  const c = config[status] || config.idle;
  return (
    <Badge variant="outline" className={`font-mono text-[10px] ${c.color}`}>
      <span className="mr-1 h-1.5 w-1.5 rounded-full bg-current" />
      {c.label}
    </Badge>
  );
}
