import type { JobPosting } from '@/types';

const OFFICIAL_SOURCES = new Set(['msot', 'msot admin', 'hireable admin']);

export function isOfficialJob(job: JobPosting): boolean {
  if (job.isMsotPost === true) return true;
  return OFFICIAL_SOURCES.has((job.source ?? '').trim().toLowerCase());
}
