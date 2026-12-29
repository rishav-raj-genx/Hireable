'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BriefcaseBusiness, KanbanSquare, Loader2, Plus } from 'lucide-react';
import { toast } from '@/lib/toast';
import { ApplicationKanban } from '@/components/jobs/application-kanban';
import {
  ApplicationFormModal,
  type ApplicationFormValues,
} from '@/components/jobs/application-form-modal';
import { EmptyState } from '@/components/shared/empty-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useClosedJobIds } from '@/lib/use-closed-job-ids';
import { useApplicationStore } from '@/stores/application-store';
import { useAuthStore } from '@/stores/auth-store';
import type { ApplicationStatus, JobApplication } from '@/types';

export default function TrackerPage() {
  const user = useAuthStore((state) => state.user);
  const rawApplications = useApplicationStore((state) => state.applications);
  const applications = rawApplications ?? [];
  const isHydrated = useApplicationStore((state) => state.isHydrated);
  const error = useApplicationStore((state) => state.error);
  const hydrate = useApplicationStore((state) => state.hydrate);
  const moveApplication = useApplicationStore((state) => state.moveApplication);
  const addApplication = useApplicationStore((state) => state.addApplication);
  const updateApplication = useApplicationStore((state) => state.updateApplication);
  const deleteApplication = useApplicationStore((state) => state.deleteApplication);
  const closedJobIds = useClosedJobIds(applications);

  // Manual Application Creation Modal State
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const openAddModal = useCallback(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setIsAddModalOpen(true);
  }, []);
  const closeAddModal = useCallback(() => {
    setIsAddModalOpen(false);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target && target.isConnected) {
      target.focus();
    }
  }, []);

  useEffect(() => {
    if (user?.id) {
      void hydrate(user.id);
    } else {
      void hydrate(undefined);
    }
  }, [hydrate, user?.id]);

  const move = async (id: string, status: ApplicationStatus): Promise<void> => {
    try {
      await moveApplication(id, status);
      toast.success(`Application moved to ${status}.`);
    } catch (moveError: unknown) {
      const message = moveError instanceof Error ? moveError.message : 'The application could not be updated.';
      toast.error(message);
      throw moveError instanceof Error ? moveError : new Error(message);
    }
  };

  const handleUpdate = async (id: string, updates: Partial<JobApplication>): Promise<void> => {
    try {
      await updateApplication(id, updates);
      toast.success('Application updated.');
    } catch (updateError: unknown) {
      const message = updateError instanceof Error ? updateError.message : 'The application could not be updated.';
      toast.error(message);
      throw updateError instanceof Error ? updateError : new Error(message);
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    try {
      await deleteApplication(id);
      toast.success('Application deleted.');
    } catch (deleteError: unknown) {
      const message = deleteError instanceof Error ? deleteError.message : 'The application could not be deleted.';
      toast.error(message);
      throw deleteError instanceof Error ? deleteError : new Error(message);
    }
  };

  const handleCreateApplication = async (values: ApplicationFormValues): Promise<void> => {
    if (!user) {
      toast.error('You must be signed in to add an application.');
      throw new Error('You must be signed in to add an application.');
    }

    try {
      await addApplication({
        userId: user.id,
        company: values.company,
        jobTitle: values.jobTitle,
        jobPostingUrl: values.jobPostingUrl || undefined,
        status: values.status,
        applicationDate: values.appliedDate || new Date().toISOString(),
        followUpDate: values.followUpDate || undefined,
        notes: values.notes || undefined,
      });

      toast.success('Application added successfully.');
      closeAddModal();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to create application.';
      toast.error(message);
      throw err instanceof Error ? err : new Error(message);
    }
  };

  if (!isHydrated) {
    return (
      <div className="grid min-h-64 place-items-center">
        <Loader2 className="h-6 w-6 animate-spin text-red-400" />
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-20">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-stone-800 bg-stone-900 px-3 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-stone-400">
            <KanbanSquare className="h-3.5 w-3.5 text-stone-400" />
            Application pipeline
          </div>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">Applications</h1>
          <p className="mt-1 text-sm text-stone-400">Track every saved role, interview, offer, and outcome.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            onClick={openAddModal}
            className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Add application
          </Button>
          <Link href="/dashboard/jobs">
            <Button
              variant="outline"
              className="rounded-lg border-stone-800 bg-stone-900 text-xs font-semibold text-stone-200 hover:bg-stone-800"
            >
              Find jobs
            </Button>
          </Link>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-amber-900/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-300">
          {error}
        </p>
      )}

      {applications.length === 0 ? (
        <Card className="rounded-2xl border border-stone-800 bg-[#28201E] shadow-none">
          <CardContent className="py-14">
            <EmptyState
              icon={<BriefcaseBusiness className="h-6 w-6 text-stone-400" />}
              title="No applications tracked yet"
              description="Manually create an application or save a recommended role from Job Matches to build your hiring pipeline."
              action={
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Button
                    onClick={openAddModal}
                    className="rounded-lg bg-[#D93829] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
                  >
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Create application
                  </Button>
                  <Link href="/dashboard/jobs">
                    <Button variant="outline" className="rounded-lg border-stone-700 bg-stone-800 px-4 text-xs font-semibold text-stone-200 hover:bg-stone-700">
                      Discover Jobs
                    </Button>
                  </Link>
                </div>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <ApplicationKanban
          applications={applications}
          onMove={move}
          onUpdate={handleUpdate}
          onDelete={handleDelete}
          onNewApplication={openAddModal}
          closedJobIds={closedJobIds}
        />
      )}

      <ApplicationFormModal
        mode="create"
        isOpen={isAddModalOpen}
        onClose={closeAddModal}
        onSubmit={handleCreateApplication}
      />
    </div>
  );
}
