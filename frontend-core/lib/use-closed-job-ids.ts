'use client';

import { useEffect, useState } from 'react';
import { isClosedPostingStatus } from '@/lib/applications';
import { isSupabaseConfigured, supabase } from '@/lib/supabase-client';
import type { JobApplication, JobPosting } from '@/types';

export function useClosedJobIds(
  applications: JobApplication[],
  knownJobs?: JobPosting[],
): ReadonlySet<string> {
  const [closedIds, setClosedIds] = useState<ReadonlySet<string>>(() => new Set());

  const linkedJobKey = Array.from(
    new Set(
      applications
        .map((app) => app.jobId?.trim())
        .filter((id): id is string => Boolean(id)),
    ),
  )
    .sort()
    .join(',');

  const knownClosedKey = (knownJobs ?? [])
    .filter((job) => isClosedPostingStatus(job.status))
    .map((job) => job.id)
    .sort()
    .join(',');

  useEffect(() => {
    const ids = linkedJobKey ? linkedJobKey.split(',') : [];
    const nextClosed = new Set<string>(knownClosedKey ? knownClosedKey.split(',') : []);

    if (ids.length === 0 || !isSupabaseConfigured) {
      setClosedIds((prev) => {
        if (prev.size === nextClosed.size && Array.from(nextClosed).every((id) => prev.has(id))) {
          return prev;
        }
        return nextClosed;
      });
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('discovered_jobs')
          .select('id, publication_status')
          .in('id', ids);
        if (!cancelled && !error && Array.isArray(data)) {
          for (const row of data) {
            if (
              typeof row === 'object' &&
              row !== null &&
              'id' in row &&
              typeof row.id === 'string' &&
              'publication_status' in row &&
              isClosedPostingStatus(row.publication_status)
            ) {
              nextClosed.add(row.id);
            }
          }
        }
        if (!cancelled) {
          setClosedIds((prev) => {
            if (prev.size === nextClosed.size && Array.from(nextClosed).every((id) => prev.has(id))) {
              return prev;
            }
            return new Set(nextClosed);
          });
        }
      } catch {
        if (!cancelled) {
          setClosedIds((prev) => {
            if (prev.size === nextClosed.size && Array.from(nextClosed).every((id) => prev.has(id))) {
              return prev;
            }
            return nextClosed;
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [knownClosedKey, linkedJobKey]);

  return closedIds;
}
