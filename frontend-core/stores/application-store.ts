'use client';

import { create } from 'zustand';
import type { ApplicationStatus, JobApplication } from '@/types';
import { loadFromStorage, saveToStorage } from '@/lib/storage';
import { normalizeApplications } from '@/lib/data-adapters';
import { isSupabaseConfigured, supabase } from '@/lib/supabase-client';
import {
  findMatchingApplication,
  getApplicationIdentityKey,
  mergeExistingApplicationUpdates,
  normalizeJobId,
} from '@/lib/applications';

type NewApplication = Omit<JobApplication, 'id' | 'createdAt'>;

interface ApplicationState {
  applications: JobApplication[];
  isHydrated: boolean;
  error: string | null;
  hydrate: (userId?: string) => Promise<void>;
  addApplication: (application: NewApplication) => Promise<void>;
  updateApplication: (id: string, updates: Partial<JobApplication>) => Promise<void>;
  deleteApplication: (id: string) => Promise<void>;
  moveApplication: (id: string, status: ApplicationStatus) => Promise<void>;
  reset: () => void;
}

const inFlightAdds = new Map<string, Promise<void>>();
const pendingInsertIds = new Map<string, string>();

function loadLocalApplications(userId?: string): JobApplication[] {
  if (!userId) return [];
  const stored = loadFromStorage<unknown>('applications', []);
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (item): item is JobApplication =>
      typeof item === 'object' &&
      item !== null &&
      'id' in item &&
      typeof item.id === 'string' &&
      'userId' in item &&
      item.userId === userId,
  );
}

function persistLocalForUser(userId: string, userApplications: JobApplication[]): void {
  const stored = loadFromStorage<unknown>('applications', []);
  const safeStored = Array.isArray(stored) ? stored : [];
  const otherUsersApplications = safeStored.filter(
    (item): item is JobApplication =>
      typeof item === 'object' &&
      item !== null &&
      'userId' in item &&
      typeof item.userId === 'string' &&
      item.userId !== userId,
  );
  saveToStorage('applications', [...userApplications, ...otherUsersApplications]);
}

function upsertApplicationInList(list: JobApplication[], next: JobApplication): JobApplication[] {
  return [next, ...list.filter((item) => item.id !== next.id)];
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (code === '23505') return true;
  const message = 'message' in error && typeof error.message === 'string' ? error.message.toLowerCase() : '';
  return message.includes('duplicate key') || message.includes('unique constraint');
}

function isPostgrestError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.length > 0
  );
}

function toError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' && error.message.trim()) {
    return new Error(error.message);
  }
  return new Error(fallback);
}

async function fetchExistingApplicationFromSupabase(
  candidate: NewApplication,
): Promise<JobApplication | undefined> {
  const jobId = normalizeJobId(candidate.jobId);
  const query = jobId
    ? supabase
      .from('application_tracker')
      .select('*')
      .eq('student_id', candidate.userId)
      .eq('job_id', jobId)
      .limit(1)
    : supabase
      .from('application_tracker')
      .select('*')
      .eq('student_id', candidate.userId)
      .is('job_id', null);

  const { data, error } = await query;
  if (error) throw toError(error, 'Unable to reconcile existing application.');
  return findMatchingApplication(normalizeApplications(data as unknown), candidate);
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function toIsoTimestamptz(value: string, label: string): string {
  const trimmed = value.trim();
  const dateOnlyMatch = trimmed.match(DATE_ONLY_PATTERN);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new Error(`Invalid ${label}.`);
    }
    return `${trimmed}T00:00:00.000Z`;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ${label}.`);
  }
  return parsed.toISOString();
}

export function statusAppliedAt(status: ApplicationStatus, date: string): string | null {
  if (status === 'saved') return null;
  const trimmed = date.trim();
  if (!trimmed) {
    if (status === 'withdrawn' || status === 'archived') return null;
    return new Date().toISOString();
  }
  return toIsoTimestamptz(trimmed, 'application date');
}

export function formatFollowUpDate(date?: string): string | null {
  if (!date || !date.trim()) return null;
  return toIsoTimestamptz(date, 'follow-up date');
}

export const useApplicationStore = create<ApplicationState>((set, get) => ({
  applications: [],
  isHydrated: false,
  error: null,

  hydrate: async (userId) => {
    if (!isSupabaseConfigured || !userId) {
      set({ applications: loadLocalApplications(userId), isHydrated: true, error: null });
      return;
    }

    try {
      const { data, error } = await supabase
        .from('application_tracker')
        .select('*')
        .eq('student_id', userId)
        .order('updated_at', { ascending: false });
      if (error) throw error;
      set({ applications: normalizeApplications(data as unknown), isHydrated: true, error: null });
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : 'Unable to load applications from Supabase.';
      set({
        applications: loadLocalApplications(userId),
        isHydrated: true,
        error: message,
      });
    }
  },

  addApplication: async (application) => {
    const userId = application.userId.trim();
    const company = application.company.trim();
    const jobTitle = application.jobTitle.trim();
    if (!userId) throw new Error('A signed-in user is required to save an application.');
    if (!company || !jobTitle) throw new Error('Company name and job title are required.');

    const normalizedApp: NewApplication = {
      ...application,
      userId,
      company,
      jobTitle,
      jobId: normalizeJobId(application.jobId),
      jobPostingUrl: application.jobPostingUrl?.trim() || undefined,
      notes: application.notes?.trim() || undefined,
      followUpDate: application.followUpDate?.trim() || undefined,
    };

    const identityKey = getApplicationIdentityKey(normalizedApp);
    const existingInFlight = inFlightAdds.get(identityKey);
    if (existingInFlight) {
      await existingInFlight;
      return;
    }

    const work = (async (): Promise<void> => {
      const existing = findMatchingApplication(get().applications, normalizedApp);
      if (existing) {
        const updates = mergeExistingApplicationUpdates(existing, normalizedApp);
        if (Object.keys(updates).length === 0) return;
        await get().updateApplication(existing.id, updates);
        return;
      }

      const appliedAt = statusAppliedAt(normalizedApp.status, normalizedApp.applicationDate);
      const followUpDate = formatFollowUpDate(normalizedApp.followUpDate);
      const createdAt = new Date().toISOString();

      if (isSupabaseConfigured) {
        const insertId = pendingInsertIds.get(identityKey) ?? crypto.randomUUID();
        pendingInsertIds.set(identityKey, insertId);

        const { data, error } = await supabase
          .from('application_tracker')
          .insert({
            id: insertId,
            student_id: normalizedApp.userId,
            job_id: normalizedApp.jobId ?? null,
            company: normalizedApp.company,
            role: normalizedApp.jobTitle,
            url: normalizedApp.jobPostingUrl ?? null,
            status: normalizedApp.status,
            applied_at: appliedAt,
            follow_up_date: followUpDate,
            notes: normalizedApp.notes ?? null,
            created_at: createdAt,
            updated_at: createdAt,
          })
          .select('*')
          .single();

        if (error) {
          if (isUniqueViolation(error)) {
            const reconciled = await fetchExistingApplicationFromSupabase(normalizedApp);
            if (!reconciled) {
              throw toError(error, 'Duplicate application could not be reconciled.');
            }
            const reconciledUpdates = mergeExistingApplicationUpdates(reconciled, normalizedApp);
            set({
              applications: upsertApplicationInList(get().applications, reconciled),
              error: null,
            });
            pendingInsertIds.delete(identityKey);
            if (Object.keys(reconciledUpdates).length > 0) {
              await get().updateApplication(reconciled.id, reconciledUpdates);
            }
            return;
          }
          if (isPostgrestError(error)) {
            pendingInsertIds.delete(identityKey);
          }
          throw toError(error, 'Unable to save application.');
        }

        const [savedApplication] = normalizeApplications([data] as unknown);
        if (!savedApplication) {
          pendingInsertIds.delete(identityKey);
          throw new Error('Supabase returned an invalid application.');
        }
        pendingInsertIds.delete(identityKey);
        set({
          applications: upsertApplicationInList(get().applications, savedApplication),
          error: null,
        });
        return;
      }

      const newApplication: JobApplication = {
        ...normalizedApp,
        id: crypto.randomUUID(),
        createdAt,
      };
      const applications = upsertApplicationInList(get().applications, newApplication);
      persistLocalForUser(
        newApplication.userId,
        applications.filter((item) => item.userId === newApplication.userId),
      );
      set({ applications, error: null });
    })();

    inFlightAdds.set(identityKey, work);
    try {
      await work;
    } finally {
      inFlightAdds.delete(identityKey);
    }
  },

  updateApplication: async (id, updates) => {
    const existing = get().applications.find((application) => application.id === id);
    if (!existing) throw new Error('Application not found.');
    const next: JobApplication = {
      ...existing,
      ...updates,
      jobId: normalizeJobId('jobId' in updates ? updates.jobId : existing.jobId),
    };
    const appliedAt = statusAppliedAt(next.status, next.applicationDate);
    const followUpDate = formatFollowUpDate(next.followUpDate);

    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('application_tracker')
        .update({
          job_id: next.jobId ?? null,
          company: next.company,
          role: next.jobTitle,
          url: next.jobPostingUrl?.trim() || null,
          status: next.status,
          applied_at: appliedAt,
          follow_up_date: followUpDate,
          notes: next.notes?.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id);
      if (error) throw toError(error, 'Unable to update application.');
    }

    const applications = get().applications.map((application) =>
      application.id === id ? next : application
    );
    if (!isSupabaseConfigured) {
      persistLocalForUser(
        existing.userId,
        applications.filter((application) => application.userId === existing.userId),
      );
    }
    set({ applications, error: null });
  },

  deleteApplication: async (id) => {
    const existing = get().applications.find((application) => application.id === id);
    if (!isSupabaseConfigured && !existing) {
      throw new Error('Application not found.');
    }

    if (isSupabaseConfigured) {
      const { error } = await supabase.from('application_tracker').delete().eq('id', id);
      if (error) throw toError(error, 'Unable to delete application.');
    }

    const applications = get().applications.filter((application) => application.id !== id);
    if (!isSupabaseConfigured && existing) {
      persistLocalForUser(
        existing.userId,
        applications.filter((application) => application.userId === existing.userId),
      );
    }
    set({ applications, error: null });
  },

  moveApplication: async (id, status) => {
    await get().updateApplication(id, { status });
  },

  reset: () => {
    inFlightAdds.clear();
    pendingInsertIds.clear();
    set({ applications: [], isHydrated: false, error: null });
  },
}));
