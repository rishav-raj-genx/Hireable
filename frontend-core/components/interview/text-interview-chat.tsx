'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Loader2,
  Bot,
  User,
  AlertCircle,
  Sparkles,
  PhoneOff,
  RotateCcw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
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
} from '@/components/ui/alert-dialog';
import { CountdownTimer } from '@/components/interview/countdown-timer';
import { supabase } from '@/lib/supabase-client';
import { normalizeInterviewResult } from '@/lib/interview-result-adapter';
import type { LiveKitResultsPayload, LiveKitTranscriptEntry } from '@/types';
import { toast } from 'sonner';

const FINISH_RESULT_TIMEOUT_MS = 30_000;

interface TextInterviewChatProps {
  interviewId: string;
  targetRole: string;
  durationMinutes: number;
  topics?: string[];
  difficulty?: 'easy' | 'medium' | 'hard' | 'adaptive';
  experienceLevel?: string;
  jobId?: string;
  targetCompany?: string;
  companyType?: string;
  customInstructions?: string;
  jobDescription?: string;
  jobLocation?: string;
  candidateName?: string;
  userId?: string;
  startedAt?: string;
  onFinish: (result: LiveKitResultsPayload, transcripts: LiveKitTranscriptEntry[]) => Promise<void>;
  onAbandon?: () => void;
}

function readValidIsoTimestamp(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function resolveEarliestIsoTimestamp(
  ...candidates: Array<string | null | undefined>
): string {
  let bestIso: string | null = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const valid = readValidIsoTimestamp(candidate);
    if (!valid) continue;
    const ms = Date.parse(valid);
    if (ms < bestMs) {
      bestMs = ms;
      bestIso = valid;
    }
  }
  return bestIso ?? new Date().toISOString();
}

interface PersistedTextInterviewState {
  messages: LiveKitTranscriptEntry[];
  questionCount: number;
  draftAnswer: string;
  startedAt: string;
  readyToFinish: boolean;
}

function getStorageKey(interviewId: string): string {
  return `text_interview_state_${interviewId}`;
}

function loadPersistedTextState(interviewId: string): PersistedTextInterviewState | null {
  if (typeof window === 'undefined' || !interviewId) return null;
  try {
    const raw = window.sessionStorage.getItem(getStorageKey(interviewId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const messages = Array.isArray(record.messages)
      ? (record.messages as LiveKitTranscriptEntry[])
      : [];
    const questionCount =
      typeof record.questionCount === 'number' && Number.isFinite(record.questionCount)
        ? Math.max(0, Math.floor(record.questionCount))
        : 0;
    const draftAnswer = typeof record.draftAnswer === 'string' ? record.draftAnswer : '';
    const startedAt =
      typeof record.startedAt === 'string' && record.startedAt
        ? record.startedAt
        : new Date().toISOString();
    const readyToFinish = record.readyToFinish === true;
    return { messages, questionCount, draftAnswer, startedAt, readyToFinish };
  } catch {
    return null;
  }
}

function clearPersistedTextState(interviewId: string): void {
  if (typeof window === 'undefined' || !interviewId) return;
  try {
    window.sessionStorage.removeItem(getStorageKey(interviewId));
  } catch {
    // Ignore storage errors
  }
}

function toBackendTranscriptTurns(
  entries: ReadonlyArray<LiveKitTranscriptEntry>,
  startedAt: string
): Array<{ speaker: 'ai' | 'student'; text: string; turn_id: number; timestamp_sec: number }> {
  const startMs = new Date(startedAt).getTime();
  return entries
    .filter((entry) => entry.text.trim().length > 0)
    .map((entry, idx) => ({
      speaker: entry.speaker === 'student' ? 'student' : 'ai',
      text: entry.text.trim(),
      turn_id: idx + 1,
      timestamp_sec: Number.isFinite(startMs)
        ? Math.max(0, Number(((entry.timestamp - startMs) / 1000).toFixed(2)))
        : idx,
    }));
}

export function TextInterviewChat({
  interviewId,
  targetRole,
  durationMinutes,
  topics,
  difficulty = 'medium',
  experienceLevel = 'entry_level',
  jobId,
  targetCompany,
  companyType,
  customInstructions,
  jobDescription,
  jobLocation,
  candidateName,
  userId,
  startedAt: serverStartedAt,
  onFinish,
  onAbandon,
}: TextInterviewChatProps) {
  const initialSnapshotRef = useRef<PersistedTextInterviewState | null>(null);
  if (initialSnapshotRef.current === null && typeof window !== 'undefined') {
    initialSnapshotRef.current = loadPersistedTextState(interviewId);
  }

  const [messages, setMessages] = useState<LiveKitTranscriptEntry[]>(
    () => initialSnapshotRef.current?.messages ?? []
  );
  const [inputAnswer, setInputAnswer] = useState(
    () => initialSnapshotRef.current?.draftAnswer ?? ''
  );
  const [isWaitingResponse, setIsWaitingResponse] = useState(false);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'finishing' | 'pending_scoring' | 'error'>('connecting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [finishPendingError, setFinishPendingError] = useState<string | null>(null);
  const [readyToFinish, setReadyToFinish] = useState(
    () => initialSnapshotRef.current?.readyToFinish ?? false
  );
  const [questionCount, setQuestionCount] = useState(
    () => initialSnapshotRef.current?.questionCount ?? 0
  );
  const [startedAt, setStartedAt] = useState(() =>
    resolveEarliestIsoTimestamp(serverStartedAt, initialSnapshotRef.current?.startedAt)
  );
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [showAbandonConfirm, setShowAbandonConfirm] = useState(false);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<LiveKitTranscriptEntry[]>([]);
  const questionCountRef = useRef(questionCount);
  const startedAtRef = useRef(startedAt);
  const onFinishRef = useRef(onFinish);
  const sessionMetaRef = useRef({
    targetRole,
    durationMinutes,
    topics,
    difficulty,
    experienceLevel,
    jobId,
    targetCompany,
    companyType,
    customInstructions,
    jobDescription,
    jobLocation,
    candidateName,
    userId,
  });
  const finishRequestedRef = useRef(false);
  const finishDeliveredRef = useRef(false);
  const finishFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasAutoRetriedRef = useRef(false);
  messagesRef.current = messages;
  questionCountRef.current = questionCount;
  startedAtRef.current = startedAt;
  onFinishRef.current = onFinish;
  sessionMetaRef.current = {
    targetRole,
    durationMinutes,
    topics,
    difficulty,
    experienceLevel,
    jobId,
    targetCompany,
    companyType,
    customInstructions,
    jobDescription,
    jobLocation,
    candidateName,
    userId,
  };
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    const validServerStart = readValidIsoTimestamp(serverStartedAt);
    if (!validServerStart) return;
    setStartedAt((current) =>
      Date.parse(validServerStart) < Date.parse(current) ? validServerStart : current
    );
  }, [serverStartedAt]);

  useEffect(() => {
    if (typeof window === 'undefined' || !interviewId) return;
    if (finishDeliveredRef.current) return;
    try {
      const snapshot: PersistedTextInterviewState = {
        messages,
        questionCount,
        draftAnswer: inputAnswer,
        startedAt,
        readyToFinish,
      };
      window.sessionStorage.setItem(getStorageKey(interviewId), JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors
    }
  }, [inputAnswer, interviewId, messages, questionCount, readyToFinish, startedAt]);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  // Connect to backend WebSocket /ws/interview
  useEffect(() => {
    let isCancelled = false;
    const wsUrl = process.env.NEXT_PUBLIC_MOCK_INTERVIEW_WS_URL || 'ws://127.0.0.1:8002/ws/interview';

    async function initSocket() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const authToken = session?.access_token || 'test-token';

        const ws = new WebSocket(wsUrl);
        socketRef.current = ws;

        ws.onopen = () => {
          if (isCancelled) {
            ws.close();
            return;
          }
          setStatus('connected');
          setErrorMessage(null);
          hasAutoRetriedRef.current = false;

          const existingMessages = messagesRef.current;
          const existingQuestionCount = questionCountRef.current;
          const shouldResume = existingQuestionCount > 0 || existingMessages.length > 0;
          const meta = sessionMetaRef.current;
          const sessionConfigPayload = {
            target_duration_minutes: meta.durationMinutes,
            role_category: meta.targetRole,
            difficulty: meta.difficulty,
            focus_topics: meta.topics || [],
            experience_level: meta.experienceLevel,
            job_id: meta.jobId || '',
            target_company: meta.targetCompany || '',
            company_type: meta.companyType || '',
            custom_instructions: meta.customInstructions || '',
            job_description: meta.jobDescription || '',
          };
          const resumePayload = {
            name: meta.candidateName?.trim() || 'Candidate',
            target_role: meta.targetRole,
            text: meta.topics?.length ? `Key topics: ${meta.topics.join(', ')}` : meta.targetRole,
            jobId: meta.jobId || undefined,
            targetCompany: meta.targetCompany || undefined,
            companyType: meta.companyType || undefined,
            customInstructions: meta.customInstructions || undefined,
            jobDescription: meta.jobDescription || undefined,
            job:
              meta.jobId || meta.targetCompany || meta.jobDescription || meta.jobLocation
                ? {
                    id: meta.jobId || undefined,
                    title: meta.targetRole,
                    company: meta.targetCompany || undefined,
                    location: meta.jobLocation || undefined,
                    description: meta.jobDescription || undefined,
                  }
                : undefined,
          };

          if (shouldResume) {
            const currentStartedAt = startedAtRef.current;
            const elapsedSeconds = Math.max(
              0,
              (Date.now() - new Date(currentStartedAt).getTime()) / 1000
            );
            ws.send(
              JSON.stringify({
                event: 'resume',
                interview_id: interviewId,
                auth_token: authToken,
                student_id: meta.userId,
                question_number: existingQuestionCount,
                transcript: toBackendTranscriptTurns(existingMessages, currentStartedAt),
                elapsed_seconds: Number.isFinite(elapsedSeconds) ? elapsedSeconds : undefined,
                session_config: sessionConfigPayload,
                resume: resumePayload,
              })
            );
          } else {
            ws.send(
              JSON.stringify({
                event: 'start',
                interview_id: interviewId,
                auth_token: authToken,
                student_id: meta.userId,
                session_config: sessionConfigPayload,
                resume: resumePayload,
              })
            );
          }
        };

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (!data || typeof data !== 'object') return;

            if (data.event === 'greeting') {
              const text = String(data.text || '');
              const entry: LiveKitTranscriptEntry = {
                id: `greeting_${Date.now()}`,
                speaker: 'interviewer',
                text,
                timestamp: Date.now(),
                final: true,
              };
              setMessages((prev) => [...prev, entry]);
            } else if (data.event === 'resumed') {
              const serverQNum =
                typeof data.question_number === 'number' ? data.question_number : questionCountRef.current;
              setQuestionCount(serverQNum);
              setReadyToFinish(Boolean(data.ready_to_finish));
              setIsWaitingResponse(false);
              if (Array.isArray(data.transcript) && data.transcript.length > 0 && messagesRef.current.length === 0) {
                const restored: LiveKitTranscriptEntry[] = data.transcript.map(
                  (turn: { speaker?: string; text?: string; turn_id?: number; timestamp_sec?: number }, idx: number) => ({
                    id: `resumed_${turn.turn_id ?? idx + 1}`,
                    speaker: turn.speaker === 'student' ? 'student' : 'interviewer',
                    text: String(turn.text || ''),
                    timestamp: Date.now() + idx,
                    final: true,
                  })
                );
                setMessages(restored);
              }
              toast.info(`Reconnected at question ${Math.max(1, serverQNum)}. Your progress is intact.`);
            } else if (data.event === 'question') {
              const text = String(data.text || '');
              const entry: LiveKitTranscriptEntry = {
                id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                speaker: 'interviewer',
                text,
                timestamp: Date.now(),
                final: true,
              };
              setMessages((prev) => [...prev, entry]);
              setQuestionCount((c) => c + 1);
              setIsWaitingResponse(false);
            } else if (data.event === 'ready_to_finish' || data.event === 'question_limit_reached') {
              setReadyToFinish(true);
              setIsWaitingResponse(false);
              toast.info('All interview questions completed. You can now submit for scoring.');
            } else if (data.event === 'closing') {
              const text = String(data.text || 'The configured interview time has ended. Finalizing your feedback now.');
              setMessages((previous) => [...previous, {
                id: `closing_${Date.now()}`,
                speaker: 'interviewer',
                text,
                timestamp: Date.now(),
                final: true,
              }]);
              setStatus('finishing');
            } else if (data.event === 'result') {
              if (finishDeliveredRef.current) return;
              finishDeliveredRef.current = true;
              setFinishPendingError(null);
              if (finishFallbackRef.current) clearTimeout(finishFallbackRef.current);
              const rawResult = data.result || data;
              const normalized = normalizeInterviewResult(rawResult);
              normalized.transcript = messagesRef.current;
              void (async () => {
                try {
                  await onFinishRef.current(normalized, messagesRef.current);
                  clearPersistedTextState(interviewId);
                } catch {
                  // Preserve persisted draft/transcript when completion persistence fails
                }
              })();
            } else if (data.event === 'error') {
              const msg = String(data.message || 'Interview socket error');
              if (statusRef.current === 'finishing' && !finishDeliveredRef.current) {
                if (finishFallbackRef.current) clearTimeout(finishFallbackRef.current);
                finishRequestedRef.current = false;
                setStatus('pending_scoring');
                setFinishPendingError(msg);
              } else {
                setErrorMessage(msg);
              }
              toast.error(msg);
              setIsWaitingResponse(false);
            }
          } catch {
            // Ignore parse errors
          }
        };

        ws.onerror = () => {
          if (isCancelled) return;
          setStatus('error');
          setErrorMessage('Unable to connect to mock interview service. Ensure service is running on port 8002.');
        };

        ws.onclose = () => {
          if (isCancelled || finishDeliveredRef.current) return;
          if (statusRef.current === 'finishing') {
            if (finishFallbackRef.current) clearTimeout(finishFallbackRef.current);
            finishRequestedRef.current = false;
            setStatus('pending_scoring');
            setFinishPendingError(
              'Connection dropped while waiting for server scoring. Your transcript is saved — retry scoring or reconnect.'
            );
            setIsWaitingResponse(false);
            return;
          }
          setStatus('error');
          setErrorMessage((prev) =>
            prev || 'Connection lost. Your draft and answers are saved — reconnect to resume.'
          );
          setIsWaitingResponse(false);
          if (!hasAutoRetriedRef.current && (questionCountRef.current > 0 || messagesRef.current.length > 0)) {
            hasAutoRetriedRef.current = true;
            autoReconnectTimerRef.current = setTimeout(() => {
              if (!isCancelled && !finishDeliveredRef.current) {
                setStatus('connecting');
                setReconnectAttempt((attempt) => attempt + 1);
              }
            }, 1000);
          }
        };
      } catch (err) {
        if (!isCancelled) {
          setStatus('error');
          setErrorMessage(err instanceof Error ? err.message : 'WebSocket initialization failed');
        }
      }
    }

    void initSocket();

    return () => {
      isCancelled = true;
      if (socketRef.current) {
        socketRef.current.close();
      }
      if (finishFallbackRef.current) clearTimeout(finishFallbackRef.current);
      if (autoReconnectTimerRef.current) clearTimeout(autoReconnectTimerRef.current);
    };
  }, [interviewId, reconnectAttempt]);

  const handleSendAnswer = () => {
    const text = inputAnswer.trim();
    if (!text || !socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) return;

    const entry: LiveKitTranscriptEntry = {
      id: `ans_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      speaker: 'student',
      text,
      timestamp: Date.now(),
      final: true,
    };

    try {
      socketRef.current.send(
        JSON.stringify({
          event: 'answer',
          text,
        })
      );
      setMessages((prev) => [...prev, entry]);
      setInputAnswer('');
      setIsWaitingResponse(true);
    } catch {
      setIsWaitingResponse(false);
      setStatus('error');
      setErrorMessage('Failed to send your answer. Your draft is preserved — reconnect and try again.');
    }
  };

  const handleFinish = async () => {
    if (finishRequestedRef.current || finishDeliveredRef.current) return;
    setShowFinishConfirm(false);
    setFinishPendingError(null);

    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) {
      finishRequestedRef.current = false;
      setStatus('pending_scoring');
      setFinishPendingError(
        'Cannot request final scoring while disconnected. Your transcript is saved — reconnect and retry scoring.'
      );
      return;
    }

    finishRequestedRef.current = true;
    setStatus('finishing');
    toast.info('Finishing text interview and evaluating rubric...');

    try {
      socketRef.current.send(JSON.stringify({ event: 'finish' }));
    } catch {
      finishRequestedRef.current = false;
      setStatus('pending_scoring');
      setFinishPendingError(
        'Failed to request final scoring. Your transcript is saved — reconnect and retry scoring.'
      );
      return;
    }

    if (finishFallbackRef.current) clearTimeout(finishFallbackRef.current);
    // Do not fabricate a score if server scoring is slow; surface a retryable pending state
    // while keeping finishDeliveredRef false so a late authoritative result is still accepted.
    finishFallbackRef.current = setTimeout(() => {
      if (finishDeliveredRef.current) return;
      finishRequestedRef.current = false;
      setStatus('pending_scoring');
      setFinishPendingError(
        'Final server evaluation is taking longer than expected. Your answers are saved — retry scoring or reconnect to check status.'
      );
    }, FINISH_RESULT_TIMEOUT_MS);
  };

  const handleReconnect = () => {
    hasAutoRetriedRef.current = false;
    finishRequestedRef.current = false;
    setFinishPendingError(null);
    setErrorMessage(null);
    setStatus('connecting');
    setReconnectAttempt((attempt) => attempt + 1);
  };

  const handleRetryScoring = () => {
    if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
      void handleFinish();
      return;
    }
    handleReconnect();
  };

  const studentAnswerCount = messages.filter((entry) => entry.speaker === 'student').length;
  const hasUnsentDraft = inputAnswer.trim().length > 0;

  return (
    <div className="space-y-4">
      {/* Session Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-800 bg-[#28201E] px-5 py-3">
        <div className="flex items-center gap-3">
          <Badge className="bg-[#D93829] text-white font-mono text-[10px] px-2.5 py-0.5">
            TEXT MODE
          </Badge>
          <span className="text-xs font-semibold text-stone-200">
            {targetRole} Viva
          </span>
          <span className="text-xs text-stone-400 font-mono">
            Question #{questionCount || 1}
          </span>
        </div>

        <div className="flex items-center gap-4">
          <CountdownTimer durationMinutes={durationMinutes} startedAt={startedAt} onExpire={() => void handleFinish()} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowAbandonConfirm(true)}
            className="text-stone-400 hover:text-stone-200 hover:bg-stone-800 text-xs gap-1.5"
          >
            <PhoneOff className="h-3.5 w-3.5 text-red-400" /> End Viva
          </Button>
        </div>
      </div>

      {/* Main Chat Stream */}
      <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
        <CardContent className="p-4 sm:p-6 space-y-4">
          <div className="space-y-3 min-h-[350px] max-h-[500px] overflow-y-auto pr-2">
            {status === 'connecting' && (
              <div className="flex flex-col items-center justify-center p-12 text-stone-400 space-y-2">
                <Loader2 className="h-6 w-6 animate-spin text-red-400" />
                <span className="text-xs font-mono">Connecting to Interview WebSocket engine...</span>
              </div>
            )}

            {status === 'finishing' && (
              <div className="flex items-center gap-2 rounded-xl border border-stone-800 bg-stone-900/70 p-4 text-xs text-stone-300">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-red-400" />
                <span>Waiting for authoritative server evaluation (this can take up to 30 seconds)...</span>
              </div>
            )}

            {status === 'pending_scoring' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-800/60 bg-amber-950/30 p-4 text-xs text-amber-200">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    {finishPendingError || 'Final server evaluation is still pending. Your answers are saved.'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleRetryScoring}
                    className="h-7 border-amber-700/70 bg-amber-950/50 text-amber-100 hover:bg-amber-900/50 text-xs gap-1.5"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Retry scoring
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={handleReconnect}
                    className="h-7 text-amber-200 hover:bg-amber-900/40 text-xs"
                  >
                    Reconnect &amp; Resume
                  </Button>
                </div>
              </div>
            )}

            {status === 'error' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-900/50 bg-red-950/30 p-4 text-xs text-red-300">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  <span>{errorMessage || 'Connection failed.'}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleReconnect}
                  className="h-7 border-red-800 bg-red-950/50 text-red-100 hover:bg-red-900/60 text-xs gap-1.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Reconnect &amp; Resume
                </Button>
              </div>
            )}

            {messages.map((m) => {
              const isInterviewer = m.speaker === 'interviewer';
              return (
                <div
                  key={m.id}
                  className={`flex gap-3 rounded-xl border p-4 ${
                    isInterviewer
                      ? 'border-stone-800/90 bg-stone-900/70'
                      : 'border-stone-800/60 bg-[#1c1615]/80'
                  }`}
                >
                  <div className="shrink-0 pt-0.5">
                    <span
                      className={`grid h-7 w-7 place-items-center rounded-lg border text-xs ${
                        isInterviewer
                          ? 'border-red-900/40 bg-red-950/40 text-red-400'
                          : 'border-orange-900/40 bg-orange-950/40 text-orange-400'
                      }`}
                    >
                      {isInterviewer ? <Bot className="h-3.5 w-3.5" /> : <User className="h-3.5 w-3.5" />}
                    </span>
                  </div>

                  <div className="space-y-1 flex-1">
                    <div className="font-semibold text-xs text-stone-300">
                      {isInterviewer ? 'AI Interviewer' : 'You'}
                    </div>
                    <p className="text-xs leading-relaxed text-stone-100 whitespace-pre-wrap">
                      {m.text}
                    </p>
                  </div>
                </div>
              );
            })}

            {isWaitingResponse && (
              <div className="flex items-center gap-2 text-stone-400 text-xs italic p-3">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-red-400" />
                <span>Interviewer is evaluating your response and preparing the next question...</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Typing Area */}
          <div className="border-t border-stone-800/80 pt-4 space-y-3">
            <Textarea
              rows={3}
              value={inputAnswer}
              onChange={(e) => setInputAnswer(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSendAnswer();
                }
              }}
              disabled={isWaitingResponse || status !== 'connected'}
              placeholder="Type your structured answer here (press Enter to submit)..."
              className="border-stone-800 bg-stone-900 text-stone-200 placeholder:text-stone-400 text-xs"
            />

            <div className="flex items-center justify-between">
              <span className="text-[11px] text-stone-400">
                Shift + Enter for new line &middot; Answers are recorded and audited for rubric grading
              </span>

              <div className="flex items-center gap-2">
                <Button
                  onClick={handleSendAnswer}
                  disabled={!inputAnswer.trim() || isWaitingResponse || status !== 'connected'}
                  className="bg-[#D93829] hover:bg-[#C22F21] text-white font-semibold text-xs px-4 py-2 rounded-xl gap-1.5 shadow-md shadow-black/40 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" /> Submit Answer
                </Button>

                {(readyToFinish || questionCount >= 3) && (
                  <Button
                    type="button"
                    onClick={() => setShowFinishConfirm(true)}
                    disabled={status === 'finishing' || status === 'pending_scoring'}
                    className="bg-orange-600 hover:bg-orange-700 text-white font-semibold text-xs px-4 py-2 rounded-xl gap-1.5 shadow-md shadow-black/40"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Finish &amp; Score
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <AlertDialog open={showAbandonConfirm} onOpenChange={setShowAbandonConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave this text interview?</AlertDialogTitle>
            <AlertDialogDescription>
              Your typed draft, submitted answers, and countdown timer will stay saved in this tab so you can return and resume without losing progress.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep interviewing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShowAbandonConfirm(false);
                onAbandon?.();
              }}
            >
              Leave &amp; keep draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showFinishConfirm} onOpenChange={setShowFinishConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Finish and score this interview?</AlertDialogTitle>
            <AlertDialogDescription>
              You have submitted {studentAnswerCount} answer{studentAnswerCount === 1 ? '' : 's'} across {questionCount || 1} question{(questionCount || 1) === 1 ? '' : 's'}. Finishing ends the session and submits it for final rubric scoring.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {hasUnsentDraft && (
            <div className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              You have an unsent draft in the answer box. Submit it first if you want it graded, or confirm to finish without sending it.
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep answering</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void handleFinish();
              }}
            >
              Finish &amp; submit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
