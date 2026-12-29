import type { ProjectGitHubMetadata, ProjectItem, ProjectUserEdits } from '@/types';

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  fullName: string;
  canonicalUrl: string;
}

export type EditableProjectField = 'title' | 'description' | 'liveUrl';

export interface MergeGitHubRefreshResult {
  project: ProjectItem;
  preservedFields: EditableProjectField[];
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const RESERVED_OWNER_PATHS = new Set([
  'about',
  'collections',
  'enterprise',
  'events',
  'explore',
  'features',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'organizations',
  'orgs',
  'pricing',
  'search',
  'security',
  'settings',
  'signup',
  'site',
  'sponsors',
  'topics',
  'trending',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function readNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

export function readSafeHttpUrl(value: unknown): string | undefined {
  const raw = readOptionalString(value);
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function parseGitHubRepoUrl(input: string | null | undefined): ParsedGitHubRepo | null {
  if (!input || !input.trim()) return null;
  let candidate = input.trim();
  if (!candidate.includes('://')) {
    const lower = candidate.toLowerCase();
    if (lower.startsWith('github.com/') || lower.startsWith('www.github.com/')) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (parsed.username || parsed.password) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  const owner = segments[0].trim();
  let repo = segments[1].trim();
  if (repo.endsWith('.git')) {
    repo = repo.slice(0, -4);
  }

  if (RESERVED_OWNER_PATHS.has(owner.toLowerCase())) return null;
  if (!GITHUB_OWNER_RE.test(owner)) return null;
  if (!GITHUB_REPO_RE.test(repo) || repo === '.' || repo === '..') return null;

  const fullName = `${owner}/${repo}`;
  return {
    owner,
    repo,
    fullName,
    canonicalUrl: `https://github.com/${fullName}`,
  };
}

export function normalizeGitHubMetadata(value: unknown): ProjectGitHubMetadata | null {
  if (!isRecord(value)) return null;

  const owner = readOptionalString(value.owner);
  const name = readOptionalString(value.name);
  const fullName =
    readOptionalString(value.fullName) ??
    readOptionalString(value.full_name) ??
    (owner && name ? `${owner}/${name}` : undefined);
  const htmlUrl =
    readSafeHttpUrl(value.htmlUrl) ??
    readSafeHttpUrl(value.html_url) ??
    (fullName ? `https://github.com/${fullName}` : undefined);
  const fetchedAt =
    readOptionalString(value.fetchedAt) ??
    readOptionalString(value.fetched_at);

  if (!owner || !name || !fullName || !htmlUrl || !fetchedAt) return null;

  const descriptionRaw = value.description;
  const description = typeof descriptionRaw === 'string' ? descriptionRaw : null;
  const defaultBranch =
    readOptionalString(value.defaultBranch) ??
    readOptionalString(value.default_branch) ??
    null;
  const homepage =
    readSafeHttpUrl(value.homepage) ?? null;
  const pushedAt =
    readOptionalString(value.pushedAt) ??
    readOptionalString(value.pushed_at) ??
    null;
  const rawDays = value.daysSincePush ?? value.days_since_push;
  const daysSincePush =
    typeof rawDays === 'number' && Number.isFinite(rawDays) ? Math.floor(rawDays) : null;
  const rawRecent = value.hasRecentActivity ?? value.has_recent_activity;
  const hasRecentActivity = typeof rawRecent === 'boolean' ? rawRecent : undefined;
  const rawHasReadme = value.hasReadme ?? value.has_readme;
  const hasReadme = typeof rawHasReadme === 'boolean' ? rawHasReadme : undefined;
  const readmePreviewRaw = value.readmePreview ?? value.readme_preview;
  const readmePreview = typeof readmePreviewRaw === 'string' && readmePreviewRaw.trim().length > 0
    ? readmePreviewRaw
    : null;
  const rawCacheHit = value.cacheHit ?? value.cache_hit;
  const unavailableChecks = readStringArray(value.unavailableChecks ?? value.unavailable_checks);
  const rawForks = value.forks;
  const rawIsFork = value.isFork ?? value.is_fork;

  return {
    owner,
    name,
    fullName,
    htmlUrl,
    description,
    defaultBranch,
    languages: readStringArray(value.languages),
    topics: readStringArray(value.topics),
    stars: readNonNegativeInt(value.stars, 0),
    forks: typeof rawForks === 'number' && Number.isFinite(rawForks) ? Math.floor(rawForks) : undefined,
    isFork: typeof rawIsFork === 'boolean' ? rawIsFork : undefined,
    homepage,
    pushedAt,
    daysSincePush,
    hasRecentActivity,
    hasReadme,
    readmePreview,
    fetchedAt,
    cacheHit: typeof rawCacheHit === 'boolean' ? rawCacheHit : undefined,
    unavailableChecks: unavailableChecks.length > 0 ? unavailableChecks : undefined,
  };
}

export function normalizeUserEditedFields(value: unknown): ProjectUserEdits | undefined {
  if (!isRecord(value)) return undefined;
  const edits: ProjectUserEdits = {};
  if (value.title === true) edits.title = true;
  if (value.description === true) edits.description = true;
  if (value.liveUrl === true) edits.liveUrl = true;
  return Object.keys(edits).length > 0 ? edits : undefined;
}

export interface MergeGitHubRefreshOptions {
  editedFields?: ProjectUserEdits;
  replaceRepoIfDifferent?: boolean;
}

export function mergeGitHubRefreshIntoProject(
  existing: ProjectItem,
  fresh: ProjectGitHubMetadata,
  options: MergeGitHubRefreshOptions = {},
): MergeGitHubRefreshResult {
  const prevMeta = existing.githubMetadata;
  const edited: ProjectUserEdits = {
    ...(existing.userEditedFields ?? {}),
    ...(options.editedFields ?? {}),
  };
  const isDifferentRepo = Boolean(
    options.replaceRepoIfDifferent &&
      prevMeta &&
      prevMeta.fullName.toLowerCase() !== fresh.fullName.toLowerCase(),
  );

  const preservedFields: EditableProjectField[] = [];
  const nextEdited: ProjectUserEdits = {};

  const existingTitle = (existing.title ?? existing.name ?? '').trim();
  const titleWasCustom =
    edited.title === true ||
    (!isDifferentRepo &&
      Boolean(existingTitle) &&
      (!prevMeta || existingTitle !== prevMeta.name.trim()));

  let nextTitle: string;
  if (titleWasCustom) {
    nextTitle = existingTitle;
    nextEdited.title = true;
    preservedFields.push('title');
  } else {
    nextTitle = fresh.name;
  }

  const existingDescription = (existing.description ?? '').trim();
  const prevDesc = (prevMeta?.description ?? '').trim();
  const descriptionWasCustom =
    edited.description === true ||
    (!isDifferentRepo &&
      Boolean(existingDescription) &&
      (!prevMeta || existingDescription !== prevDesc));

  let nextDescription: string;
  if (descriptionWasCustom) {
    nextDescription = existing.description ?? '';
    nextEdited.description = true;
    preservedFields.push('description');
  } else {
    nextDescription = fresh.description ?? '';
  }

  const existingLiveUrl = (existing.liveUrl ?? '').trim();
  const prevHomepage = (prevMeta?.homepage ?? '').trim();
  const liveUrlWasCustom =
    edited.liveUrl === true ||
    (!isDifferentRepo &&
      Boolean(existingLiveUrl) &&
      (!prevMeta || existingLiveUrl !== prevHomepage));

  let nextLiveUrl: string | undefined;
  if (liveUrlWasCustom) {
    nextLiveUrl = existingLiveUrl || undefined;
    nextEdited.liveUrl = true;
    preservedFields.push('liveUrl');
  } else {
    nextLiveUrl = fresh.homepage ?? undefined;
  }

  const project: ProjectItem = {
    ...existing,
    name: nextTitle || fresh.name,
    title: nextTitle || fresh.name,
    repoUrl: fresh.htmlUrl,
    repositoryUrl: fresh.htmlUrl,
    githubUrl: fresh.htmlUrl,
    liveUrl: nextLiveUrl,
    description: nextDescription,
    source: 'github',
    githubMetadata: fresh,
    ...(Object.keys(nextEdited).length > 0 ? { userEditedFields: nextEdited } : { userEditedFields: undefined }),
  };

  return { project, preservedFields };
}

export function formatGitHubActivityLabel(meta: ProjectGitHubMetadata): string {
  if (meta.daysSincePush !== null && meta.daysSincePush !== undefined) {
    const recency = meta.daysSincePush <= 0
      ? 'today'
      : `${meta.daysSincePush}d ago`;
    return meta.hasRecentActivity
      ? `Active · pushed ${recency}`
      : `Inactive · pushed ${recency}`;
  }
  if (meta.pushedAt) {
    const parsed = new Date(meta.pushedAt);
    if (!Number.isNaN(parsed.getTime())) {
      return `Pushed ${parsed.toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
    }
  }
  return 'Activity unavailable';
}

export function formatFetchedAtLabel(iso: string | undefined): string {
  if (!iso) return 'Freshness unavailable';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Freshness unavailable';
  return parsed.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
