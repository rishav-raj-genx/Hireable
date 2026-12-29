import type { ApplicationStatus, JobApplication } from '@/types';

export interface ApplicationIdentity {
  userId: string;
  jobId?: string;
  company: string;
  jobTitle: string;
}

const APPLICATION_STATUS_RANK: Record<ApplicationStatus, number> = {
  saved: 0,
  applied: 1,
  shortlisted: 2,
  interview: 3,
  interviewing: 3,
  offer: 4,
  rejected: 5,
  withdrawn: 6,
  archived: 7,
};

export function normalizeApplicationField(value: string | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeJobId(jobId: string | undefined): string | undefined {
  const trimmed = jobId?.trim();
  return trimmed ? trimmed : undefined;
}

export function getApplicationIdentityKey(candidate: ApplicationIdentity): string {
  const userId = candidate.userId.trim();
  const jobId = normalizeJobId(candidate.jobId);
  if (jobId) {
    return `user:${userId}:job:${jobId}`;
  }
  return `user:${userId}:manual:${normalizeApplicationField(candidate.company)}::${normalizeApplicationField(candidate.jobTitle)}`;
}

export function findMatchingApplication(
  applications: JobApplication[],
  candidate: ApplicationIdentity,
): JobApplication | undefined {
  const candidateUserId = candidate.userId.trim();
  if (!candidateUserId) return undefined;

  const candidateJobId = normalizeJobId(candidate.jobId);
  if (candidateJobId) {
    return applications.find(
      (application) =>
        application.userId === candidateUserId &&
        normalizeJobId(application.jobId) === candidateJobId,
    );
  }

  const candidateCompany = normalizeApplicationField(candidate.company);
  const candidateTitle = normalizeApplicationField(candidate.jobTitle);
  return applications.find(
    (application) =>
      application.userId === candidateUserId &&
      !normalizeJobId(application.jobId) &&
      normalizeApplicationField(application.company) === candidateCompany &&
      normalizeApplicationField(application.jobTitle) === candidateTitle,
  );
}

export function mergeExistingApplicationUpdates(
  existing: JobApplication,
  incoming: Omit<JobApplication, 'id' | 'createdAt'>,
): Partial<JobApplication> {
  const updates: Partial<JobApplication> = {};

  if (APPLICATION_STATUS_RANK[incoming.status] > APPLICATION_STATUS_RANK[existing.status]) {
    updates.status = incoming.status;
    if (existing.status === 'saved' && incoming.status !== 'saved' && incoming.applicationDate.trim()) {
      updates.applicationDate = incoming.applicationDate.trim();
    }
  } else if (!existing.applicationDate.trim() && incoming.applicationDate.trim()) {
    updates.applicationDate = incoming.applicationDate.trim();
  }

  const incomingJobId = normalizeJobId(incoming.jobId);
  if (!normalizeJobId(existing.jobId) && incomingJobId) {
    updates.jobId = incomingJobId;
  }

  const incomingUrl = incoming.jobPostingUrl?.trim();
  if (!existing.jobPostingUrl?.trim() && incomingUrl) {
    updates.jobPostingUrl = incomingUrl;
  }

  const incomingNotes = incoming.notes?.trim();
  if (!existing.notes?.trim() && incomingNotes) {
    updates.notes = incomingNotes;
  }

  const incomingFollowUp = incoming.followUpDate?.trim();
  if (!existing.followUpDate?.trim() && incomingFollowUp) {
    updates.followUpDate = incomingFollowUp;
  }

  return updates;
}

export interface ApplyVisitResult {
  status: 'visited' | 'already_tracked' | 'popup_blocked' | 'error';
  message: string;
  existingStatus?: ApplicationStatus;
}

export function isConfirmedStage(status: ApplicationStatus): boolean {
  return status !== 'saved';
}

export function formatApplicationStageLabel(status: ApplicationStatus): string {
  if (status === 'interview' || status === 'interviewing') return 'Interview';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function isInactiveApplicationStatus(status: ApplicationStatus): boolean {
  return status === 'withdrawn' || status === 'archived';
}

export function isClosedPostingStatus(publicationStatus: unknown): boolean {
  if (typeof publicationStatus !== 'string') return false;
  const normalized = publicationStatus.trim().toLowerCase();
  return normalized === 'closed' || normalized === 'retired' || normalized === 'unpublished';
}

export function buildPracticeInterviewHref(application: Pick<JobApplication, 'jobTitle' | 'company' | 'jobId'>): string {
  const params = new URLSearchParams();
  if (application.jobTitle.trim()) params.set('role', application.jobTitle.trim());
  if (application.company.trim()) params.set('company', application.company.trim());
  if (application.jobId?.trim()) params.set('jobId', application.jobId.trim());
  const query = params.toString();
  return query ? `/dashboard/interview?${query}` : '/dashboard/interview';
}

export function safeApplicationUrl(url?: string): string | null {
  if (!url || !url.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function openExternalPosting(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const popup = window.open(parsed.toString(), '_blank');
  if (!popup) return false;
  try {
    popup.opener = null;
  } catch {
    // Cross-origin windows may restrict modifying opener.
  }
  return true;
}
