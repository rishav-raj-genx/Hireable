import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Download, ExternalLink, FileCheck2, FileWarning } from 'lucide-react';
import { AdminRetryButton } from '@/components/admin/AdminRetryButton';
import { hasAdminRole } from '@/lib/admin-dashboard';
import {
  buildAdminInterviewsHref,
  formatAdminDateTimeUtc,
  formatInterviewStatusLabel,
  normalizeStudentInterviewHistory,
  type AdminInterviewStatus,
  type StudentInterviewHistoryItem,
} from '@/lib/admin-interviews';
import {
  ADMIN_STUDENT_INTERVIEW_COLUMNS,
  ADMIN_STUDENT_PROFILE_COLUMNS,
  formatCurrentAccessLabel,
  formatFreeUsedLabel,
  formatPaymentEvidenceLabel,
  formatScoreValue,
  formatTrialExhaustedLabel,
  isSafeFilterStudentId,
  normalizeAccessStatus,
  normalizeInterviewSummary,
  normalizeProfileReview,
  normalizeReadinessSummary,
  normalizeStudentProfile,
  resolveAdminStudentBackLink,
  resolveStudentDocument,
  type StudentAccessStatus,
  type StudentDocumentStatus,
  type StudentInterviewSummary,
  type StudentProfileReviewSummary,
  type StudentProfileView,
  type StudentReadinessSummary,
} from '@/lib/admin-students';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface AdminStudentProfilePageProps {
  params: { studentId: string };
  searchParams?: { returnTo?: string | string[] };
}

interface StudentDetailData {
  profile: StudentProfileView;
  profileReview: StudentProfileReviewSummary | null;
  profileReviewError: string | null;
  readiness: StudentReadinessSummary | null;
  readinessError: string | null;
  interviews: StudentInterviewSummary;
  interviewHistory: StudentInterviewHistoryItem[];
  interviewsError: string | null;
  accessStatus: StudentAccessStatus;
  documents: StudentDocumentStatus[];
}

type LoadStudentResult =
  | { kind: 'ok'; data: StudentDetailData }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

function formatDate(value: string): string {
  if (!value) return 'Not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatReviewStatus(status: StudentProfileReviewSummary['status']): string {
  if (!status) return 'Not started';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function documentStatusText(doc: StudentDocumentStatus): string {
  switch (doc.status) {
    case 'available':
      return 'Verified in storage';
    case 'missing':
      return 'Missing from storage';
    case 'invalid_path':
      return 'Invalid storage path';
    case 'error':
      return 'Verification failed';
    default:
      return 'Not provided';
  }
}

function documentStatusClass(status: StudentDocumentStatus['status']): string {
  if (status === 'available') return 'text-emerald-400';
  if (status === 'missing' || status === 'invalid_path' || status === 'error') return 'text-amber-300';
  return 'text-stone-400';
}

function historyStatusClass(status: AdminInterviewStatus): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'in_progress':
    case 'created':
      return 'border-sky-500/30 bg-sky-500/10 text-sky-300';
    case 'abandoned':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    default:
      return 'border-red-500/30 bg-red-500/10 text-red-300';
  }
}

async function loadStudentDetail(studentId: string): Promise<LoadStudentResult> {
  const sessionClient = createServerSessionClient();
  const { data: authData, error: authError } = await sessionClient.auth.getUser();
  if (authError || !authData.user) {
    redirect(`/auth?redirectTo=${encodeURIComponent(`/admin-students/${studentId}`)}`);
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

  try {
    const serviceClient = createSupabaseServiceClient();
    const { data, error } = await serviceClient
      .from('profiles')
      .select(ADMIN_STUDENT_PROFILE_COLUMNS)
      .eq('id', studentId)
      .eq('role', 'student')
      .maybeSingle();

    if (error) {
      if (error.code === '22P02') {
        return { kind: 'not_found' };
      }
      console.error('Admin Student Profile Fetch Error:', error);
      return { kind: 'error', message: 'Student profile could not be loaded.' };
    }

    const profile = normalizeStudentProfile(data);
    if (!profile) {
      return { kind: 'not_found' };
    }

    const safeStudentId = isSafeFilterStudentId(profile.id) ? profile.id : null;

    const [reviewRes, readinessRes, interviewsRes, resumeDoc, linkedinDoc] = await Promise.all([
      (async (): Promise<{ review: StudentProfileReviewSummary | null; error: string | null }> => {
        try {
          const { data: reviewData, error: reviewError } = await serviceClient
            .from('candidate_profile_reviews')
            .select('student_id,status,result,error_message,started_at,completed_at,updated_at')
            .eq('student_id', profile.id)
            .maybeSingle();
          if (reviewError) {
            console.error('Admin Student Review Fetch Error:', reviewError);
            return { review: null, error: 'Profile review status could not be loaded.' };
          }
          return { review: normalizeProfileReview(reviewData), error: null };
        } catch (err: unknown) {
          console.error('Admin Student Review Fetch Error:', err);
          return { review: null, error: 'Profile review status could not be loaded.' };
        }
      })(),
      (async (): Promise<{ readiness: StudentReadinessSummary | null; error: string | null }> => {
        try {
          const { data: readinessData, error: readinessError } = await serviceClient
            .from('readiness_scores')
            .select('student_id,total_score,readiness_level,breakdown,raw_inputs,algorithm_version,updated_at')
            .eq('student_id', profile.id)
            .maybeSingle();
          if (readinessError) {
            console.error('Admin Student Readiness Fetch Error:', readinessError);
            return { readiness: null, error: 'Readiness summary could not be loaded.' };
          }
          return { readiness: normalizeReadinessSummary(readinessData), error: null };
        } catch (err: unknown) {
          console.error('Admin Student Readiness Fetch Error:', err);
          return { readiness: null, error: 'Readiness summary could not be loaded.' };
        }
      })(),
      (async (): Promise<{
        summary: StudentInterviewSummary;
        history: StudentInterviewHistoryItem[];
        error: string | null;
      }> => {
        if (!safeStudentId) {
          return {
            summary: normalizeInterviewSummary([]),
            history: [],
            error: 'Interview history could not be queried for this student identifier.',
          };
        }
        try {
          const { data: sessionsData, error: sessionsError } = await serviceClient
            .from('interview_sessions')
            .select(ADMIN_STUDENT_INTERVIEW_COLUMNS)
            .or(`student_id.eq.${safeStudentId},user_id.eq.${safeStudentId}`)
            .order('completed_at', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false });
          if (sessionsError) {
            console.error('Admin Student Interviews Fetch Error:', sessionsError);
            return {
              summary: normalizeInterviewSummary([]),
              history: [],
              error: 'Interview status could not be loaded.',
            };
          }
          return {
            summary: normalizeInterviewSummary(sessionsData),
            history: normalizeStudentInterviewHistory(sessionsData),
            error: null,
          };
        } catch (err: unknown) {
          console.error('Admin Student Interviews Fetch Error:', err);
          return {
            summary: normalizeInterviewSummary([]),
            history: [],
            error: 'Interview status could not be loaded.',
          };
        }
      })(),
      resolveStudentDocument(profile.resumePdfPath, profile.id, 'Resume', serviceClient.storage),
      resolveStudentDocument(
        profile.linkedinPdfPath,
        profile.id,
        'LinkedIn document',
        serviceClient.storage,
      ),
    ]);

    const accessStatus = normalizeAccessStatus(profile, interviewsRes.summary, interviewsRes.error, {
      verifiedAt: new Date().toISOString(),
    });

    return {
      kind: 'ok',
      data: {
        profile,
        profileReview: reviewRes.review,
        profileReviewError: reviewRes.error,
        readiness: readinessRes.readiness,
        readinessError: readinessRes.error,
        interviews: interviewsRes.summary,
        interviewHistory: interviewsRes.history,
        interviewsError: interviewsRes.error,
        accessStatus,
        documents: [resumeDoc, linkedinDoc],
      },
    };
  } catch (err: unknown) {
    console.error('Admin Student Profile Load Error:', err);
    return { kind: 'error', message: 'Student profile could not be loaded.' };
  }
}

function ExternalProfileLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/60 hover:text-orange-300"
    >
      {label}
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
    </a>
  );
}

function SectionError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mt-3 rounded-lg border border-red-900/50 bg-red-950/30 px-3 py-2 text-xs text-red-300 break-words"
    >
      {message}
    </div>
  );
}

export default async function AdminStudentProfilePage({
  params,
  searchParams,
}: AdminStudentProfilePageProps) {
  const backLink = resolveAdminStudentBackLink(searchParams?.returnTo);
  const result = await loadStudentDetail(params.studentId);
  if (result.kind === 'not_found') {
    notFound();
  }

  if (result.kind === 'error') {
    return (
      <div className="space-y-6 pb-16">
        <Link
          href={backLink.href}
          className="inline-flex items-center gap-2 text-sm font-medium text-stone-400 transition hover:text-orange-300"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {backLink.label}
        </Link>

        <section
          role="alert"
          className="rounded-2xl border border-red-900/50 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8"
        >
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/30 bg-red-500/10 text-red-300">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-2">
              <p className="font-mono text-xs uppercase tracking-wider text-red-300">Load error</p>
              <h1 className="text-xl font-semibold text-stone-100">{result.message}</h1>
              <p className="text-sm text-stone-400">
                A database error prevented loading this student record. Retry the request or return to the previous page.
              </p>
            </div>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <AdminRetryButton />
            <Link
              href={backLink.href}
              className="inline-flex items-center rounded-lg border border-stone-700 bg-stone-950 px-4 py-2 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
            >
              {backLink.label}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const {
    profile,
    profileReview,
    profileReviewError,
    readiness,
    readinessError,
    interviews,
    interviewHistory,
    interviewsError,
    accessStatus,
    documents,
  } = result.data;

  const profileLinks = [
    profile.githubUrl ? { href: profile.githubUrl, label: 'GitHub' } : null,
    profile.linkedinUrl ? { href: profile.linkedinUrl, label: 'LinkedIn' } : null,
    profile.leetcodeUrl ? { href: profile.leetcodeUrl, label: 'LeetCode' } : null,
    profile.codingProfileUrl ? { href: profile.codingProfileUrl, label: 'Coding profile' } : null,
  ].filter((link): link is { href: string; label: string } => link !== null);

  const hasEducationOrExperience = Boolean(
    profileReview && (profileReview.education.length > 0 || profileReview.experience.length > 0),
  );

  return (
    <div className="space-y-6 pb-16">
      <Link
        href={backLink.href}
        className="inline-flex items-center gap-2 text-sm font-medium text-stone-400 transition hover:text-orange-300"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {backLink.label}
      </Link>

      <section className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
        <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Student profile · Read-only</p>
        <h1 className="mt-2 break-words text-3xl font-bold tracking-tight text-stone-100">{profile.displayName}</h1>
        <p className="mt-2 break-words text-sm text-stone-400">{profile.email || profile.id}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          {profileLinks.map((link) => (
            <ExternalProfileLink key={link.label} href={link.href} label={link.label} />
          ))}
          {profileLinks.length === 0 && (
            <p className="text-xs text-stone-400">No external profiles provided.</p>
          )}
        </div>
      </section>

      <section aria-label="Read-only statuses" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <article className="min-w-0 rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
          <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Profile status</p>
          {profileReviewError ? (
            <SectionError message={profileReviewError} />
          ) : (
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Onboarding</dt>
                <dd className="text-right font-medium text-stone-200">
                  {profile.onboardingCompletedAt ? 'Completed' : 'Incomplete'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Review status</dt>
                <dd className="text-right font-medium text-stone-200">
                  {formatReviewStatus(profileReview?.status ?? null)}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Review updated</dt>
                <dd className="break-words text-right text-stone-300">
                  {formatDate(profileReview?.completedAt || profileReview?.updatedAt || '')}
                </dd>
              </div>
              {profileReview?.errorMessage && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200 break-words">
                  {profileReview.errorMessage}
                </p>
              )}
            </dl>
          )}
        </article>

        <article className="min-w-0 rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
          <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Readiness status</p>
          {readinessError ? (
            <SectionError message={readinessError} />
          ) : readiness ? (
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Total score</dt>
                <dd className="font-mono font-semibold text-stone-100">
                  {formatScoreValue(readiness.totalScore)}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Level</dt>
                <dd className="break-words text-right text-stone-200">
                  {readiness.readinessLevel || 'Not assessed'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">State</dt>
                <dd className="text-right text-stone-300">
                  {readiness.isProvisional === true
                    ? 'Provisional'
                    : readiness.isProvisional === false
                      ? 'Complete'
                      : 'Unknown'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Version</dt>
                <dd className="font-mono text-right text-stone-300">
                  {readiness.algorithmVersion || 'Not available'}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-3 text-xs text-stone-400">No readiness record calculated yet.</p>
          )}
        </article>

        <article className="min-w-0 rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
          <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Interview status</p>
          {interviewsError ? (
            <SectionError message={interviewsError} />
          ) : (
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Completed / total</dt>
                <dd className="font-mono font-semibold text-stone-100">
                  {interviews.completedSessions} / {interviews.totalSessions}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Countable logical</dt>
                <dd className="font-mono text-stone-200">{interviews.countableLogicalInterviews}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Last score</dt>
                <dd className="font-mono font-semibold text-stone-100">
                  {interviews.lastCompleted
                    ? formatScoreValue(interviews.lastCompleted.effectiveScore, 'Not scored')
                    : 'No completed interviews'}
                </dd>
              </div>
              {interviews.lastCompleted?.adminScore !== null && interviews.lastCompleted && (
                <div className="flex justify-between gap-3">
                  <dt className="text-stone-400">Original AI</dt>
                  <dd className="font-mono text-stone-300">
                    {formatScoreValue(interviews.lastCompleted.aiScore, 'Not scored')}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-stone-400">Last completed</dt>
                <dd className="break-words text-right text-stone-300">
                  {formatDate(interviews.lastCompletedAt)}
                </dd>
              </div>
              <div className="flex flex-wrap gap-2 pt-2">
                <Link
                  href={buildAdminInterviewsHref({ status: 'all', studentId: profile.id })}
                  className="inline-flex items-center rounded-md border border-orange-500/40 bg-orange-500/10 px-2.5 py-1 text-[11px] font-medium text-orange-200 transition hover:bg-orange-500/20"
                >
                  Full history (all statuses)
                </Link>
                <Link
                  href={buildAdminInterviewsHref({ status: 'completed' })}
                  className="inline-flex items-center rounded-md border border-stone-700 bg-stone-950 px-2.5 py-1 text-[11px] font-medium text-stone-300 transition hover:border-orange-500/40 hover:text-orange-200"
                >
                  Completed review queue
                </Link>
              </div>
            </dl>
          )}
        </article>

        <article className="min-w-0 rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
          <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Access status</p>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Role</dt>
              <dd className="break-words text-right font-medium capitalize text-stone-200">
                {accessStatus.role}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Plan flag</dt>
              <dd className="break-words text-right font-medium text-stone-200">
                {!profile.isPremiumKnown
                  ? 'Unknown'
                  : accessStatus.tier === 'premium'
                    ? 'is_premium = true'
                    : 'Free'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Stored credits</dt>
              <dd className="font-mono text-right text-stone-300">
                {accessStatus.rawCredits === null ? 'Not set' : String(accessStatus.rawCredits)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Lifetime completed</dt>
              <dd className="font-mono text-right text-stone-200">
                {accessStatus.entitlement.lifetimeCompleted === null
                  ? 'Not loaded'
                  : String(accessStatus.entitlement.lifetimeCompleted)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Free used</dt>
              <dd className="font-mono text-right text-stone-200">
                {formatFreeUsedLabel(
                  accessStatus.entitlement.freeUsed,
                  accessStatus.entitlement.freeLimit,
                )}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Free remaining</dt>
              <dd className="font-mono text-right text-stone-100">
                {accessStatus.creditsStatus === 'unlimited'
                  ? 'Unlimited (is_premium)'
                  : accessStatus.creditsStatus === 'unavailable'
                    ? 'Unavailable'
                    : accessStatus.creditsStatus === 'not_set'
                      ? 'Not set'
                      : String(accessStatus.effectiveFreeCredits)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Trial exhausted</dt>
              <dd className="text-right font-medium text-stone-200">
                {formatTrialExhaustedLabel(accessStatus.entitlement.trialExhausted)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Right to practise</dt>
              <dd className="break-words text-right font-medium text-stone-100">
                {formatCurrentAccessLabel(accessStatus.entitlement.currentAccess)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Payment evidence</dt>
              <dd className="break-words text-right text-stone-200">
                {formatPaymentEvidenceLabel(accessStatus.entitlement.paymentEvidence)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Payment verified</dt>
              <dd className="break-words text-right text-stone-300">
                {accessStatus.entitlement.paymentVerifiedAt
                  ? formatDate(accessStatus.entitlement.paymentVerifiedAt)
                  : 'Not verified'}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-stone-400">Last verified</dt>
              <dd className="break-words text-right text-stone-300">
                {accessStatus.entitlement.lastVerifiedAt
                  ? formatDate(accessStatus.entitlement.lastVerifiedAt)
                  : 'Not verified'}
              </dd>
            </div>
          </dl>
          <p className="mt-3 rounded-lg border border-stone-800 bg-stone-950/60 px-2.5 py-2 text-[11px] leading-relaxed text-stone-400">
            Read-only view. No payment ledger is configured; is_premium never proves paid status or revenue.
          </p>
        </article>
      </section>

      <div className="grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="min-w-0 space-y-6">
          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Placement target</p>
            <h2 className="mt-2 break-words text-xl font-semibold text-stone-100">{profile.targetRole}</h2>
            <div className="mt-4 flex flex-wrap gap-2">
              {profile.skills.map((skill) => (
                <span
                  key={skill}
                  className="max-w-full break-words rounded-full border border-stone-700 bg-stone-950 px-2.5 py-1 text-xs text-stone-300"
                >
                  {skill}
                </span>
              ))}
              {profile.skills.length === 0 && <p className="text-xs text-stone-400">No skills provided.</p>}
            </div>
            {profile.targetLocations.length > 0 && (
              <p className="mt-4 break-words text-xs text-stone-400">
                Preferred locations: {profile.targetLocations.join(', ')}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Projects</p>
            <div className="mt-4 space-y-3">
              {profile.projects.map((project) => (
                <article key={project.id} className="min-w-0 rounded-lg border border-stone-800 bg-stone-950/60 p-4">
                  <h3 className="break-words text-sm font-semibold text-stone-100">{project.title}</h3>
                  {project.description && (
                    <p className="mt-2 break-words text-xs leading-relaxed text-stone-400">{project.description}</p>
                  )}
                  {(project.repositoryUrl || project.liveUrl) && (
                    <div className="mt-3 flex flex-wrap gap-3 text-xs">
                      {project.repositoryUrl && (
                        <a className="break-all text-orange-400 hover:text-orange-300" href={project.repositoryUrl} target="_blank" rel="noreferrer">
                          Repository
                        </a>
                      )}
                      {project.liveUrl && (
                        <a className="break-all text-orange-400 hover:text-orange-300" href={project.liveUrl} target="_blank" rel="noreferrer">
                          Live project
                        </a>
                      )}
                    </div>
                  )}
                </article>
              ))}
              {profile.projects.length === 0 && <p className="text-xs text-stone-400">No projects provided.</p>}
            </div>
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Co-curricular</p>
            {profile.coCurricular ? (
              <dl className="mt-4 space-y-2.5 text-xs">
                {profile.coCurricular.score !== null && (
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2">
                    <dt className="text-stone-300">Score</dt>
                    <dd className="font-mono font-semibold text-stone-100">
                      {formatScoreValue(profile.coCurricular.score)}
                    </dd>
                  </div>
                )}
                {profile.coCurricular.fields.map((field) => (
                  <div
                    key={field.key}
                    className="flex justify-between gap-4 rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2"
                  >
                    <dt className="shrink-0 text-stone-400">{field.label}</dt>
                    <dd className="break-words text-right text-stone-200">{field.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-3 text-xs text-stone-400">No co-curricular details provided.</p>
            )}
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Education &amp; experience</p>
            {profileReviewError ? (
              <SectionError message={profileReviewError} />
            ) : hasEducationOrExperience && profileReview ? (
              <div className="mt-4 space-y-4">
                {profileReview.education.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-400">Education</h3>
                    {profileReview.education.map((entry, idx) => (
                      <div key={`edu-${idx}`} className="rounded-lg border border-stone-800 bg-stone-950/60 p-3">
                        <p className="break-words text-xs font-medium text-stone-100">{entry.title}</p>
                        {entry.detail && <p className="mt-1 break-words text-xs text-stone-400">{entry.detail}</p>}
                      </div>
                    ))}
                  </div>
                )}
                {profileReview.experience.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-400">Experience</h3>
                    {profileReview.experience.map((entry, idx) => (
                      <div key={`exp-${idx}`} className="rounded-lg border border-stone-800 bg-stone-950/60 p-3">
                        <p className="break-words text-xs font-medium text-stone-100">{entry.title}</p>
                        {entry.detail && <p className="mt-1 break-words text-xs text-stone-400">{entry.detail}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-3 text-xs text-stone-400">
                No education or experience records stored on this profile.
              </p>
            )}
          </section>

          {profile.linkedinText && (
            <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
              <p className="font-mono text-xs uppercase tracking-wider text-orange-400">LinkedIn profile text</p>
              <p className="mt-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-stone-300">
                {profile.linkedinText}
              </p>
            </section>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Readiness breakdown</p>
            {readinessError ? (
              <SectionError message={readinessError} />
            ) : readiness ? (
              <div className="mt-4 space-y-3">
                {readiness.missingComponents.length > 0 && (
                  <p className="break-words rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Missing components: {readiness.missingComponents.join(', ')}
                  </p>
                )}
                {readiness.breakdown.length > 0 ? (
                  readiness.breakdown.map((entry) => (
                    <div
                      key={entry.key}
                      className="rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 break-words text-xs text-stone-300">{entry.label}</span>
                        <span className="shrink-0 font-mono text-sm font-bold text-stone-100">
                          {formatScoreValue(entry.score)}
                        </span>
                      </div>
                      {(entry.preserved || entry.error || entry.lastSucceededAt) && (
                        <p className="mt-1 break-words text-[11px] text-stone-400">
                          {entry.preserved ? 'Preserved from previous run' : ''}
                          {entry.error ? `${entry.preserved ? ' · ' : ''}${entry.error}` : ''}
                          {entry.lastSucceededAt
                            ? `${entry.preserved || entry.error ? ' · ' : ''}Updated ${formatDate(entry.lastSucceededAt)}`
                            : ''}
                        </p>
                      )}
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-stone-400">No readiness breakdown entries available.</p>
                )}
                <p className="text-[11px] text-stone-400">
                  Readiness updated: {formatDate(readiness.updatedAt)}
                </p>
              </div>
            ) : (
              <p className="mt-3 text-xs text-stone-400">No readiness breakdown available.</p>
            )}
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Profile snapshot scores</p>
            <div className="mt-4 space-y-3">
              {profile.scores.map((score) => (
                <div
                  key={score.key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2.5"
                >
                  <span className="min-w-0 break-words text-xs text-stone-300">{score.label}</span>
                  <span
                    className={`shrink-0 font-mono text-sm font-bold ${
                      score.score === null ? 'text-stone-400' : 'text-stone-100'
                    }`}
                  >
                    {formatScoreValue(score.score)}
                  </span>
                </div>
              ))}
              {profile.scores.length === 0 && (
                <p className="text-xs text-stone-400">No profile snapshot scores available.</p>
              )}
            </div>
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Documents</p>
            <div className="mt-4 space-y-2.5">
              {documents.map((document) => (
                <div
                  key={document.label}
                  className="rounded-lg border border-stone-800 bg-stone-950/60 px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-2 text-xs text-stone-300">
                      {document.status === 'available' ? (
                        <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                      ) : (
                        <FileWarning className="h-3.5 w-3.5 shrink-0 text-stone-400" aria-hidden="true" />
                      )}
                      <span className="break-words">{document.label}</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs ${documentStatusClass(document.status)}`}>
                        {documentStatusText(document)}
                      </span>
                      {document.status === 'available' && document.downloadUrl && (
                        <a
                          href={document.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Download ${document.label}`}
                          className="inline-flex items-center gap-1 rounded border border-orange-500/40 bg-orange-500/10 px-2 py-1 text-[11px] font-medium text-orange-200 transition hover:bg-orange-500/20"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          Download
                        </a>
                      )}
                    </div>
                  </div>
                  {document.error && (
                    <p className="mt-1.5 break-words text-[11px] text-amber-300/90">{document.error}</p>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-wider text-orange-400">
                  Interview history · All statuses
                </p>
                <h2 className="mt-1 text-base font-semibold text-stone-100">Chronological sessions</h2>
              </div>
              <Link
                href={buildAdminInterviewsHref({ status: 'all', studentId: profile.id })}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-950 px-3 py-1.5 text-xs font-medium text-stone-200 transition hover:border-orange-500/50 hover:text-orange-300"
              >
                Open in history view
              </Link>
            </div>
            {interviewsError ? (
              <SectionError message="Interview history could not be loaded." />
            ) : interviewHistory.length === 0 ? (
              <p className="mt-3 text-xs text-stone-400">No interview sessions recorded for this student.</p>
            ) : (
              <ul className="mt-4 space-y-2.5" aria-label="Student interview history">
                {interviewHistory.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-lg border border-stone-800 bg-stone-950/60 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-stone-100">
                        {item.targetRole}
                        {item.isRoundTwo ? ' · Round 2' : ''}
                      </span>
                      <span
                        className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${historyStatusClass(item.status)}`}
                      >
                        {formatInterviewStatusLabel(item.status)}
                      </span>
                    </div>
                    <p className="mt-1 text-stone-400">
                      {item.company} · {item.mode}
                      {item.durationMinutes !== null ? ` · ${item.durationMinutes} min` : ''}
                      {item.codingTests ? ` · Tests ${item.codingTests.passed}/${item.codingTests.total}` : ''}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-400">
                      <span>{formatAdminDateTimeUtc(item.recordedAt)}</span>
                      <span className="font-mono text-stone-200">
                        {item.score !== null ? (
                          <>
                            <span>{Math.round(item.score)}</span>
                            <span className="text-stone-400">/100</span>
                          </>
                        ) : (
                          'Not scored'
                        )}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/30">
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Profile metadata</p>
            <dl className="mt-4 space-y-3 text-xs">
              <div className="flex justify-between gap-4">
                <dt className="text-stone-400">Onboarded</dt>
                <dd className="break-words text-right text-stone-300">
                  {formatDate(profile.onboardingCompletedAt)}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-stone-400">Created</dt>
                <dd className="break-words text-right text-stone-300">{formatDate(profile.createdAt)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-stone-400">Updated</dt>
                <dd className="break-words text-right text-stone-300">{formatDate(profile.updatedAt)}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
