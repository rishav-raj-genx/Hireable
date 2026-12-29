'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Archive,
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  Eye,
  EyeOff,
  History,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { SkillsCombobox } from '@/components/admin/SkillsCombobox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import {
  summarizeMsotJobs,
  validateMsotJobInput,
  type MsotJobFormInput,
} from '@/lib/admin-dashboard';
import { supabase } from '@/lib/supabase-client';
import { revalidateJobsCache } from '@/app/actions/revalidate-jobs';
import type {
  MsotJobAuditLog,
  MsotJobLifecycleAction,
  MsotJobWithApplicants,
} from '@/lib/msot-jobs';
import type { DiscoveredJob } from '@/types';

interface AdminJobsWorkspaceProps {
  jobs: MsotJobWithApplicants[];
  loadError: string | null;
  importedJobs?: DiscoveredJob[];
  importedJobsError?: string | null;
  auditLogs?: MsotJobAuditLog[];
  auditError?: string | null;
}

interface AuditPayload {
  jobId: string;
  action: MsotJobLifecycleAction;
  previousStatus: DiscoveredJob['publication_status'] | null;
  nextStatus: DiscoveredJob['publication_status'] | null;
  title: string;
  company: string;
  summary: string;
  changes?: Record<string, unknown>;
  applicantUserIds?: string[];
}

const INITIAL_FORM: MsotJobFormInput = {
  title: '',
  company: 'MSOT Partner',
  location: '',
  applicationUrl: '',
  employmentType: 'full_time',
  publicationStatus: 'published',
  requiredSkills: [],
  description: '',
};

const EMPLOYMENT_LABELS: Record<DiscoveredJob['employment_type'], string> = {
  full_time: 'Full time',
  part_time: 'Part time',
  contract: 'Contract',
  internship: 'Internship',
};

function formatDate(value: string | null): string {
  if (!value) return 'Date unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function initials(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || 'CA';
}

function toFormState(job: MsotJobWithApplicants): MsotJobFormInput {
  return {
    title: job.title,
    company: job.company,
    location: job.location,
    applicationUrl: job.url,
    employmentType: job.employment_type,
    publicationStatus: job.publication_status,
    requiredSkills: job.required_skills,
    description: job.description,
  };
}

function isEmploymentType(value: string): value is DiscoveredJob['employment_type'] {
  return value === 'full_time' || value === 'part_time' || value === 'contract' || value === 'internship';
}

function isPublicationStatus(value: string): value is DiscoveredJob['publication_status'] {
  return value === 'published' || value === 'unpublished' || value === 'closed' || value === 'retired';
}

function statusBadgeClasses(status: DiscoveredJob['publication_status']): string {
  if (status === 'published') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
  if (status === 'closed') return 'border-red-500/30 bg-red-500/10 text-red-300';
  if (status === 'retired') return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
  return 'border-stone-700 bg-stone-900 text-stone-400';
}

async function refreshJobsCacheWithNotice(): Promise<void> {
  try {
    const result = await revalidateJobsCache();
    if (!result.success) {
      toast.warning('Changes saved, but the student job feed cache could not be refreshed automatically.');
    }
  } catch {
    toast.warning('Changes saved, but the student job feed cache could not be refreshed automatically.');
  }
}

const EMPTY_AUDIT_LOGS: MsotJobAuditLog[] = [];

export function AdminJobsWorkspace({
  jobs,
  loadError,
  importedJobs,
  importedJobsError = null,
  auditLogs = EMPTY_AUDIT_LOGS,
  auditError = null,
}: AdminJobsWorkspaceProps) {
  const router = useRouter();
  const [jobList, setJobList] = useState<MsotJobWithApplicants[]>(jobs);
  const [importedList, setImportedList] = useState<DiscoveredJob[]>(importedJobs ?? []);
  const [auditList, setAuditList] = useState<MsotJobAuditLog[]>(auditLogs);
  const [form, setForm] = useState<MsotJobFormInput>(INITIAL_FORM);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MsotJobWithApplicants | null>(null);
  const [hideTarget, setHideTarget] = useState<DiscoveredJob | null>(null);
  const [hideReason, setHideReason] = useState('');
  const [moderatingJobId, setModeratingJobId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingJobId, setPendingJobId] = useState<string | null>(null);

  useEffect(() => {
    setImportedList(importedJobs ?? []);
  }, [importedJobs]);

  const showImportedModeration = importedJobs !== undefined || Boolean(importedJobsError);

  const runModerationAction = async (
    job: DiscoveredJob,
    action: 'hide' | 'restore',
    reason?: string,
  ): Promise<void> => {
    if (moderatingJobId) return;
    if (action === 'hide' && !reason?.trim()) {
      toast.error('Enter a moderation reason before hiding this job.');
      return;
    }
    setModeratingJobId(job.id);
    try {
      const response = await fetch('/api/admin/jobs/moderate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId: job.id,
          action,
          ...(action === 'hide' ? { reason: reason?.trim() } : {}),
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      const record =
        typeof payload === 'object' && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : {};
      if (!response.ok) {
        const message =
          typeof record.error === 'string' && record.error.trim()
            ? record.error
            : `Could not ${action} imported job.`;
        throw new Error(message);
      }

      const updatedRaw =
        typeof record.job === 'object' && record.job !== null && !Array.isArray(record.job)
          ? (record.job as Record<string, unknown>)
          : null;
      setImportedList((current) =>
        current.map((item) => {
          if (item.id !== job.id) return item;
          if (action === 'hide') {
            return {
              ...item,
              publication_status: 'unpublished',
              hidden_reason: typeof updatedRaw?.hidden_reason === 'string' ? updatedRaw.hidden_reason : (reason?.trim() ?? null),
              hidden_by: typeof updatedRaw?.hidden_by === 'string' ? updatedRaw.hidden_by : item.hidden_by ?? null,
              hidden_at: typeof updatedRaw?.hidden_at === 'string' ? updatedRaw.hidden_at : new Date().toISOString(),
              suppressed_from_refresh: true,
            };
          }
          return {
            ...item,
            publication_status: 'published',
            hidden_reason: null,
            hidden_by: null,
            hidden_at: null,
            suppressed_from_refresh: false,
          };
        }),
      );
      await refreshJobsCacheWithNotice();
      if (typeof record.warning === 'string' && record.warning.trim()) {
        toast.warning(record.warning);
      } else {
        toast.success(
          action === 'hide'
            ? 'Imported job hidden and suppressed from future refreshes.'
            : 'Imported job restored to the student feed.',
        );
      }
      setHideTarget(null);
      setHideReason('');
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : `Could not ${action} imported job.`);
    } finally {
      setModeratingJobId(null);
    }
  };

  useEffect(() => {
    setJobList(jobs);
  }, [jobs]);

  useEffect(() => {
    setAuditList(auditLogs);
  }, [auditLogs]);

  const recordLifecycleEvent = async (payload: AuditPayload): Promise<number | null> => {
    try {
      const response = await fetch('/api/admin/jobs/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        warning?: string | null;
        auditLog?: MsotJobAuditLog | null;
        notifiedCount?: number;
      } | null;

      if (!response.ok) {
        toast.warning(`Job updated, but audit log/notifications failed: ${body?.error || 'Request rejected.'}`);
        return null;
      }

      if (body?.auditLog) {
        setAuditList((current) => [body.auditLog as MsotJobAuditLog, ...current].slice(0, 25));
      }
      if (body?.warning) {
        toast.warning(body.warning);
      }
      return typeof body?.notifiedCount === 'number' ? body.notifiedCount : null;
    } catch {
      toast.warning('Job updated, but audit log/notifications could not be recorded.');
      return null;
    }
  };

  const summary = useMemo(() => summarizeMsotJobs(jobList), [jobList]);

  const updateField = <Key extends keyof MsotJobFormInput,>(key: Key, value: MsotJobFormInput[Key]): void => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const resetForm = (): void => {
    setEditingJobId(null);
    setForm(INITIAL_FORM);
  };

  const startEdit = (job: MsotJobWithApplicants): void => {
    setEditingJobId(job.id);
    setForm(toFormState(job));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isSubmitting) return;

    const validation = validateMsotJobInput(form);
    if (!validation.valid || validation.error) {
      toast.error(validation.error ?? 'Check the job form fields and try again.');
      return;
    }

    const { normalized } = validation;
    setIsSubmitting(true);
    const now = new Date().toISOString();
    const isRemote = /\bremote\b/i.test(normalized.location);

    try {
      if (editingJobId) {
        const previousJob = jobList.find((job) => job.id === editingJobId) ?? null;
        const { data, error } = await supabase
          .from('discovered_jobs')
          .update({
            title: normalized.title,
            company: normalized.company,
            location: normalized.location,
            url: normalized.applicationUrl,
            description: normalized.description,
            required_skills: normalized.requiredSkills,
            is_remote: isRemote,
            job_type: normalized.employmentType,
            employment_type: normalized.employmentType,
            publication_status: normalized.publicationStatus,
            updated_at: now,
          })
          .eq('id', editingJobId)
          .eq('is_msot_post', true)
          .select('id');

        if (error) throw error;
        if (!Array.isArray(data) || data.length === 0) {
          throw new Error('Job posting could not be updated. Check admin permissions or refresh the page.');
        }

        setJobList((current) => current.map((job) => (
          job.id === editingJobId
            ? {
                ...job,
                title: normalized.title,
                company: normalized.company,
                location: normalized.location,
                url: normalized.applicationUrl,
                description: normalized.description,
                required_skills: normalized.requiredSkills,
                is_remote: isRemote,
                job_type: normalized.employmentType,
                employment_type: normalized.employmentType,
                publication_status: normalized.publicationStatus,
              }
            : job
        )));
        await refreshJobsCacheWithNotice();
        await recordLifecycleEvent({
          jobId: editingJobId,
          action: previousJob && previousJob.publication_status !== normalized.publicationStatus
            ? (normalized.publicationStatus === 'published'
                ? 'published'
                : normalized.publicationStatus === 'retired'
                  ? 'retired'
                  : 'unpublished')
            : 'updated',
          previousStatus: previousJob?.publication_status ?? null,
          nextStatus: normalized.publicationStatus,
          title: normalized.title,
          company: normalized.company,
          summary: `Updated "${normalized.title}" (${normalized.publicationStatus}).`,
        });
        resetForm();
        toast.success('MSOT job updated.');
        router.refresh();
        return;
      }

      const id = `msot-${crypto.randomUUID()}`;
      const { error } = await supabase.from('discovered_jobs').insert({
        id,
        title: normalized.title,
        company: normalized.company,
        location: normalized.location,
        url: normalized.applicationUrl,
        source: 'msot',
        description: normalized.description,
        required_skills: normalized.requiredSkills,
        matched_skills: [],
        relevance_score: 0,
        match_reason: 'Official opportunity published by the MSOT placement team.',
        is_remote: isRemote,
        job_type: normalized.employmentType,
        employment_type: normalized.employmentType,
        publication_status: normalized.publicationStatus,
        is_msot_post: true,
        student_id: null,
        posted_at: now,
        updated_at: now,
      });
      if (error) throw error;

      const createdJob: MsotJobWithApplicants = {
        id,
        title: normalized.title,
        company: normalized.company,
        location: normalized.location,
        url: normalized.applicationUrl,
        source: 'msot',
        description: normalized.description,
        required_skills: normalized.requiredSkills,
        matched_skills: [],
        relevance_score: 0,
        match_reason: 'Official opportunity published by the MSOT placement team.',
        is_remote: isRemote,
        job_type: normalized.employmentType,
        employment_type: normalized.employmentType,
        publication_status: normalized.publicationStatus,
        is_msot_post: true,
        posted_at: now,
        applicants: [],
      };
      setJobList((current) => [createdJob, ...current]);
      await refreshJobsCacheWithNotice();
      await recordLifecycleEvent({
        jobId: id,
        action: normalized.publicationStatus === 'published' ? 'published' : 'created',
        previousStatus: null,
        nextStatus: normalized.publicationStatus,
        title: normalized.title,
        company: normalized.company,
        summary: normalized.publicationStatus === 'published'
          ? `Published "${normalized.title}" at ${normalized.company}.`
          : `Saved draft "${normalized.title}" at ${normalized.company}.`,
      });
      resetForm();
      toast.success(
        normalized.publicationStatus === 'published'
          ? 'MSOT job published to the student feed.'
          : 'MSOT job saved as draft (unpublished).',
      );
      router.refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to save the MSOT job.';
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const updateJobStatus = async (
    job: MsotJobWithApplicants,
    nextStatus: DiscoveredJob['publication_status'],
    action: MsotJobLifecycleAction,
    successMessage: string,
    summaryText: string,
  ): Promise<void> => {
    if (pendingJobId) return;
    setPendingJobId(job.id);
    try {
      const { data, error } = await supabase
        .from('discovered_jobs')
        .update({
          publication_status: nextStatus,
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)
        .eq('is_msot_post', true)
        .select('id');

      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error('Publication status could not be updated. Check admin permissions or refresh the page.');
      }

      setJobList((current) => current.map((item) => (
        item.id === job.id ? { ...item, publication_status: nextStatus } : item
      )));
      if (editingJobId === job.id) {
        updateField('publicationStatus', nextStatus);
      }
      await refreshJobsCacheWithNotice();
      await recordLifecycleEvent({
        jobId: job.id,
        action,
        previousStatus: job.publication_status,
        nextStatus,
        title: job.title,
        company: job.company,
        summary: summaryText,
      });
      toast.success(successMessage);
      router.refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to update publication status.';
      toast.error(message);
    } finally {
      setPendingJobId(null);
    }
  };

  const handleTogglePublish = async (job: MsotJobWithApplicants): Promise<void> => {
    const nextStatus: DiscoveredJob['publication_status'] =
      job.publication_status === 'published' ? 'unpublished' : 'published';
    await updateJobStatus(
      job,
      nextStatus,
      nextStatus === 'published' ? 'published' : 'unpublished',
      nextStatus === 'published' ? 'Job posting published.' : 'Job posting unpublished.',
      nextStatus === 'published'
        ? `Published "${job.title}" at ${job.company}.`
        : `Unpublished "${job.title}" at ${job.company}.`,
    );
  };

  const handleRetire = async (job: MsotJobWithApplicants): Promise<void> => {
    await updateJobStatus(
      job,
      'retired',
      'retired',
      'Job posting retired and hidden from students.',
      `Retired "${job.title}" at ${job.company}.`,
    );
  };

  const handleRestore = async (job: MsotJobWithApplicants): Promise<void> => {
    await updateJobStatus(
      job,
      'unpublished',
      'restored',
      'Job posting restored as draft (unpublished).',
      `Restored "${job.title}" at ${job.company} to draft.`,
    );
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!deleteTarget || pendingJobId) return;
    const target = deleteTarget;
    const targetId = target.id;
    setPendingJobId(targetId);
    try {
      const { data, error } = await supabase
        .from('discovered_jobs')
        .delete()
        .eq('id', targetId)
        .eq('is_msot_post', true)
        .select('id');

      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error('Job posting could not be deleted. Check admin permissions or refresh the page.');
      }

      setJobList((current) => current.filter((item) => item.id !== targetId));
      if (editingJobId === targetId) resetForm();
      setDeleteTarget(null);
      await refreshJobsCacheWithNotice();
      await recordLifecycleEvent({
        jobId: targetId,
        action: 'deleted',
        previousStatus: target.publication_status,
        nextStatus: null,
        title: target.title,
        company: target.company,
        summary: `Deleted "${target.title}" at ${target.company}.`,
        applicantUserIds: target.applicants.map((applicant) => applicant.userId),
      });
      toast.success('Job posting deleted.');
      router.refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to delete the job posting.';
      toast.error(message);
    } finally {
      setPendingJobId(null);
    }
  };

  const isEditing = editingJobId !== null;

  return (
    <div className="space-y-6 pb-16">
      <section className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Official opportunities</p>
            <h1 className="mt-2 font-[var(--font-display)] text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
              MSOT job board
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-stone-400">
              Publish, edit, unpublish, or retire verified partner roles and track candidate applicants.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Total</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">{loadError ? '—' : summary.total}</p>
            </div>
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-emerald-400">Published</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">{loadError ? '—' : summary.published}</p>
            </div>
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-stone-400">Drafts</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">{loadError ? '—' : summary.unpublished}</p>
            </div>
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-amber-400">Retired</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">{loadError ? '—' : summary.retired}</p>
            </div>
            <div className="rounded-xl border border-stone-800 bg-stone-900/60 px-4 py-3">
              <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Applicants</p>
              <p className="mt-1 text-2xl font-bold text-stone-100">{loadError ? '—' : summary.totalApplicants}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-[0.9fr_1.1fr]">
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="rounded-2xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 sm:p-7"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-orange-500/20 bg-orange-500/10 text-orange-400">
                {isEditing ? <Pencil className="h-5 w-5" aria-hidden="true" /> : <Plus className="h-5 w-5" aria-hidden="true" />}
              </span>
              <div>
                <h2 className="text-lg font-bold text-stone-100">
                  {isEditing ? 'Edit official role' : 'Post an official role'}
                </h2>
                <p className="mt-0.5 text-xs text-stone-400">
                  {isEditing ? 'Update role details and save changes to Supabase.' : 'Saved immediately with MSOT priority.'}
                </p>
              </div>
            </div>
            {isEditing && (
              <button
                type="button"
                onClick={resetForm}
                disabled={isSubmitting}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-700 px-2.5 py-1.5 text-xs font-medium text-stone-300 transition hover:bg-stone-800 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Cancel
              </button>
            )}
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="job-title" className="text-xs font-medium text-stone-300">Job title</Label>
              <input
                id="job-title"
                value={form.title}
                onChange={(event) => updateField('title', event.target.value)}
                disabled={isSubmitting}
                placeholder="Graduate Software Engineer"
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900/80 px-3.5 text-sm text-stone-200 outline-none placeholder:text-stone-400 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              />
            </div>
            <div>
              <Label htmlFor="job-company" className="text-xs font-medium text-stone-300">Company</Label>
              <input
                id="job-company"
                value={form.company}
                onChange={(event) => updateField('company', event.target.value)}
                disabled={isSubmitting}
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900/80 px-3.5 text-sm text-stone-200 outline-none focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              />
            </div>
            <div>
              <Label htmlFor="job-location" className="text-xs font-medium text-stone-300">Location</Label>
              <input
                id="job-location"
                value={form.location}
                onChange={(event) => updateField('location', event.target.value)}
                disabled={isSubmitting}
                placeholder="Remote · India"
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900/80 px-3.5 text-sm text-stone-200 outline-none placeholder:text-stone-400 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              />
            </div>
            <div>
              <Label htmlFor="job-employment" className="text-xs font-medium text-stone-300">Employment type</Label>
              <select
                id="job-employment"
                value={form.employmentType}
                onChange={(event) => {
                  if (isEmploymentType(event.target.value)) {
                    updateField('employmentType', event.target.value);
                  }
                }}
                disabled={isSubmitting}
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900 px-3.5 text-sm text-stone-200 outline-none focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              >
                {Object.entries(EMPLOYMENT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="job-status" className="text-xs font-medium text-stone-300">Publication status</Label>
              <select
                id="job-status"
                value={form.publicationStatus}
                onChange={(event) => {
                  if (isPublicationStatus(event.target.value)) {
                    updateField('publicationStatus', event.target.value);
                  }
                }}
                disabled={isSubmitting}
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900 px-3.5 text-sm text-stone-200 outline-none focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              >
                <option value="published">Published</option>
                <option value="unpublished">Draft (unpublished)</option>
                {isEditing && form.publicationStatus === 'retired' && (
                  <option value="retired">Retired</option>
                )}
              </select>
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="job-url" className="text-xs font-medium text-stone-300">Application URL</Label>
              <input
                id="job-url"
                type="url"
                value={form.applicationUrl}
                onChange={(event) => updateField('applicationUrl', event.target.value)}
                disabled={isSubmitting}
                placeholder="https://partner.example/jobs/123"
                className="mt-1.5 h-11 w-full rounded-lg border border-stone-800 bg-stone-900/80 px-3.5 text-sm text-stone-200 outline-none placeholder:text-stone-400 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              />
            </div>
            <div className="sm:col-span-2">
              <Label className="text-xs font-medium text-stone-300">Required skills</Label>
              <div className="mt-1.5">
                <SkillsCombobox
                  value={form.requiredSkills}
                  onChange={(skills) => updateField('requiredSkills', skills)}
                  disabled={isSubmitting}
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="job-description" className="text-xs font-medium text-stone-300">Description</Label>
              <textarea
                id="job-description"
                value={form.description}
                onChange={(event) => updateField('description', event.target.value)}
                disabled={isSubmitting}
                rows={5}
                placeholder="Role summary, responsibilities, and candidate expectations…"
                className="mt-1.5 w-full resize-y rounded-lg border border-stone-800 bg-stone-900/80 px-3.5 py-2.5 text-sm leading-relaxed text-stone-200 outline-none placeholder:text-stone-400 focus:border-[#D93829] focus:ring-1 focus:ring-[#D93829]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-5 text-sm font-semibold text-white transition-colors hover:bg-red-700 active:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            {isSubmitting
              ? (isEditing ? 'Saving…' : 'Publishing…')
              : (isEditing ? 'Save changes' : form.publicationStatus === 'published' ? 'Publish MSOT job' : 'Save unpublished job')}
          </button>
        </form>

        <div className="min-w-0 rounded-2xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 sm:p-7">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-orange-400">Applicant activity</p>
              <h2 className="mt-1 text-lg font-bold text-stone-100">Official job postings</h2>
            </div>
            <Users className="h-5 w-5 text-stone-400" aria-hidden="true" />
          </div>

          {loadError && (
            <div className="mt-5 rounded-xl border border-red-900/50 bg-red-950/40 p-4 text-sm text-red-300" role="alert">
              {loadError}
            </div>
          )}
          {jobList.length === 0 ? (
            <div className="mt-6 rounded-xl border border-dashed border-stone-800 px-5 py-12 text-center">
              <BriefcaseBusiness className="mx-auto h-7 w-7 text-stone-400" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium text-stone-200">No MSOT jobs yet</p>
              <p className="mt-1 text-xs text-stone-400">Publish the first official opportunity using the form.</p>
            </div>
          ) : (
            <div className="mt-6 overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-stone-800 font-mono text-xs uppercase tracking-wider text-stone-400">
                    <th className="px-3 pb-3 font-medium">Role</th>
                    <th className="px-3 pb-3 font-medium">Details</th>
                    <th className="px-3 pb-3 font-medium text-right">Applicants</th>
                    <th className="px-3 pb-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {jobList.map((job) => {
                    const isRowPending = pendingJobId === job.id;
                    const isPublished = job.publication_status === 'published';
                    const isRetired = job.publication_status === 'retired';
                    return (
                      <tr key={job.id} className="border-b border-stone-800/80 align-top transition-colors hover:bg-stone-900/40">
                        <td className="px-3 py-4">
                          <div className="flex gap-2.5">
                            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-stone-700 bg-stone-800 text-stone-300">
                              <Building2 className="h-4 w-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="font-semibold text-stone-100">{job.title}</p>
                                <span
                                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${statusBadgeClasses(job.publication_status)}`}
                                >
                                  {job.publication_status}
                                </span>
                              </div>
                              <p className="mt-0.5 text-xs text-stone-400">{job.company}</p>
                              <Link
                                href={job.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-red-400 hover:underline"
                              >
                                Open posting <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                              </Link>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-4 text-xs text-stone-400">
                          <p className="inline-flex items-center gap-1.5 text-stone-300">
                            <MapPin className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
                            {job.location || 'Unspecified'}
                          </p>
                          <p className="mt-1 inline-flex items-center gap-1.5">
                            <CalendarDays className="h-3.5 w-3.5 text-stone-400" aria-hidden="true" />
                            {formatDate(job.posted_at)}
                          </p>
                          <p className="mt-1.5 inline-block rounded border border-stone-700 bg-stone-800 px-1.5 py-0.5 text-stone-300">
                            {EMPLOYMENT_LABELS[job.employment_type]}
                          </p>
                        </td>
                        <td className="px-3 py-4 text-right">
                          {job.applicants.length > 0 ? (
                            <div className="inline-block text-left">
                              <div className="mb-1 text-right font-mono text-xs font-semibold text-stone-200">
                                {job.applicants.length}
                              </div>
                              <ul className="max-h-36 space-y-2 overflow-y-auto pr-1" aria-label={`Applicants for ${job.title}`}>
                                {job.applicants.map((applicant) => (
                                  <li key={`${job.id}:${applicant.userId}`} className="flex items-center gap-2">
                                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-stone-700 bg-stone-800 font-mono text-xs font-semibold text-stone-200">
                                      {initials(applicant.displayName)}
                                    </span>
                                    <span className="min-w-0">
                                      <span className="block truncate text-xs font-medium text-stone-200">{applicant.displayName}</span>
                                      <span className="block truncate text-xs text-stone-400">{applicant.email || formatDate(applicant.appliedAt)}</span>
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : (
                            <span className="text-xs text-stone-400">0</span>
                          )}
                        </td>
                        <td className="px-3 py-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {isRetired ? (
                              <button
                                type="button"
                                onClick={() => void handleRestore(job)}
                                disabled={isRowPending || isSubmitting}
                                aria-label={`Restore ${job.title}`}
                                title="Restore to draft"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-amber-300 transition hover:border-amber-500/30 hover:bg-amber-500/10 disabled:opacity-40"
                              >
                                {isRowPending ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleTogglePublish(job)}
                                  disabled={isRowPending || isSubmitting}
                                  aria-label={`${isPublished ? 'Unpublish' : 'Publish'} ${job.title}`}
                                  title={isPublished ? 'Unpublish' : 'Publish'}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-stone-400 transition hover:border-stone-700 hover:bg-stone-800 hover:text-stone-100 disabled:opacity-40"
                                >
                                  {isRowPending ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                  ) : isPublished ? (
                                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startEdit(job)}
                                  disabled={isRowPending || isSubmitting}
                                  aria-label={`Edit ${job.title}`}
                                  title="Edit"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-stone-400 transition hover:border-stone-700 hover:bg-stone-800 hover:text-stone-100 disabled:opacity-40"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRetire(job)}
                                  disabled={isRowPending || isSubmitting}
                                  aria-label={`Retire ${job.title}`}
                                  title="Retire"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-stone-400 transition hover:border-amber-500/30 hover:bg-amber-500/10 hover:text-amber-300 disabled:opacity-40"
                                >
                                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(job)}
                              disabled={isRowPending || isSubmitting}
                              aria-label={`Delete ${job.title}`}
                              title="Delete"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-stone-400 transition hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {showImportedModeration && (
        <section
          aria-labelledby="imported-job-moderation-heading"
          className="rounded-2xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 sm:p-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-orange-400">
                Refresh suppression
              </p>
              <h2 id="imported-job-moderation-heading" className="mt-1 text-base font-bold text-stone-100">
                Imported job moderation
              </h2>
              <p className="mt-1 text-xs text-stone-400">
                Hidden imported jobs record reason, actor, and timestamp and are skipped by refresh, JSearch, and seed upserts until restored.
              </p>
            </div>
            <span className="font-mono text-xs text-stone-400">
              {importedJobsError ? '—' : `${importedList.length} listing${importedList.length === 1 ? '' : 's'}`}
            </span>
          </div>

          {importedJobsError ? (
            <div role="alert" className="mt-4 rounded-xl border border-red-900/50 bg-red-950/40 p-3 text-xs text-red-300">
              {importedJobsError}
            </div>
          ) : importedList.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed border-stone-800 px-4 py-6 text-center text-xs text-stone-400">
              No imported external jobs available for moderation.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-stone-800/80" aria-label="Imported jobs moderation list">
              {importedList.map((job) => {
                const isSuppressed =
                  job.suppressed_from_refresh === true || Boolean(job.hidden_at);
                const isRowBusy = moderatingJobId === job.id;
                return (
                  <li key={job.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-stone-100">{job.title}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${statusBadgeClasses(job.publication_status)}`}
                        >
                          {job.publication_status}
                        </span>
                        {isSuppressed && (
                          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-amber-200">
                            Suppressed from refresh
                          </span>
                        )}
                      </div>
                      <p className="text-stone-400">
                        {job.company} · {job.location} · {job.source || 'external'}
                      </p>
                      {isSuppressed && (
                        <p className="text-[11px] text-amber-200/90">
                          Reason: {job.hidden_reason || 'Not recorded'}
                          {job.hidden_by ? ` · By ${job.hidden_by}` : ''}
                          {job.hidden_at ? ` · ${formatDate(job.hidden_at)}` : ''}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0">
                      {isSuppressed ? (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void runModerationAction(job, 'restore')}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/20 disabled:opacity-40"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Restore
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => {
                            setHideTarget(job);
                            setHideReason('');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-40"
                        >
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          Hide &amp; suppress
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      <section
        aria-labelledby="msot-audit-trail-heading"
        className="rounded-2xl border border-stone-800 bg-stone-900 p-5 shadow-md shadow-black/40 sm:p-7"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <History className="h-4 w-4 text-orange-400" aria-hidden="true" />
            <h2 id="msot-audit-trail-heading" className="text-base font-bold text-stone-100">
              Lifecycle audit trail
            </h2>
          </div>
          <span className="font-mono text-xs text-stone-400">{auditError ? '—' : `${auditList.length} event${auditList.length === 1 ? '' : 's'}`}</span>
        </div>

        {auditError ? (
          <div role="alert" className="mt-4 rounded-xl border border-red-900/50 bg-red-950/40 p-3 text-xs text-red-300">
            {auditError}
          </div>
        ) : auditList.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-stone-800 px-4 py-6 text-center text-xs text-stone-400">
            No lifecycle changes recorded yet.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-stone-800/80">
            {auditList.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="mr-2 rounded border border-stone-700 bg-stone-800 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-stone-300">
                    {entry.action}
                  </span>
                  <span className="text-stone-200">{entry.summary}</span>
                  <span className="ml-2 text-stone-400">by {entry.actorName}</span>
                </div>
                <span className="font-mono text-[11px] text-stone-400">{formatDate(entry.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <AlertDialog
        open={hideTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setHideTarget(null);
            setHideReason('');
          }
        }}
      >
        <AlertDialogContent className="rounded-xl border border-stone-800 bg-stone-900 text-stone-200 shadow-lg shadow-black/50">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base font-bold text-stone-100">
              Hide &amp; suppress imported job?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-stone-400">
              {hideTarget
                ? `Hide "${hideTarget.title}" at ${hideTarget.company} from student feeds and prevent future refreshes from re-publishing it.`
                : 'Provide a moderation reason to hide and suppress this listing.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="hide-job-reason" className="text-xs text-stone-300">
              Moderation reason *
            </Label>
            <textarea
              id="hide-job-reason"
              rows={3}
              value={hideReason}
              onChange={(event) => setHideReason(event.target.value)}
              placeholder="e.g. Suspicious application link or retired posting"
              className="w-full rounded-lg border border-stone-700 bg-stone-950 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={moderatingJobId !== null}
              className="border-stone-700 bg-stone-950 text-stone-300 hover:bg-stone-800 hover:text-stone-100"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                if (hideTarget) {
                  void runModerationAction(hideTarget, 'hide', hideReason);
                }
              }}
              disabled={moderatingJobId !== null || !hideReason.trim()}
              className="rounded-lg bg-amber-600 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              Hide &amp; suppress
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent className="rounded-xl border border-stone-800 bg-stone-900 text-stone-200 shadow-lg shadow-black/50">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base font-bold text-stone-100">
              Delete this job posting?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-stone-400">
              {deleteTarget
                ? `Permanently delete "${deleteTarget.title}" at ${deleteTarget.company}. This cannot be undone.`
                : 'This action cannot be undone.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={pendingJobId !== null}
              className="border-stone-700 bg-stone-950 text-stone-300 hover:bg-stone-800 hover:text-stone-100"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleConfirmDelete()}
              disabled={pendingJobId !== null}
              className="rounded-lg bg-[#D93829] text-xs font-semibold text-white hover:bg-[#C22F21]"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
