import { redirect } from 'next/navigation';
import { AdminInterviewsWorkspace } from '@/components/admin/AdminInterviewsWorkspace';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  ADMIN_INTERVIEW_COLUMNS,
  ADMIN_INTERVIEW_FILTER_BATCH_LIMIT,
  ADMIN_INTERVIEW_PAGE_SIZE,
  buildAdminInterviewsHref,
  matchesAdminInterviewFilters,
  normalizeFacultyVivas,
  parseAdminInterviewModeFilter,
  parseAdminInterviewPage,
  parseAdminInterviewReviewFilter,
  parseAdminInterviewStatusFilter,
  parseAdminInterviewStudentId,
  resolveInterviewAudioUrls,
  type AdminInterviewModeFilter,
  type AdminInterviewReviewFilter,
  type AdminInterviewStatusFilter,
  type FacultyVivaRecord,
} from '@/lib/admin-interviews';
import { INTERVIEW_RECORDING_BUCKET } from '@/lib/interview-recording';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AdminInterviewsPageProps {
  searchParams?: {
    page?: string | string[];
    status?: string | string[];
    mode?: string | string[];
    review?: string | string[];
    studentId?: string | string[];
  };
}

interface FacultyVivaData {
  interviews: FacultyVivaRecord[];
  error: string | null;
  profilesError: string | null;
  overrideHistoryError: string | null;
  page: number;
  pageSize: number;
  totalCount: number | null;
  statusFilter: AdminInterviewStatusFilter;
  modeFilter: AdminInterviewModeFilter;
  reviewFilter: AdminInterviewReviewFilter;
  studentIdFilter: string | null;
}

async function loadFacultyVivas(params: {
  requestedPage: number;
  statusFilter: AdminInterviewStatusFilter;
  modeFilter: AdminInterviewModeFilter;
  reviewFilter: AdminInterviewReviewFilter;
  studentIdFilter: string | null;
  invalidStudentId: boolean;
}): Promise<FacultyVivaData> {
  const {
    requestedPage,
    statusFilter,
    modeFilter,
    reviewFilter,
    studentIdFilter,
    invalidStudentId,
  } = params;
  const currentHref = buildAdminInterviewsHref({
    page: requestedPage,
    status: statusFilter,
    mode: modeFilter,
    review: reviewFilter,
    studentId: studentIdFilter,
  });

  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    redirect(`/auth?redirectTo=${encodeURIComponent(currentHref)}`);
  }

  const { data: adminProfile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  const adminProfileValue: unknown = adminProfile;
  if (profileError || !hasAdminRole(adminProfileValue)) redirect('/dashboard');

  if (invalidStudentId) {
    return {
      interviews: [],
      error: 'Invalid student filter identifier.',
      profilesError: null,
      overrideHistoryError: null,
      page: requestedPage,
      pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
      totalCount: null,
      statusFilter,
      modeFilter,
      reviewFilter,
      studentIdFilter: null,
    };
  }

  const needsInMemoryFilter = modeFilter !== 'all' || reviewFilter !== 'all';
  const from = (requestedPage - 1) * ADMIN_INTERVIEW_PAGE_SIZE;
  const to = from + ADMIN_INTERVIEW_PAGE_SIZE - 1;

  try {
    const supabaseAdmin = createSupabaseServiceClient();

    let sessionQuery = supabaseAdmin
      .from('interview_sessions')
      .select(ADMIN_INTERVIEW_COLUMNS, { count: 'exact' });

    if (studentIdFilter) {
      sessionQuery = sessionQuery.or(
        `student_id.eq.${studentIdFilter},user_id.eq.${studentIdFilter}`,
      );
    }
    if (statusFilter !== 'all') {
      sessionQuery = sessionQuery.eq('status', statusFilter);
    }

    const orderedQuery = sessionQuery
      .order('completed_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    const { data: fetchedSessions, error: sessionError, count } = needsInMemoryFilter
      ? await orderedQuery.range(0, ADMIN_INTERVIEW_FILTER_BATCH_LIMIT - 1)
      : await orderedQuery.range(from, to);

    if (sessionError) {
      console.error('Admin Viva Fetch Error:', sessionError);
      return {
        interviews: [],
        error:
          statusFilter === 'completed'
            ? 'Completed viva sessions could not be loaded.'
            : 'Interview sessions could not be loaded.',
        profilesError: null,
        overrideHistoryError: null,
        page: requestedPage,
        pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
        totalCount: null,
        statusFilter,
        modeFilter,
        reviewFilter,
        studentIdFilter,
      };
    }

    const sessionRows = Array.isArray(fetchedSessions)
      ? (fetchedSessions as unknown as Array<Record<string, unknown>>)
      : [];
    const totalCount = typeof count === 'number' && Number.isFinite(count) ? count : sessionRows.length;
    const studentIds = Array.from(
      new Set(
        sessionRows.flatMap((item) => {
          const id = typeof item.student_id === 'string'
            ? item.student_id
            : typeof item.user_id === 'string'
              ? item.user_id
              : null;
          return id ? [id] : [];
        }),
      ),
    );
    const interviewIds = sessionRows.flatMap((item) => (
      typeof item.id === 'string' && item.id.trim() ? [item.id.trim()] : []
    ));

    let candidateProfiles: unknown[] = [];
    let profilesError: string | null = null;
    if (studentIds.length > 0) {
      const { data: profilesData, error: candidateProfilesError } = await supabaseAdmin
        .from('profiles')
        .select('id, display_name, email, github_username, role')
        .in('id', studentIds);
      if (candidateProfilesError) {
        console.error('Admin Viva Candidate Profiles Error:', candidateProfilesError);
        profilesError = 'Candidate profile details could not be loaded.';
      } else if (profilesData) {
        candidateProfiles = profilesData;
      }
    }

    let overrideRows: unknown[] = [];
    let overrideHistoryError: string | null = null;
    if (interviewIds.length > 0) {
      const { data: overridesData, error: overridesError } = await supabaseAdmin
        .from('interview_score_overrides')
        .select('id, interview_id, previous_score, override_score, reason, faculty_id, faculty_name, created_at')
        .in('interview_id', interviewIds)
        .order('created_at', { ascending: false });

      if (overridesError) {
        console.error('Admin Viva Override History Error:', overridesError);
        overrideHistoryError = 'Score override history could not be loaded.';
      } else if (overridesData) {
        overrideRows = overridesData;
      }
    }

    const normalized = normalizeFacultyVivas(fetchedSessions, candidateProfiles, overrideRows);
    const filtered = needsInMemoryFilter
      ? normalized.filter((record) =>
          matchesAdminInterviewFilters(record, { mode: modeFilter, review: reviewFilter }),
        )
      : normalized;
    const pagedRecords = needsInMemoryFilter ? filtered.slice(from, to + 1) : filtered;
    const resolvedTotalCount = needsInMemoryFilter ? filtered.length : totalCount;

    const withFreshAudio = await resolveInterviewAudioUrls(
      pagedRecords,
      supabaseAdmin.storage.from(INTERVIEW_RECORDING_BUCKET),
    );

    return {
      interviews: withFreshAudio,
      error: null,
      profilesError,
      overrideHistoryError,
      page: requestedPage,
      pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
      totalCount: resolvedTotalCount,
      statusFilter,
      modeFilter,
      reviewFilter,
      studentIdFilter,
    };
  } catch (err) {
    console.error('Admin Viva Fetch Error:', err);
    return {
      interviews: [],
      error:
        statusFilter === 'completed'
          ? 'Completed viva sessions could not be loaded.'
          : 'Interview sessions could not be loaded.',
      profilesError: null,
      overrideHistoryError: null,
      page: requestedPage,
      pageSize: ADMIN_INTERVIEW_PAGE_SIZE,
      totalCount: null,
      statusFilter,
      modeFilter,
      reviewFilter,
      studentIdFilter,
    };
  }
}

export default async function AdminInterviewsPage({ searchParams }: AdminInterviewsPageProps) {
  const page = parseAdminInterviewPage(searchParams?.page);
  const statusFilter = parseAdminInterviewStatusFilter(searchParams?.status);
  const modeFilter = parseAdminInterviewModeFilter(searchParams?.mode);
  const reviewFilter = parseAdminInterviewReviewFilter(searchParams?.review);
  const parsedStudent = parseAdminInterviewStudentId(searchParams?.studentId);
  const data = await loadFacultyVivas({
    requestedPage: page,
    statusFilter,
    modeFilter,
    reviewFilter,
    studentIdFilter: parsedStudent.studentId,
    invalidStudentId: parsedStudent.invalid,
  });

  return (
    <AdminInterviewsWorkspace
      interviews={data.interviews}
      loadError={data.error}
      profilesError={data.profilesError}
      overrideHistoryError={data.overrideHistoryError}
      page={data.page}
      pageSize={data.pageSize}
      totalCount={data.totalCount}
      statusFilter={data.statusFilter}
      modeFilter={data.modeFilter}
      reviewFilter={data.reviewFilter}
      studentIdFilter={data.studentIdFilter}
    />
  );
}
