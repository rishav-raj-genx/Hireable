'use client';

import { useState, useRef, useCallback, useEffect, type RefObject } from 'react';
import {
  Room,
  RoomEvent,
  Track,
  type RemoteTrack,
  type RemoteParticipant,
  type Participant,
  type ConnectionQuality,
} from 'livekit-client';

import type {
  DisputedFact,
  LiveKitSessionStatus,
  LiveKitSessionResponse,
  LiveKitGreetingPayload,
  LiveKitQuestionPayload,
  LiveKitTranscriptPayload,
  LiveKitResultsPayload,
  LiveKitErrorPayload,
  LiveKitEventName,
  LiveKitTranscriptEntry,
  RoundFormat,
} from '@/types';
import { resolveLiveKitConnectionUrl } from '@/lib/livekit-session';
import {
  BrowserSpeechSynthesizer,
  BrowserSpeechRecognizer,
  buildInterviewQuestionPlan,
  compileInterviewResults,
  getConversationalGreeting,
  getConversationalTransition,
  getConversationalClosing,
  isBargeInUtterance,
  type SpeechTranscriptMeta,
  type VoicePlanItem,
} from '@/lib/voice-speech-engine';
import {
  DEFAULT_SPEECH_RATE,
  VoiceLatencyTracker,
  buildVoiceKeyterms,
  clampSpeechRate,
  resolveVoiceLocale,
  type VoiceLatencyMetrics,
  type VoiceLatencySnapshot,
  type VoiceLatencyStage,
} from '@/lib/voice-telemetry';
import { markRound1Completed } from '@/lib/round-status';

interface UseLiveKitInterviewOptions {
  targetRole?: string;
  topics?: string[];
  userId?: string;
  candidateName?: string;
  locale?: string;
  speechRate?: number;
  voiceName?: string | null;
  keyterms?: string[];
  roundFormat?: RoundFormat;
  includeCoding?: boolean;
  onGreeting?: (payload: LiveKitGreetingPayload) => void;
  onQuestion?: (payload: LiveKitQuestionPayload) => void;
  onTranscript?: (payload: LiveKitTranscriptPayload) => void;
  onResults?: (payload: LiveKitResultsPayload) => void;
  onError?: (payload: LiveKitErrorPayload) => void;
}

export const LIVEKIT_AUDIO_CAPTURE_DEFAULTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
} as const;

export interface MediaDeviceOption {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
}

type MediaElementWithSinkId = HTMLMediaElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

export function formatAudioDeviceError(error: unknown): string {
  const errName = error instanceof Error ? error.name : '';
  if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || error === 'not-allowed' || error === 'service-not-allowed') {
    return 'Microphone permission denied. Allow microphone access in your browser site settings, then click Retry microphone.';
  }
  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return 'No microphone detected. Connect a microphone and refresh your device list.';
  }
  if (errName === 'NotReadableError' || errName === 'TrackStartError' || error === 'audio-capture') {
    return 'Microphone is unavailable or in use by another app. Close other apps using the mic and retry.';
  }
  if (errName === 'OverconstrainedError') {
    return 'The selected audio device is unavailable. Pick a different microphone and retry.';
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return 'Could not access your audio device. Check permissions and try again.';
}

export interface LiveKitResumeState {
  currentQuestion?: LiveKitQuestionPayload | null;
  transcripts?: LiveKitTranscriptEntry[];
  draftAnswer?: string;
}

export interface UseLiveKitInterviewReturn {
  audioContainerRef: RefObject<HTMLDivElement>;
  status: LiveKitSessionStatus;
  connectionQuality: ConnectionQuality | null;
  isMicrophoneEnabled: boolean;
  isSpeakerEnabled: boolean;
  isAudioPlaybackBlocked: boolean;
  isInterviewerSpeaking: boolean;
  isPaused: boolean;
  localAudioLevel: number;
  remoteAudioLevel: number;
  audioInputDevices: MediaDeviceOption[];
  audioOutputDevices: MediaDeviceOption[];
  selectedAudioInputId: string;
  selectedAudioOutputId: string;
  isSinkIdSupported: boolean;
  microphoneError: string | null;
  transcripts: LiveKitTranscriptEntry[];
  currentGreeting: string | null;
  currentQuestion: LiveKitQuestionPayload | null;
  pendingDisputedFacts: DisputedFact[];
  results: LiveKitResultsPayload | null;
  error: string | null;
  isBrowserFallback: boolean;
  remoteAgentUnavailable: boolean;
  fallbackNotice: string | null;
  currentCandidateAnswer: string;
  hasMoreQuestions: boolean;
  voiceLocale: string;
  speechRate: number;
  voiceName: string | null;
  availableVoices: Array<{ name: string; lang: string }>;
  keyterms: string[];
  latencyMetrics: VoiceLatencyMetrics;
  latencyHistory: VoiceLatencySnapshot[];
  refreshAudioDevices: () => Promise<void>;
  selectAudioInputDevice: (deviceId: string) => Promise<void>;
  selectAudioOutputDevice: (deviceId: string) => Promise<void>;
  getLocalAudioStream: () => MediaStream | null;
  setVoiceLocale: (locale: string) => void;
  setSpeechRate: (rate: number) => void;
  setVoiceName: (voiceName: string | null) => void;
  markLatencyStage: (stage: VoiceLatencyStage) => void;
  interruptSpeech: (reason?: string) => void;
  pauseInterview: () => Promise<void>;
  resumeInterview: () => Promise<void>;
  togglePause: () => Promise<void>;
  resolveDisputedNumber: (chosenText: string) => void;
  connect: (sessionData: LiveKitSessionResponse, resumeState?: LiveKitResumeState) => Promise<void>;
  disconnect: () => Promise<void>;
  toggleMicrophone: () => Promise<void>;
  toggleSpeaker: () => Promise<void>;
  enableSpeaker: () => Promise<void>;
  sendFinishMessage: () => void;
  submitCandidateAnswer: (answerText?: string) => Promise<void>;
  repeatCurrentQuestion: () => void;
  setCurrentCandidateAnswer: (valOrFn: string | ((prev: string) => string)) => void;
  compileResultsNow: () => LiveKitResultsPayload;
  startListeningToCandidate: () => void;
  stopListeningToCandidate: () => void;
  isSpeechRecognitionSupported: boolean;
  speechRecognitionError: string | null;
}

function parseEvent(raw: Uint8Array): { event: LiveKitEventName; payload: unknown } | null {
  try {
    const text = new TextDecoder().decode(raw);
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const supportedEvents: LiveKitEventName[] = [
      'interview:greeting',
      'interview:question',
      'interview:transcript',
      'interview:results',
      'interview:error',
    ];
    if (typeof record.event !== 'string' || !supportedEvents.includes(record.event as LiveKitEventName)) {
      return null;
    }
    return { event: record.event as LiveKitEventName, payload: record.payload };
  } catch {
    return null;
  }
}

export function useLiveKitInterview(options: UseLiveKitInterviewOptions = {}): UseLiveKitInterviewReturn {
  const roomRef = useRef<Room | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const attachedAudioTracksRef = useRef(new Map<string, HTMLMediaElement>());

  // Speech synthesizer, recognizer, and monotonic latency telemetry instances
  const ttsRef = useRef<BrowserSpeechSynthesizer | null>(null);
  const sttRef = useRef<BrowserSpeechRecognizer | null>(null);
  const latencyTrackerRef = useRef<VoiceLatencyTracker>(new VoiceLatencyTracker());
  const fallbackTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hasRemoteInterviewerRef = useRef(false);

  // In-browser interview engine state
  const questionPlanRef = useRef<VoicePlanItem[]>([]);
  const currentPlanIndexRef = useRef<number>(0);
  const currentInterviewIdRef = useRef<string>('');
  const hasCheckedMicPermissionRef = useRef(false);
  const mountedRef = useRef(true);
  const cachedLocalStreamRef = useRef<{ trackId: string; stream: MediaStream } | null>(null);
  const selectedAudioInputIdRef = useRef('');
  const selectedAudioOutputIdRef = useRef('');
  const wasInterviewerSpeakingRef = useRef(false);
  const isInterviewerSpeakingRef = useRef(false);
  const isMicrophoneEnabledRef = useRef(true);
  const isPausedRef = useRef(false);
  const micBeforePauseRef = useRef(true);
  const activeSpokenTextRef = useRef('');
  const playbackGenerationRef = useRef(0);
  const pendingGreetingAdvanceRef = useRef<(() => void) | null>(null);
  const currentQuestionRef = useRef<LiveKitQuestionPayload | null>(null);

  const initialLocale = resolveVoiceLocale(
    options.locale,
    typeof navigator !== 'undefined' ? navigator.language : undefined
  );
  const initialRate = clampSpeechRate(options.speechRate ?? DEFAULT_SPEECH_RATE);
  const initialKeyterms = buildVoiceKeyterms({
    targetRole: options.targetRole,
    topics: options.topics,
    candidateName: options.candidateName,
    extraTerms: options.keyterms,
  });

  const [status, setStatus] = useState<LiveKitSessionStatus>('idle');
  const [connectionQuality, setConnectionQuality] = useState<ConnectionQuality | null>(null);
  const [isMicrophoneEnabled, setIsMicrophoneEnabled] = useState(true);
  const [isSpeakerEnabled, setIsSpeakerEnabled] = useState(true);
  const [isAudioPlaybackBlocked, setIsAudioPlaybackBlocked] = useState(false);
  const [isInterviewerSpeaking, setIsInterviewerSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [localAudioLevel, setLocalAudioLevel] = useState(0);
  const [remoteAudioLevel, setRemoteAudioLevel] = useState(0);
  const [audioInputDevices, setAudioInputDevices] = useState<MediaDeviceOption[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<MediaDeviceOption[]>([]);
  const [selectedAudioInputId, setSelectedAudioInputId] = useState('');
  const [selectedAudioOutputId, setSelectedAudioOutputId] = useState('');
  const [isSinkIdSupported, setIsSinkIdSupported] = useState(false);
  const [microphoneError, setMicrophoneError] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<LiveKitTranscriptEntry[]>([]);
  const [currentGreeting, setCurrentGreeting] = useState<string | null>(null);
  const [currentQuestion, setCurrentQuestion] = useState<LiveKitQuestionPayload | null>(null);
  const [pendingDisputedFacts, setPendingDisputedFacts] = useState<DisputedFact[]>([]);
  const [results, setResults] = useState<LiveKitResultsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBrowserFallback, setIsBrowserFallback] = useState(false);
  const [remoteAgentUnavailable, setRemoteAgentUnavailable] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [currentCandidateAnswer, setCurrentCandidateAnswerState] = useState<string>('');
  const [speechRecognitionError, setSpeechRecognitionError] = useState<string | null>(null);
  const [isSpeechRecognitionSupported, setIsSpeechRecognitionSupported] = useState<boolean>(true);
  const [voiceLocale, setVoiceLocaleState] = useState<string>(initialLocale);
  const [speechRate, setSpeechRateState] = useState<number>(initialRate);
  const [voiceName, setVoiceNameState] = useState<string | null>(options.voiceName ?? null);
  const [availableVoices, setAvailableVoices] = useState<Array<{ name: string; lang: string }>>([]);
  const [keyterms, setKeyterms] = useState<string[]>(initialKeyterms);
  const [latencyMetrics, setLatencyMetrics] = useState<VoiceLatencyMetrics>(() =>
    latencyTrackerRef.current.getMetrics()
  );
  const [latencyHistory, setLatencyHistory] = useState<VoiceLatencySnapshot[]>([]);

  const syncLatencyState = useCallback(() => {
    setLatencyMetrics(latencyTrackerRef.current.getMetrics());
    setLatencyHistory(latencyTrackerRef.current.getHistory());
  }, []);

  const markLatencyStage = useCallback(
    (stage: VoiceLatencyStage) => {
      latencyTrackerRef.current.mark(stage);
      syncLatencyState();
    },
    [syncLatencyState]
  );

  const setVoiceLocale = useCallback((nextLocale: string) => {
    const resolved = resolveVoiceLocale(
      nextLocale,
      typeof navigator !== 'undefined' ? navigator.language : undefined
    );
    setVoiceLocaleState(resolved);
    ttsRef.current?.configure({ locale: resolved });
    sttRef.current?.setLocale(resolved);
    if (ttsRef.current) {
      setAvailableVoices(ttsRef.current.getAvailableVoices(resolved));
    }
  }, []);

  const setSpeechRate = useCallback((nextRate: number) => {
    const clamped = clampSpeechRate(nextRate);
    setSpeechRateState(clamped);
    ttsRef.current?.configure({ rate: clamped });
  }, []);

  const setVoiceName = useCallback((nextVoiceName: string | null) => {
    setVoiceNameState(nextVoiceName);
    ttsRef.current?.configure({ voiceName: nextVoiceName });
  }, []);

  const setCurrentCandidateAnswer = useCallback((valOrFn: string | ((prev: string) => string)) => {
    setCurrentCandidateAnswerState((prev) => {
      const next = typeof valOrFn === 'function' ? valOrFn(prev) : valOrFn;
      sttRef.current?.resetTranscript(next);
      return next;
    });
  }, []);

  useEffect(() => {
    isInterviewerSpeakingRef.current = isInterviewerSpeaking;
  }, [isInterviewerSpeaking]);

  useEffect(() => {
    isMicrophoneEnabledRef.current = isMicrophoneEnabled;
  }, [isMicrophoneEnabled]);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    currentQuestionRef.current = currentQuestion;
  }, [currentQuestion]);

  const publishControlEvent = useCallback(
    (eventName: 'interview:interrupt' | 'interview:pause' | 'interview:resume', reason: string) => {
      if (!roomRef.current) return;
      try {
        const message = JSON.stringify({ event: eventName, payload: { reason } });
        const encoder = new TextEncoder();
        void roomRef.current.localParticipant.publishData(encoder.encode(message), {
          reliable: true,
        });
      } catch {
        // Control events are best-effort if the room is disconnecting
      }
    },
    []
  );

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  // Keep domain keyterms updated as role/topics/name/hints change
  useEffect(() => {
    const nextTerms = buildVoiceKeyterms({
      targetRole: options.targetRole,
      topics: options.topics,
      candidateName: options.candidateName,
      extraTerms: options.keyterms,
    });
    setKeyterms(nextTerms);
    sttRef.current?.setKeyterms(nextTerms);
  }, [options.targetRole, options.topics, options.candidateName, options.keyterms]);

  // Initialize Speech Engines and audio device discovery once on client
  useEffect(() => {
    mountedRef.current = true;
    if (typeof window !== 'undefined') {
      const tts = new BrowserSpeechSynthesizer({
        locale: voiceLocale,
        rate: speechRate,
        voiceName,
      });
      const stt = new BrowserSpeechRecognizer({
        locale: voiceLocale,
        keyterms,
      });
      ttsRef.current = tts;
      sttRef.current = stt;
      setAvailableVoices(tts.getAvailableVoices(voiceLocale));

      const probeAudio = document.createElement('audio') as MediaElementWithSinkId;
      setIsSinkIdSupported(typeof probeAudio.setSinkId === 'function');
    }
    return () => {
      mountedRef.current = false;
      ttsRef.current?.stop();
      sttRef.current?.stop();
    };
    // Initialize engines once; runtime updates go through setters/effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (!mountedRef.current) return;
      const inputs: MediaDeviceOption[] = [];
      const outputs: MediaDeviceOption[] = [];
      for (const device of devices) {
        if (device.kind === 'audioinput') {
          inputs.push({
            deviceId: device.deviceId,
            label: device.label || `Microphone ${inputs.length + 1}`,
            kind: 'audioinput',
          });
        } else if (device.kind === 'audiooutput') {
          outputs.push({
            deviceId: device.deviceId,
            label: device.label || `Speaker ${outputs.length + 1}`,
            kind: 'audiooutput',
          });
        }
      }
      setAudioInputDevices(inputs);
      setAudioOutputDevices(outputs);
    } catch (err) {
      if (mountedRef.current) {
        setMicrophoneError(formatAudioDeviceError(err));
      }
    }
  }, []);

  useEffect(() => {
    void refreshAudioDevices();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const handleDeviceChange = () => {
      void refreshAudioDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [refreshAudioDevices]);

  const getLocalAudioStream = useCallback((): MediaStream | null => {
    const micPub = roomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone);
    const mediaTrack = micPub?.track?.mediaStreamTrack;
    if (!mediaTrack || mediaTrack.readyState !== 'live' || typeof MediaStream === 'undefined') {
      cachedLocalStreamRef.current = null;
      return null;
    }
    if (cachedLocalStreamRef.current?.trackId === mediaTrack.id) {
      return cachedLocalStreamRef.current.stream;
    }
    const stream = new MediaStream([mediaTrack]);
    cachedLocalStreamRef.current = { trackId: mediaTrack.id, stream };
    return stream;
  }, []);

  const ensureMicrophonePermission = useCallback(async (): Promise<boolean> => {
    if (getLocalAudioStream() !== null) {
      hasCheckedMicPermissionRef.current = true;
      if (mountedRef.current) setMicrophoneError(null);
      return true;
    }
    if (hasCheckedMicPermissionRef.current) return true;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microphone capture is not supported in this browser.';
      if (mountedRef.current) {
        setMicrophoneError(msg);
        setIsMicrophoneEnabled(false);
      }
      isMicrophoneEnabledRef.current = false;
      return false;
    }
    try {
      const deviceId = selectedAudioInputIdRef.current;
      const audioConstraint: MediaTrackConstraints = deviceId
        ? { ...LIVEKIT_AUDIO_CAPTURE_DEFAULTS, deviceId: { exact: deviceId } }
        : { ...LIVEKIT_AUDIO_CAPTURE_DEFAULTS };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      // Release probe stream immediately even if component unmounted while awaiting permission.
      stream.getTracks().forEach((track) => track.stop());
      if (!mountedRef.current) return false;
      hasCheckedMicPermissionRef.current = true;
      setMicrophoneError(null);
      void refreshAudioDevices();
      return true;
    } catch (err) {
      const msg = formatAudioDeviceError(err);
      if (mountedRef.current) {
        setMicrophoneError(msg);
        setIsMicrophoneEnabled(false);
      }
      isMicrophoneEnabledRef.current = false;
      optionsRef.current.onError?.({ code: 'MIC_ACCESS_FAILED', message: msg });
      return false;
    }
  }, [getLocalAudioStream, refreshAudioDevices]);

  const selectAudioInputDevice = useCallback(
    async (deviceId: string) => {
      selectedAudioInputIdRef.current = deviceId;
      setSelectedAudioInputId(deviceId);
      setMicrophoneError(null);
      const room = roomRef.current;
      if (!room) return;
      try {
        await room.switchActiveDevice('audioinput', deviceId);
        cachedLocalStreamRef.current = null;
      } catch (err) {
        const msg = formatAudioDeviceError(err);
        setMicrophoneError(msg);
        optionsRef.current.onError?.({ code: 'AUDIO_INPUT_SWITCH_FAILED', message: msg });
      }
    },
    []
  );

  const selectAudioOutputDevice = useCallback(async (deviceId: string) => {
    selectedAudioOutputIdRef.current = deviceId;
    setSelectedAudioOutputId(deviceId);
    const room = roomRef.current;
    try {
      if (room && typeof room.switchActiveDevice === 'function') {
        await room.switchActiveDevice('audiooutput', deviceId);
      }
      const elements = Array.from(attachedAudioTracksRef.current.values()) as MediaElementWithSinkId[];
      await Promise.all(
        elements.map(async (el) => {
          if (typeof el.setSinkId === 'function') {
            await el.setSinkId(deviceId);
          }
        })
      );
      setMicrophoneError(null);
    } catch (err) {
      const msg = `Could not switch speaker output: ${formatAudioDeviceError(err)}`;
      setMicrophoneError(msg);
      optionsRef.current.onError?.({ code: 'AUDIO_OUTPUT_SWITCH_FAILED', message: msg });
    }
  }, []);

  useEffect(() => {
    ttsRef.current?.configure({ locale: voiceLocale, rate: speechRate, voiceName });
    sttRef.current?.setLocale(voiceLocale);
  }, [voiceLocale, speechRate, voiceName]);

  const interruptSpeech = useCallback(
    (reason = 'student_requested') => {
      playbackGenerationRef.current += 1;
      activeSpokenTextRef.current = '';
      markLatencyStage('interruption_started');
      ttsRef.current?.stop();
      attachedAudioTracksRef.current.forEach((element) => {
        element.pause();
      });
      isInterviewerSpeakingRef.current = false;
      setIsInterviewerSpeaking(false);
      setRemoteAudioLevel(0);
      publishControlEvent('interview:interrupt', reason);
      markLatencyStage('silence_confirmed');

      // If greeting was interrupted before Q1 appeared, reveal Q1 silently for immediate turn handoff
      if (pendingGreetingAdvanceRef.current && currentQuestionRef.current === null) {
        const reveal = pendingGreetingAdvanceRef.current;
        pendingGreetingAdvanceRef.current = null;
        reveal();
      }
    },
    [markLatencyStage, publishControlEvent]
  );

  const transcriptsRef = useRef<LiveKitTranscriptEntry[]>([]);

  const addTranscript = useCallback((entry: LiveKitTranscriptEntry) => {
    setTranscripts((prev) => {
      const existingIndex = prev.findIndex((item) => item.id === entry.id);
      let updated: LiveKitTranscriptEntry[];
      if (existingIndex === -1) {
        updated = [...prev, entry];
      } else {
        updated = [...prev];
        updated[existingIndex] = entry;
      }
      transcriptsRef.current = updated;
      return updated;
    });
  }, []);

  const resolveDisputedNumber = useCallback(
    (chosenText: string) => {
      const cleaned = chosenText.trim();
      if (!cleaned) return;
      const previousActive = transcriptsRef.current.find((t) => t.id === 'student_voice_active');
      const originalText = previousActive?.rawSttText || previousActive?.text || currentCandidateAnswer;
      setCurrentCandidateAnswerState(cleaned);
      sttRef.current?.resetTranscript(cleaned);
      setPendingDisputedFacts([]);

      const resolvedFacts: DisputedFact[] = (previousActive?.disputedFacts ?? []).map((fact) => ({
        ...fact,
        resolution: cleaned.toLowerCase() === fact.claim.toLowerCase() ? 'confirmed' : 'corrected',
      }));
      const correctedEntry: LiveKitTranscriptEntry = {
        ...(previousActive ?? {
          id: 'student_voice_active',
          speaker: 'student' as const,
          timestamp: Date.now(),
        }),
        text: cleaned,
        rawSttText: originalText,
        correctedText: cleaned,
        final: true,
        markingDeferred: false,
        disputedFacts: resolvedFacts,
        correction: {
          originalText,
          correctedText: cleaned,
          source: 'candidate_clarification',
          reason: 'Candidate clarified ambiguous number across speech alternatives',
          verified: true,
        },
      };
      addTranscript(correctedEntry);
      optionsRef.current.onTranscript?.(correctedEntry);
    },
    [addTranscript, currentCandidateAnswer]
  );

  const startListeningToCandidate = useCallback(async () => {
    if (!sttRef.current || isPausedRef.current || !mountedRef.current) return;
    if (!sttRef.current.isSupported()) {
      setIsSpeechRecognitionSupported(false);
      return;
    }
    setIsSpeechRecognitionSupported(true);

    const hasMic = await ensureMicrophonePermission();
    if (!hasMic || !mountedRef.current || isPausedRef.current) return;

    const started = sttRef.current.start(
      (text: string, isFinal: boolean, meta?: SpeechTranscriptMeta) => {
        if (isPausedRef.current || !mountedRef.current) return;

        // Allow genuine candidate barge-in while ignoring interviewer TTS echo
        if (isInterviewerSpeakingRef.current) {
          if (!isMicrophoneEnabledRef.current) return;
          if (!isBargeInUtterance(text, activeSpokenTextRef.current)) return;
          interruptSpeech('candidate_barge_in');
        }

        if (isFinal) {
          markLatencyStage('final_transcript');
        }
        setCurrentCandidateAnswerState(text);
        setSpeechRecognitionError(null);
        const disputedFacts = meta?.disputedFacts ?? [];
        if (disputedFacts.length > 0) {
          setPendingDisputedFacts(disputedFacts);
        }
        const studentEntry: LiveKitTranscriptEntry = {
          id: 'student_voice_active',
          speaker: 'student',
          text,
          final: isFinal,
          timestamp: Date.now(),
          ...(meta?.alternatives.length ? { rawSttText: meta.alternatives[0].text, sttAlternatives: meta.alternatives } : {}),
          ...(meta?.confidence !== undefined ? { sttConfidence: meta.confidence } : {}),
          ...(disputedFacts.length > 0 ? { disputedFacts, markingDeferred: true } : {}),
        };
        addTranscript(studentEntry);
        optionsRef.current.onTranscript?.(studentEntry);
      },
      (error: string) => {
        if (!mountedRef.current) return;
        setSpeechRecognitionError(error);
        if (error === 'not-allowed' || error === 'service-not-allowed' || error === 'audio-capture') {
          setMicrophoneError(formatAudioDeviceError(error));
          setIsMicrophoneEnabled(false);
          isMicrophoneEnabledRef.current = false;
        }
      },
      () => {
        markLatencyStage('last_voiced');
      }
    );
    if (!started && mountedRef.current) {
      setSpeechRecognitionError('not-allowed');
      setMicrophoneError(formatAudioDeviceError('not-allowed'));
      setIsMicrophoneEnabled(false);
      isMicrophoneEnabledRef.current = false;
    }
  }, [addTranscript, ensureMicrophonePermission, interruptSpeech, markLatencyStage]);

  const stopListeningToCandidate = useCallback(() => {
    sttRef.current?.stop();
  }, []);

  // Speak text using in-browser TTS while keeping STT armed for candidate barge-in
  const speakInterviewerAudio = useCallback(
    (text: string, onDone?: () => void) => {
      if (isPausedRef.current) return;
      if (!ttsRef.current) {
        onDone?.();
        return;
      }

      const generation = playbackGenerationRef.current + 1;
      playbackGenerationRef.current = generation;
      activeSpokenTextRef.current = text;

      if (isMicrophoneEnabledRef.current) {
        void startListeningToCandidate();
      }
      isInterviewerSpeakingRef.current = true;
      setIsInterviewerSpeaking(true);
      markLatencyStage('first_tts');

      ttsRef.current.speak(text, {
        locale: voiceLocale,
        rate: speechRate,
        voiceName,
        onStart: () => {
          if (playbackGenerationRef.current !== generation || isPausedRef.current) return;
          markLatencyStage('first_playback');
          latencyTrackerRef.current.commitTurn();
          syncLatencyState();
          isInterviewerSpeakingRef.current = true;
          setIsInterviewerSpeaking(true);
        },
        onAudioLevel: (level: number) => {
          if (playbackGenerationRef.current !== generation || isPausedRef.current) return;
          setRemoteAudioLevel(level);
        },
        onEnd: () => {
          if (playbackGenerationRef.current !== generation) return;
          activeSpokenTextRef.current = '';
          isInterviewerSpeakingRef.current = false;
          setIsInterviewerSpeaking(false);
          setRemoteAudioLevel(0);
          if (!isPausedRef.current && isMicrophoneEnabledRef.current) {
            void startListeningToCandidate();
          }
          onDone?.();
        },
        onError: () => {
          if (playbackGenerationRef.current !== generation) return;
          activeSpokenTextRef.current = '';
          isInterviewerSpeakingRef.current = false;
          setIsInterviewerSpeaking(false);
          setRemoteAudioLevel(0);
          if (!isPausedRef.current && isMicrophoneEnabledRef.current) {
            void startListeningToCandidate();
          }
          onDone?.();
        },
      });
    },
    [markLatencyStage, speechRate, startListeningToCandidate, syncLatencyState, voiceLocale, voiceName]
  );

  // Present and speak a specific question from plan
  const presentQuestionIndex = useCallback(
    (index: number, options?: { silent?: boolean }) => {
      const plan = questionPlanRef.current;
      if (index >= plan.length) return;

      const qItem = plan[index];
      currentPlanIndexRef.current = index;
      pendingGreetingAdvanceRef.current = null;
      setPendingDisputedFacts([]);
      setCurrentCandidateAnswer('');
      sttRef.current?.resetTranscript('');

      const questionPayload: LiveKitQuestionPayload = {
        questionId: qItem.id,
        text: qItem.text,
        questionNumber: index + 1,
        totalQuestions: plan.length,
      };

      setCurrentQuestion(questionPayload);
      optionsRef.current.onQuestion?.(questionPayload);

      addTranscript({
        id: `q_${qItem.id}`,
        speaker: 'interviewer',
        text: `Question ${index + 1}: ${qItem.text}`,
        final: true,
        timestamp: Date.now(),
      });

      if (!options?.silent && !isPausedRef.current) {
        const spokenPrompt = `Question ${index + 1} of ${plan.length}. ${qItem.text}`;
        speakInterviewerAudio(spokenPrompt);
      }
    },
    [addTranscript, setCurrentCandidateAnswer, speakInterviewerAudio]
  );

  // Activate browser voice interviewer if remote agent is not broadcasting
  const activateBrowserVoiceInterviewer = useCallback(() => {
    if (!mountedRef.current || hasRemoteInterviewerRef.current) return;
    if (currentQuestionRef.current !== null) return;

    setRemoteAgentUnavailable(true);
    setIsBrowserFallback(true);
    setFallbackNotice(
      'Live AI interviewer is unavailable and did not join this room. Running in provisional browser fallback mode — results will be marked fallback/provisional and will not mark this interview completed or unlock Round 2.',
    );

    const targetRole = optionsRef.current.targetRole || 'Software Engineer';
    const topics = optionsRef.current.topics || [];
    const plan = buildInterviewQuestionPlan(targetRole, topics);
    questionPlanRef.current = plan;
    currentPlanIndexRef.current = 0;

    const greetingText = getConversationalGreeting(targetRole, {
      roundFormat: optionsRef.current.roundFormat,
      includeCoding: optionsRef.current.includeCoding,
    });
    setCurrentGreeting(greetingText);
    optionsRef.current.onGreeting?.({ message: greetingText });

    addTranscript({
      id: `greeting_${Date.now()}`,
      speaker: 'interviewer',
      text: greetingText,
      final: true,
      timestamp: Date.now(),
    });

    pendingGreetingAdvanceRef.current = () => {
      presentQuestionIndex(0, { silent: true });
    };
    speakInterviewerAudio(greetingText, () => {
      pendingGreetingAdvanceRef.current = null;
      presentQuestionIndex(0);
    });
  }, [addTranscript, presentQuestionIndex, speakInterviewerAudio]);

  const handleDataReceived = useCallback(
    (payload: Uint8Array) => {
      const parsed = parseEvent(payload);
      if (!parsed) return;

      // Remote agent is actively broadcasting, yield browser fallback
      hasRemoteInterviewerRef.current = true;
      setRemoteAgentUnavailable(false);
      setIsBrowserFallback(false);
      setFallbackNotice(null);
      if (fallbackTimerRef.current) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }

      switch (parsed.event) {
        case 'interview:greeting': {
          const p = parsed.payload as LiveKitGreetingPayload;
          setCurrentGreeting(p.message);
          optionsRef.current.onGreeting?.(p);
          break;
        }
        case 'interview:question': {
          const p = parsed.payload as LiveKitQuestionPayload;
          setCurrentQuestion(p);
          optionsRef.current.onQuestion?.(p);
          break;
        }
        case 'interview:transcript': {
          const p = parsed.payload as LiveKitTranscriptPayload;
          if (p.speaker === 'student' && p.final) {
            markLatencyStage('final_transcript');
          } else if (p.speaker === 'interviewer') {
            markLatencyStage('first_token');
          }
          addTranscript({
            id: p.id || `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            speaker: p.speaker,
            text: p.text,
            final: p.final,
            timestamp: p.timestamp,
            ...(p.rawSttText !== undefined ? { rawSttText: p.rawSttText } : {}),
            ...(p.correctedText !== undefined ? { correctedText: p.correctedText } : {}),
            ...(p.sttConfidence !== undefined ? { sttConfidence: p.sttConfidence } : {}),
            ...(p.sttAlternatives !== undefined ? { sttAlternatives: p.sttAlternatives } : {}),
            ...(p.sttProvider !== undefined ? { sttProvider: p.sttProvider } : {}),
            ...(p.inaudible !== undefined ? { inaudible: p.inaudible } : {}),
            ...(p.correction !== undefined ? { correction: p.correction } : {}),
            ...(p.disputedFacts !== undefined ? { disputedFacts: p.disputedFacts } : {}),
            ...(p.markingDeferred !== undefined ? { markingDeferred: p.markingDeferred } : {}),
          });
          optionsRef.current.onTranscript?.(p);
          break;
        }
        case 'interview:results': {
          const p = parsed.payload as LiveKitResultsPayload;
          setResults(p);
          markRound1Completed(optionsRef.current.userId);
          optionsRef.current.onResults?.(p);
          break;
        }
        case 'interview:error': {
          const p = parsed.payload as LiveKitErrorPayload;
          setError(p.message);
          optionsRef.current.onError?.(p);
          break;
        }
      }
    },
    [addTranscript, markLatencyStage]
  );

  const attachRemoteAudio = useCallback((track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio || !audioContainerRef.current) return;
    if (track.sid && attachedAudioTracksRef.current.has(track.sid)) return;

    const element = track.attach() as MediaElementWithSinkId;
    element.autoplay = true;
    element.setAttribute('playsinline', '');
    if (selectedAudioOutputIdRef.current && typeof element.setSinkId === 'function') {
      void element.setSinkId(selectedAudioOutputIdRef.current).catch((err: unknown) => {
        if (mountedRef.current) {
          setMicrophoneError(`Could not route audio to selected speaker: ${formatAudioDeviceError(err)}`);
        }
      });
    }
    audioContainerRef.current.appendChild(element);
    if (track.sid) {
      attachedAudioTracksRef.current.set(track.sid, element);
    }

    void element.play().then(() => {
      setIsAudioPlaybackBlocked(false);
    }).catch(() => {
      setIsAudioPlaybackBlocked(true);
    });
  }, []);

  const detachRemoteAudio = useCallback((track: RemoteTrack) => {
    if (!track.sid) return;
    const element = attachedAudioTracksRef.current.get(track.sid);
    if (element) {
      track.detach(element);
      element.remove();
      attachedAudioTracksRef.current.delete(track.sid);
    }
  }, []);

  const handleConnectionQualityChanged = useCallback((quality: ConnectionQuality) => {
    setConnectionQuality(quality);
  }, []);

  const handleParticipantConnected = useCallback((participant: RemoteParticipant) => {
    // If a non-local participant joins, they may be the remote worker
    if (!participant.isLocal) {
      hasRemoteInterviewerRef.current = true;
      setRemoteAgentUnavailable(false);
      setIsBrowserFallback(false);
      setFallbackNotice(null);
    }
  }, []);

  const handleActiveSpeakersChanged = useCallback((speakers: Participant[]) => {
    const remoteSpeaking = speakers.some((s) => !s.isLocal);
    if (remoteSpeaking && !wasInterviewerSpeakingRef.current) {
      markLatencyStage('first_playback');
      latencyTrackerRef.current.commitTurn();
      syncLatencyState();
    } else if (!remoteSpeaking && wasInterviewerSpeakingRef.current) {
      const marks = latencyTrackerRef.current.getMarks();
      if (marks.interruptionStartedMs !== undefined && marks.silenceConfirmedMs === undefined) {
        markLatencyStage('silence_confirmed');
      }
    }
    wasInterviewerSpeakingRef.current = remoteSpeaking;
    setIsInterviewerSpeaking(remoteSpeaking);
  }, [markLatencyStage, syncLatencyState]);

  const handleDisconnected = useCallback(() => {
    setStatus('disconnected');
    setIsMicrophoneEnabled(false);
    setIsInterviewerSpeaking(false);
    ttsRef.current?.stop();
    sttRef.current?.stop();
  }, []);

  const pauseInterview = useCallback(async () => {
    if (isPausedRef.current) return;
    micBeforePauseRef.current = isMicrophoneEnabledRef.current;
    playbackGenerationRef.current += 1;
    activeSpokenTextRef.current = '';
    isPausedRef.current = true;
    setIsPaused(true);

    ttsRef.current?.stop();
    attachedAudioTracksRef.current.forEach((element) => {
      element.pause();
    });
    stopListeningToCandidate();
    isInterviewerSpeakingRef.current = false;
    setIsInterviewerSpeaking(false);
    setRemoteAudioLevel(0);

    if (roomRef.current) {
      await roomRef.current.localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
    }
    publishControlEvent('interview:pause', 'student_requested');
  }, [publishControlEvent, stopListeningToCandidate]);

  const resumeInterview = useCallback(async () => {
    if (!isPausedRef.current) return;
    isPausedRef.current = false;
    setIsPaused(false);

    if (roomRef.current) {
      if (micBeforePauseRef.current) {
        await roomRef.current.localParticipant
          .setMicrophoneEnabled(true, LIVEKIT_AUDIO_CAPTURE_DEFAULTS)
          .catch(() => undefined);
        isMicrophoneEnabledRef.current = true;
        setIsMicrophoneEnabled(true);
      }
      if (isSpeakerEnabled) {
        attachedAudioTracksRef.current.forEach((element) => {
          void element.play().catch(() => setIsAudioPlaybackBlocked(true));
        });
      }
    }

    publishControlEvent('interview:resume', 'student_requested');
    if (micBeforePauseRef.current && !isInterviewerSpeakingRef.current) {
      void startListeningToCandidate();
    }
  }, [isSpeakerEnabled, publishControlEvent, startListeningToCandidate]);

  const togglePause = useCallback(async () => {
    if (isPausedRef.current) {
      await resumeInterview();
    } else {
      await pauseInterview();
    }
  }, [pauseInterview, resumeInterview]);

  const connect = useCallback(
    async (sessionData: LiveKitSessionResponse, resumeState?: LiveKitResumeState) => {
      if (roomRef.current) {
        await roomRef.current.disconnect();
        roomRef.current = null;
      }

      const hasResumeProgress = Boolean(
        resumeState &&
          (resumeState.currentQuestion ||
            (resumeState.transcripts && resumeState.transcripts.length > 0) ||
            (resumeState.draftAnswer && resumeState.draftAnswer.trim().length > 0))
      );

      currentInterviewIdRef.current = sessionData.interviewId;
      setStatus('connecting');
      setError(null);
      setIsAudioPlaybackBlocked(false);
      setResults(null);
      setIsBrowserFallback(false);
      setRemoteAgentUnavailable(false);
      setFallbackNotice(null);
      setPendingDisputedFacts([]);
      isPausedRef.current = false;
      setIsPaused(false);
      hasRemoteInterviewerRef.current = false;

      if (hasResumeProgress && resumeState) {
        const restoredTranscripts = resumeState.transcripts ?? [];
        transcriptsRef.current = restoredTranscripts;
        setTranscripts(restoredTranscripts);
        if (resumeState.currentQuestion) {
          setCurrentQuestion(resumeState.currentQuestion);
          currentQuestionRef.current = resumeState.currentQuestion;
          if (questionPlanRef.current.length === 0) {
            const targetRole = optionsRef.current.targetRole || 'Software Engineer';
            const topics = optionsRef.current.topics || [];
            questionPlanRef.current = buildInterviewQuestionPlan(targetRole, topics);
          }
          currentPlanIndexRef.current = Math.max(
            0,
            resumeState.currentQuestion.questionNumber - 1
          );
        }
        const restoredDraft = resumeState.draftAnswer ?? '';
        setCurrentCandidateAnswerState(restoredDraft);
        sttRef.current?.resetTranscript(restoredDraft);
      } else {
        transcriptsRef.current = [];
        setTranscripts([]);
        setCurrentGreeting(null);
        setCurrentQuestion(null);
        currentQuestionRef.current = null;
        setCurrentCandidateAnswer('');
      }

      let room: Room | null = null;
      try {
        const livekitUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL;
        const configuredServerUrl = resolveLiveKitConnectionUrl(sessionData.serverUrl, livekitUrl);
        const participantToken = sessionData.token?.trim();

        if (!participantToken) {
          throw new Error('The interview service returned an empty LiveKit token.');
        }
        if (participantToken.split('.').length !== 3) {
          throw new Error('The interview service returned a malformed LiveKit token.');
        }

        room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: LIVEKIT_AUDIO_CAPTURE_DEFAULTS,
        });
        roomRef.current = room;

        room.on(RoomEvent.DataReceived, handleDataReceived);
        room.on(RoomEvent.TrackSubscribed, attachRemoteAudio);
        room.on(RoomEvent.TrackUnsubscribed, detachRemoteAudio);
        room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
          setIsAudioPlaybackBlocked(!room?.canPlaybackAudio);
        });
        room.on(RoomEvent.ConnectionQualityChanged, handleConnectionQualityChanged);
        room.on(RoomEvent.ParticipantConnected, handleParticipantConnected);
        room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakersChanged);
        room.on(RoomEvent.Reconnecting, () => {
          setStatus('connecting');
        });
        room.on(RoomEvent.Reconnected, () => {
          setStatus('connected');
          setError(null);
          if (!isPausedRef.current && isMicrophoneEnabledRef.current) {
            void startListeningToCandidate();
          }
        });
        room.on(RoomEvent.Disconnected, handleDisconnected);

        room.remoteParticipants.forEach((participant) => {
          handleParticipantConnected(participant);
        });

        await room.connect(configuredServerUrl, participantToken);

        room.remoteParticipants.forEach((participant) => {
          participant.audioTrackPublications.forEach((publication) => {
            if (publication.track) attachRemoteAudio(publication.track);
          });
        });

        const micOptions = selectedAudioInputIdRef.current
          ? { ...LIVEKIT_AUDIO_CAPTURE_DEFAULTS, deviceId: { exact: selectedAudioInputIdRef.current } }
          : LIVEKIT_AUDIO_CAPTURE_DEFAULTS;
        try {
          await room.localParticipant.setMicrophoneEnabled(true, micOptions);
          hasCheckedMicPermissionRef.current = true;
          setIsMicrophoneEnabled(true);
          isMicrophoneEnabledRef.current = true;
          setMicrophoneError(null);
          void refreshAudioDevices();
        } catch (micErr) {
          const msg = formatAudioDeviceError(micErr);
          setMicrophoneError(msg);
          setIsMicrophoneEnabled(false);
          isMicrophoneEnabledRef.current = false;
          optionsRef.current.onError?.({ code: 'MIC_ACCESS_FAILED', message: msg });
        }
        setStatus('connected');

        if (hasResumeProgress) {
          void startListeningToCandidate();
        } else {
          // Check if remote participants exist. If none after 2.2s, start In-Browser Voice Interviewer!
          if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = setTimeout(() => {
            if (!hasRemoteInterviewerRef.current && room?.remoteParticipants.size === 0) {
              activateBrowserVoiceInterviewer();
            }
          }, 2200);
        }
      } catch (err) {
        if (roomRef.current === room) roomRef.current = null;
        if (room) await room.disconnect().catch(() => undefined);
        attachedAudioTracksRef.current.forEach((element) => element.remove());
        attachedAudioTracksRef.current.clear();
        const detail = err instanceof Error ? err.message : 'Unknown connection error';
        const message = `LiveKit connection failed: ${detail}`;
        setError(message);
        setStatus('error');
        throw new Error(message);
      }
    },
    [activateBrowserVoiceInterviewer, attachRemoteAudio, detachRemoteAudio, handleActiveSpeakersChanged, handleConnectionQualityChanged, handleDataReceived, handleDisconnected, handleParticipantConnected, setCurrentCandidateAnswer, startListeningToCandidate]
  );

  const disconnect = useCallback(async () => {
    if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
    ttsRef.current?.stop();
    sttRef.current?.stop();
    cachedLocalStreamRef.current = null;

    if (!roomRef.current) return;
    setStatus('disconnecting');
    await roomRef.current.disconnect();
    roomRef.current = null;
    attachedAudioTracksRef.current.forEach((element) => element.remove());
    attachedAudioTracksRef.current.clear();
    setStatus('disconnected');
    setIsMicrophoneEnabled(false);
  }, []);

  const toggleMicrophone = useCallback(async () => {
    const newState = !isMicrophoneEnabled;
    if (roomRef.current) {
      try {
        const micOptions = selectedAudioInputIdRef.current
          ? { ...LIVEKIT_AUDIO_CAPTURE_DEFAULTS, deviceId: { exact: selectedAudioInputIdRef.current } }
          : LIVEKIT_AUDIO_CAPTURE_DEFAULTS;
        await roomRef.current.localParticipant.setMicrophoneEnabled(newState, newState ? micOptions : undefined);
        if (newState) {
          hasCheckedMicPermissionRef.current = true;
          setMicrophoneError(null);
          void refreshAudioDevices();
        } else {
          cachedLocalStreamRef.current = null;
        }
      } catch (err) {
        const msg = formatAudioDeviceError(err);
        setMicrophoneError(msg);
        setIsMicrophoneEnabled(false);
        isMicrophoneEnabledRef.current = false;
        optionsRef.current.onError?.({ code: 'MIC_ACCESS_FAILED', message: msg });
        return;
      }
    } else if (newState) {
      const granted = await ensureMicrophonePermission();
      if (!granted) return;
    }

    setIsMicrophoneEnabled(newState);
    isMicrophoneEnabledRef.current = newState;
    if (!newState) {
      stopListeningToCandidate();
    } else if (!isPausedRef.current) {
      void startListeningToCandidate();
    }
  }, [ensureMicrophonePermission, isMicrophoneEnabled, refreshAudioDevices, startListeningToCandidate, stopListeningToCandidate]);

  const toggleSpeaker = useCallback(async () => {
    const room = roomRef.current;
    const enabled = !isSpeakerEnabled;
    setIsSpeakerEnabled(enabled);

    ttsRef.current?.setMuted(!enabled);

    if (room) {
      if (enabled) {
        try {
          await room.startAudio();
        } catch {
          setIsAudioPlaybackBlocked(true);
        }
      }
      room.remoteParticipants.forEach((participant) => {
        participant.audioTrackPublications.forEach((publication) => publication.setEnabled(enabled));
      });
      if (enabled) {
        attachedAudioTracksRef.current.forEach((element) => {
          void element.play().then(() => setIsAudioPlaybackBlocked(false)).catch(() => setIsAudioPlaybackBlocked(true));
        });
      }
    }
  }, [isSpeakerEnabled]);

  const enableSpeaker = useCallback(async () => {
    setIsSpeakerEnabled(true);
    ttsRef.current?.setMuted(false);
    const room = roomRef.current;
    if (!room) return;
    try {
      await room.startAudio();
      room.remoteParticipants.forEach((participant) => {
        participant.audioTrackPublications.forEach((publication) => publication.setEnabled(true));
      });
      await Promise.all(Array.from(attachedAudioTracksRef.current.values()).map((element) => element.play()));
      setIsAudioPlaybackBlocked(false);
    } catch {
      setIsAudioPlaybackBlocked(true);
    }
  }, []);

  const sendFinishMessage = useCallback(() => {
    if (roomRef.current) {
      const message = JSON.stringify({
        event: 'interview:finish',
        payload: { reason: 'student_requested' },
      });
      const encoder = new TextEncoder();
      roomRef.current.localParticipant.publishData(encoder.encode(message), {
        reliable: true,
      });
    }
  }, []);

  // Submit candidate answer and advance to next question or finish interview
  const submitCandidateAnswer = useCallback(
    async (answerText?: string) => {
      stopListeningToCandidate();
      const textToRecord = (answerText ?? currentCandidateAnswer).trim();

      if (textToRecord) {
        const previousActive = transcriptsRef.current.find((item) => item.id === 'student_voice_active');
        const matchesActive = Boolean(previousActive && previousActive.text.trim() === textToRecord);
        const now = Date.now();
        const candidateEntry: LiveKitTranscriptEntry = {
          ...(matchesActive && previousActive
            ? {
                ...(previousActive.rawSttText !== undefined ? { rawSttText: previousActive.rawSttText } : {}),
                ...(previousActive.correctedText !== undefined ? { correctedText: previousActive.correctedText } : {}),
                ...(previousActive.sttConfidence !== undefined ? { sttConfidence: previousActive.sttConfidence } : {}),
                ...(previousActive.sttAlternatives !== undefined ? { sttAlternatives: previousActive.sttAlternatives } : {}),
                ...(previousActive.disputedFacts !== undefined ? { disputedFacts: previousActive.disputedFacts } : {}),
                ...(previousActive.correction !== undefined ? { correction: previousActive.correction } : {}),
                ...(previousActive.markingDeferred !== undefined ? { markingDeferred: previousActive.markingDeferred } : {}),
              }
            : {}),
          id: `ans_${now}`,
          speaker: 'student',
          text: textToRecord,
          final: true,
          timestamp: now,
        };
        setTranscripts((prev) => {
          const activeIndex = prev.findIndex((item) => item.id === 'student_voice_active');
          let updated: LiveKitTranscriptEntry[];
          if (activeIndex !== -1) {
            updated = [...prev];
            updated[activeIndex] = candidateEntry;
            updated = updated.filter((item) => item.id !== 'student_voice_active');
          } else {
            updated = [...prev, candidateEntry];
          }
          transcriptsRef.current = updated;
          return updated;
        });
        optionsRef.current.onTranscript?.(candidateEntry);
      }

      setCurrentCandidateAnswer('');
      setPendingDisputedFacts([]);
      sttRef.current?.resetTranscript('');

      latencyTrackerRef.current.startTurn();
      markLatencyStage('last_voiced');
      markLatencyStage('final_transcript');

      const plan = questionPlanRef.current;
      const nextIndex = currentPlanIndexRef.current + 1;

      if (nextIndex < plan.length) {
        // Acknowledge and transition to next question with warm conversational voice
        const transitionPhrase = getConversationalTransition(nextIndex, plan.length, {
          roundFormat: optionsRef.current.roundFormat,
          includeCoding: optionsRef.current.includeCoding,
        });
        markLatencyStage('first_token');
        speakInterviewerAudio(transitionPhrase, () => {
          presentQuestionIndex(nextIndex);
        });
      } else {
        // Viva completed! Speak final message and compile results immediately
        const closingPhrase = getConversationalClosing({
          roundFormat: optionsRef.current.roundFormat,
          includeCoding: optionsRef.current.includeCoding,
        });
        markLatencyStage('first_token');
        speakInterviewerAudio(closingPhrase, () => {
          const targetRole = optionsRef.current.targetRole || 'Software Engineer';
          const compiled = compileInterviewResults(targetRole, transcriptsRef.current);
          setResults(compiled);
          if (!compiled.isFallback && !compiled.isProvisional) {
            markRound1Completed(optionsRef.current.userId);
          }
          optionsRef.current.onResults?.(compiled);
        });
      }
    },
    [currentCandidateAnswer, markLatencyStage, presentQuestionIndex, speakInterviewerAudio, stopListeningToCandidate]
  );

  const compileResultsNow = useCallback(() => {
    const targetRole = optionsRef.current.targetRole || 'Software Engineer';
    const compiled = compileInterviewResults(targetRole, transcriptsRef.current);
    setResults(compiled);
    if (!compiled.isFallback && !compiled.isProvisional) {
      markRound1Completed(optionsRef.current.userId);
    }
    return compiled;
  }, []);

  const repeatCurrentQuestion = useCallback(() => {
    if (!currentQuestion) return;
    const spoken = `Repeating question ${currentQuestion.questionNumber}: ${currentQuestion.text}`;
    speakInterviewerAudio(spoken);
  }, [currentQuestion, speakInterviewerAudio]);

  const hasMoreQuestions =
    questionPlanRef.current.length > 0 &&
    currentPlanIndexRef.current < questionPlanRef.current.length - 1;

  useEffect(() => {
    if (status !== 'connected' && status !== 'active') return;
    const interval = window.setInterval(() => {
      const room = roomRef.current;
      if (!room) return;
      setLocalAudioLevel(room.localParticipant.audioLevel);
      if (!isInterviewerSpeaking) {
        const maxLevel = Math.max(
          0,
          ...Array.from(room.remoteParticipants.values()).map((p) => p.audioLevel)
        );
        setRemoteAudioLevel(maxLevel);
      }
    }, 120);
    return () => window.clearInterval(interval);
  }, [isInterviewerSpeaking, status]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
      ttsRef.current?.stop();
      sttRef.current?.stop();
      cachedLocalStreamRef.current = null;
      if (roomRef.current) {
        roomRef.current.disconnect();
        roomRef.current = null;
      }
      attachedAudioTracksRef.current.forEach((element) => element.remove());
      attachedAudioTracksRef.current.clear();
    };
  }, []);

  return {
    audioContainerRef,
    status,
    connectionQuality,
    isMicrophoneEnabled,
    isSpeakerEnabled,
    isAudioPlaybackBlocked,
    isInterviewerSpeaking,
    isPaused,
    localAudioLevel,
    remoteAudioLevel,
    audioInputDevices,
    audioOutputDevices,
    selectedAudioInputId,
    selectedAudioOutputId,
    isSinkIdSupported,
    microphoneError,
    transcripts,
    currentGreeting,
    currentQuestion,
    pendingDisputedFacts,
    results,
    error,
    isBrowserFallback,
    remoteAgentUnavailable,
    fallbackNotice,
    currentCandidateAnswer,
    hasMoreQuestions,
    voiceLocale,
    speechRate,
    voiceName,
    availableVoices,
    keyterms,
    latencyMetrics,
    latencyHistory,
    refreshAudioDevices,
    selectAudioInputDevice,
    selectAudioOutputDevice,
    getLocalAudioStream,
    setVoiceLocale,
    setSpeechRate,
    setVoiceName,
    markLatencyStage,
    interruptSpeech,
    pauseInterview,
    resumeInterview,
    togglePause,
    resolveDisputedNumber,
    connect,
    disconnect,
    toggleMicrophone,
    toggleSpeaker,
    enableSpeaker,
    sendFinishMessage,
    submitCandidateAnswer,
    repeatCurrentQuestion,
    setCurrentCandidateAnswer,
    compileResultsNow,
    startListeningToCandidate,
    stopListeningToCandidate,
    isSpeechRecognitionSupported,
    speechRecognitionError,
  };
}
