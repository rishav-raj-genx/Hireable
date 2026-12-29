'use client';

import { create } from 'zustand';
import type {
  CompanyType,
  Difficulty,
  ExperienceLevel,
  LiveKitResultsPayload,
  LiveKitTranscriptEntry,
  LiveKitQuestionPayload,
  RoundFormat,
} from '@/types';
import { buildInterviewResultStorageKey } from '@/lib/coding-ide';
import {
  INTERVIEW_SETUP_DRAFT_KEY,
  type InterviewSetupDraft,
} from '@/lib/interview-config';
import { loadFromStorage, removeFromStorage, saveToStorage } from '@/lib/storage';

export type LiveKitInterviewStatus =
  | 'idle'
  | 'requesting'
  | 'connecting'
  | 'active'
  | 'paused'
  | 'completed'
  | 'abandoned'
  | 'error';

export interface InterviewSetupMetadata {
  targetCompany?: string;
  companyType?: CompanyType;
  experienceLevel?: ExperienceLevel;
  difficulty?: Difficulty;
  customInstructions?: string;
  jobDescription?: string;
  jobId?: string;
  roundFormat?: RoundFormat;
  includeCoding?: boolean;
}

export interface LiveKitInterviewRecord extends InterviewSetupMetadata {
  interviewId: string;
  roomName: string;
  targetRole: string;
  topics?: string[];
  durationMinutes: number;
  serverUrl: string;
  token: string;
  status: LiveKitInterviewStatus;
  currentQuestion: LiveKitQuestionPayload | null;
  transcripts: LiveKitTranscriptEntry[];
  draftAnswer?: string;
  results: LiveKitResultsPayload | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  mode?: 'voice' | 'text';
  provider?: 'cloud_api' | 'ollama_local';
}

interface LiveKitInterviewState {
  currentInterview: LiveKitInterviewRecord | null;
  setupDraft: InterviewSetupDraft | null;
  isHydrated: boolean;
  isCreating: boolean;
  createError: string | null;

  startInterview: (
    interviewId: string,
    roomName: string,
    targetRole: string,
    serverUrl: string,
    token: string,
    durationMinutes: number,
    topics?: string[],
    mode?: 'voice' | 'text',
    provider?: 'cloud_api' | 'ollama_local',
    metadata?: InterviewSetupMetadata
  ) => void;
  saveSetupDraft: (draft: InterviewSetupDraft) => void;
  clearSetupDraft: () => void;
  setCreating: (creating: boolean) => void;
  setCreateError: (error: string | null) => void;
  updateCurrentQuestion: (question: LiveKitQuestionPayload | null) => void;
  updateDraftAnswer: (draftAnswer: string) => void;
  updateSessionConnection: (serverUrl: string, token: string, roomName?: string) => void;
  addTranscript: (entry: LiveKitTranscriptEntry) => void;
  setResults: (results: LiveKitResultsPayload, userId?: string) => void;
  setStatus: (status: LiveKitInterviewStatus) => void;
  completeInterview: () => void;
  abandonInterview: () => void;
  reset: () => void;
  hydrate: () => void;
}

function persistState(record: LiveKitInterviewRecord | null) {
  if (!record || record.status === 'abandoned') {
    removeFromStorage('livekit-current-interview');
    return;
  }
  // Never persist LiveKit access tokens in localStorage; minimize transcript retention
  const { token: _token, ...safeRecord } = record;
  saveToStorage('livekit-current-interview', {
    ...safeRecord,
    token: '', // Keep token strictly in memory
    transcripts: record.transcripts.slice(-30),
  });
}

function loadStored(): LiveKitInterviewRecord | null {
  const stored = loadFromStorage<LiveKitInterviewRecord | null>('livekit-current-interview', null);
  if (!stored) return null;
  // Ensure token is empty on hydration from storage
  return { ...stored, token: '' };
}

export const useLiveKitInterviewStore = create<LiveKitInterviewState>((set, get) => ({
  currentInterview: null,
  setupDraft: null,
  isHydrated: false,
  isCreating: false,
  createError: null,

  hydrate: () => {
    const stored = loadStored();
    const setupDraft = loadFromStorage<InterviewSetupDraft | null>(INTERVIEW_SETUP_DRAFT_KEY, null);
    if (stored && (stored.status === 'active' || stored.status === 'connecting' || stored.status === 'paused')) {
      // Preserve in-progress session state for reconnect/resume while keeping access tokens out of localStorage
      set({
        currentInterview: {
          ...stored,
          status: stored.status === 'active' ? 'paused' : stored.status,
          token: '',
        },
        setupDraft,
        isHydrated: true,
      });
    } else {
      set({ currentInterview: stored, setupDraft, isHydrated: true });
    }
  },

  saveSetupDraft: (draft: InterviewSetupDraft) => {
    saveToStorage(INTERVIEW_SETUP_DRAFT_KEY, draft);
    set({ setupDraft: draft });
  },

  clearSetupDraft: () => {
    saveToStorage(INTERVIEW_SETUP_DRAFT_KEY, null);
    set({ setupDraft: null });
  },

  setCreating: (creating: boolean) => set({ isCreating: creating }),
  setCreateError: (error: string | null) => set({ createError: error }),

  startInterview: (
    interviewId: string,
    roomName: string,
    targetRole: string,
    serverUrl: string,
    token: string,
    durationMinutes: number,
    topics?: string[],
    mode?: 'voice' | 'text',
    provider?: 'cloud_api' | 'ollama_local',
    metadata?: InterviewSetupMetadata
  ) => {
    const record: LiveKitInterviewRecord = {
      interviewId,
      roomName,
      targetRole,
      topics,
      durationMinutes,
      serverUrl,
      token,
      mode: mode || 'voice',
      provider: provider || 'cloud_api',
      targetCompany: metadata?.targetCompany,
      companyType: metadata?.companyType,
      experienceLevel: metadata?.experienceLevel,
      difficulty: metadata?.difficulty,
      customInstructions: metadata?.customInstructions,
      jobDescription: metadata?.jobDescription,
      jobId: metadata?.jobId,
      roundFormat: metadata?.roundFormat,
      includeCoding: metadata?.includeCoding,
      status: 'connecting',
      currentQuestion: null,
      transcripts: [],
      draftAnswer: '',
      results: null,
      startedAt: new Date().toISOString(),
      completedAt: null,
      createdAt: new Date().toISOString(),
    };
    persistState(record);
    set({ currentInterview: record, createError: null });
  },

  updateCurrentQuestion: (question: LiveKitQuestionPayload | null) => {
    const current = get().currentInterview;
    if (!current) return;
    const updated = { ...current, currentQuestion: question, status: 'active' as const };
    persistState(updated);
    set({ currentInterview: updated });
  },

  updateDraftAnswer: (draftAnswer: string) => {
    const current = get().currentInterview;
    if (!current || current.draftAnswer === draftAnswer) return;
    const updated = { ...current, draftAnswer };
    persistState(updated);
    set({ currentInterview: updated });
  },

  updateSessionConnection: (serverUrl: string, token: string, roomName?: string) => {
    const current = get().currentInterview;
    if (!current) return;
    const updated: LiveKitInterviewRecord = {
      ...current,
      serverUrl,
      token,
      roomName: roomName || current.roomName,
    };
    persistState(updated);
    set({ currentInterview: updated, createError: null });
  },

  addTranscript: (entry: LiveKitTranscriptEntry) => {
    const current = get().currentInterview;
    if (!current) return;
    const existingIndex = current.transcripts.findIndex((item) => item.id === entry.id);
    const transcripts = [...current.transcripts];
    if (existingIndex === -1) {
      transcripts.push(entry);
    } else {
      transcripts[existingIndex] = entry;
    }
    const updated = {
      ...current,
      transcripts,
    };
    persistState(updated);
    set({ currentInterview: updated });
  },

  setResults: (results: LiveKitResultsPayload, userId?: string) => {
    const current = get().currentInterview;
    const fallbackRecord: LiveKitInterviewRecord = {
      interviewId: '',
      roomName: '',
      targetRole: 'Software Engineer',
      durationMinutes: 15,
      serverUrl: '',
      token: '',
      status: 'completed',
      currentQuestion: null,
      transcripts: [],
      results,
      startedAt: null,
      completedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    const updated: LiveKitInterviewRecord = {
      ...(current || fallbackRecord),
      token: '', // clear token from memory
      results,
      status: 'completed' as const,
      completedAt: new Date().toISOString(),
    };
    persistState(updated);
    const cleanUserId = userId?.trim();
    if (updated.interviewId && cleanUserId) {
      saveToStorage(buildInterviewResultStorageKey(cleanUserId, updated.interviewId), results);
    }
    set({ currentInterview: updated });
  },

  setStatus: (status: LiveKitInterviewStatus) => {
    const current = get().currentInterview;
    if (!current) return;
    const updated = { ...current, status };
    if (status === 'completed' || status === 'abandoned' || status === 'error') {
      persistState(null);
    } else {
      persistState(updated);
    }
    set({ currentInterview: updated });
  },

  completeInterview: () => {
    const current = get().currentInterview;
    if (!current) return;
    const updated = {
      ...current,
      token: '',
      status: 'completed' as const,
      completedAt: new Date().toISOString(),
    };
    persistState(null); // Clear from browser storage
    set({ currentInterview: updated });
  },

  abandonInterview: () => {
    const current = get().currentInterview;
    if (!current) return;
    const updated = { ...current, token: '', status: 'abandoned' as const };
    persistState(null); // Clear from browser storage
    set({ currentInterview: updated });
  },

  reset: () => {
    persistState(null);
    set({ currentInterview: null, createError: null, isCreating: false });
  },
}));
