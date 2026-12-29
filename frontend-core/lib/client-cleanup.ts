import { clearPendingSignup } from '@/lib/signup-draft';
import { loadFromStorage, removeFromStorage, saveToStorage } from '@/lib/storage';
import { useApplicationStore } from '@/stores/application-store';
import { useJobStore } from '@/stores/job-store';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';
import { useProfileStore } from '@/stores/profile-store';

const MULTI_USER_ARRAY_KEYS = ['applications', 'interview-sessions'] as const;
const GLOBAL_USER_SCOPED_KEYS = [
  'jobs',
  'livekit-current-interview',
  'interview-setup-draft',
  'notification-read-ids',
  'has_seen_intro',
] as const;

function safeScopeSegment(userId: string): string {
  return userId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
}

function expireCookie(name: string): void {
  document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/; SameSite=Lax`;
}

function clearTourCookies(userId?: string): void {
  if (typeof document === 'undefined') return;
  try {
    const cleanId = userId?.trim();
    if (cleanId) {
      expireCookie(`hireable_tour_${cleanId}`);
      return;
    }

    const rawCookies = document.cookie;
    if (!rawCookies) return;
    for (const part of rawCookies.split(';')) {
      const name = part.split('=')[0]?.trim();
      if (name && name.startsWith('hireable_tour_')) {
        expireCookie(name);
      }
    }
  } catch {
    // Ignore cookie access errors
  }
}

function shouldRemoveLocalKey(storageKey: string, userId?: string): boolean {
  const cleanId = userId?.trim();
  const safeId = cleanId ? safeScopeSegment(cleanId) : '';

  if (storageKey === 'hireable:pending-signup') return true;
  if (storageKey.startsWith('msot-v1-interview_result_')) {
    return !safeId || storageKey.startsWith(`msot-v1-interview_result_${safeId}_`) || !storageKey.slice('msot-v1-interview_result_'.length).includes('_');
  }
  if (storageKey.startsWith('interview_result_')) {
    return !safeId || storageKey.startsWith(`interview_result_${safeId}_`) || storageKey.startsWith('interview_result_intv_') || storageKey.startsWith('interview_result_coding_');
  }
  if (storageKey.startsWith('interview_round2_')) {
    return !safeId
      || storageKey.startsWith(`interview_round2_${safeId}_`)
      || storageKey === 'interview_round2_completed'
      || storageKey === 'interview_round2_evaluations'
      || storageKey === 'interview_round2_average_score';
  }
  if (storageKey.startsWith('msot-v1-interview_round2_')) {
    return !safeId || storageKey.startsWith(`msot-v1-interview_round2_${safeId}_`);
  }
  if (storageKey.startsWith('hireable_coding_ide_v1:')) {
    return !safeId || storageKey.includes(`:${safeId}:`) || storageKey.endsWith(`:${safeId}`);
  }
  if (storageKey.startsWith('round1_completed_')) {
    return !cleanId || storageKey === `round1_completed_${cleanId}`;
  }
  if (storageKey.startsWith('msot-v1-hireable_tour_')) {
    return !cleanId || storageKey === `msot-v1-hireable_tour_${cleanId}`;
  }
  return false;
}

function pruneUserRowsFromStorageArray(key: string, userId?: string): void {
  try {
    if (!userId) {
      removeFromStorage(key);
      return;
    }

    const stored = loadFromStorage<unknown>(key, []);
    if (!Array.isArray(stored)) {
      removeFromStorage(key);
      return;
    }

    const remaining = stored.filter(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' &&
        item !== null &&
        (!('userId' in item) || item.userId !== userId),
    );

    if (remaining.length === 0) {
      removeFromStorage(key);
      return;
    }

    saveToStorage(key, remaining);
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Clears browser caches tied to the departing user while preserving
 * other accounts' offline rows when a userId is provided.
 */
export function clearClientBrowserCaches(userId?: string): void {
  if (typeof window === 'undefined') return;

  for (const key of GLOBAL_USER_SCOPED_KEYS) {
    try {
      removeFromStorage(key);
    } catch {
      // Ignore storage access errors
    }
  }

  for (const key of MULTI_USER_ARRAY_KEYS) {
    pruneUserRowsFromStorageArray(key, userId);
  }

  if (userId) {
    try {
      removeFromStorage(`hireable_tour_${userId}`);
    } catch {
      // Ignore storage access errors
    }
  }

  clearTourCookies(userId);

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const storageKey = window.localStorage.key(i);
      if (!storageKey) continue;
      if (shouldRemoveLocalKey(storageKey, userId)) {
        keysToRemove.push(storageKey);
      }
    }
    for (const storageKey of keysToRemove) {
      window.localStorage.removeItem(storageKey);
    }
    window.localStorage.removeItem('hireable:pending-signup');
  } catch {
    // Ignore storage access errors
  }

  try {
    window.sessionStorage.clear();
  } catch {
    // Ignore storage access errors
  }
}

async function clearPendingSignupDocumentsSafely(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    // Guard property access itself because blocked environments can throw synchronously on window.indexedDB.
    if (!window.indexedDB) return;
    await clearPendingSignup();
  } catch {
    // Ignore blocked or unavailable IndexedDB / storage errors so sign-out always completes.
  }
}

function resetUserStoresSafely(): void {
  const resets = [
    () => useProfileStore.getState().reset(),
    () => useApplicationStore.getState().reset(),
    () => useJobStore.getState().reset(),
    () => useLiveKitInterviewStore.getState().reset(),
  ];
  for (const reset of resets) {
    try {
      reset();
    } catch {
      // Ignore store reset errors during sign-out cleanup
    }
  }
}

/**
 * Full sign-out / account-switch cleanup: wipes all user-scoped localStorage
 * (including applications, jobs, interview results, Round 2 evaluations, and
 * pending signup drafts), sessionStorage, tour cookies, IndexedDB draft PDFs,
 * and in-memory user-scoped Zustand stores without throwing.
 */
export async function clearUserBrowserState(userId?: string): Promise<void> {
  resetUserStoresSafely();

  if (typeof window !== 'undefined') {
    // Clear all localStorage caches on sign-out/switch (do not retain prior user's offline rows).
    clearClientBrowserCaches();
    // Ensure scoped tour cookie is cleared even if document.cookie filtering runs with userId.
    if (userId) {
      clearTourCookies(userId);
    }
  }

  await clearPendingSignupDocumentsSafely();
}
