import { loadFromStorage, removeFromStorage, saveToStorage } from '@/lib/storage';

const MULTI_USER_ARRAY_KEYS = ['applications', 'interview-sessions'] as const;
const GLOBAL_USER_SCOPED_KEYS = [
  'jobs',
  'livekit-current-interview',
  'notification-read-ids',
  'has_seen_intro',
] as const;

function pruneUserRowsFromStorageArray(key: string, userId?: string): void {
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
}

/**
 * Clears browser caches tied to the departing user while preserving
 * other accounts' offline rows when a userId is provided.
 */
export function clearClientBrowserCaches(userId?: string): void {
  if (typeof window === 'undefined') return;

  for (const key of GLOBAL_USER_SCOPED_KEYS) {
    removeFromStorage(key);
  }

  for (const key of MULTI_USER_ARRAY_KEYS) {
    pruneUserRowsFromStorageArray(key, userId);
  }

  if (userId) {
    removeFromStorage(`hireable_tour_${userId}`);
  }

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const storageKey = window.localStorage.key(i);
      if (!storageKey) continue;
      if (
        storageKey.startsWith('msot-v1-interview_result_') ||
        (!userId && storageKey.startsWith('msot-v1-hireable_tour_'))
      ) {
        keysToRemove.push(storageKey);
      }
    }
    for (const storageKey of keysToRemove) {
      window.localStorage.removeItem(storageKey);
    }
    window.localStorage.removeItem('hireable:pending-signup');
  } catch {
    // ignore storage access errors
  }

  try {
    window.sessionStorage.clear();
  } catch {
    // ignore storage access errors
  }
}
