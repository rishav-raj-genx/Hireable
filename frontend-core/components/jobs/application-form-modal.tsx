'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { APPLICATION_STATUS_OPTIONS, type ApplicationStatus, type JobApplication } from '@/types';
import { safeApplicationUrl } from '@/lib/applications';

export interface ApplicationFormValues {
  company: string;
  jobTitle: string;
  jobPostingUrl: string;
  status: ApplicationStatus;
  appliedDate: string;
  followUpDate: string;
  notes: string;
}

interface ApplicationFormModalProps {
  mode: 'create' | 'edit';
  initialApplication?: JobApplication;
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (values: ApplicationFormValues) => Promise<void>;
}

function toDateInputValue(raw?: string): string {
  if (!raw || !raw.trim()) return '';
  return raw.trim().slice(0, 10);
}

function initialValues(
  mode: 'create' | 'edit',
  application?: JobApplication,
): ApplicationFormValues {
  if (mode === 'edit' && application) {
    return {
      company: application.company,
      jobTitle: application.jobTitle,
      jobPostingUrl: application.jobPostingUrl ?? '',
      status: application.status === 'interviewing' ? 'interview' : application.status,
      appliedDate: toDateInputValue(application.applicationDate),
      followUpDate: toDateInputValue(application.followUpDate),
      notes: application.notes ?? '',
    };
  }
  return {
    company: '',
    jobTitle: '',
    jobPostingUrl: '',
    status: 'saved',
    appliedDate: '',
    followUpDate: '',
    notes: '',
  };
}

export function ApplicationFormModal({
  mode,
  initialApplication,
  isOpen,
  onClose,
  onSubmit,
}: ApplicationFormModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<ApplicationFormValues>(() =>
    initialValues(mode, initialApplication),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setForm(initialValues(mode, initialApplication));
    setFormError(null);
  }, [initialApplication, isOpen, mode]);

  useEffect(() => {
    if (!isOpen) return;
    const container = modalRef.current;
    const initialFocus =
      container?.querySelector<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
      ) ?? container?.querySelector<HTMLElement>('button:not([disabled]), a[href]');
    initialFocus?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const focusable = Array.from(
        modalRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"]):not([disabled])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const isInside = active instanceof Node && modalRef.current.contains(active);
      if (!isInside) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const idPrefix = mode === 'create' ? 'add' : 'edit';
  const titleId = `${idPrefix}-application-title`;
  const heading = mode === 'create' ? 'Add New Application' : 'Edit Application';
  const submitLabel = mode === 'create' ? 'Save Application' : 'Update Application';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.company.trim() || !form.jobTitle.trim()) {
      setFormError('Company name and job title are required.');
      return;
    }
    if (form.jobPostingUrl.trim() && !safeApplicationUrl(form.jobPostingUrl)) {
      setFormError('Job posting URL must start with http:// or https://.');
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        company: form.company.trim(),
        jobTitle: form.jobTitle.trim(),
        jobPostingUrl: form.jobPostingUrl.trim(),
        status: form.status,
        appliedDate: form.appliedDate.trim(),
        followUpDate: form.followUpDate.trim(),
        notes: form.notes.trim(),
      });
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Unable to save application.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg rounded-2xl border border-stone-800 bg-[#28201E] p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-stone-800 pb-3">
          <h3 id={titleId} className="font-display text-base font-bold text-stone-100">
            {heading}
          </h3>
          <button
            type="button"
            aria-label={mode === 'create' ? 'Close add application dialog' : 'Close edit application dialog'}
            onClick={onClose}
            className="rounded p-1 text-stone-400 hover:text-stone-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D93829]"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          {formError && (
            <p role="alert" className="rounded-lg border border-red-900/50 bg-red-950/40 px-3 py-2 text-xs text-red-300">
              {formError}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${idPrefix}-company`} className="mb-1 block text-xs font-medium text-stone-300">
                Company Name <span className="text-red-400">*</span>
              </label>
              <input
                id={`${idPrefix}-company`}
                type="text"
                required
                value={form.company}
                onChange={(e) => setForm((prev) => ({ ...prev, company: e.target.value }))}
                placeholder="e.g. Stripe, Acme Corp"
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor={`${idPrefix}-job-title`} className="mb-1 block text-xs font-medium text-stone-300">
                Job Title <span className="text-red-400">*</span>
              </label>
              <input
                id={`${idPrefix}-job-title`}
                type="text"
                required
                value={form.jobTitle}
                onChange={(e) => setForm((prev) => ({ ...prev, jobTitle: e.target.value }))}
                placeholder="e.g. Senior Frontend Engineer"
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${idPrefix}-status`} className="mb-1 block text-xs font-medium text-stone-300">
                {mode === 'create' ? 'Initial Stage / Status' : 'Stage / Status'}
              </label>
              <select
                id={`${idPrefix}-status`}
                value={form.status}
                onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value as ApplicationStatus }))}
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
              >
                {APPLICATION_STATUS_OPTIONS.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={`${idPrefix}-job-url`} className="mb-1 block text-xs font-medium text-stone-300">
                Job Posting URL
              </label>
              <input
                id={`${idPrefix}-job-url`}
                type="url"
                value={form.jobPostingUrl}
                onChange={(e) => setForm((prev) => ({ ...prev, jobPostingUrl: e.target.value }))}
                placeholder="https://company.com/jobs/123"
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor={`${idPrefix}-applied-date`} className="mb-1 block text-xs font-medium text-stone-300">
                Date Applied
              </label>
              <input
                id={`${idPrefix}-applied-date`}
                type="date"
                value={form.appliedDate}
                onChange={(e) => setForm((prev) => ({ ...prev, appliedDate: e.target.value }))}
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor={`${idPrefix}-follow-up-date`} className="mb-1 block text-xs font-medium text-stone-300">
                Follow-up Date
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id={`${idPrefix}-follow-up-date`}
                  type="date"
                  value={form.followUpDate}
                  onChange={(e) => setForm((prev) => ({ ...prev, followUpDate: e.target.value }))}
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2 text-xs text-stone-100 focus:border-[#D93829] focus:outline-none"
                />
                {form.followUpDate && (
                  <button
                    type="button"
                    aria-label="Clear follow-up date"
                    onClick={() => setForm((prev) => ({ ...prev, followUpDate: '' }))}
                    className="rounded-lg border border-stone-800 bg-stone-900 px-2 py-2 text-[11px] text-stone-400 hover:bg-stone-800 hover:text-stone-200"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          <div>
            <label htmlFor={`${idPrefix}-notes`} className="mb-1 block text-xs font-medium text-stone-300">
              Notes
            </label>
            <textarea
              id={`${idPrefix}-notes`}
              value={form.notes}
              onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="Referral contacts, compensation expectations, interview notes..."
              rows={3}
              className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-[#D93829] focus:outline-none"
            />
          </div>

          <div className="mt-5 flex justify-end gap-2.5 border-t border-stone-800/80 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-stone-800 bg-stone-900 px-4 py-2 text-xs font-semibold text-stone-300 hover:bg-stone-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D93829] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] disabled:opacity-50"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitLabel}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
