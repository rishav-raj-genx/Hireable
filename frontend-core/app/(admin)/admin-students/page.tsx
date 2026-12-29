import { redirect } from 'next/navigation';
import { AdminStudentsDirectory } from '@/components/admin/AdminStudentsDirectory';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  fetchAllMatchingStudentProfiles,
  fetchInterviewsForStudentIds,
  loadStudentEntitlementOverview,
} from '@/lib/admin-entitlements-server';
import {
  ADMIN_STUDENTS_PAGE_SIZE,
  ADMIN_STUDENT_DIRECTORY_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS,
  buildStudentDirectoryHref,
  buildStudentDirectorySearchFilter,
  getStudentDirectorySortOrder,
  isSafeFilterStudentId,
  matchesStudentAccessFilter,
  normalizeStudentDirectoryRows,
  parseStudentDirectoryAccessFilter,
  parseStudentDirectoryPage,
  parseStudentDirectoryQuery,
  parseStudentDirectorySort,
  parseStrictScore,
  type StudentAccessFilter,
  type StudentDirectoryRow,
  type StudentDirectorySort,
  type StudentEntitlementCounts,
} from '@/lib/admin-students';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AdminStudentsPageProps {
  searchParams?: {
    q?: string | string[];
    page?: string | string[];
    sort?: string | string[];
    access?: string | string[];
  };
}

interface DirectoryData {
  students: StudentDirectoryRow[];
  query: string;
  sort: StudentDirectorySort;
  accessFilter: StudentAccessFilter;
  accessCounts: StudentEntitlementCounts | null;
  accessCountsError: string | null;
  page: number;
  pageSize: number;
  totalCount: number | null;
  loadError: string | null;
  readinessError: string | null;
  interviewsError: string | null;
}

function collectStudentIds(rows: ReadonlyArray<unknown>): string[] {
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return [];
    const id = (row as Record<string, unknown>).id;
    return typeof id === 'string' && isSafeFilterStudentId(id.trim()) ? [id.trim()] : [];
  });
}

async function fetchReadinessForStudentIds(
  serviceClient: ReturnType<typeof createSupabaseServiceClient>,
  studentIds: ReadonlyArray<string>,
): Promise<{ data: unknown[]; error: string | null }> {
  if (studentIds.length === 0) return { data: [], error: null };
  try {
    const { data, error } = await serviceClient
      .from('readiness_scores')
      .select(ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS)
      .in('student_id', [...studentIds]);
    if (error) {
      console.error('Admin Student Directory Readiness Error:', error);
      return { data: [], error: 'Readiness summaries could not be loaded.' };
    }
    return { data: Array.isArray(data) ? data : [], error: null };
  } catch (err: unknown) {
    console.error('Admin Student Directory Readiness Error:', err);
    return { data: [], error: 'Readiness summaries could not be loaded.' };
  }
}

function mergeReadinessIntoRows(
  rows: ReadonlyArray<StudentDirectoryRow>,
  readinessData: ReadonlyArray<unknown>,
): StudentDirectoryRow[] {
  const byStudent = new Map<string, { score: number | null; level: string }>();
  for (const item of readinessData) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const studentId = typeof record.student_id === 'string' ? record.student_id.trim() : '';
    if (!studentId) continue;
    byStudent.set(studentId, {
      score: parseStrictScore(record.total_score),
      level: typeof record.readiness_level === 'string' ? record.readiness_level.trim() : '',
    });
  }
  return rows.map((row) => {
    const readiness = byStudent.get(row.id);
    if (!readiness) return row;
    return {
      ...row,
      readinessScore: readiness.score,
      readinessLevel: readiness.level,
    };
  });
}

async function loadStudentDirectory(
  query: string,
  page: number,
  sort: StudentDirectorySort,
  accessFilter: StudentAccessFilter,
): Promise<DirectoryData> {
  const currentHref = buildStudentDirectoryHref({ query, page, sort, access: accessFilter });
  const sessionClient = createServerSessionClient();
  const { data: authData, error: authError } = await sessionClient.auth.getUser();
  if (authError || !authData.user) {
    redirect(`/auth?redirectTo=${encodeURIComponent(currentHref)}`);
  }

  const { data: adminProfile, error: profileError } = await sessionClient
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  const adminProfileValue: unknown = adminProfile;
  if (profileError || !hasAdminRole(adminProfileValue)) {
    redirect('/dashboard');
  }

  const searchFilter = buildStudentDirectorySearchFilter(query);
  if (searchFilter.hasInvalidOnlyQuery) {
    return {
      students: [],
      query,
      sort,
      accessFilter,
      accessCounts: null,
      accessCountsError: null,
      page,
      pageSize: ADMIN_STUDENTS_PAGE_SIZE,
      totalCount: 0,
      loadError: null,
      readinessError: null,
      interviewsError: null,
    };
  }

  const from = (page - 1) * ADMIN_STUDENTS_PAGE_SIZE;
  const to = from + ADMIN_STUDENTS_PAGE_SIZE - 1;
  const sortOrder = getStudentDirectorySortOrder(sort);
  const verifiedAt = new Date().toISOString();

  try {
    const serviceClient = createSupabaseServiceClient();
    const overviewPromise = loadStudentEntitlementOverview(serviceClient, verifiedAt);

    if (accessFilter !== 'all') {
      const [profilesRes, overview] = await Promise.all([
        fetchAllMatchingStudentProfiles(serviceClient, ADMIN_STUDENT_DIRECTORY_COLUMNS, {
          orFilter: searchFilter.orFilter,
          orderColumn: sortOrder.column,
          ascending: sortOrder.ascending,
        }),
        overviewPromise,
      ]);

      if (profilesRes.error) {
        return {
          students: [],
          query,
          sort,
          accessFilter,
          accessCounts: overview.counts,
          accessCountsError: overview.error,
          page,
          pageSize: ADMIN_STUDENTS_PAGE_SIZE,
          totalCount: null,
          loadError: 'Student directory could not be loaded.',
          readinessError: null,
          interviewsError: null,
        };
      }

      const studentIds = collectStudentIds(profilesRes.rows);
      const interviewsRes = await fetchInterviewsForStudentIds(serviceClient, studentIds);
      const normalized = normalizeStudentDirectoryRows(
        profilesRes.rows,
        [],
        interviewsRes.rows,
        { interviewsError: interviewsRes.error, verifiedAt },
      );
      const filtered = normalized.filter((row) =>
        matchesStudentAccessFilter(row.entitlement, accessFilter),
      );
      const pageRows = filtered.slice(from, to + 1);
      const readinessRes = await fetchReadinessForStudentIds(
        serviceClient,
        pageRows.map((row) => row.id),
      );

      return {
        students: mergeReadinessIntoRows(pageRows, readinessRes.data),
        query,
        sort,
        accessFilter,
        accessCounts: overview.counts,
        accessCountsError: overview.error,
        page,
        pageSize: ADMIN_STUDENTS_PAGE_SIZE,
        totalCount: filtered.length,
        loadError: null,
        readinessError: readinessRes.error,
        interviewsError: interviewsRes.error,
      };
    }

    let profilesQuery = serviceClient
      .from('profiles')
      .select(ADMIN_STUDENT_DIRECTORY_COLUMNS, { count: 'exact' })
      .eq('role', 'student');

    if (searchFilter.orFilter) {
      profilesQuery = profilesQuery.or(searchFilter.orFilter);
    }

    const [{ data: profilesData, error: profilesError, count }, overview] = await Promise.all([
      profilesQuery
        .order(sortOrder.column, { ascending: sortOrder.ascending, nullsFirst: false })
        .order('id', { ascending: true })
        .range(from, to),
      overviewPromise,
    ]);

    if (profilesError) {
      console.error('Admin Student Directory Fetch Error:', profilesError);
      return {
        students: [],
        query,
        sort,
        accessFilter,
        accessCounts: overview.counts,
        accessCountsError: overview.error,
        page,
        pageSize: ADMIN_STUDENTS_PAGE_SIZE,
        totalCount: null,
        loadError: 'Student directory could not be loaded.',
        readinessError: null,
        interviewsError: null,
      };
    }

    const rows = Array.isArray(profilesData) ? (profilesData as unknown[]) : [];
    const totalCount = typeof count === 'number' && Number.isFinite(count) ? count : rows.length;
    const studentIds = collectStudentIds(rows);

    if (studentIds.length === 0) {
      return {
        students: normalizeStudentDirectoryRows(rows, [], [], { verifiedAt }),
        query,
        sort,
        accessFilter,
        accessCounts: overview.counts,
        accessCountsError: overview.error,
        page,
        pageSize: ADMIN_STUDENTS_PAGE_SIZE,
        totalCount,
        loadError: null,
        readinessError: null,
        interviewsError: null,
      };
    }

    const inList = studentIds.join(',');
    const [readinessRes, interviewsRes] = await Promise.all([
      fetchReadinessForStudentIds(serviceClient, studentIds),
      (async (): Promise<{ data: unknown[]; error: string | null }> => {
        try {
          const { data, error } = await serviceClient
            .from('interview_sessions')
            .select(ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS)
            .or(`student_id.in.(${inList}),user_id.in.(${inList})`);
          if (error) {
            console.error('Admin Student Directory Interviews Error:', error);
            return { data: [], error: 'Interview counts could not be loaded.' };
          }
          return { data: Array.isArray(data) ? data : [], error: null };
        } catch (err: unknown) {
          console.error('Admin Student Directory Interviews Error:', err);
          return { data: [], error: 'Interview counts could not be loaded.' };
        }
      })(),
    ]);

    return {
      students: normalizeStudentDirectoryRows(rows, readinessRes.data, interviewsRes.data, {
        interviewsError: interviewsRes.error,
        verifiedAt,
      }),
      query,
      sort,
      accessFilter,
      accessCounts: overview.counts,
      accessCountsError: overview.error,
      page,
      pageSize: ADMIN_STUDENTS_PAGE_SIZE,
      totalCount,
      loadError: null,
      readinessError: readinessRes.error,
      interviewsError: interviewsRes.error,
    };
  } catch (err: unknown) {
    console.error('Admin Student Directory Fetch Error:', err);
    return {
      students: [],
      query,
      sort,
      accessFilter,
      accessCounts: null,
      accessCountsError: 'Trial and access summary could not be loaded.',
      page,
      pageSize: ADMIN_STUDENTS_PAGE_SIZE,
      totalCount: null,
      loadError: 'Student directory could not be loaded.',
      readinessError: null,
      interviewsError: null,
    };
  }
}

export default async function AdminStudentsPage({ searchParams }: AdminStudentsPageProps) {
  const query = parseStudentDirectoryQuery(searchParams?.q);
  const page = parseStudentDirectoryPage(searchParams?.page);
  const sort = parseStudentDirectorySort(searchParams?.sort);
  const accessFilter = parseStudentDirectoryAccessFilter(searchParams?.access);
  const data = await loadStudentDirectory(query, page, sort, accessFilter);

  return (
    <AdminStudentsDirectory
      students={data.students}
      query={data.query}
      sort={data.sort}
      accessFilter={data.accessFilter}
      accessCounts={data.accessCounts}
      accessCountsError={data.accessCountsError}
      page={data.page}
      pageSize={data.pageSize}
      totalCount={data.totalCount}
      loadError={data.loadError}
      readinessError={data.readinessError}
      interviewsError={data.interviewsError}
    />
  );
}
