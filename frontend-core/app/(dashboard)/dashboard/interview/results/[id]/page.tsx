'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  CheckCircle2,
  TrendingUp,
  Target,
  AlertCircle,
  Lightbulb,
  RotateCcw,
  LayoutDashboard,
  Eye,
  Wrench,
  Award,
  Radio,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { DemoLabel } from '@/components/shared/demo-label';
import { useInterviewStore } from '@/stores/interview-store';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';
import { useAuthStore } from '@/stores/auth-store';
import { supabase } from '@/lib/supabase-client';
import { toast } from '@/lib/toast';
import { buildInterviewResultStorageKey, readRound2Summary } from '@/lib/coding-ide';
import { compileInterviewResults } from '@/lib/voice-speech-engine';
import {
  RadarChart,
  Radar,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { format } from 'date-fns';
import type { LiveKitResultsPayload } from '@/types';
import { normalizeInterviewResult } from '@/lib/interview-result-adapter';
import { normalizeInterviewTranscript } from '@/lib/interview-history';
import {
  buildInterviewSetupHref,
  extractInterviewSetupDraft,
  shouldShowCodingFollowUp,
} from '@/lib/interview-config';
import { InterviewAuditPlayer } from '@/components/interview/interview-audit-player';
import ResultsPracticeCard from '@/components/constructed/ResultsPracticeCard';
import { selectPracticeTopic } from '@/lib/constructed/practice-topic';

interface FacultyReviewSummary {
  adminScore: number | null;
  originalAiScore: number | null;
  adminFeedback: string | null;
  adminScoredByName: string | null;
  adminScoredAt: string | null;
}

function readOptionalFiniteScore(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(100, Math.max(0, Math.round(value * 100) / 100));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.min(100, Math.max(0, Math.round(parsed * 100) / 100));
    }
  }
  return null;
}

function hasStoredAudioReference(audioUrl: unknown, result: unknown): boolean {
  if (typeof audioUrl === 'string' && audioUrl.trim().length > 0) return true;
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    const resultAudio = (result as Record<string, unknown>).audio_url;
    return typeof resultAudio === 'string' && resultAudio.trim().length > 0;
  }
  return false;
}

export default function ResultsPage({ params }: { params: { id: string } }) {
  const { id } = params;
  const router = useRouter();
  const { getSession, isHydrated } = useInterviewStore();
  const liveKitStore = useLiveKitInterviewStore();
  const { user } = useAuthStore();
  const [showAnswers, setShowAnswers] = useState(false);
  const [liveKitResults, setLiveKitResults] = useState<LiveKitResultsPayload | null>(null);
  const [liveKitLoading, setLiveKitLoading] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioStatus, setAudioStatus] = useState<'available' | 'expired' | 'missing' | 'error'>('missing');
  const [isRefreshingAudio, setIsRefreshingAudio] = useState(false);
  const [isDeletingAudio, setIsDeletingAudio] = useState(false);
  const [codeHistory, setCodeHistory] = useState<string | null>(null);
  const [sessionTargetRole, setSessionTargetRole] = useState<string>('');
  const [sessionJobId, setSessionJobId] = useState<string>('');
  const [sessionConfig, setSessionConfig] = useState<Record<string, unknown> | null>(null);
  const [facultyReview, setFacultyReview] = useState<FacultyReviewSummary | null>(null);

  const isLiveKitId = id.startsWith('intv_') || id.startsWith('coding_');
  const session = getSession(id);

  const refreshAudioUrl = useCallback(async (): Promise<void> => {
    if (!isLiveKitId) return;
    setIsRefreshingAudio(true);
    try {
      const response = await fetch(`/api/interview/recording?interviewId=${encodeURIComponent(id)}`, {
        cache: 'no-store',
      });
      const payload: unknown = await response.json().catch(() => null);
      const record =
        typeof payload === 'object' && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      if (response.ok && typeof record.audioUrl === 'string' && record.audioUrl.trim()) {
        setAudioUrl(record.audioUrl.trim());
        setAudioStatus('available');
        return;
      }
      setAudioUrl(null);
      if (record.audioStatus === 'expired') {
        setAudioStatus('expired');
      } else if (record.audioStatus === 'missing') {
        setAudioStatus('missing');
      } else {
        setAudioStatus(response.status === 404 ? 'expired' : 'error');
      }
    } catch {
      setAudioUrl(null);
      setAudioStatus('error');
    } finally {
      setIsRefreshingAudio(false);
    }
  }, [id, isLiveKitId]);

  const deleteAudioRecording = useCallback(async (): Promise<void> => {
    if (!isLiveKitId || isDeletingAudio) return;
    setIsDeletingAudio(true);
    try {
      const response = await fetch(`/api/interview/recording?interviewId=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        cache: 'no-store',
      });
      const payload: unknown = await response.json().catch(() => null);
      const record =
        typeof payload === 'object' && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      if (!response.ok) {
        const message =
          typeof record.error === 'string' && record.error.trim()
            ? record.error.trim()
            : 'Unable to delete interview recording.';
        toast.error(message);
        return;
      }
      setAudioUrl(null);
      setAudioStatus('missing');
      toast.success('Interview recording deleted.');
    } catch {
      toast.error('Unable to delete interview recording.');
    } finally {
      setIsDeletingAudio(false);
    }
  }, [id, isDeletingAudio, isLiveKitId]);

  // Load LiveKit results from the store, session/local storage, database, or instant synthesis
  useEffect(() => {
    if (!isLiveKitId) return;

    // 1. Check current livekit store
    const stored = liveKitStore.currentInterview?.interviewId === id
      ? liveKitStore.currentInterview
      : null;
    let hasCachedResults = false;
    if (stored && stored.results) {
      setLiveKitResults(stored.results);
      hasCachedResults = true;
    }

    // 2. Check session / local storage strictly scoped to the current user
    const activeUserId = user?.id?.trim();
    const scopedResultKey = activeUserId ? buildInterviewResultStorageKey(activeUserId, id) : null;
    if (!hasCachedResults && typeof window !== 'undefined' && scopedResultKey) {
      const fromSession = sessionStorage.getItem(scopedResultKey);
      if (fromSession) {
        try {
          const parsed = JSON.parse(fromSession) as LiveKitResultsPayload;
          setLiveKitResults(normalizeInterviewResult(parsed));
          hasCachedResults = true;
        } catch {
          // ignore parse error
        }
      }
      const fromLocal = !hasCachedResults ? localStorage.getItem(scopedResultKey) : null;
      if (fromLocal) {
        try {
          const parsed = JSON.parse(fromLocal) as LiveKitResultsPayload;
          setLiveKitResults(normalizeInterviewResult(parsed));
          hasCachedResults = true;
        } catch {
          // ignore parse error
        }
      }
    }

    // 3. Query the database with short retry
    setLiveKitLoading(!hasCachedResults);

    let attempts = 0;
    const maxAttempts = 3;
    let intervalId: NodeJS.Timeout | null = null;

    const fetchResult = async () => {
      try {
        const { data } = await supabase
          .from('interview_sessions')
          .select('result, target_role, completed_at, audio_url, transcript, code_history, config, job_id, interview_score, original_ai_score, admin_score, admin_feedback, admin_scored_by_name, admin_scored_at')
          .eq('id', id)
          .maybeSingle();

        if (data) {
          const parsedAdminScore = readOptionalFiniteScore(data.admin_score);
          const parsedOriginalAi =
            readOptionalFiniteScore(data.original_ai_score) ??
            readOptionalFiniteScore(data.interview_score);
          const parsedFeedback =
            typeof data.admin_feedback === 'string' && data.admin_feedback.trim()
              ? data.admin_feedback.trim()
              : null;
          if (parsedAdminScore !== null || parsedFeedback) {
            setFacultyReview({
              adminScore: parsedAdminScore,
              originalAiScore: parsedOriginalAi,
              adminFeedback: parsedFeedback,
              adminScoredByName:
                typeof data.admin_scored_by_name === 'string' && data.admin_scored_by_name.trim()
                  ? data.admin_scored_by_name.trim()
                  : null,
              adminScoredAt:
                typeof data.admin_scored_at === 'string' && data.admin_scored_at.trim()
                  ? data.admin_scored_at.trim()
                  : null,
            });
          } else {
            setFacultyReview(null);
          }
          if (typeof data.target_role === 'string' && data.target_role.trim()) {
            setSessionTargetRole(data.target_role);
          }
          if (typeof data.job_id === 'string' && data.job_id.trim()) {
            setSessionJobId(data.job_id);
          }
          if (data.config && typeof data.config === 'object' && !Array.isArray(data.config)) {
            setSessionConfig(data.config as Record<string, unknown>);
          }
          if (hasStoredAudioReference(data.audio_url, data.result)) {
            void refreshAudioUrl();
          } else {
            setAudioUrl(null);
            setAudioStatus('missing');
          }
          if (typeof data.code_history === 'string' && data.code_history.trim()) {
            setCodeHistory(data.code_history);
          }
          if (data.result) {
            const normalized = normalizeInterviewResult(data.result);
            if (!normalized.transcript || normalized.transcript.length === 0) {
              const persistedTranscript = normalizeInterviewTranscript(data.transcript);
              normalized.transcript = persistedTranscript.map((turn) => ({
                id: turn.id,
                speaker: turn.speaker,
                text: turn.text,
                timestamp: turn.timestampSeconds ?? 0,
                final: true,
              }));
            }
            setLiveKitResults(normalized);
            setLiveKitLoading(false);
            return true;
          }
        }
      } catch {
        // Safe ignore
      }
      return false;
    };

    fetchResult().then((found) => {
      if (found) return;

      intervalId = setInterval(async () => {
        attempts++;
        const gotIt = await fetchResult();
        if (gotIt || attempts >= maxAttempts) {
          if (intervalId) clearInterval(intervalId);
          if (!gotIt && !hasCachedResults) {
            // Immediate guaranteed fallback synthesis so the user is never stuck
            const role = stored?.targetRole || 'Software Engineer';
            const synthesized = compileInterviewResults(role, stored?.transcripts || []);
            setLiveKitResults(synthesized);
            if (typeof window !== 'undefined' && scopedResultKey) {
              sessionStorage.setItem(scopedResultKey, JSON.stringify(synthesized));
            }
          }
          setLiveKitLoading(false);
        }
      }, 1000);
    });

    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [isLiveKitId, id, liveKitStore, user, refreshAudioUrl]);

  // Demo mode results
  useEffect(() => {
    if (!isLiveKitId && isHydrated && !session) {
      router.push('/dashboard/interviews');
    }
  }, [isLiveKitId, isHydrated, session, router, id]);

  if (isLiveKitId) {
    const matchedCurrent =
      liveKitStore.currentInterview?.interviewId === id
        ? liveKitStore.currentInterview
        : null;
    const mergedLiveConfig: Record<string, unknown> = {
      ...(matchedCurrent
        ? {
            targetCompany: matchedCurrent.targetCompany,
            companyType: matchedCurrent.companyType,
            experienceLevel: matchedCurrent.experienceLevel,
            difficulty: matchedCurrent.difficulty,
            durationMinutes: matchedCurrent.durationMinutes,
            customInstructions: matchedCurrent.customInstructions,
            jobDescription: matchedCurrent.jobDescription,
            topics: matchedCurrent.topics,
            mode: matchedCurrent.mode,
            provider: matchedCurrent.provider,
            roundFormat: matchedCurrent.roundFormat,
          }
        : {}),
      ...(sessionConfig ?? {}),
    };
    return (
      <LiveKitResultsView
        id={id}
        userId={user?.id}
        results={liveKitResults}
        loading={liveKitLoading}
        audioUrl={audioUrl}
        audioStatus={audioStatus}
        isRefreshingAudio={isRefreshingAudio}
        onRefreshAudio={refreshAudioUrl}
        isDeletingAudio={isDeletingAudio}
        onDeleteAudio={deleteAudioRecording}
        codeHistory={codeHistory}
        targetRole={sessionTargetRole || matchedCurrent?.targetRole || ''}
        jobId={sessionJobId || matchedCurrent?.jobId || ''}
        sessionConfig={mergedLiveConfig}
        facultyReview={facultyReview}
      />
    );
  }

  if (!isHydrated) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="font-mono text-xs text-stone-400">Loading results...</div>
      </div>
    );
  }

  if (!session || !session.feedback) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
        <AlertCircle className="h-8 w-8 text-stone-400" />
        <p className="text-sm text-stone-400">Results not available.</p>
        <Button
          variant="outline"
          onClick={() => router.push('/dashboard/interviews')}
          className="border-stone-800 bg-stone-900 text-xs text-stone-200"
        >
          View history
        </Button>
      </div>
    );
  }

  const feedback = session.feedback;

  const radarData = feedback.questionFeedback.map((qf) => {
    const question = session.questions.find((q) => q.id === qf.questionId);
    return { topic: question?.topic || 'N/A', score: qf.score };
  });

  const barData = feedback.questionFeedback.map((qf) => {
    const question = session.questions.find((q) => q.id === qf.questionId);
    return {
      name: `Q${session.questions.findIndex((q) => q.id === qf.questionId) + 1}`,
      Technical: qf.technicalCorrectness,
      Clarity: qf.answerClarity,
      Communication: qf.communicationQuality,
    };
  });

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-red-400" />
            <h1 className="text-2xl font-bold text-stone-100">Interview complete</h1>
          </div>
          <p className="text-xs text-stone-400">
            {session.config.targetRole} &middot; {session.config.type.replace('_', ' ')} &middot;{' '}
            {session.completedAt && format(new Date(session.completedAt), 'MMM d, yyyy')}
          </p>
        </div>
        <DemoLabel />
      </div>

      <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
        <CardContent className="p-6 md:p-8">
          <div className="flex flex-col items-center gap-6 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-col items-center">
              <div className="relative flex h-32 w-32 items-center justify-center">
                <svg className="h-32 w-32 -rotate-90">
                  <circle cx="64" cy="64" r="56" stroke="#1c1917" strokeWidth="8" fill="none" />
                  <circle
                    cx="64"
                    cy="64"
                    r="56"
                    stroke="#D93829"
                    strokeWidth="8"
                    fill="none"
                    strokeDasharray={`${(feedback.overallScore / 100) * 351.7} 351.7`}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="absolute font-mono text-3xl font-bold text-stone-100">{feedback.overallScore}</span>
              </div>
              <span className="mt-2 font-mono text-[10px] uppercase tracking-wider text-stone-400">Overall score</span>
            </div>
            <div className="flex-1 md:ml-8">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400 mb-2">
                Interview evaluation &amp; feedback
              </div>
              <p className="text-xs leading-relaxed text-stone-300">{feedback.summary}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {session.status === 'completed' && feedback.summary.trim() && (
        <ResultsPracticeCard topic={selectPracticeTopic(session.answers.map(answer => ({
          speaker: 'student', text: answer.answerText,
        })))} />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <CardTitle className="text-sm font-semibold text-stone-200">Topic performance</CardTitle>
            <CardDescription className="text-xs text-stone-400">Score by interview topic</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <RadarChart data={radarData}>
                <PolarGrid stroke="#292524" />
                <PolarAngleAxis dataKey="topic" tick={{ fontSize: 11, fill: '#a8a29e' }} />
                <PolarRadiusAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#78716c' }} />
                <Radar dataKey="score" stroke="#D93829" fill="#D93829" fillOpacity={0.25} />
              </RadarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <CardTitle className="text-sm font-semibold text-stone-200">Evaluation breakdown</CardTitle>
            <CardDescription className="text-xs text-stone-400">Per-question scores by category</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={barData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#292524" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#a8a29e' }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#78716c' }} />
                <Tooltip contentStyle={{ backgroundColor: '#1c1917', border: '1px solid #292524', borderRadius: '8px', fontSize: '11px', color: '#e7e5e4' }} />
                <Bar dataKey="Technical" fill="#D93829" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Clarity" fill="#78716c" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Communication" fill="#a8a29e" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-orange-400" />
              <CardTitle className="text-sm font-semibold text-stone-200">Strengths</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-1.5">
              {feedback.strongestTopics.map((topic) => (
                <Badge key={topic} variant="secondary" className="border border-orange-900/40 bg-orange-950/30 text-xs text-orange-400">
                  {topic}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-red-400" />
              <CardTitle className="text-sm font-semibold text-stone-200">Areas to improve</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-1.5">
              {feedback.weakAreas.map((topic) => (
                <Badge key={topic} variant="secondary" className="border border-stone-700 bg-stone-800 text-xs text-stone-300">
                  {topic}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-stone-400" />
            <CardTitle className="text-sm font-semibold text-stone-200">Recommended practice topics</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-1.5">
            {feedback.recommendedPracticeTopics.map((topic) => (
              <Badge key={topic} variant="outline" className="border-stone-800 bg-stone-900 text-xs text-stone-400">
                {topic}
              </Badge>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold text-stone-200">Question-by-question feedback</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => setShowAnswers(!showAnswers)} className="text-xs text-stone-400 hover:text-stone-200">
              <Eye className="mr-1.5 h-3.5 w-3.5" />
              {showAnswers ? 'Hide answers' : 'Review answers'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {feedback.questionFeedback.map((qf, i) => {
            const question = session.questions.find((q) => q.id === qf.questionId);
            const answer = session.answers.find((a) => a.questionId === qf.questionId);
            return (
              <div key={qf.questionId} className="rounded-xl border border-stone-800 bg-stone-900/60 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-stone-400">Q{i + 1}</span>
                      {question && (
                        <Badge variant="outline" className="border-stone-800 bg-stone-900 text-[10px] text-stone-400">
                          {question.topic}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs font-medium text-stone-200">{question?.questionText}</p>
                  </div>
                  <div className="flex flex-col items-end shrink-0">
                    <span className={`font-mono text-base font-bold ${qf.score >= 70 ? 'text-emerald-400' : qf.score >= 50 ? 'text-amber-500' : 'text-stone-400'}`}>
                      {qf.score}
                    </span>
                    <span className="font-mono text-[10px] text-stone-400">score</span>
                  </div>
                </div>
                {showAnswers && (
                  <div className="space-y-1 rounded-lg border border-stone-800 bg-stone-950 p-3">
                    <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">Your answer</div>
                    <p className="text-xs text-stone-300">{answer?.answerText || 'No answer submitted'}</p>
                  </div>
                )}
                <div className="grid gap-2 text-xs text-stone-400 sm:grid-cols-3">
                  <div>Technical: <span className="font-mono font-medium text-stone-200">{qf.technicalCorrectness}</span></div>
                  <div>Clarity: <span className="font-mono font-medium text-stone-200">{qf.answerClarity}</span></div>
                  <div>Communication: <span className="font-mono font-medium text-stone-200">{qf.communicationQuality}</span></div>
                </div>
                {qf.strengths.length > 0 && <div className="text-xs"><span className="text-emerald-400 font-medium">Strengths: </span><span className="text-stone-400">{qf.strengths.join(', ')}</span></div>}
                {qf.weaknesses.length > 0 && <div className="text-xs"><span className="text-amber-500 font-medium">Weaknesses: </span><span className="text-stone-400">{qf.weaknesses.join(', ')}</span></div>}
                {qf.missingConcepts.length > 0 && <div className="text-xs"><span className="text-red-400 font-medium">Missing: </span><span className="text-stone-400">{qf.missingConcepts.join(', ')}</span></div>}
                {qf.suggestedImprovements.length > 0 && <div className="text-xs"><span className="text-stone-400 font-medium">Suggested: </span><span className="text-stone-400">{qf.suggestedImprovements.join(', ')}</span></div>}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
        <Link href="/dashboard">
          <Button variant="ghost" className="text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200">
            <LayoutDashboard className="mr-1.5 h-4 w-4" />
            Return to dashboard
          </Button>
        </Link>
        <div className="flex gap-2">
          <Link href="/dashboard/interviews">
            <Button variant="outline" className="rounded-lg border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800">
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              View history
            </Button>
          </Link>
          <Link
            href={buildInterviewSetupHref(
              extractInterviewSetupDraft({
                targetRole: session.config.targetRole,
                config: session.config as unknown as Record<string, unknown>,
              }),
            )}
          >
            <Button className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]">
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Try another interview
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// LiveKit results view — displays worker-generated results
// ---------------------------------------------------------------------------

function LiveKitResultsView({
  id,
  userId,
  results,
  loading,
  audioUrl,
  audioStatus,
  isRefreshingAudio,
  onRefreshAudio,
  isDeletingAudio,
  onDeleteAudio,
  codeHistory,
  targetRole,
  jobId,
  sessionConfig,
  facultyReview,
}: {
  id: string;
  userId?: string;
  results: LiveKitResultsPayload | null;
  loading: boolean;
  audioUrl?: string | null;
  audioStatus?: 'available' | 'expired' | 'missing' | 'error';
  isRefreshingAudio?: boolean;
  onRefreshAudio?: () => void | Promise<void>;
  isDeletingAudio?: boolean;
  onDeleteAudio?: () => void | Promise<void>;
  codeHistory?: string | null;
  targetRole?: string;
  jobId?: string;
  sessionConfig?: Record<string, unknown> | null;
  facultyReview?: FacultyReviewSummary | null;
}) {
  const router = useRouter();
  const practiceAgainHref = buildInterviewSetupHref(
    extractInterviewSetupDraft({
      targetRole,
      jobId,
      config: sessionConfig,
    }),
  );
  const [round2Completed, setRound2Completed] = useState(false);
  const [round2Evaluations, setRound2Evaluations] = useState<Record<string, { overall_score?: number; title?: string }> | null>(null);
  const [round2Score, setRound2Score] = useState<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const summary = readRound2Summary(userId);
    setRound2Completed(summary.completed);
    setRound2Evaluations(summary.evaluations);
    setRound2Score(summary.averageScore);
  }, [userId]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="font-mono text-xs text-stone-400">Loading results...</div>
      </div>
    );
  }

  if (!results) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
        <AlertCircle className="h-8 w-8 text-stone-400" />
        <p className="text-sm font-semibold text-stone-200">Results not yet available</p>
        <p className="text-xs text-stone-400 max-w-md text-center">
          The interview worker is still processing your session. Please check back shortly,
          or your results will appear here once scoring is complete.
        </p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => router.push('/dashboard/interviews')}
            className="rounded-lg border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
          >
            View history
          </Button>
          <Button
            onClick={() => router.push(practiceAgainHref)}
            className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white hover:bg-[#C22F21]"
          >
            New interview
          </Button>
        </div>
      </div>
    );
  }

  const roundPolicy = shouldShowCodingFollowUp({
    targetRole: targetRole || '',
    config: sessionConfig,
  });
  const hasCodeSnapshot = Boolean(codeHistory && codeHistory.trim());
  const showCodingSynthesis = round2Completed && !roundPolicy.isVivaOnly && roundPolicy.mode !== 'uncertain';
  const hasRound2Score = typeof round2Score === 'number' && Number.isFinite(round2Score);
  const effectiveFinalScore = facultyReview?.adminScore ?? results.finalScore;
  const originalAiScore = facultyReview?.originalAiScore ?? results.finalScore;
  const compositeScore = hasRound2Score
    ? Math.round(effectiveFinalScore * 0.5 + round2Score * 0.5)
    : effectiveFinalScore;
  const evaluatedChallengesCount = Object.keys(round2Evaluations || {}).length;

  const radarData = results.categoryScores.map((cs) => ({
    topic: cs.category,
    score: cs.score,
    benchmark: cs.benchmark,
  }));

  const barData = results.categoryScores.map((cs, i) => ({
    name: `C${i + 1}`,
    Score: cs.score,
    Benchmark: cs.benchmark,
  }));

  const headingText = roundPolicy.isCodingOnly
    ? 'Coding Assessment Complete'
    : showCodingSynthesis
    ? 'Comprehensive Assessment Complete'
    : roundPolicy.mode === 'viva_then_coding'
    ? 'Round 1 Viva Complete'
    : 'Interview Complete';
  const subtitleText = showCodingSynthesis
    ? 'Multi-round evaluation (Oral Viva + Practical Coding Assessment)'
    : roundPolicy.isVivaOnly
    ? `Viva-only session (no coding round) · Interview ID: ${id}`
    : `Live AI interview · Interview ID: ${id}`;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 text-red-400" />
            <h1 className="text-2xl font-bold text-stone-100">{headingText}</h1>
          </div>
          <p className="font-mono text-xs text-stone-400">{subtitleText}</p>
        </div>
      </div>

      {/* Multi-Round Total Overview Banner OR Round-Appropriate Coding CTA */}
      {showCodingSynthesis ? (
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardContent className="p-6 md:p-8 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-5 border-b border-stone-800/80 pb-5">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Badge className="bg-red-600 text-white font-mono text-[10px] px-3 py-0.5">
                    TOTAL INTERVIEW COMPLETED
                  </Badge>
                  <span className="font-mono text-xs text-orange-400 font-semibold flex items-center gap-1">
                    <Sparkles className="h-3.5 w-3.5" /> Multi-Round Summary
                  </span>
                </div>
                <h2 className="text-xl md:text-2xl font-bold text-stone-100">
                  Overall Readiness &amp; Performance Review
                </h2>
                <p className="text-xs text-stone-300 max-w-xl leading-relaxed">
                  Combined summary of your oral viva and coding IDE submission (where scores were recorded).
                </p>
              </div>

              <div className="flex flex-col items-center justify-center rounded-2xl border border-stone-800 bg-stone-950/80 p-4 min-w-[170px] shrink-0 text-center shadow-md shadow-black/40">
                <span className="text-[10px] font-mono uppercase tracking-wider text-orange-400 font-bold">
                  {hasRound2Score ? 'Composite Score' : 'Viva Score'}
                </span>
                <span className="text-3xl font-extrabold text-stone-100 mt-1 font-mono">{compositeScore} / 100</span>
                <Badge variant="outline" className="border-stone-700 bg-stone-900 text-[10px] font-mono text-stone-300 mt-1.5">
                  {compositeScore >= 80 ? 'Strong Hire • High Readiness' : compositeScore >= 65 ? 'Hire • Solid Foundations' : 'Practice Recommended'}
                </Badge>
              </div>
            </div>

            {/* Side-by-Side Dual-Round Score Comparison */}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-stone-800 bg-stone-950/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-600/20 text-red-400">
                      <Radio className="h-4 w-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-stone-200">Viva Session</h3>
                      <p className="text-[11px] text-stone-400">Oral theory &amp; problem solving</p>
                    </div>
                  </div>
                  <span className="font-mono text-lg font-bold text-orange-400">{effectiveFinalScore}/100</span>
                </div>
                <div className="rounded-lg bg-stone-900/60 p-2.5 text-xs text-stone-300 leading-relaxed">
                  <span className="text-stone-400 font-medium">Viva Summary: </span>
                  {results.summary}
                </div>
              </div>

              <div className="rounded-xl border border-stone-800 bg-stone-950/60 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600/20 text-orange-400">
                      <Code2 className="h-4 w-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-stone-200">Coding IDE</h3>
                      <p className="text-[11px] text-stone-400">Live implementation &amp; tests</p>
                    </div>
                  </div>
                  <span className="font-mono text-lg font-bold text-orange-400">
                    {hasRound2Score ? `${round2Score}/100` : 'N/A'}
                  </span>
                </div>
                <div className="rounded-lg bg-stone-900/60 p-2.5 text-xs text-stone-300 flex items-center justify-between">
                  <span>
                    {evaluatedChallengesCount > 0
                      ? `${evaluatedChallengesCount} challenge${evaluatedChallengesCount === 1 ? '' : 's'} evaluated`
                      : 'No saved coding score found'}
                  </span>
                  <Link href="/dashboard/interview/coding?direct=1">
                    <Button variant="ghost" size="sm" className="h-6 text-[11px] text-stone-300 hover:text-white px-2">
                      Review in IDE <ArrowRight className="ml-1 h-3 w-3" />
                    </Button>
                  </Link>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : roundPolicy.showCodingPrompt ? (
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardContent className="p-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Badge className="bg-red-600 text-white font-mono text-[10px] px-2.5 py-0.5">
                    ROUND 1 COMPLETED
                  </Badge>
                  <span className="font-mono text-xs text-orange-400 font-semibold flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Coding IDE Ready
                  </span>
                </div>
                <h2 className="text-xl font-bold text-stone-100">
                  Continue to the Live Coding Challenge &amp; IDE Evaluation
                </h2>
                <p className="text-xs text-stone-300 max-w-xl leading-relaxed">
                  You selected a Viva + Coding session. Open the interactive Monaco IDE to run test cases and receive code complexity feedback.
                </p>
              </div>
              <Link href="/dashboard/interview/coding?direct=1">
                <Button className="bg-[#D93829] hover:bg-[#C22F21] text-white font-bold text-xs px-6 py-3 rounded-xl shadow-md shadow-black/40 flex items-center gap-2 shrink-0">
                  <Code2 className="h-4 w-4" /> Open Coding IDE <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : roundPolicy.mode === 'uncertain' ? (
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardContent className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-stone-100">
                Optional next step
              </h2>
              <p className="text-xs text-stone-400 max-w-xl">
                No coding round was specified for this session. Start another viva or open the coding IDE only if your target role asks for live coding.
              </p>
            </div>
            <Link href="/dashboard/interview/coding?direct=1">
              <Button variant="outline" className="border-stone-700 bg-stone-950 text-xs text-stone-200 hover:bg-stone-800 shrink-0">
                <Code2 className="mr-1.5 h-3.5 w-3.5" /> Optional Coding IDE
              </Button>
            </Link>
          </CardContent>
        </Card>
      ) : null}

      {/* Faculty Review Override Callout */}
      {facultyReview && (facultyReview.adminScore !== null || facultyReview.adminFeedback) && (
        <Card className="rounded-2xl border border-orange-500/30 bg-orange-950/20 shadow-md shadow-black/40">
          <CardContent className="space-y-2 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-orange-300">
                Faculty review override
              </span>
              {facultyReview.adminScore !== null && (
                <span className="font-mono text-sm font-bold text-stone-100">
                  {facultyReview.adminScore}/100
                  <span className="ml-2 text-xs font-normal text-stone-400">
                    (Original AI: {originalAiScore}/100)
                  </span>
                </span>
              )}
            </div>
            {facultyReview.adminFeedback && (
              <p className="break-words text-xs leading-relaxed text-stone-200">
                {facultyReview.adminFeedback}
              </p>
            )}
            {(facultyReview.adminScoredByName || facultyReview.adminScoredAt) && (
              <p className="text-[11px] text-stone-400">
                Reviewed by {facultyReview.adminScoredByName || 'MSOT Faculty'}
                {facultyReview.adminScoredAt && !Number.isNaN(new Date(facultyReview.adminScoredAt).getTime())
                  ? ` · ${format(new Date(facultyReview.adminScoredAt), 'MMM d, yyyy')}`
                  : ''}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Overall Score */}
      <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
        <CardContent className="p-6 md:p-8">
          <div className="flex flex-col items-center gap-6 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-col items-center">
              <div className="relative flex h-32 w-32 items-center justify-center">
                <svg className="h-32 w-32 -rotate-90">
                  <circle cx="64" cy="64" r="56" stroke="#1c1917" strokeWidth="8" fill="none" />
                  <circle
                    cx="64"
                    cy="64"
                    r="56"
                    stroke="#D93829"
                    strokeWidth="8"
                    fill="none"
                    strokeDasharray={`${(effectiveFinalScore / 100) * 351.7} 351.7`}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="absolute font-mono text-3xl font-bold text-stone-100">{effectiveFinalScore}</span>
              </div>
              <span className="mt-2 font-mono text-[10px] uppercase tracking-wider text-stone-400">
                {facultyReview?.adminScore !== null && facultyReview ? 'Faculty-reviewed score' : 'Final score'}
              </span>
            </div>
            <div className="flex-1 md:ml-8 space-y-3">
              <div className="flex items-center gap-2 text-xs">
                <Award className="h-4 w-4 text-red-400" />
                <span className="font-medium text-stone-300">Readiness delta: </span>
                <span className={`font-mono font-bold ${results.overallReadinessDelta >= 0 ? 'text-emerald-400' : 'text-amber-500'}`}>
                  {results.overallReadinessDelta >= 0 ? '+' : ''}{results.overallReadinessDelta}
                </span>
              </div>
              {(results.isProvisional || results.isFallback) && (
                <div className="flex items-center gap-2 rounded-lg bg-amber-950/30 border border-amber-900/40 px-3 py-2 text-xs text-amber-300">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    <strong>Provisional assessment:</strong> This score was generated using fallback mode ({results.evaluationMode || 'heuristic_fallback'}).
                  </span>
                </div>
              )}
              <p className="text-xs leading-relaxed text-stone-300">{results.summary}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {results.summary.trim() && (
        <ResultsPracticeCard topic={selectPracticeTopic(results.transcript)} />
      )}

      {/* Charts */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <CardTitle className="text-sm font-semibold text-stone-200">Category performance</CardTitle>
            <CardDescription className="text-xs text-stone-400">Score vs benchmark by category</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <RadarChart data={radarData}>
                <PolarGrid stroke="#292524" />
                <PolarAngleAxis dataKey="topic" tick={{ fontSize: 11, fill: '#a8a29e' }} />
                <PolarRadiusAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#78716c' }} />
                <Radar dataKey="score" stroke="#D93829" fill="#D93829" fillOpacity={0.25} />
                <Radar dataKey="benchmark" stroke="#52525b" fill="none" strokeDasharray="4 4" />
              </RadarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <CardTitle className="text-sm font-semibold text-stone-200">Score vs benchmark</CardTitle>
            <CardDescription className="text-xs text-stone-400">Category scores compared to the benchmark</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={barData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#292524" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#a8a29e' }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: '#78716c' }} />
                <Tooltip contentStyle={{ backgroundColor: '#1c1917', border: '1px solid #292524', borderRadius: '8px', fontSize: '11px', color: '#e7e5e4' }} />
                <Bar dataKey="Score" fill="#D93829" radius={[4, 4, 0, 0]} />
                <Bar dataKey="Benchmark" fill="#52525b" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Category Scores Detail */}
      <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
        <CardHeader>
          <CardTitle className="text-sm font-semibold text-stone-200">Category breakdown</CardTitle>
          <CardDescription className="text-xs text-stone-400">Detailed scores, strengths, and critiques per category</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {results.categoryScores.map((cs, i) => (
            <div key={i} className="rounded-xl border border-stone-800 bg-stone-900/60 p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">Category {i + 1}</span>
                  <p className="text-xs font-semibold text-stone-200">{cs.category}</p>
                </div>
                <div className="flex flex-col items-end shrink-0">
                  <span className={`font-mono text-base font-bold ${cs.score >= cs.benchmark ? 'text-emerald-400' : 'text-amber-500'}`}>
                    {cs.score}
                  </span>
                  <span className="font-mono text-[10px] text-stone-400">benchmark: {cs.benchmark}</span>
                </div>
              </div>
              {cs.strengths.length > 0 && (
                <div className="text-xs"><span className="text-emerald-400 font-medium">Strengths: </span><span className="text-stone-400">{cs.strengths.join(', ')}</span></div>
              )}
              {cs.critiques.length > 0 && (
                <div className="text-xs"><span className="text-amber-500 font-medium">Critiques: </span><span className="text-stone-400">{cs.critiques.join(', ')}</span></div>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Suggested Fixes */}
      {results.suggestedFixes.length > 0 && (
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-red-400" />
              <CardTitle className="text-sm font-semibold text-stone-200">Suggested improvements</CardTitle>
            </div>
            <CardDescription className="text-xs text-stone-400">Specific changes to improve your readiness</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {results.suggestedFixes.map((fix, i) => (
              <div key={i} className="rounded-xl border border-stone-800 bg-stone-900/60 p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-stone-200">{fix.title}</p>
                  <Badge variant="outline" className="border-stone-800 bg-stone-900 font-mono text-[10px] text-stone-400">
                    {fix.location}
                  </Badge>
                </div>
                <p className="text-xs text-stone-400 leading-relaxed">{fix.recommendedChange}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {(hasCodeSnapshot || roundPolicy.showCodeSnapshot) && (
        <Card className="rounded-2xl border border-stone-800 bg-stone-900 shadow-md shadow-black/40">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4 text-red-400" />
              <CardTitle className="text-sm font-semibold text-stone-200">Completed code snapshot</CardTitle>
            </div>
            <CardDescription className="text-xs text-stone-400">
              {roundPolicy.isCodingOnly
                ? 'The coding submission saved with this session.'
                : 'The coding submission retained with this session.'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {hasCodeSnapshot ? (
              <pre className="max-h-[32rem] overflow-auto rounded-xl border border-stone-800 bg-stone-950 p-4 text-xs leading-relaxed text-stone-300">
                <code>{codeHistory}</code>
              </pre>
            ) : (
              <p className="rounded-xl border border-dashed border-stone-800 px-4 py-8 text-center text-xs text-stone-400">
                No code snapshot was saved for this coding round.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Replayable Timestamped Transcript & Audio Player for Auditing */}
      <InterviewAuditPlayer
        audioUrl={audioUrl}
        audioStatus={audioStatus}
        isRefreshingAudio={isRefreshingAudio}
        onRefreshAudio={onRefreshAudio}
        isDeletingAudio={isDeletingAudio}
        onDeleteAudio={onDeleteAudio}
        transcript={results.transcript || []}
      />

      {/* Actions */}
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
        <Link href="/dashboard">
          <Button variant="ghost" className="text-xs text-stone-400 hover:bg-stone-800 hover:text-stone-200">
            <LayoutDashboard className="mr-1.5 h-4 w-4" />
            Return to dashboard
          </Button>
        </Link>
        <div className="flex gap-2">
          <Link href="/dashboard/interviews">
            <Button variant="outline" className="rounded-lg border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800">
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              View history
            </Button>
          </Link>
          {roundPolicy.showCodingPrompt && (
            <Link href="/dashboard/interview/coding?direct=1">
              <Button className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]">
                <Code2 className="mr-1.5 h-4 w-4" />
                Open Coding IDE
              </Button>
            </Link>
          )}
          <Link href={practiceAgainHref}>
            <Button
              variant={roundPolicy.showCodingPrompt ? 'outline' : 'default'}
              className={
                roundPolicy.showCodingPrompt
                  ? 'rounded-lg border-stone-800 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800'
                  : 'rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]'
              }
            >
              <RotateCcw className="mr-1.5 h-4 w-4" />
              Practice Again
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
