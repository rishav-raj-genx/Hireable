import { redirect } from 'next/navigation';
import { AdminStudentsDirectory } from '@/components/admin/AdminStudentsDirectory';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  ADMIN_STUDENTS_PAGE_SIZE,
  ADMIN_STUDENT_DIRECTORY_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_INTERVIEW_COLUMNS,
  ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS,
  buildStudentDirectoryHref,
  buildStudentDirectorySearchFilter,
  getStudentDirectorySortOrder,
  isSafeFilterStudentId,
  normalizeStudentDirectoryRows,
  parseStudentDirectoryPage,
  parseStudentDirectoryQuery,
  parseStudentDirectorySort,
  type StudentDirectoryRow,
  type StudentDirectorySort,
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
  };
}

interface DirectoryData {
  students: StudentDirectoryRow[];
  query: string;
  sort: StudentDirectorySort;
  page: number;
  pageSize: number;
  totalCount: number | null;
  loadError: string | null;
  readinessError: string | null;
  interviewsError: string | null;
}

async function loadStudentDirectory(
  query: string,
  page: number,
  sort: StudentDirectorySort,
): Promise<DirectoryData> {
  const currentHref = buildStudentDirectoryHref({ query, page, sort });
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

  try {
    const serviceClient = createSupabaseServiceClient();
    let profilesQuery = serviceClient
      .from('profiles')
      .select(ADMIN_STUDENT_DIRECTORY_COLUMNS, { count: 'exact' })
      .eq('role', 'student');

    if (searchFilter.orFilter) {
      profilesQuery = profilesQuery.or(searchFilter.orFilter);
    }

    const { data: profilesData, error: profilesError, count } = await profilesQuery
      .order(sortOrder.column, { ascending: sortOrder.ascending, nullsFirst: false })
      .order('id', { ascending: true })
      .range(from, to);

    if (profilesError) {
      console.error('Admin Student Directory Fetch Error:', profilesError);
      return {
        students: [],
        query,
        sort,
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
    const studentIds = rows.flatMap((row) => {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) return [];
      const id = (row as Record<string, unknown>).id;
      return typeof id === 'string' && isSafeFilterStudentId(id.trim()) ? [id.trim()] : [];
    });

    if (studentIds.length === 0) {
      return {
        students: normalizeStudentDirectoryRows(rows, [], []),
        query,
        sort,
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
      (async (): Promise<{ data: unknown[]; error: string | null }> => {
        try {
          const { data, error } = await serviceClient
            .from('readiness_scores')
            .select(ADMIN_STUDENT_DIRECTORY_READINESS_COLUMNS)
            .in('student_id', studentIds);
          if (error) {
            console.error('Admin Student Directory Readiness Error:', error);
            return { data: [], error: 'Readiness summaries could not be loaded.' };
          }
          return { data: Array.isArray(data) ? data : [], error: null };
        } catch (err: unknown) {
          console.error('Admin Student Directory Readiness Error:', err);
          return { data: [], error: 'Readiness summaries could not be loaded.' };
        }
      })(),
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
      students: normalizeStudentDirectoryRows(rows, readinessRes.data, interviewsRes.data),
      query,
      sort,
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
  const data = await loadStudentDirectory(query, page, sort);

  return (
    <AdminStudentsDirectory
      students={data.students}
      query={data.query}
      sort={data.sort}
      page={data.page}
      pageSize={data.pageSize}
      totalCount={data.totalCount}
      loadError={data.loadError}
      readinessError={data.readinessError}
      interviewsError={data.interviewsError}
    />
  );
}
