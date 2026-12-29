import { Suspense } from 'react';
import { Radar } from 'lucide-react';
import {
  DISCOVERED_JOB_COLUMNS,
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJobs,
  normalizeProfileSkills,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import { discoverAndCacheJobs } from '@/lib/jsearch-service';
import {
  JobsFeedClient,
  type CandidateMatchProfile,
} from '@/components/jobs/JobsFeedClient';
import { countActiveJobFilters, parseJobFilterState, type JobFilterState } from '@/lib/job-filters';
import type { DiscoveredJob } from '@/types';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface JobsPageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

interface JobDiscoveryResult {
  profile: CandidateMatchProfile | null;
  jobs: DiscoveredJob[];
  allJobs: DiscoveredJob[];
  error: string | null;
}

function readTargetRole(value: unknown): string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  return typeof record.target_role === 'string' ? record.target_role.trim() : '';
}

function readProfileSkills(value: unknown): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  return normalizeProfileSkills(record.skills);
}

function readTargetLocations(value: unknown): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.target_locations)) return [];
  return Array.from(new Set(
    record.target_locations
      .filter((loc): loc is string => typeof loc === 'string')
      .map((loc) => loc.trim())
      .filter(Boolean),
  ));
}

async function loadJobDiscovery(): Promise<JobDiscoveryResult> {
  try {
    const supabase = createServerSessionClient();
    const { data: authData } = await supabase.auth.getUser();
    let profile: CandidateMatchProfile | null = null;

    if (authData.user) {
      const { data: profileData, error: profileError } = await supabase
        .from('profiles')
        .select('target_role,skills,target_locations')
        .eq('id', authData.user.id)
        .maybeSingle();

      if (profileError) {
        return {
          profile: null,
          jobs: [],
          allJobs: [],
          error: 'Your candidate profile could not be loaded.',
        };
      }

      const profileValue: unknown = profileData;
      profile = {
        targetRole: readTargetRole(profileValue),
        skills: readProfileSkills(profileValue),
        targetLocations: readTargetLocations(profileValue),
      };
    }

    // Guest reads stay server-side and are limited to published columns below;
    // the service-role credential is never included in the client bundle.
    const jobsClient = authData.user ? supabase : createSupabaseServiceClient();

    let jobsQuery = jobsClient
      .from('discovered_jobs')
      .select(DISCOVERED_JOB_COLUMNS)
      .eq('publication_status', 'published');

    if (authData.user) {
      // Allow personal matches, global platform jobs (student_id is null), and MSOT posts
      jobsQuery = jobsQuery.or(`student_id.eq.${authData.user.id},student_id.is.null,is_msot_post.eq.true`);
    } else {
      jobsQuery = jobsQuery.or('student_id.is.null,is_msot_post.eq.true');
    }

    const { data: jobData, error: jobsError } = await jobsQuery
      .order('is_msot_post', { ascending: false })
      .order('relevance_score', { ascending: false })
      .order('posted_at', { ascending: false });

    if (jobsError) {
      console.error("Job Fetch Error:", jobsError.message);
      return {
        profile,
        jobs: [],
        allJobs: [],
        error: jobsError.message,
      };
    }

    const jobsValue: unknown = jobData;
    let normalizedJobs = normalizeDiscoveredJobs(jobsValue);
    let roleFilteredJobs = filterDiscoveredJobsForTargetRole(
      normalizedJobs,
      profile?.targetRole ?? '',
    );

    // If there are no discovered non-MSOT jobs for the target role, automatically fetch via JSearch and cache in Supabase
    const nonMsotJobs = roleFilteredJobs.filter((j) => !j.is_msot_post);
    if (nonMsotJobs.length === 0) {
      try {
        const freshJobs = await discoverAndCacheJobs({
          supabase: createSupabaseServiceClient(),
          studentId: authData.user?.id,
          targetRole: profile?.targetRole ?? '',
          skills: profile?.skills ?? [],
          locations: profile?.targetLocations && profile.targetLocations.length > 0
            ? profile.targetLocations
            : ['India', 'Remote'],
        });
        if (freshJobs.length > 0) {
          const msotPosts = normalizedJobs.filter((j) => j.is_msot_post);
          normalizedJobs = [...msotPosts, ...freshJobs];
          roleFilteredJobs = filterDiscoveredJobsForTargetRole(
            normalizedJobs,
            profile?.targetRole ?? '',
          );
        }
      } catch (discErr) {
        console.warn('Server-side job discovery failed, falling back to cached jobs:', discErr);
      }
    }

    const rankedAll = personalizeAndRankDiscoveredJobs(normalizedJobs, profile?.skills ?? [], {
      targetRole: profile?.targetRole ?? '',
    });
    const rankedRoleFiltered = personalizeAndRankDiscoveredJobs(roleFilteredJobs, profile?.skills ?? [], {
      targetRole: profile?.targetRole ?? '',
    });

    return {
      profile,
      jobs: rankedRoleFiltered,
      allJobs: rankedAll,
      error: null,
    };
  } catch {
    return {
      profile: null,
      jobs: [],
      allJobs: [],
      error: 'Job discovery is temporarily unavailable.',
    };
  }
}

export default async function JobsPage({ searchParams }: JobsPageProps) {
  const initialFilters: JobFilterState = parseJobFilterState(searchParams ?? {});
  const { profile, jobs, allJobs, error } = await loadJobDiscovery();
  const hasExplicitFilters = countActiveJobFilters(initialFilters) > 0;
  const initialVisibleJobs = hasExplicitFilters ? allJobs : jobs;

  return (
    <div className="relative min-h-screen pb-24">
      <header className="overflow-hidden rounded-2xl border border-stone-800 bg-[#28201E] p-6 sm:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div className="max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-stone-800 bg-stone-900 px-3 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-stone-400">
              <Radar className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" /> Live discovery feed
            </div>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
              Job matches
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
              Sourced from verified ATS endpoints based on your candidate profile.
            </p>
          </div>

          <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3 lg:min-w-56">
            <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Calibrated for</p>
            <p className="mt-1 font-semibold text-stone-200">{profile?.targetRole || 'Your target role'}</p>
            <p className="mt-0.5 text-xs text-stone-400">
              {profile && profile.skills.length > 0
                ? `${profile.skills.length} profile skill${profile.skills.length === 1 ? '' : 's'} considered`
                : 'Calibrated by target role & posted skills'}
            </p>
          </div>
        </div>
      </header>

      <Suspense fallback={null}>
        <JobsFeedClient
          profile={profile}
          initialJobs={initialVisibleJobs}
          allJobs={allJobs}
          initialError={error}
          initialFilters={initialFilters}
        />
      </Suspense>
    </div>
  );
}
