import { redirect } from 'next/navigation';
import { AdminDashboardOverview } from '@/components/admin/AdminDashboardOverview';
import { hasAdminRole } from '@/lib/admin-dashboard';
import { loadStudentEntitlementOverview } from '@/lib/admin-entitlements-server';
import type { StudentEntitlementCounts } from '@/lib/admin-students';
import { DISCOVERED_JOB_COLUMNS, normalizeDiscoveredJobs } from '@/lib/discovered-jobs';
import {
  CONFIRMED_APPLICATION_STATUS_VALUES,
  buildMsotJobApplicantView,
  collectApplicationStudentIds,
  type MsotJobWithApplicants,
} from '@/lib/msot-jobs';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { createServerSessionClient } from '@/lib/supabase-session-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface DashboardData {
  jobs: MsotJobWithApplicants[];
  jobsError: string | null;
  applicantsError: string | null;
  accessSummary: StudentEntitlementCounts | null;
  accessSummaryError: string | null;
}

async function loadAccessSummary(): Promise<{
  accessSummary: StudentEntitlementCounts | null;
  accessSummaryError: string | null;
}> {
  try {
    const serviceClient = createSupabaseServiceClient();
    const overview = await loadStudentEntitlementOverview(
      serviceClient,
      new Date().toISOString(),
    );
    return {
      accessSummary: overview.counts,
      accessSummaryError: overview.error,
    };
  } catch (err: unknown) {
    console.error('Admin Dashboard Access Summary Error:', err);
    return {
      accessSummary: null,
      accessSummaryError: 'Trial and access summary could not be loaded.',
    };
  }
}

async function loadAdminDashboard(): Promise<DashboardData> {
  const supabase = createServerSessionClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) redirect('/auth?redirectTo=/admin-dashboard');

  const { data: adminProfile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  const profileValue: unknown = adminProfile;
  if (profileError || !hasAdminRole(profileValue)) redirect('/dashboard');

  const accessSummaryPromise = loadAccessSummary();

  const { data: jobData, error: jobsError } = await supabase
    .from('discovered_jobs')
    .select(DISCOVERED_JOB_COLUMNS)
    .eq('is_msot_post', true)
    .order('posted_at', { ascending: false });

  if (jobsError) {
    const access = await accessSummaryPromise;
    return {
      jobs: [],
      jobsError: 'MSOT job summary could not be loaded.',
      applicantsError: null,
      ...access,
    };
  }

  const jobsValue: unknown = jobData;
  const jobIds = normalizeDiscoveredJobs(jobsValue).map((job) => job.id);
  if (jobIds.length === 0) {
    const access = await accessSummaryPromise;
    return { jobs: [], jobsError: null, applicantsError: null, ...access };
  }

  const { data: applicationData, error: applicationsError } = await supabase
    .from('application_tracker')
    .select('student_id,job_id,status,applied_at,created_at')
    .in('job_id', jobIds)
    .in('status', [...CONFIRMED_APPLICATION_STATUS_VALUES])
    .order('applied_at', { ascending: false });

  if (applicationsError) {
    const access = await accessSummaryPromise;
    return {
      jobs: buildMsotJobApplicantView(jobsValue, [], []),
      jobsError: null,
      applicantsError: 'Applicant counts could not be loaded.',
      ...access,
    };
  }

  const applicationsValue: unknown = applicationData;
  const studentIds = collectApplicationStudentIds(applicationsValue);
  if (studentIds.length === 0) {
    const access = await accessSummaryPromise;
    return {
      jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, []),
      jobsError: null,
      applicantsError: null,
      ...access,
    };
  }

  const [{ data: profileData, error: applicantsError }, access] = await Promise.all([
    supabase
      .from('profiles')
      .select('id,display_name,email')
      .in('id', studentIds),
    accessSummaryPromise,
  ]);

  if (applicantsError) {
    return {
      jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, []),
      jobsError: null,
      applicantsError: 'Applicant identities could not be loaded.',
      ...access,
    };
  }

  return {
    jobs: buildMsotJobApplicantView(jobsValue, applicationsValue, profileData as unknown),
    jobsError: null,
    applicantsError: null,
    ...access,
  };
}

export default async function AdminDashboardPage() {
  const { jobs, jobsError, applicantsError, accessSummary, accessSummaryError } =
    await loadAdminDashboard();
  return (
    <AdminDashboardOverview
      jobs={jobs}
      jobsError={jobsError}
      applicantsError={applicantsError}
      accessSummary={accessSummary}
      accessSummaryError={accessSummaryError}
    />
  );
}
