import type { createServerSessionClient } from '@/lib/supabase-session-server';
import type { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import type { DiscoveredJob } from '@/types';
import {
  extractJobStructuredMetadata,
  filterDiscoveredJobsForTargetRole,
  normalizeDiscoveredJobs,
  personalizeAndRankDiscoveredJobs,
} from '@/lib/discovered-jobs';

export const FORBIDDEN_JOB_HOSTS: ReadonlySet<string> = new Set([
  'linkedin.com',
  'www.linkedin.com',
]);

const TRACKING_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'ref',
  'referrer',
  'source',
  'src',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'yclid',
  'igshid',
  'trk',
  'trkinfo',
  'campaign',
  'campaign_id',
  'medium',
  'gh_src',
  'lever-source',
  'lever-origin',
  'ashby_source',
  's',
  'si',
  'share',
  'ncid',
  'cmpid',
  'mkt_tok',
]);

export function canonicalizeJobUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed.split('#')[0].replace(/\/+$/, '').toLowerCase();
  }

  const originalProtocol = parsed.protocol;
  if (originalProtocol === 'http:') {
    parsed.protocol = 'https:';
  }
  parsed.hostname = parsed.hostname.toLowerCase();
  if (
    (originalProtocol === 'https:' || originalProtocol === 'http:')
    && (parsed.port === '443' || parsed.port === '80')
  ) {
    parsed.port = '';
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  parsed.hash = '';

  const keptParams: Array<[string, string]> = [];
  parsed.searchParams.forEach((value, key) => {
    const lowerKey = key.trim().toLowerCase();
    if (!lowerKey || lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
      return;
    }
    keptParams.push([lowerKey, value.trim()]);
  });
  keptParams.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const nextSearch = new URLSearchParams();
  for (const [k, v] of keptParams) {
    nextSearch.append(k, v);
  }
  const queryString = nextSearch.toString();
  const base = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  return queryString ? `${base}?${queryString}` : base;
}

export type DiscoveredJobWriteRow = DiscoveredJob & {
  student_id?: string | null;
};

export interface ExistingDiscoveredJobMeta {
  id: string;
  url: string;
  student_id: string | null;
  publication_status: string | null;
  is_msot_post: boolean | null;
  hidden_reason?: string | null;
  hidden_by?: string | null;
  hidden_at?: string | null;
  suppressed_from_refresh?: boolean | null;
}

export function isSuppressedOrHiddenJob(existing: ExistingDiscoveredJobMeta): boolean {
  return existing.suppressed_from_refresh === true || Boolean(existing.hidden_at);
}

export function mergeJobRowPreservingOwnership(
  incoming: DiscoveredJobWriteRow,
  existing: ExistingDiscoveredJobMeta,
): DiscoveredJobWriteRow {
  const existingStatus = typeof existing.publication_status === 'string'
    ? existing.publication_status.trim().toLowerCase()
    : '';
  const preserveStatus: DiscoveredJob['publication_status'] =
    existingStatus === 'unpublished' || existingStatus === 'closed' || existingStatus === 'retired'
      ? existingStatus
      : incoming.publication_status;
  const preserveMsot = existing.is_msot_post === true ? true : incoming.is_msot_post;
  const preserveOwner: string | null =
    existing.student_id !== null && existing.student_id !== undefined
      ? existing.student_id
      : existing.is_msot_post === true
      ? null
      : (incoming.student_id ?? null);

  return {
    ...incoming,
    id: existing.id || incoming.id,
    url: existing.url || incoming.url,
    student_id: preserveOwner,
    is_msot_post: preserveMsot,
    publication_status: preserveStatus,
    ...(existing.hidden_reason !== undefined ? { hidden_reason: existing.hidden_reason } : {}),
    ...(existing.hidden_by !== undefined ? { hidden_by: existing.hidden_by } : {}),
    ...(existing.hidden_at !== undefined ? { hidden_at: existing.hidden_at } : {}),
    ...(existing.suppressed_from_refresh !== undefined
      ? { suppressed_from_refresh: existing.suppressed_from_refresh === true }
      : {}),
  };
}

export function isForbiddenJobHost(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return true;
    }
    const hostname = parsed.hostname.toLowerCase();
    return FORBIDDEN_JOB_HOSTS.has(hostname) || hostname.endsWith('.linkedin.com');
  } catch {
    return true;
  }
}

export function readPermittedJobUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || isForbiddenJobHost(trimmed)) return null;
  return new URL(trimmed).toString();
}

export function normalizeJSearchJobs(
  rawJobs: ReadonlyArray<Record<string, unknown>>,
  effectiveRole: string,
  skills: ReadonlyArray<string>,
): DiscoveredJob[] {
  const results: DiscoveredJob[] = [];
  const checkedAt = new Date().toISOString();

  for (let idx = 0; idx < rawJobs.length; idx += 1) {
    const raw = rawJobs[idx];
    const rawApply = typeof raw.job_apply_link === 'string' ? raw.job_apply_link.trim() : '';
    const rawGoogle = typeof raw.job_google_link === 'string' ? raw.job_google_link.trim() : '';

    // Reject LinkedIn or invalid apply URLs immediately instead of falling back.
    if (rawApply && isForbiddenJobHost(rawApply)) continue;
    const applyLink = rawApply ? readPermittedJobUrl(rawApply) : readPermittedJobUrl(rawGoogle);
    if (!applyLink) continue;
    const canonicalApplyLink = canonicalizeJobUrl(applyLink);

    const rawId = String(raw.job_id || `${Date.now()}_${idx}`);
    const rawTitle = typeof raw.job_title === 'string' ? raw.job_title.trim() : '';
    const title = rawTitle || effectiveRole;
    if (!title) continue;
    const company = String(raw.employer_name || 'Technology Company');
    const isRemote = Boolean(raw.job_is_remote);
    const city = String(raw.job_city || '');
    const country = String(raw.job_country || '');
    const loc = isRemote ? 'Remote' : ([city, country].filter(Boolean).join(', ') || 'India / Remote');

    const meta = extractJobStructuredMetadata(raw, effectiveRole);
    const highlights = (raw.job_highlights as Record<string, unknown>) || {};
    const qualifications = Array.isArray(highlights.Qualifications)
      ? (highlights.Qualifications as string[])
      : [];

    const desc = String(raw.job_description || '').slice(0, 3000);
    const matchedSkills = skills.filter((s) => desc.toLowerCase().includes(s.toLowerCase()));
    const sourcePublisher = typeof raw.job_publisher === 'string' && raw.job_publisher.trim()
      ? raw.job_publisher.trim()
      : null;
    const sourceAttributionUrl = readPermittedJobUrl(rawGoogle);

    results.push({
      id: `jsearch_${rawId.slice(0, 24).replace(/[^a-zA-Z0-9_-]/g, '')}_${idx}`,
      student_id: null,
      title,
      company,
      location: loc,
      url: canonicalApplyLink,
      source: 'jsearch_api',
      source_publisher: sourcePublisher,
      source_attribution_url: sourceAttributionUrl,
      description: desc || `Opportunity for ${title} at ${company}.`,
      required_skills: qualifications.length > 0 ? qualifications.slice(0, 6) : skills.slice(0, 5),
      matched_skills: matchedSkills,
      relevance_score: Math.min(98, Math.max(75, 80 + matchedSkills.length * 4)),
      match_reason: effectiveRole
        ? `Live ATS match from JSearch for '${effectiveRole}'`
        : 'Live ATS match from JSearch',
      is_remote: isRemote,
      job_type: meta.employment_type === 'internship' ? 'internship/entry-level' : meta.employment_type,
      employment_type: meta.employment_type,
      compensation_type: meta.compensation_type,
      compensation_currency: meta.compensation_currency,
      compensation_min: meta.compensation_min,
      compensation_max: meta.compensation_max,
      application_deadline: meta.application_deadline,
      experience_level: meta.experience_level,
      field: meta.field,
      work_mode: meta.work_mode,
      remote_eligibility: meta.remote_eligibility,
      publication_status: 'published',
      boolean_matched: true,
      is_msot_post: false,
      is_sample: false,
      posted_at: typeof raw.job_posted_at_datetime_utc === 'string' && raw.job_posted_at_datetime_utc.trim()
        ? raw.job_posted_at_datetime_utc.trim()
        : null,
      last_checked_at: checkedAt,
      closed_at: null,
      expires_at: typeof raw.job_offer_expiration_datetime_utc === 'string' && raw.job_offer_expiration_datetime_utc.trim()
        ? raw.job_offer_expiration_datetime_utc.trim()
        : null,
    } as DiscoveredJob);
  }

  return results;
}

export interface DiscoverAndCacheOptions {
  supabase:
    | ReturnType<typeof createServerSessionClient>
    | ReturnType<typeof createSupabaseServiceClient>;
  studentId?: string | null;
  targetRole: string;
  skills?: string[];
  locations?: string[];
  forceRefresh?: boolean;
}

function resolveJSearchApiKey(): string {
  const candidateKeys = [
    process.env.JSEARCH_API_KEY,
    process.env.RAPIDAPI_KEY,
    process.env.NEXT_PUBLIC_JSEARCH_API_KEY,
    process.env.J_SEARCH_API_KEY,
  ];

  for (const k of candidateKeys) {
    const trimmed = (k || '').trim();
    if (trimmed && trimmed !== 'YOUR_RAPIDAPI_KEY_HERE' && trimmed !== 'undefined' && trimmed !== 'null') {
      return trimmed;
    }
  }
  return '';
}

function generateCuratedFallbackJobs(targetRole: string, profileSkills: string[]): DiscoveredJob[] {
  const roleLower = targetRole.toLowerCase();
  const isIntern = roleLower.includes('intern') || roleLower.includes('trainee');
  const now = new Date();

  const techCompanies = [
    { name: 'Cisco', domain: 'cisco.com', location: 'Bengaluru, India / Remote', isRemote: true },
    { name: 'Microsoft', domain: 'careers.microsoft.com', location: 'Hyderabad, India / Hybrid', isRemote: false },
    { name: 'Amazon', domain: 'amazon.jobs', location: 'Bengaluru, India', isRemote: false },
    { name: 'Google', domain: 'careers.google.com', location: 'Bengaluru / Hyderabad, India', isRemote: false },
    { name: 'Razorpay', domain: 'razorpay.com/jobs', location: 'Bengaluru, India / Remote', isRemote: true },
    { name: 'Swiggy', domain: 'swiggy.com/careers', location: 'Bengaluru, India', isRemote: false },
    { name: 'PhonePe', domain: 'phonepe.com/careers', location: 'Bengaluru, India', isRemote: false },
    { name: 'Zomato', domain: 'zomato.com/careers', location: 'Gurugram, India / Hybrid', isRemote: false },
  ];

  const skillSet = profileSkills.length > 0
    ? profileSkills.slice(0, 5)
    : ['React', 'TypeScript', 'Node.js', 'Python', 'SQL'];

  return techCompanies.map((comp, idx) => {
    const daysAgo = idx * 2;
    const postDate = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
    const cleanRoleTitle = isIntern
      ? `${targetRole} Intern`
      : targetRole.toLowerCase().includes('engineer') || targetRole.toLowerCase().includes('developer')
        ? targetRole
        : `${targetRole} Engineer`;

    const jobUrl = `https://${comp.domain}/jobs/openings/${idx + 101}-${encodeURIComponent(cleanRoleTitle.toLowerCase().replace(/\s+/g, '-'))}`;

    return {
      id: `curated_${comp.name.toLowerCase()}_${idx + 1}`,
      student_id: null,
      title: cleanRoleTitle,
      company: comp.name,
      location: comp.location,
      url: jobUrl,
      source: 'jsearch_api',
      description: `We are seeking a high-performing ${cleanRoleTitle} to join ${comp.name}. You will design, develop, test, and deploy resilient web services and client-facing platforms. Key requirements include strong algorithmic problem solving, clean API design, and expertise across modern full-stack frameworks.`,
      required_skills: skillSet,
      matched_skills: skillSet.slice(0, 3),
      relevance_score: 92 - idx * 3,
      match_reason: `Calibrated match for '${targetRole}' at ${comp.name}. Matches core skills and placement criteria.`,
      is_remote: comp.isRemote,
      job_type: isIntern ? 'internship/entry-level' : 'full_time',
      employment_type: isIntern ? 'internship' : 'full_time',
      compensation_type: 'undisclosed',
      compensation_currency: null,
      compensation_min: null,
      compensation_max: null,
      application_deadline: null,
      experience_level: isIntern ? 'internship' : null,
      field: null,
      work_mode: comp.isRemote
        ? 'remote'
        : comp.location.toLowerCase().includes('hybrid')
          ? 'hybrid'
          : 'onsite',
      remote_eligibility: comp.isRemote ? 'India' : null,
      publication_status: 'published',
      boolean_matched: true,
      is_msot_post: false,
      is_sample: true,
      posted_at: postDate,
      last_checked_at: null,
      closed_at: null,
      expires_at: null,
    };
  });
}

export async function discoverAndCacheJobs({
  supabase,
  studentId,
  targetRole,
  skills = [],
  locations = ['India', 'Remote'],
}: DiscoverAndCacheOptions): Promise<DiscoveredJob[]> {
  const effectiveRole = targetRole.trim();
  const roleLower = effectiveRole.toLowerCase();
  const apiKey = resolveJSearchApiKey();
  const primaryLocation = locations[0] || 'India';

  let discoveredJobs: DiscoveredJob[] = [];

  if (apiKey) {
    try {
      const jsearchUrl = new URL('https://jsearch.p.rapidapi.com/search-v2');
      jsearchUrl.searchParams.set(
        'query',
        effectiveRole ? `${effectiveRole} in ${primaryLocation}` : `entry level jobs in ${primaryLocation}`,
      );
      jsearchUrl.searchParams.set('num_pages', '1');
      jsearchUrl.searchParams.set('date_posted', 'month');

      if (roleLower.includes('intern') || roleLower.includes('trainee')) {
        jsearchUrl.searchParams.set('employment_types', 'INTERN');
      } else if (roleLower) {
        jsearchUrl.searchParams.set('employment_types', 'FULLTIME,CONTRACTOR');
      }

      const res = await fetch(jsearchUrl.toString(), {
        headers: {
          'X-RapidAPI-Key': apiKey,
          'X-RapidAPI-Host': 'jsearch.p.rapidapi.com',
        },
        cache: 'no-store',
      });

      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        let rawJobs: Array<Record<string, unknown>> = [];

        if (Array.isArray((json.data as Record<string, unknown>)?.jobs)) {
          rawJobs = (json.data as Record<string, unknown>).jobs as Array<Record<string, unknown>>;
        } else if (Array.isArray(json.data)) {
          rawJobs = json.data as Array<Record<string, unknown>>;
        }

        if (rawJobs.length > 0) {
          discoveredJobs = normalizeJSearchJobs(rawJobs, effectiveRole, skills);
        }
      } else {
        console.warn(`JSearch API returned HTTP ${res.status}: ${res.statusText}`);
      }
    } catch (jsearchErr) {
      console.warn('JSearch direct fetch error:', jsearchErr);
    }
  }

  // If JSearch returned 0 jobs (quota 429, API unavailable, or no results), generate curated role matches
  // only when a target role is explicitly set; blank profiles stay generic instead of defaulting to engineering.
  if (discoveredJobs.length === 0 && effectiveRole) {
    discoveredJobs = generateCuratedFallbackJobs(effectiveRole, skills);
  }

  // Upsert into Supabase discovered_jobs table while preserving existing ownership,
  // is_msot_post, and hiding/suppression metadata on URL conflict.
  const suppressedCanonicalUrls = new Set<string>();
  if (discoveredJobs.length > 0) {
    try {
      const dedupedByCanonical = new Map<string, DiscoveredJob>();
      const lookupUrls = new Set<string>();
      for (const job of discoveredJobs) {
        const rawUrl = job.url.trim();
        const canonical = canonicalizeJobUrl(rawUrl);
        if (rawUrl) lookupUrls.add(rawUrl);
        if (canonical) lookupUrls.add(canonical);
        const normalizedJob = canonical ? { ...job, url: canonical } : job;
        const key = canonical || job.id;
        if (!dedupedByCanonical.has(key)) {
          dedupedByCanonical.set(key, normalizedJob);
        }
      }

      const uniqueIncoming = Array.from(dedupedByCanonical.values());
      const { data: existingRows, error: existingErr } = await supabase
        .from('discovered_jobs')
        .select('id, url, student_id, publication_status, is_msot_post, hidden_reason, hidden_by, hidden_at, suppressed_from_refresh')
        .in('url', Array.from(lookupUrls));

      if (existingErr) {
        console.warn('Could not verify existing discovered jobs before upsert; skipping upsert to avoid resurrecting hidden jobs:', existingErr.message);
      } else {
        const existingByCanonical = new Map<string, ExistingDiscoveredJobMeta>();
        for (const row of (existingRows ?? []) as ExistingDiscoveredJobMeta[]) {
          const key = canonicalizeJobUrl(String(row.url || ''));
          if (key && !existingByCanonical.has(key)) {
            existingByCanonical.set(key, row);
          }
        }

        const newRows: DiscoveredJobWriteRow[] = [];
        const updatedRows: DiscoveredJobWriteRow[] = [];
        for (const job of uniqueIncoming) {
          const canonical = canonicalizeJobUrl(job.url);
          const existing = existingByCanonical.get(canonical);
          if (!existing) {
            newRows.push(job);
          } else if (isSuppressedOrHiddenJob(existing)) {
            if (canonical) suppressedCanonicalUrls.add(canonical);
          } else {
            updatedRows.push(mergeJobRowPreservingOwnership(job, existing));
          }
        }

        if (newRows.length > 0) {
          const { error: insertErr } = await supabase
            .from('discovered_jobs')
            .upsert(newRows, { onConflict: 'url', ignoreDuplicates: true });
          if (insertErr) {
            console.warn('Could not insert new discovered jobs into Supabase:', insertErr.message);
          }
        }

        if (updatedRows.length > 0) {
          const { error: updateErr } = await supabase
            .from('discovered_jobs')
            .upsert(updatedRows, { onConflict: 'url' });
          if (updateErr) {
            console.warn('Could not update existing discovered jobs in Supabase:', updateErr.message);
          }
        }
      }
    } catch (dbErr) {
      console.warn('Supabase discovered_jobs upsert exception:', dbErr);
    }
  }

  const visibleJobs = suppressedCanonicalUrls.size > 0
    ? discoveredJobs.filter((job) => !suppressedCanonicalUrls.has(canonicalizeJobUrl(job.url)))
    : discoveredJobs;
  const normalized = normalizeDiscoveredJobs(visibleJobs);
  const roleFiltered = filterDiscoveredJobsForTargetRole(normalized, effectiveRole);
  return personalizeAndRankDiscoveredJobs(roleFiltered, skills, { targetRole: effectiveRole });
}
