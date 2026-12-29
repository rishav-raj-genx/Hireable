import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildInterviewResultStorageKey,
  buildRound2StorageKeys,
  persistRound2Summary,
  readRound2Summary,
} from '@/lib/coding-ide';
import { clearUserBrowserState } from '@/lib/client-cleanup';
import { useApplicationStore } from '@/stores/application-store';
import { useAuthStore } from '@/stores/auth-store';
import { useJobStore } from '@/stores/job-store';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';
import { useProfileStore } from '@/stores/profile-store';

const hoisted = vi.hoisted(() => ({
  signOut: vi.fn(),
  signInWithPassword: vi.fn(),
  clearPendingSignup: vi.fn(),
}));

vi.mock('@/lib/signup-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/signup-draft')>();
  return {
    ...actual,
    clearPendingSignup: hoisted.clearPendingSignup,
  };
});

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      signOut: hoisted.signOut,
      signInWithPassword: hoisted.signInWithPassword,
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(),
    },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
      upsert: async () => ({ error: null }),
      update: () => ({ eq: async () => ({ error: null }) }),
    })),
  },
}));

describe('Issue #16: sign-out cleanup and cross-account browser cache isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.cookie = 'hireable_tour_student-a=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    document.cookie = 'hireable_tour_student-b=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    hoisted.signOut.mockResolvedValue({ error: null });
    hoisted.clearPendingSignup.mockResolvedValue(undefined);
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: { open: vi.fn() },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clears all user-scoped localStorage, sessionStorage, cookies, IndexedDB draft PDFs, and Zustand stores on signOut', async () => {
    const r2A = buildRound2StorageKeys('student-a');
    window.localStorage.setItem('msot-v1-applications', JSON.stringify([{ id: 'app-1', userId: 'student-a' }]));
    window.localStorage.setItem('msot-v1-jobs', JSON.stringify([{ id: 'job-1' }]));
    window.localStorage.setItem('msot-v1-livekit-current-interview', JSON.stringify({ interviewId: 'intv_a' }));
    window.localStorage.setItem('msot-v1-interview-sessions', JSON.stringify([{ id: 'sess-a', userId: 'student-a' }]));
    window.localStorage.setItem('interview_result_demo', JSON.stringify({ finalScore: 91 }));
    window.localStorage.setItem(`msot-v1-${buildInterviewResultStorageKey('student-a', 'intv_a')}`, JSON.stringify({ finalScore: 88 }));
    window.localStorage.setItem('interview_round2_completed', 'true');
    window.localStorage.setItem('interview_round2_evaluations', '{"two_sum":{"overall_score":95}}');
    window.localStorage.setItem('interview_round2_average_score', '95');
    window.localStorage.setItem(r2A.completed, 'true');
    window.localStorage.setItem(r2A.evaluations, '{"two_sum":{"overall_score":80}}');
    window.localStorage.setItem(r2A.averageScore, '80');
    window.localStorage.setItem('hireable:pending-signup', JSON.stringify({ email: 'a@example.com' }));
    window.localStorage.setItem('hireable_coding_ide_v1:draft:student-a:two_sum:javascript', 'const a = 1;');
    window.sessionStorage.setItem('interview_result_demo', JSON.stringify({ finalScore: 91 }));
    window.sessionStorage.setItem(r2A.completed, 'true');
    document.cookie = 'hireable_tour_student-a=completed; path=/; SameSite=Lax';

    useAuthStore.setState({
      user: {
        id: 'student-a',
        email: 'a@example.com',
        displayName: 'Student A',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
      isGuest: false,
      isPreview: false,
    });
    useProfileStore.setState({
      profile: {
        id: 'student-a',
        email: 'a@example.com',
        displayName: 'Student A',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
    });
    useApplicationStore.setState({
      applications: [
        {
          id: 'app-1',
          userId: 'student-a',
          company: 'Acme',
          jobTitle: 'SWE',
          status: 'applied',
          applicationDate: '2026-12-29T00:00:00.000Z',
          createdAt: '2026-12-29T00:00:00.000Z',
        },
      ],
      isHydrated: true,
    });
    useJobStore.setState({
      jobs: [
        {
          id: 'job-1',
          title: 'SWE',
          company: 'Acme',
          location: 'Remote',
          employmentType: 'full_time',
          description: '',
          requiredSkills: [],
          applicationUrl: 'https://example.com',
          status: 'published',
          createdAt: '',
          updatedAt: '',
        },
      ],
      isHydrated: true,
    });
    useLiveKitInterviewStore.setState({
      currentInterview: {
        interviewId: 'intv_a',
        roomName: 'room_a',
        targetRole: 'SWE',
        durationMinutes: 15,
        serverUrl: 'wss://livekit.example',
        token: '',
        status: 'completed',
        currentQuestion: null,
        transcripts: [],
        results: null,
        startedAt: null,
        completedAt: null,
        createdAt: '',
      },
    });

    await useAuthStore.getState().signOut();

    expect(window.localStorage.getItem('msot-v1-applications')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-jobs')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-livekit-current-interview')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-interview-sessions')).toBeNull();
    expect(window.localStorage.getItem('interview_result_demo')).toBeNull();
    expect(window.localStorage.getItem(`msot-v1-${buildInterviewResultStorageKey('student-a', 'intv_a')}`)).toBeNull();
    expect(window.localStorage.getItem('interview_round2_completed')).toBeNull();
    expect(window.localStorage.getItem('interview_round2_evaluations')).toBeNull();
    expect(window.localStorage.getItem('interview_round2_average_score')).toBeNull();
    expect(window.localStorage.getItem(r2A.completed)).toBeNull();
    expect(window.localStorage.getItem(r2A.evaluations)).toBeNull();
    expect(window.localStorage.getItem(r2A.averageScore)).toBeNull();
    expect(window.localStorage.getItem('hireable:pending-signup')).toBeNull();
    expect(window.localStorage.getItem('hireable_coding_ide_v1:draft:student-a:two_sum:javascript')).toBeNull();
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain('hireable_tour_student-a=completed');
    expect(hoisted.clearPendingSignup).toHaveBeenCalledTimes(1);

    expect(useAuthStore.getState().user).toBeNull();
    expect(useProfileStore.getState().profile).toBeNull();
    expect(useApplicationStore.getState().applications).toEqual([]);
    expect(useJobStore.getState().jobs).toEqual([]);
    expect(useLiveKitInterviewStore.getState().currentInterview).toBeNull();
  });

  it('scopes Round 2 summaries and interview result keys per user and isolates Student B from Student A', () => {
    persistRound2Summary({ two_sum: { overall_score: 92, title: 'Two Sum' } }, 92, 'student-a');

    // Never writes unscoped global Round 2 keys
    expect(window.localStorage.getItem('interview_round2_completed')).toBeNull();
    expect(window.localStorage.getItem('interview_round2_evaluations')).toBeNull();
    expect(window.localStorage.getItem('interview_round2_average_score')).toBeNull();

    // Student A reads Student A's summary
    expect(readRound2Summary('student-a')).toEqual({
      completed: true,
      evaluations: { two_sum: { overall_score: 92, title: 'Two Sum' } },
      averageScore: 92,
    });

    // Student B and signed-out callers cannot read Student A's summary
    expect(readRound2Summary('student-b')).toEqual({
      completed: false,
      evaluations: null,
      averageScore: null,
    });
    expect(readRound2Summary(undefined)).toEqual({
      completed: false,
      evaluations: null,
      averageScore: null,
    });

    // Omitting userId never writes unscoped keys
    persistRound2Summary({ two_sum: { overall_score: 50 } }, 50, null);
    expect(window.localStorage.getItem('interview_round2_completed')).toBeNull();

    // Scoped result keys differ across users
    expect(buildInterviewResultStorageKey('student-a', 'intv_1')).not.toBe(
      buildInterviewResultStorageKey('student-b', 'intv_1'),
    );

    // LiveKit store setResults only writes scoped keys when userId is provided
    useLiveKitInterviewStore.setState({
      currentInterview: {
        interviewId: 'intv_scoped',
        roomName: 'room_scoped',
        targetRole: 'SWE',
        durationMinutes: 15,
        serverUrl: 'wss://livekit.example',
        token: '',
        status: 'active',
        currentQuestion: null,
        transcripts: [],
        results: null,
        startedAt: null,
        completedAt: null,
        createdAt: '',
      },
    });
    useLiveKitInterviewStore.getState().setResults(
      { overallReadinessDelta: 1, finalScore: 84, summary: 'Good', categoryScores: [], suggestedFixes: [], timestamp: 1 },
      'student-a',
    );
    expect(window.localStorage.getItem(`msot-v1-${buildInterviewResultStorageKey('student-a', 'intv_scoped')}`)).not.toBeNull();
    expect(window.localStorage.getItem('msot-v1-interview_result_intv_scoped')).toBeNull();
  });

  it('does not throw or abort signOut when localStorage or IndexedDB are blocked', async () => {
    hoisted.clearPendingSignup.mockRejectedValueOnce(new Error('IndexedDB blocked'));
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('SecurityError', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new DOMException('SecurityError', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'clear').mockImplementation(() => {
      throw new DOMException('SecurityError', 'SecurityError');
    });

    await expect(clearUserBrowserState('student-a')).resolves.toBeUndefined();

    useAuthStore.setState({
      user: {
        id: 'student-a',
        email: 'a@example.com',
        displayName: 'Student A',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
      isGuest: false,
    });
    await expect(useAuthStore.getState().signOut()).resolves.toBeUndefined();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isGuest).toBe(true);
  });

  it('clears Student A cached state when signing in directly as Student B', async () => {
    const r2A = buildRound2StorageKeys('student-a');
    window.localStorage.setItem(r2A.completed, 'true');
    window.localStorage.setItem('msot-v1-jobs', '[{"id":"job-a"}]');
    window.localStorage.setItem('interview_result_student-a_intv_a', '{"finalScore":90}');
    useAuthStore.setState({
      user: {
        id: 'student-a',
        email: 'a@example.com',
        displayName: 'Student A',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
      isGuest: false,
      isLoading: false,
    });
    useProfileStore.setState({
      profile: {
        id: 'student-a',
        email: 'a@example.com',
        displayName: 'Student A',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
    });
    hoisted.signInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'student-b', email: 'b@example.com', user_metadata: { display_name: 'Student B' } } },
      error: null,
    });

    await useAuthStore.getState().signIn('b@example.com', 'password123');

    expect(useAuthStore.getState().user?.id).toBe('student-b');
    expect(useProfileStore.getState().profile).toBeNull();
    expect(window.localStorage.getItem(r2A.completed)).toBeNull();
    expect(window.localStorage.getItem('msot-v1-jobs')).toBeNull();
    expect(window.localStorage.getItem('interview_result_student-a_intv_a')).toBeNull();
  });
});
