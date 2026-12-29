'use client';

import { create } from 'zustand';
import {
  isRecord,
  normalizeProfileReviewRecord,
  normalizeUserProfile,
} from '@/lib/profile-adapters';
import { isSupabaseConfigured, supabase } from '@/lib/supabase-client';
import {
  ANALYSIS_PILLAR_KEYS,
  createInitialPillarsState,
  parseNdjsonLines,
  type AnalysisPillarsMap,
  type AnalysisStageKey,
  type ProfileAnalysisStreamEvent,
} from '@/lib/profile-analysis-stream';
import type { CandidateProfileReviewRecord, UserProfile } from '@/types';
import type { ReadinessScore } from '@/types';
import { normalizeReadinessScore } from '@/lib/data-adapters';
import {
  COUNTABLE_INTERVIEW_SELECT,
  computeEffectiveFreeCredits,
  countCompletedLogicalInterviews,
} from '@/lib/interview-credits';

interface ProfileState {
  profile: UserProfile | null;
  review: CandidateProfileReviewRecord | null;
  readiness: ReadinessScore | null;
  isLoading: boolean;
  isAnalyzing: boolean;
  error: string | null;
  analysisStage: AnalysisStageKey | null;
  analysisMessage: string | null;
  analysisPillars: AnalysisPillarsMap;
  hydrate: (userId: string) => Promise<void>;
  analyze: (userId: string) => Promise<boolean>;
  cancelAnalysis: () => void;
  reset: () => void;
}

let activeAnalysisController: AbortController | null = null;
let activeStreamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
let activeAnalysisRunId = 0;

function markInFlightPillars(
  pillars: AnalysisPillarsMap,
  nextStatus: 'cancelled' | 'error',
  message: string,
): AnalysisPillarsMap {
  const updated: AnalysisPillarsMap = { ...pillars };
  for (const key of ANALYSIS_PILLAR_KEYS) {
    if (updated[key].status === 'queued' || updated[key].status === 'running') {
      updated[key] = {
        ...updated[key],
        status: nextStatus,
        message: nextStatus === 'cancelled' ? message : updated[key].message,
        error: nextStatus === 'error' ? message : updated[key].error,
      };
    }
  }
  return updated;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return error instanceof Error && error.name === 'AbortError';
}

export const useProfileStore = create<ProfileState>((set, get) => ({
  profile: null,
  review: null,
  readiness: null,
  isLoading: false,
  isAnalyzing: false,
  error: null,
  analysisStage: null,
  analysisMessage: null,
  analysisPillars: createInitialPillarsState(),

  hydrate: async (userId) => {
    if (!isSupabaseConfigured) {
      set({ isLoading: false, error: 'Supabase is not configured.' });
      return;
    }
    set({ isLoading: true, error: null });
    try {
      const [profileResponse, reviewResponse, readinessResponse, sessionCountResponse] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabase.from('candidate_profile_reviews').select('*').eq('student_id', userId).maybeSingle(),
        supabase.from('readiness_scores').select('*').eq('student_id', userId).maybeSingle(),
        supabase
          .from('interview_sessions')
          .select(COUNTABLE_INTERVIEW_SELECT)
          .or(`user_id.eq.${userId},student_id.eq.${userId}`)
          .eq('status', 'completed'),
      ]);
      if (profileResponse.error) throw profileResponse.error;
      if (reviewResponse.error && reviewResponse.error.code !== 'PGRST116') throw reviewResponse.error;
      if (readinessResponse.error && readinessResponse.error.code !== 'PGRST116') throw readinessResponse.error;
      if (sessionCountResponse?.error) throw sessionCountResponse.error;
      if (!Array.isArray(sessionCountResponse?.data)) {
        throw new Error('Unable to load completed interview count.');
      }
      const profile = normalizeUserProfile(profileResponse.data as unknown);
      if (!profile) throw new Error('The candidate profile response was invalid.');
      const sessionCount = countCompletedLogicalInterviews(sessionCountResponse.data);
      if (typeof profile.interviewCredits === 'number' && Number.isFinite(profile.interviewCredits)) {
        profile.interviewCredits = computeEffectiveFreeCredits(profile.interviewCredits, sessionCount);
      } else {
        profile.interviewCredits = undefined;
      }
      profile.interviewCount = sessionCount;
      set({
        profile,
        review: normalizeProfileReviewRecord(reviewResponse.data as unknown),
        readiness: normalizeReadinessScore(readinessResponse.data as unknown),
        isLoading: false,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : isRecord(error) && typeof error.message === 'string' && error.message.trim()
          ? error.message.trim()
          : 'Unable to load the candidate profile.';
      set({
        isLoading: false,
        error: message,
      });
    }
  },

  analyze: async (userId) => {
    if (get().isAnalyzing) return false;
    const runId = ++activeAnalysisRunId;
    const controller = new AbortController();
    activeAnalysisController = controller;

    const finalizeSuccess = async (payload: Record<string, unknown>, message: string): Promise<boolean> => {
      if (runId !== activeAnalysisRunId) return false;
      const readiness = normalizeReadinessScore(payload.readiness);
      const updatedAt = isRecord(payload.readiness) && typeof payload.readiness.updated_at === 'string'
        ? payload.readiness.updated_at
        : new Date().toISOString();
      const review = normalizeProfileReviewRecord({
        student_id: userId,
        status: 'completed',
        result: payload.review,
        error_message: null,
        updated_at: updatedAt,
      });
      set({
        readiness: readiness ?? get().readiness,
        review: review ?? get().review,
        analysisStage: 'complete',
        analysisMessage: message,
      });

      try {
        await get().hydrate(userId);
      } catch {
        // Hydration error is non-blocking since state is already populated from the analysis payload
      }
      return runId === activeAnalysisRunId;
    };

    const applyStreamEvent = (event: ProfileAnalysisStreamEvent): void => {
      if (runId !== activeAnalysisRunId) return;
      switch (event.type) {
        case 'started':
          set({
            analysisStage: event.stage,
            analysisMessage: event.message,
            analysisPillars: event.pillars,
          });
          break;
        case 'stage':
          set({
            analysisStage: event.stage,
            analysisMessage: event.message,
          });
          break;
        case 'pillar':
          set((state) => ({
            analysisPillars: {
              ...state.analysisPillars,
              [event.pillar]: {
                status: event.status,
                score: event.score,
                error: event.error,
                durationMs: event.durationMs,
                message: event.message,
              },
            },
          }));
          break;
        case 'cancelled':
          set((state) => ({
            analysisStage: 'cancelled',
            analysisMessage: event.message,
            analysisPillars: markInFlightPillars(state.analysisPillars, 'cancelled', 'Cancelled before completion'),
            error: null,
          }));
          break;
        case 'error':
          set((state) => ({
            analysisStage: 'error',
            analysisMessage: event.error,
            analysisPillars: markInFlightPillars(state.analysisPillars, 'error', event.error),
            error: event.error,
          }));
          break;
        case 'complete':
          break;
      }
    };

    set({
      isAnalyzing: true,
      error: null,
      analysisStage: 'preparing',
      analysisMessage: 'Starting profile analysis…',
      analysisPillars: createInitialPillarsState(),
    });

    try {
      let sessionToken = '';
      if (isSupabaseConfigured) {
        try {
          const sessionRes = await supabase.auth.getSession();
          sessionToken = sessionRes.data.session?.access_token || '';
        } catch {
          // Ignore session fetch errors
        }
      }

      if (runId !== activeAnalysisRunId) return false;

      const response = await fetch('/api/profile-review/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
          'Cache-Control': 'no-store',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify({
          userId,
          force_refresh: true,
          stream: true,
          requestedAt: new Date().toISOString(),
        }),
      });

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const message = isRecord(payload) && 'error' in payload
          ? String(payload.error)
          : 'Profile analysis failed.';
        throw new Error(message);
      }

      if (contentType.includes('application/x-ndjson') && response.body) {
        const reader = response.body.getReader();
        activeStreamReader = reader;
        const decoder = new TextDecoder();
        let buffer = '';
        let completedPayload: Record<string, unknown> | null = null;
        let completedMessage = 'Profile updated and scores recalculated successfully.';
        let wasCancelled = false;
        let streamErrorMessage: string | null = null;

        try {
          while (true) {
            if (runId !== activeAnalysisRunId) {
              await reader.cancel().catch(() => {});
              return false;
            }
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const { events, rest, errors } = parseNdjsonLines(buffer);
            buffer = rest;
            if (errors.length > 0) {
              throw new Error(errors[0]);
            }
            for (const event of events) {
              if (event.type === 'complete') {
                completedPayload = event.payload;
                completedMessage = event.message;
              } else if (event.type === 'cancelled') {
                wasCancelled = true;
                applyStreamEvent(event);
              } else if (event.type === 'error') {
                streamErrorMessage = event.error;
                applyStreamEvent(event);
              } else {
                applyStreamEvent(event);
              }
            }
          }
        } finally {
          if (activeStreamReader === reader) {
            activeStreamReader = null;
          }
        }

        if (buffer.trim()) {
          const { events, errors } = parseNdjsonLines(`${buffer}\n`);
          if (errors.length > 0) {
            throw new Error(errors[0]);
          }
          for (const event of events) {
            if (event.type === 'complete') {
              completedPayload = event.payload;
              completedMessage = event.message;
            } else if (event.type === 'cancelled') {
              wasCancelled = true;
              applyStreamEvent(event);
            } else if (event.type === 'error') {
              streamErrorMessage = event.error;
              applyStreamEvent(event);
            } else {
              applyStreamEvent(event);
            }
          }
        }

        if (wasCancelled || runId !== activeAnalysisRunId) {
          return false;
        }
        if (streamErrorMessage) {
          return false;
        }
        if (!completedPayload || completedPayload.success !== true) {
          throw new Error('Analysis stream ended before completing.');
        }

        return await finalizeSuccess(completedPayload, completedMessage);
      }

      const payload: unknown = await response.json().catch(() => null);
      if (!isRecord(payload) || payload.success !== true) {
        throw new Error('Profile analysis returned an invalid response.');
      }

      return await finalizeSuccess(payload, 'Profile updated and scores recalculated successfully.');
    } catch (error) {
      if (runId !== activeAnalysisRunId) {
        return false;
      }
      if (isAbortError(error, controller.signal)) {
        set((state) => ({
          analysisStage: 'cancelled',
          analysisMessage: 'Analysis cancelled. Previously saved scores remain unchanged.',
          analysisPillars: markInFlightPillars(state.analysisPillars, 'cancelled', 'Cancelled before completion'),
          error: null,
        }));
        return false;
      }
      const message = error instanceof Error ? error.message : 'Profile analysis failed.';
      set((state) => ({
        error: message,
        analysisStage: 'error',
        analysisMessage: message,
        analysisPillars: markInFlightPillars(state.analysisPillars, 'error', message),
      }));
      return false;
    } finally {
      if (activeAnalysisController === controller) {
        activeAnalysisController = null;
      }
      if (runId === activeAnalysisRunId) {
        set({ isAnalyzing: false });
      }
    }
  },

  cancelAnalysis: () => {
    if (!activeAnalysisController && !activeStreamReader) return;
    const controller = activeAnalysisController;
    const reader = activeStreamReader;
    activeAnalysisController = null;
    activeStreamReader = null;
    activeAnalysisRunId += 1;
    controller?.abort();
    void reader?.cancel().catch(() => {});
    set((state) => ({
      isAnalyzing: false,
      analysisStage: 'cancelled',
      analysisMessage: 'Analysis cancelled. Previously saved scores remain unchanged.',
      analysisPillars: markInFlightPillars(state.analysisPillars, 'cancelled', 'Cancelled before completion'),
      error: null,
    }));
  },

  reset: () => {
    if (activeAnalysisController) {
      activeAnalysisController.abort();
      activeAnalysisController = null;
    }
    if (activeStreamReader) {
      void activeStreamReader.cancel().catch(() => {});
      activeStreamReader = null;
    }
    activeAnalysisRunId += 1;
    set({
      profile: null,
      review: null,
      readiness: null,
      isLoading: false,
      isAnalyzing: false,
      error: null,
      analysisStage: null,
      analysisMessage: null,
      analysisPillars: createInitialPillarsState(),
    });
  },
}));
