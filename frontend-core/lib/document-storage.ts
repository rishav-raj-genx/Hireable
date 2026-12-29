export const DOCUMENT_STORAGE_BUCKETS = ['candidate-documents', 'resumes'] as const;
export const ACCOUNT_STORAGE_BUCKETS = [
  'candidate-documents',
  'resumes',
  'interview_recordings',
] as const;

export interface StorageErrorLike {
  message?: string;
  statusCode?: string | number;
  status?: number;
}

export interface StorageRemoveResult {
  error: StorageErrorLike | null;
}

export interface StorageListItem {
  name: string;
  id?: string | null;
}

export interface StorageListResult {
  data: StorageListItem[] | null;
  error: StorageErrorLike | null;
}

export interface StorageBucketClient {
  remove: (paths: string[]) => Promise<StorageRemoveResult>;
  list?: (
    path?: string,
    options?: { limit?: number; offset?: number; sortBy?: { column: string; order: string } },
  ) => Promise<StorageListResult>;
}

export interface StorageClientLike {
  from: (bucket: string) => StorageBucketClient;
}

export function isBucketNotFoundError(error: StorageErrorLike | null | undefined): boolean {
  if (!error) return false;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('bucket not found') ||
    message.includes('nosuchbucket') ||
    String(error.statusCode ?? error.status ?? '') === '404'
  );
}

export function stripKnownBucketPrefix(path: string): string {
  const trimmed = path.trim().replace(/^\/+/, '');
  for (const bucket of ACCOUNT_STORAGE_BUCKETS) {
    if (trimmed.startsWith(`${bucket}/`)) {
      return trimmed.slice(bucket.length + 1);
    }
  }
  return trimmed;
}

export async function removeDocumentFromBuckets(
  storage: StorageClientLike,
  rawPath: string,
): Promise<{ error: string | null }> {
  const path = stripKnownBucketPrefix(rawPath);
  if (!path) {
    return { error: 'Document path is empty.' };
  }

  const errors: string[] = [];
  let bucketNotFoundCount = 0;

  for (const bucket of DOCUMENT_STORAGE_BUCKETS) {
    try {
      const { error } = await storage.from(bucket).remove([path]);
      if (!error) continue;
      if (isBucketNotFoundError(error)) {
        bucketNotFoundCount += 1;
        continue;
      }
      errors.push(error.message?.trim() || `Failed to remove document from ${bucket}.`);
    } catch (err: unknown) {
      errors.push(
        err instanceof Error ? err.message : `Failed to remove document from ${bucket}.`,
      );
    }
  }

  if (errors.length > 0) {
    return { error: errors.join('; ') };
  }
  if (bucketNotFoundCount === DOCUMENT_STORAGE_BUCKETS.length) {
    return { error: 'Document storage buckets were not found.' };
  }
  return { error: null };
}

const LIST_PAGE_SIZE = 100;
const REMOVE_CHUNK_SIZE = 100;

async function listObjectsRecursively(
  bucketClient: StorageBucketClient,
  prefix: string,
): Promise<{ paths: string[]; error: StorageErrorLike | null }> {
  if (!bucketClient.list) {
    return { paths: [], error: { message: 'Storage list API unavailable.' } };
  }

  const paths: string[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await bucketClient.list(prefix, {
      limit: LIST_PAGE_SIZE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });

    if (error) {
      return { paths: [], error };
    }

    const items = data ?? [];
    for (const item of items) {
      if (!item.name) continue;
      const fullPath = `${prefix}/${item.name}`;
      if (item.id === null) {
        const nested = await listObjectsRecursively(bucketClient, fullPath);
        if (nested.error) return { paths: [], error: nested.error };
        paths.push(...nested.paths);
      } else {
        paths.push(fullPath);
      }
    }

    if (items.length < LIST_PAGE_SIZE) break;
    offset += LIST_PAGE_SIZE;
  }

  return { paths, error: null };
}

export async function purgeUserStorageObjects(
  storage: StorageClientLike,
  userId: string,
  extraDocumentPaths: readonly string[] = [],
): Promise<{ removedCount: number; skippedBuckets: string[]; error: string | null }> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    return { removedCount: 0, skippedBuckets: [], error: 'User ID is required for storage purge.' };
  }

  const scopedDocumentExtras = extraDocumentPaths
    .map(stripKnownBucketPrefix)
    .filter((p) => p.startsWith(`${cleanUserId}/`));

  let removedCount = 0;
  const skippedBuckets: string[] = [];

  for (const bucket of ACCOUNT_STORAGE_BUCKETS) {
    const bucketClient = storage.from(bucket);
    const listed = await listObjectsRecursively(bucketClient, cleanUserId);

    if (listed.error) {
      if (isBucketNotFoundError(listed.error)) {
        skippedBuckets.push(bucket);
        continue;
      }
      return {
        removedCount,
        skippedBuckets,
        error: `Failed to list objects in ${bucket}: ${listed.error.message || 'unknown error'}`,
      };
    }

    const isDocumentBucket = (DOCUMENT_STORAGE_BUCKETS as readonly string[]).includes(bucket);
    const candidatePaths = Array.from(
      new Set(isDocumentBucket ? [...listed.paths, ...scopedDocumentExtras] : listed.paths),
    );
    if (candidatePaths.length === 0) continue;

    for (let i = 0; i < candidatePaths.length; i += REMOVE_CHUNK_SIZE) {
      const chunk = candidatePaths.slice(i, i + REMOVE_CHUNK_SIZE);
      const { error: removeError } = await bucketClient.remove(chunk);
      if (removeError) {
        if (isBucketNotFoundError(removeError)) {
          skippedBuckets.push(bucket);
          break;
        }
        return {
          removedCount,
          skippedBuckets,
          error: `Failed to remove objects from ${bucket}: ${removeError.message || 'unknown error'}`,
        };
      }
      removedCount += chunk.length;
    }
  }

  return { removedCount, skippedBuckets, error: null };
}
