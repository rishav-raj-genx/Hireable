import {
  ADMIN_STUDENT_ACCESS_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS,
  isSafeFilterStudentId,
  normalizeStudentDirectoryRows,
  summarizeStudentEntitlements,
  type StudentEntitlementCounts,
} from '@/lib/admin-students';
import type { createSupabaseServiceClient } from '@/lib/supabase-service-server';

type ServiceSupabaseClient = ReturnType<typeof createSupabaseServiceClient>;

const PROFILE_BATCH_SIZE = 1000;
const MAX_PROFILE_BATCHES = 50;
const INTERVIEW_ID_CHUNK_SIZE = 50;
const INTERVIEW_BATCH_SIZE = 1000;
const MAX_INTERVIEW_BATCHES_PER_CHUNK = 20;

export interface FetchStudentProfilesResult {
  rows: unknown[];
  error: string | null;
}

export interface FetchStudentInterviewsResult {
  rows: unknown[];
  error: string | null;
}

export interface StudentEntitlementOverviewResult {
  counts: StudentEntitlementCounts | null;
  error: string | null;
}

function readRowId(row: unknown): string | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
  const id = (row as Record<string, unknown>).id;
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  return trimmed && isSafeFilterStudentId(trimmed) ? trimmed : null;
}

export async function fetchAllMatchingStudentProfiles(
  serviceClient: ServiceSupabaseClient,
  columns: string,
  options?: {
    orFilter?: string | null;
    orderColumn?: 'display_name' | 'created_at' | 'updated_at';
    ascending?: boolean;
  },
): Promise<FetchStudentProfilesResult> {
  const allRows: unknown[] = [];

  try {
    for (let batch = 0; batch < MAX_PROFILE_BATCHES; batch += 1) {
      const from = batch * PROFILE_BATCH_SIZE;
      const to = from + PROFILE_BATCH_SIZE - 1;
      let query = serviceClient
        .from('profiles')
        .select(columns)
        .eq('role', 'student');

      if (options?.orFilter) {
        query = query.or(options.orFilter);
      }

      if (options?.orderColumn) {
        query = query.order(options.orderColumn, {
          ascending: options.ascending ?? true,
          nullsFirst: false,
        });
      }

      const { data, error } = await query
        .order('id', { ascending: true })
        .range(from, to);

      if (error) {
        console.error('Admin Student Entitlement Profiles Error:', error);
        return { rows: [], error: 'Student profiles could not be loaded.' };
      }

      const batchRows = Array.isArray(data) ? (data as unknown[]) : [];
      allRows.push(...batchRows);

      if (batchRows.length < PROFILE_BATCH_SIZE) {
        return { rows: allRows, error: null };
      }
    }

    return {
      rows: [],
      error: 'Student directory exceeded the safe loading limit. Narrow your search to continue.',
    };
  } catch (err: unknown) {
    console.error('Admin Student Entitlement Profiles Error:', err);
    return { rows: [], error: 'Student profiles could not be loaded.' };
  }
}

export async function fetchInterviewsForStudentIds(
  serviceClient: ServiceSupabaseClient,
  studentIds: ReadonlyArray<string>,
): Promise<FetchStudentInterviewsResult> {
  const safeIds = Array.from(
    new Set(studentIds.map((id) => id.trim()).filter((id) => id && isSafeFilterStudentId(id))),
  );
  if (safeIds.length === 0) {
    return { rows: [], error: null };
  }

  const allInterviews: unknown[] = [];
  const seenIds = new Set<string>();

  try {
    for (let offset = 0; offset < safeIds.length; offset += INTERVIEW_ID_CHUNK_SIZE) {
      const chunk = safeIds.slice(offset, offset + INTERVIEW_ID_CHUNK_SIZE);
      const inList = chunk.join(',');
      let chunkDone = false;

      for (let batch = 0; batch < MAX_INTERVIEW_BATCHES_PER_CHUNK; batch += 1) {
        const from = batch * INTERVIEW_BATCH_SIZE;
        const to = from + INTERVIEW_BATCH_SIZE - 1;
        const { data, error } = await serviceClient
          .from('interview_sessions')
          .select(ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS)
          .or(`student_id.in.(${inList}),user_id.in.(${inList})`)
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.error('Admin Student Interviews Chunk Fetch Error:', error);
          return { rows: [], error: 'Interview counts could not be loaded.' };
        }

        const rows = Array.isArray(data) ? (data as unknown[]) : [];
        for (const row of rows) {
          const id = readRowId(row);
          if (id) {
            if (seenIds.has(id)) continue;
            seenIds.add(id);
          }
          allInterviews.push(row);
        }

        if (rows.length < INTERVIEW_BATCH_SIZE) {
          chunkDone = true;
          break;
        }
      }

      if (!chunkDone) {
        return {
          rows: [],
          error: 'Interview counts exceeded the safe loading limit.',
        };
      }
    }
    return { rows: allInterviews, error: null };
  } catch (err: unknown) {
    console.error('Admin Student Interviews Chunk Fetch Error:', err);
    return { rows: [], error: 'Interview counts could not be loaded.' };
  }
}

export async function loadStudentEntitlementOverview(
  serviceClient: ServiceSupabaseClient,
  verifiedAt: string,
): Promise<StudentEntitlementOverviewResult> {
  const profilesRes = await fetchAllMatchingStudentProfiles(
    serviceClient,
    ADMIN_STUDENT_ACCESS_COLUMNS,
  );
  if (profilesRes.error) {
    return {
      counts: null,
      error: 'Trial and access summary could not be loaded.',
    };
  }

  const studentIds = profilesRes.rows.flatMap((row) => {
    const id = readRowId(row);
    return id ? [id] : [];
  });
  if (studentIds.length === 0) {
    return {
      counts: summarizeStudentEntitlements([], verifiedAt),
      error: null,
    };
  }

  const interviewsRes = await fetchInterviewsForStudentIds(serviceClient, studentIds);
  if (interviewsRes.error) {
    return {
      counts: null,
      error: 'Interview usage could not be loaded. Trial counts are unavailable.',
    };
  }

  const directoryRows = normalizeStudentDirectoryRows(
    profilesRes.rows,
    [],
    interviewsRes.rows,
    { interviewsError: null, verifiedAt },
  );
  return {
    counts: summarizeStudentEntitlements(
      directoryRows.map((row) => row.entitlement),
      verifiedAt,
    ),
    error: null,
  };
}
