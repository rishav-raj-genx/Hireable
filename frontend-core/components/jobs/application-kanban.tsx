'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  AlertTriangle,
  Archive,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  GripVertical,
  Mic,
  Pencil,
  Plus,
  RotateCcw,
  StickyNote,
  Trash2,
  Undo2,
  XCircle,
} from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  ApplicationFormModal,
  type ApplicationFormValues,
} from '@/components/jobs/application-form-modal';
import {
  buildPracticeInterviewHref,
  formatApplicationStageLabel,
  isInactiveApplicationStatus,
  safeApplicationUrl,
} from '@/lib/applications';
import {
  APPLICATION_STATUS_OPTIONS,
  KANBAN_COLUMNS,
  type ApplicationStatus,
  type JobApplication,
} from '@/types';

export { KANBAN_COLUMNS };

interface LastMoveRecord {
  id: string;
  jobTitle: string;
  company: string;
  previousStatus: ApplicationStatus;
  nextStatus: ApplicationStatus;
}

interface ApplicationKanbanProps {
  applications: JobApplication[];
  onMove: (id: string, status: ApplicationStatus) => Promise<void>;
  onUpdate?: (id: string, updates: Partial<JobApplication>) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onNewApplication?: () => void;
  closedJobIds?: ReadonlySet<string>;
}

function normalizeDisplayStatus(status: ApplicationStatus): ApplicationStatus {
  return status === 'interviewing' ? 'interview' : status;
}

export function ApplicationKanban({
  applications,
  onMove,
  onUpdate,
  onDelete,
  onNewApplication,
  closedJobIds,
}: ApplicationKanbanProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const [actionError, setActionError] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<LastMoveRecord | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [editingApp, setEditingApp] = useState<JobApplication | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const editReturnFocusRef = useRef<HTMLElement | null>(null);

  const safeApps = useMemo(() => applications ?? [], [applications]);

  const handleMove = useCallback(
    async (id: string, nextStatus: ApplicationStatus) => {
      const target = safeApps.find((app) => app.id === id);
      const previousStatus = target ? normalizeDisplayStatus(target.status) : null;
      const normalizedNext = normalizeDisplayStatus(nextStatus);
      if (previousStatus === normalizedNext) return;

      setActionError(null);
      try {
        await onMove(id, normalizedNext);
        if (target && previousStatus) {
          setLastMove({
            id: target.id,
            jobTitle: target.jobTitle,
            company: target.company,
            previousStatus,
            nextStatus: normalizedNext,
          });
        }
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : 'Unable to move application.');
      }
    },
    [onMove, safeApps],
  );

  const handleUndo = useCallback(async () => {
    if (!lastMove || isUndoing) return;
    setActionError(null);
    setIsUndoing(true);
    try {
      await onMove(lastMove.id, lastMove.previousStatus);
      setLastMove(null);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to undo move.');
    } finally {
      setIsUndoing(false);
    }
  }, [isUndoing, lastMove, onMove]);

  const handleOpenEdit = useCallback((application: JobApplication) => {
    editReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingApp(application);
  }, []);

  const handleCloseEdit = useCallback(() => {
    setEditingApp(null);
    const target = editReturnFocusRef.current;
    editReturnFocusRef.current = null;
    if (target && target.isConnected) {
      target.focus();
    }
  }, []);

  const handleEditSubmit = useCallback(
    async (values: ApplicationFormValues) => {
      if (!editingApp || !onUpdate) return;
      const updates: Partial<JobApplication> = {
        company: values.company,
        jobTitle: values.jobTitle,
        jobPostingUrl: values.jobPostingUrl || undefined,
        status: normalizeDisplayStatus(values.status),
        applicationDate: values.appliedDate,
        followUpDate: values.followUpDate || undefined,
        notes: values.notes || undefined,
      };
      await onUpdate(editingApp.id, updates);
      const prevStatus = normalizeDisplayStatus(editingApp.status);
      if (updates.status && updates.status !== prevStatus) {
        setLastMove({
          id: editingApp.id,
          jobTitle: values.jobTitle,
          company: values.company,
          previousStatus: prevStatus,
          nextStatus: updates.status,
        });
      }
      handleCloseEdit();
    },
    [editingApp, handleCloseEdit, onUpdate],
  );

  const handleDelete = useCallback(
    async (application: JobApplication) => {
      if (!onDelete) return;
      setActionError(null);
      try {
        await onDelete(application.id);
        setLastMove((current) => (current?.id === application.id ? null : current));
      } catch (err: unknown) {
        setActionError(err instanceof Error ? err.message : 'Unable to delete application.');
      }
    },
    [onDelete],
  );

  const dragEnd = (event: DragEndEvent) => {
    const status = event.over?.id;
    if (typeof status === 'string' && KANBAN_COLUMNS.some((column) => column.id === status)) {
      void handleMove(String(event.active.id), status as ApplicationStatus);
    }
  };

  const inactiveApps = safeApps.filter((app) => isInactiveApplicationStatus(app.status));

  return (
    <div className="space-y-4">
      {actionError && (
        <p role="alert" className="rounded-xl border border-red-900/50 bg-red-950/40 px-4 py-2.5 text-xs text-red-300">
          {actionError}
        </p>
      )}

      {lastMove && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-700 bg-stone-900 px-4 py-2.5 text-xs text-stone-200"
        >
          <span>
            Moved <strong>{lastMove.jobTitle}</strong> ({lastMove.company}) from{' '}
            {formatApplicationStageLabel(lastMove.previousStatus)} to{' '}
            {formatApplicationStageLabel(lastMove.nextStatus)}.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isUndoing}
              onClick={() => void handleUndo()}
              className="inline-flex items-center gap-1 rounded-md border border-stone-700 bg-stone-800 px-2.5 py-1 text-[11px] font-semibold text-stone-100 hover:bg-stone-700 disabled:opacity-50"
            >
              <Undo2 className="h-3 w-3" />
              Undo move
            </button>
            <button
              type="button"
              aria-label="Dismiss undo notification"
              onClick={() => setLastMove(null)}
              className="rounded px-1.5 py-1 text-[11px] text-stone-400 hover:text-stone-200"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <DndContext sensors={sensors} onDragEnd={dragEnd}>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {KANBAN_COLUMNS.map((column) => (
            <Column
              key={column.id}
              column={column}
              applications={safeApps.filter((application) => {
                const appStatus = normalizeDisplayStatus(application.status);
                return appStatus === column.id;
              })}
              onMove={handleMove}
              onEdit={onUpdate ? handleOpenEdit : undefined}
              onDelete={onDelete ? handleDelete : undefined}
              onNewApplication={column.id === 'saved' ? onNewApplication : undefined}
              closedJobIds={closedJobIds}
            />
          ))}
        </div>
      </DndContext>

      {inactiveApps.length > 0 && (
        <section className="rounded-xl border border-stone-800 bg-[#28201E]/60 p-3.5">
          <button
            type="button"
            aria-expanded={showInactive}
            onClick={() => setShowInactive((prev) => !prev)}
            className="flex w-full items-center justify-between px-1 text-left text-xs font-semibold uppercase tracking-wider text-stone-300 hover:text-stone-100"
          >
            <span className="flex items-center gap-2">
              Withdrawn &amp; Archived
              <span className="rounded border border-stone-700 bg-stone-800 px-2 py-0.5 font-mono text-xs text-stone-300">
                {inactiveApps.length}
              </span>
            </span>
            {showInactive ? (
              <ChevronUp className="h-4 w-4 text-stone-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-stone-400" />
            )}
          </button>

          {showInactive && (
            <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {inactiveApps.map((application) => (
                <ApplicationCard
                  key={application.id}
                  application={application}
                  onMove={handleMove}
                  onEdit={onUpdate ? handleOpenEdit : undefined}
                  onDelete={onDelete ? handleDelete : undefined}
                  isClosedPosting={Boolean(application.jobId && closedJobIds?.has(application.jobId))}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {onUpdate && (
        <ApplicationFormModal
          mode="edit"
          initialApplication={editingApp ?? undefined}
          isOpen={editingApp !== null}
          onClose={handleCloseEdit}
          onSubmit={handleEditSubmit}
        />
      )}
    </div>
  );
}

function Column({
  column,
  applications,
  onMove,
  onEdit,
  onDelete,
  onNewApplication,
  closedJobIds,
}: {
  column: { id: ApplicationStatus; label: string };
  applications: JobApplication[];
  onMove: (id: string, status: ApplicationStatus) => Promise<void>;
  onEdit?: (application: JobApplication) => void;
  onDelete?: (application: JobApplication) => Promise<void>;
  onNewApplication?: () => void;
  closedJobIds?: ReadonlySet<string>;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const safeApps = useMemo(() => applications ?? [], [applications]);

  return (
    <section
      ref={setNodeRef}
      className={`min-h-56 rounded-xl border p-3.5 transition-colors ${
        isOver
          ? 'border-[#D93829] bg-[#D93829]/10'
          : 'border-stone-800 bg-[#28201E]/60'
      }`}
    >
      <div className="mb-3 flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-300">
            {column.label}
          </h2>
          <span className="rounded border border-stone-700 bg-stone-800 px-2 py-0.5 font-mono text-xs text-stone-300">
            {safeApps.length}
          </span>
        </div>
        {onNewApplication && (
          <button
            type="button"
            onClick={onNewApplication}
            title="Create new saved application"
            className="inline-flex items-center gap-1 rounded bg-stone-800/80 px-2 py-0.5 text-[11px] font-medium text-stone-300 transition-colors hover:bg-stone-700 hover:text-stone-100"
          >
            <Plus className="h-3 w-3" />
            <span>Add</span>
          </button>
        )}
      </div>

      <div className="space-y-2.5">
        {safeApps.map((application) => (
          <ApplicationCard
            key={application.id}
            application={application}
            onMove={onMove}
            onEdit={onEdit}
            onDelete={onDelete}
            isClosedPosting={Boolean(application.jobId && closedJobIds?.has(application.jobId))}
          />
        ))}
        {safeApps.length === 0 && (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-stone-800/80 bg-stone-900/20 py-8 px-3 text-center text-[11px] text-stone-400 transition-colors">
            <span className="font-mono text-[10px] uppercase tracking-wider text-stone-400">Empty stage</span>
            <p className="mt-1 text-stone-400">Drop applications here</p>
          </div>
        )}
      </div>
    </section>
  );
}

function ApplicationCard({
  application,
  onMove,
  onEdit,
  onDelete,
  isClosedPosting,
}: {
  application: JobApplication;
  onMove: (id: string, status: ApplicationStatus) => Promise<void>;
  onEdit?: (application: JobApplication) => void;
  onDelete?: (application: JobApplication) => Promise<void>;
  isClosedPosting: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: application.id,
  });
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const appliedDate = application.applicationDate;
  const formattedApplied = appliedDate
    ? new Date(appliedDate).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  const followUpDateObj = application.followUpDate ? new Date(application.followUpDate) : null;
  const isOverdue =
    followUpDateObj && !Number.isNaN(followUpDateObj.getTime())
      ? followUpDateObj.getTime() < Date.now()
      : false;

  const formattedFollowUp =
    followUpDateObj && !Number.isNaN(followUpDateObj.getTime())
      ? followUpDateObj.toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
        })
      : null;

  const currentStatus = normalizeDisplayStatus(application.status);
  const isInactive = isInactiveApplicationStatus(currentStatus);
  const safeJobUrl = safeApplicationUrl(application.jobPostingUrl);
  const trimmedNotes = application.notes?.trim() ?? '';

  return (
    <article
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
      }}
      className={`rounded-lg border border-stone-800 bg-stone-900 p-3.5 shadow-sm transition-colors ${
        isDragging ? 'z-50 border-[#D93829] opacity-80' : ''
      }`}
    >
      <div className="flex items-start gap-2">
        {!isInactive && (
          <button
            type="button"
            className="mt-0.5 cursor-grab touch-none text-stone-400 hover:text-stone-300 active:cursor-grabbing"
            aria-label={`Drag ${application.jobTitle}`}
            {...listeners}
            {...attributes}
          >
            <GripVertical className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-stone-200">{application.jobTitle}</p>
          <p className="truncate text-xs text-stone-400">{application.company}</p>
        </div>
        {isClosedPosting && (
          <span className="shrink-0 rounded border border-amber-800 bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
            Posting closed
          </span>
        )}
      </div>

      {/* Date Applied and Clickable Job Link */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-stone-800/80 pt-2 text-[11px]">
        {formattedApplied ? (
          <span className="inline-flex items-center gap-1 text-stone-400">
            <Calendar className="h-3 w-3 text-stone-400" />
            <span>Applied: {formattedApplied}</span>
          </span>
        ) : (
          <span className="text-stone-400">Date unrecorded</span>
        )}

        {safeJobUrl && (
          <a
            href={safeJobUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-red-400 hover:underline"
          >
            <span>Job Link</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {/* Notes Preview */}
      {trimmedNotes && (
        <div className="mt-2 flex items-start gap-1.5 rounded border border-stone-800/80 bg-stone-950/60 px-2 py-1.5 text-[11px] text-stone-300">
          <StickyNote className="mt-0.5 h-3 w-3 shrink-0 text-stone-400" />
          <p className="line-clamp-2 break-words">{trimmedNotes}</p>
        </div>
      )}

      {/* Follow-up reminder badge */}
      {formattedFollowUp && (
        <div className="mt-2">
          {isOverdue ? (
            <span className="inline-flex items-center gap-1 rounded border border-red-800 bg-red-950/60 px-2 py-0.5 text-[10px] font-semibold text-red-300">
              <AlertTriangle className="h-3 w-3 text-red-400" />
              Follow-up overdue ({formattedFollowUp})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-stone-700 bg-stone-800 px-2 py-0.5 text-[10px] text-stone-300">
              <Clock className="h-3 w-3 text-stone-400" />
              Follow-up: {formattedFollowUp}
            </span>
          )}
        </div>
      )}

      {/* Status Selector */}
      <Select
        value={currentStatus}
        onValueChange={(value: ApplicationStatus) => void onMove(application.id, value)}
      >
        <SelectTrigger
          aria-label={`Status for ${application.jobTitle} at ${application.company}`}
          className="mt-2.5 h-7 border-stone-800 bg-stone-950/80 text-xs text-stone-300 focus:ring-[#D93829]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="border-stone-800 bg-[#28201E] text-stone-200">
          {APPLICATION_STATUS_OPTIONS.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Lifecycle Actions */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-stone-800/80 pt-2">
        <Link
          href={buildPracticeInterviewHref(application)}
          aria-label={`Practice interview for ${application.jobTitle} at ${application.company}`}
          className="inline-flex items-center gap-1 rounded border border-orange-500/30 bg-orange-500/10 px-2 py-1 text-[10px] font-medium text-orange-300 hover:bg-orange-500/20"
        >
          <Mic className="h-3 w-3" />
          <span>Practice</span>
        </Link>

        {onEdit && (
          <button
            type="button"
            aria-label={`Edit ${application.jobTitle} at ${application.company}`}
            onClick={() => onEdit(application)}
            className="inline-flex items-center gap-1 rounded border border-stone-700 bg-stone-800 px-2 py-1 text-[10px] font-medium text-stone-200 hover:bg-stone-700"
          >
            <Pencil className="h-3 w-3" />
            <span>Edit</span>
          </button>
        )}

        {isInactive ? (
          <button
            type="button"
            aria-label={`Restore ${application.jobTitle} at ${application.company}`}
            onClick={() => void onMove(application.id, 'saved')}
            className="inline-flex items-center gap-1 rounded border border-stone-700 bg-stone-800 px-2 py-1 text-[10px] font-medium text-stone-200 hover:bg-stone-700"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Restore</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              aria-label={`Withdraw ${application.jobTitle} at ${application.company}`}
              onClick={() => void onMove(application.id, 'withdrawn')}
              className="inline-flex items-center gap-1 rounded border border-stone-800 bg-stone-950/60 px-2 py-1 text-[10px] text-stone-300 hover:border-stone-700 hover:text-stone-100"
            >
              <XCircle className="h-3 w-3" />
              <span>Withdraw</span>
            </button>
            <button
              type="button"
              aria-label={`Archive ${application.jobTitle} at ${application.company}`}
              onClick={() => void onMove(application.id, 'archived')}
              className="inline-flex items-center gap-1 rounded border border-stone-800 bg-stone-950/60 px-2 py-1 text-[10px] text-stone-300 hover:border-stone-700 hover:text-stone-100"
            >
              <Archive className="h-3 w-3" />
              <span>Archive</span>
            </button>
          </>
        )}

        {onDelete && (
          confirmingDelete ? (
            <div className="ml-auto inline-flex items-center gap-1">
              <button
                type="button"
                aria-label={`Confirm delete ${application.jobTitle} at ${application.company}`}
                onClick={() => {
                  setConfirmingDelete(false);
                  void onDelete(application);
                }}
                className="rounded border border-red-700 bg-red-600/80 px-2 py-1 text-[10px] font-semibold text-white hover:bg-red-600"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded border border-stone-700 bg-stone-800 px-1.5 py-1 text-[10px] text-stone-300 hover:bg-stone-700"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label={`Delete ${application.jobTitle} at ${application.company}`}
              onClick={() => setConfirmingDelete(true)}
              className="ml-auto inline-flex items-center gap-1 rounded border border-transparent px-2 py-1 text-[10px] text-rose-400 hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>Delete</span>
            </button>
          )
        )}
      </div>
    </article>
  );
}

export default ApplicationKanban;
