import type { JobApplication } from '@/types';

export interface DashboardApplicationCounts {
  total: number;
  saved: number;
  applied: number;
  shortlisted: number;
  interviewing: number;
  offer: number;
  rejected: number;
  withdrawn: number;
  archived: number;
}

export function getDashboardApplicationCounts(
  applications: readonly Pick<JobApplication, 'status'>[]
): DashboardApplicationCounts {
  return {
    total: applications.length,
    saved: applications.filter((a) => a.status === 'saved').length,
    applied: applications.filter((a) => a.status === 'applied').length,
    shortlisted: applications.filter((a) => a.status === 'shortlisted').length,
    interviewing: applications.filter(
      (a) => a.status === 'interview' || a.status === 'interviewing'
    ).length,
    offer: applications.filter((a) => a.status === 'offer').length,
    rejected: applications.filter((a) => a.status === 'rejected').length,
    withdrawn: applications.filter((a) => a.status === 'withdrawn').length,
    archived: applications.filter((a) => a.status === 'archived').length,
  };
}
