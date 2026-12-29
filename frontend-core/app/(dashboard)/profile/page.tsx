'use client';

import { useState, useEffect, type FormEvent, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  User,
  GitBranch,
  FolderSync,
  Save,
  ShieldCheck,
  FileCheck2,
  FileUp,
  Gauge,
  Loader2,
  Trash2,
  Edit3,
  Code2,
  ExternalLink,
  Plus,
  AlertTriangle,
  X,
  FileText,
  ShieldAlert,
  CheckCircle2,
  RefreshCw,
  Star,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { clearClientBrowserCaches } from '@/lib/client-cleanup';
import { removeDocumentFromBuckets } from '@/lib/document-storage';
import { BreakdownMeter } from '@/components/readiness/breakdown-meter';
import { AnalysisProgressPanel } from '@/components/profile/analysis-progress-panel';
import { ANALYSIS_PILLAR_KEYS } from '@/lib/profile-analysis-stream';
import { READINESS_CATEGORY_LABELS, readinessTier } from '@/lib/dashboard-readiness';
import { useAuthStore } from '@/stores/auth-store';
import { useProfileStore } from '@/stores/profile-store';
import { isSupabaseConfigured, supabase } from '@/lib/supabase-client';
import {
  validatePdf,
  validateResumeFile,
  normalizeCodingProfileUrl,
  sanitizeUsername,
} from '@/lib/onboarding';
import { buildProfileMatchKey } from '@/lib/job-freshness';
import { normalizeUserProfile } from '@/lib/profile-adapters';
import type { ProjectGitHubMetadata, ProjectItem, ProjectUserEdits, UserProfile } from '@/types';
import {
  formatFetchedAtLabel,
  formatGitHubActivityLabel,
  mergeGitHubRefreshIntoProject,
  normalizeGitHubMetadata,
  parseGitHubRepoUrl,
  readSafeHttpUrl,
  type EditableProjectField,
} from '@/lib/github-repo';

type DocumentKind = 'resume' | 'linkedin';

function isDocxFile(file: File): boolean {
  return (
    file.name.toLowerCase().endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
}

const OPTIONAL_PROFILE_COLUMNS = [
  'leetcode_url',
  'coding_profile_url',
  'resume_text',
  'linkedin_url',
  'linkedin_text',
] as const;

type OptionalProfileColumn = (typeof OPTIONAL_PROFILE_COLUMNS)[number];

function getMissingOptionalProfileColumn(
  error: { message?: string; code?: string },
  payload: Record<string, unknown>,
): OptionalProfileColumn | null {
  const message = error.message || '';
  const isMissingColumnError =
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    /could not find the ['"]?\w+['"]? column/i.test(message) ||
    /column ['"]?(?:\w+\.)?\w+['"]? (?:of relation .+? )?does not exist/i.test(message);

  if (!isMissingColumnError) return null;

  const matchedCol =
    message.match(/could not find the ['"]?(\w+)['"]? column/i)?.[1] ??
    message.match(/column ['"]?(?:\w+\.)?(\w+)['"]? (?:of relation .+? )?does not exist/i)?.[1];

  if (!matchedCol) return null;
  const normalized = matchedCol.toLowerCase();
  return (
    OPTIONAL_PROFILE_COLUMNS.find(
      (col) => col === normalized && Object.prototype.hasOwnProperty.call(payload, col),
    ) ?? null
  );
}

async function cleanupSupersededStorageFile(
  previousPath: string | undefined,
  nextPath: string,
): Promise<string | null> {
  if (!previousPath || previousPath === nextPath) return null;
  const { error } = await removeDocumentFromBuckets(supabase.storage, previousPath);
  return error;
}

function formatScoreUpdatedAt(value?: string): string {
  if (!value) return 'Waiting for the first completed analysis';
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return 'Update time unavailable';
  return `Last recalculated ${timestamp.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
}

export default function ProfilePage() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const profile = useProfileStore((state) => state.profile);
  const readiness = useProfileStore((state) => state.readiness);
  const isAnalyzing = useProfileStore((state) => state.isAnalyzing);
  const analysisStage = useProfileStore((state) => state.analysisStage ?? null);
  const analysisMessage = useProfileStore((state) => state.analysisMessage ?? null);
  const analysisPillars = useProfileStore((state) => state.analysisPillars ?? null);
  const hydrate = useProfileStore((state) => state.hydrate);
  const analyze = useProfileStore((state) => state.analyze);
  const cancelAnalysis = useProfileStore((state) => state.cancelAnalysis);
  const candidate = profile ?? user;
  const hasAnalysisPillarError = Boolean(
    analysisPillars && ANALYSIS_PILLAR_KEYS.some((key) => analysisPillars[key].status === 'error'),
  );
  const showAnalysisProgress = Boolean(
    analysisPillars &&
      (isAnalyzing || analysisStage === 'cancelled' || analysisStage === 'error' || hasAnalysisPillarError),
  );

  const [displayName, setDisplayName] = useState('');
  const [targetRole, setTargetRole] = useState('');
  const [github, setGithub] = useState('');
  const [leetcodeUrl, setLeetcodeUrl] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [linkedinText, setLinkedinText] = useState('');
  const [resumeText, setResumeText] = useState('');
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const [newResume, setNewResume] = useState<File | null>(null);
  const [newLinkedIn, setNewLinkedIn] = useState<File | null>(null);
  const [isDraggingResume, setIsDraggingResume] = useState(false);
  const [isDraggingLinkedin, setIsDraggingLinkedin] = useState(false);

  // Modals & Inline Editors for "Manage Data"
  const [editingField, setEditingField] = useState<'github' | 'leetcode' | 'linkedinUrl' | 'linkedinText' | 'resumeText' | null>(null);
  const [fieldValueDraft, setFieldValueDraft] = useState('');

  // Project Modal State
  const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [isSavingField, setIsSavingField] = useState(false);
  const [editingProjectIndex, setEditingProjectIndex] = useState<number | null>(null);
  const [verifyingProjectIndex, setVerifyingProjectIndex] = useState<number | null>(null);
  const [refreshingProjectIndex, setRefreshingProjectIndex] = useState<number | null>(null);
  const [isFetchingRepoPreview, setIsFetchingRepoPreview] = useState(false);
  const [repoPreviewError, setRepoPreviewError] = useState<string | null>(null);
  const [repoPreviewNotice, setRepoPreviewNotice] = useState<string | null>(null);
  const [projectGithubMeta, setProjectGithubMeta] = useState<ProjectGitHubMetadata | null>(null);
  const [projectUserEdits, setProjectUserEdits] = useState<ProjectUserEdits>({});
  const repoFetchRequestIdRef = useRef(0);
  const [projectForm, setProjectForm] = useState<{
    title: string;
    repoUrl: string;
    liveUrl: string;
    description: string;
  }>({ title: '', repoUrl: '', liveUrl: '', description: '' });

  // Danger Zone Modal
  const [isDeleteAccountModalOpen, setIsDeleteAccountModalOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [confirmDeleteText, setConfirmDeleteText] = useState('');
  const [hasSession, setHasSession] = useState(false);

  const resumeFileInputRef = useRef<HTMLInputElement>(null);
  const linkedinFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setHasSession(false);
      return;
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setHasSession(true);
        if (!user) {
          useAuthStore.getState().hydrate();
        }
      } else {
        setHasSession(false);
      }
    });
  }, [user]);

  useEffect(() => {
    if (candidate) {
      setDisplayName(candidate.displayName || '');
      setTargetRole(candidate.targetRole || '');
      setGithub(candidate.githubUsername || '');
      setLeetcodeUrl(candidate.leetcodeUrl || '');
      setLinkedinUrl(candidate.linkedinUrl || '');
      setLinkedinText(candidate.linkedinText || '');
      setResumeText(candidate.resumeText || '');
      setProjects(candidate.projects || []);
    }
  }, [candidate]);

  const selectDocument = (kind: DocumentKind, file: File): void => {
    const validationError = kind === 'resume' ? validateResumeFile(file) : validatePdf(file);
    if (validationError) {
      toast.error(validationError);
      return;
    }
    if (kind === 'resume') setNewResume(file);
    else setNewLinkedIn(file);
  };

  // Direct Replace / Upload from "Manage Data"
  const handleDirectUploadDocument = async (kind: DocumentKind, file: File) => {
    if (!user) return;
    const validationError = kind === 'resume' ? validateResumeFile(file) : validatePdf(file);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const previousPath = kind === 'resume' ? candidate?.resumePdfPath : candidate?.linkedinPdfPath;
    try {
      const isDocx = kind === 'resume' && isDocxFile(file);
      const ext = kind === 'resume' ? (isDocx ? 'docx' : 'pdf') : 'pdf';
      const path = `${user.id}/${kind}.${ext}`;
      const contentType = isDocx
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf';

      const { error: uploadError } = await supabase.storage
        .from('candidate-documents')
        .upload(path, file, { upsert: true, contentType, cacheControl: '0' });

      if (uploadError) throw uploadError;

      const columnToUpdate = kind === 'resume' ? 'resume_pdf_path' : 'linkedin_pdf_path';
      const { error: dbError } = await supabase
        .from('profiles')
        .update({
          [columnToUpdate]: path,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (dbError) throw dbError;

      const cleanupError = await cleanupSupersededStorageFile(previousPath, path);
      const recalculated = await analyze(user.id);
      const docLabel = kind === 'resume' ? 'Resume' : 'LinkedIn document';
      if (cleanupError) {
        toast.warning(`${docLabel} updated, but failed to remove previous file (${cleanupError}).${recalculated ? '' : ' Score recalculation also failed.'}`);
      } else if (recalculated) {
        toast.success(`${docLabel} updated and scores recalculated.`);
      } else if (useProfileStore.getState().analysisStage === 'cancelled') {
        toast.info('Analysis cancelled. Previously saved scores remain unchanged.');
      } else {
        toast.warning('The document was saved, but score recalculation failed. Use Re-Evaluate after checking the analysis service.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Document upload failed.');
    }
  };

  // Direct Delete from "Manage Data"
  const handleDeleteDocument = async (kind: DocumentKind) => {
    if (!user) return;
    const currentPath = kind === 'resume' ? candidate?.resumePdfPath : candidate?.linkedinPdfPath;
    if (!currentPath) {
      toast.info('No document to delete.');
      return;
    }

    try {
      const { error: removeError } = await removeDocumentFromBuckets(supabase.storage, currentPath);
      if (removeError) {
        throw new Error(removeError);
      }

      const columnToUpdate = kind === 'resume' ? 'resume_pdf_path' : 'linkedin_pdf_path';
      const { error: dbError } = await supabase
        .from('profiles')
        .update({
          [columnToUpdate]: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (dbError) throw dbError;

      if (kind === 'resume') setNewResume(null);
      else setNewLinkedIn(null);

      const docLabel = kind === 'resume' ? 'Resume' : 'LinkedIn document';
      const recalculated = await analyze(user.id);
      if (recalculated) {
        toast.success(`${docLabel} deleted and scores recalculated.`);
      } else if (useProfileStore.getState().analysisStage === 'cancelled') {
        toast.info(`${docLabel} deleted. Analysis cancelled; previously saved scores remain unchanged.`);
      } else {
        toast.warning(`${docLabel} deleted, but score recalculation failed. Use Re-Evaluate after checking the analysis service.`);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete document.');
    }
  };

  // Field Edit / Delete Handlers
  const openFieldEditor = (field: 'github' | 'leetcode' | 'linkedinUrl' | 'linkedinText' | 'resumeText') => {
    setEditingField(field);
    if (field === 'github') setFieldValueDraft(github);
    else if (field === 'leetcode') setFieldValueDraft(leetcodeUrl);
    else if (field === 'linkedinUrl') setFieldValueDraft(linkedinUrl);
    else if (field === 'linkedinText') setFieldValueDraft(linkedinText);
    else if (field === 'resumeText') setFieldValueDraft(resumeText);
  };

  const saveFieldEditor = async () => {
    if (!user || !editingField || isSavingField) return;
    setIsSavingField(true);

    try {
      let dbColumn = '';
      let cleanVal: string | null = fieldValueDraft.trim();
      if (editingField === 'github') {
        dbColumn = 'github_username';
        cleanVal = cleanVal ? sanitizeUsername(cleanVal) : null;
        setGithub(cleanVal || '');
      } else if (editingField === 'leetcode') {
        dbColumn = 'leetcode_url';
        const normalized = normalizeCodingProfileUrl(cleanVal);
        if (normalized.error) {
          toast.error(normalized.error);
          return;
        }
        cleanVal = normalized.url;
        setLeetcodeUrl(cleanVal || '');
      } else if (editingField === 'linkedinUrl') {
        dbColumn = 'linkedin_url';
        cleanVal = cleanVal || null;
        setLinkedinUrl(cleanVal || '');
      } else if (editingField === 'linkedinText') {
        dbColumn = 'linkedin_text';
        cleanVal = cleanVal || null;
        setLinkedinText(cleanVal || '');
      } else if (editingField === 'resumeText') {
        dbColumn = 'resume_text';
        cleanVal = cleanVal || null;
        setResumeText(cleanVal || '');
      }

      const { error } = await supabase
        .from('profiles')
        .update({
          [dbColumn]: cleanVal,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (error) throw error;
      const recalculated = await analyze(user.id);
      setEditingField(null);
      if (recalculated) {
        const latestReview = useProfileStore.getState().review?.result as Record<string, unknown> | undefined;
        const hasInvalidLinks = Boolean(latestReview?.github_error) || Boolean(latestReview?.leetcode_error);
        if (hasInvalidLinks) {
          toast.warning('Profile evaluated, but some links were invalid. Please check your GitHub/LeetCode URLs.');
        } else {
          toast.success('Information updated and scores recalculated.');
        }
      } else if (useProfileStore.getState().analysisStage === 'cancelled') {
        toast.info('Analysis cancelled. Previously saved scores remain unchanged.');
      } else {
        toast.warning('Information was saved, but score recalculation failed. Use Re-Evaluate after checking the analysis service.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setIsSavingField(false);
    }
  };

  const handleDeleteField = async (field: 'github' | 'leetcode' | 'linkedinUrl' | 'linkedinText' | 'resumeText') => {
    if (!user) return;
    try {
      const dbColumn =
        field === 'github'
          ? 'github_username'
          : field === 'leetcode'
            ? 'leetcode_url'
            : field === 'linkedinUrl'
              ? 'linkedin_url'
              : field === 'resumeText'
                ? 'resume_text'
                : 'linkedin_text';

      const { error } = await supabase
        .from('profiles')
        .update({
          [dbColumn]: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (error) throw error;

      if (field === 'github') setGithub('');
      else if (field === 'leetcode') setLeetcodeUrl('');
      else if (field === 'linkedinUrl') setLinkedinUrl('');
      else if (field === 'linkedinText') setLinkedinText('');
      else if (field === 'resumeText') setResumeText('');

      const recalculated = await analyze(user.id);
      if (recalculated) {
        toast.success('Data point deleted and scores recalculated.');
      } else if (useProfileStore.getState().analysisStage === 'cancelled') {
        toast.info('Data point deleted. Analysis cancelled; previously saved scores remain unchanged.');
      } else {
        toast.warning('Data point deleted, but score recalculation failed. Use Re-Evaluate after checking the analysis service.');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete data point.');
    }
  };

  // Project Add / Edit / Delete Handlers
  const formatPreservedFieldsLabel = (fields: EditableProjectField[]): string =>
    fields
      .map((f) => (f === 'liveUrl' ? 'demo URL' : f))
      .join(', ');

  const openAddProjectModal = () => {
    repoFetchRequestIdRef.current += 1;
    setEditingProjectIndex(null);
    setProjectForm({ title: '', repoUrl: '', liveUrl: '', description: '' });
    setProjectGithubMeta(null);
    setProjectUserEdits({});
    setRepoPreviewError(null);
    setRepoPreviewNotice(null);
    setIsFetchingRepoPreview(false);
    setIsProjectModalOpen(true);
  };

  const openEditProjectModal = (index: number) => {
    const p = projects[index];
    if (!p) return;
    repoFetchRequestIdRef.current += 1;
    setEditingProjectIndex(index);
    setProjectForm({
      title: p.title || p.name || '',
      repoUrl: p.repoUrl || p.githubUrl || p.repositoryUrl || '',
      liveUrl: p.liveUrl || '',
      description: p.description || '',
    });
    setProjectGithubMeta(p.githubMetadata ?? null);
    setProjectUserEdits(p.userEditedFields ?? {});
    setRepoPreviewError(null);
    setRepoPreviewNotice(null);
    setIsFetchingRepoPreview(false);
    setIsProjectModalOpen(true);
  };

  const fetchRepoPreview = async (rawUrl: string, forceRefresh = false) => {
    const parsed = parseGitHubRepoUrl(rawUrl);
    if (!parsed) {
      setRepoPreviewError('Enter a valid public GitHub repository URL (https://github.com/owner/repo).');
      setRepoPreviewNotice(null);
      return;
    }

    const requestId = ++repoFetchRequestIdRef.current;
    setIsFetchingRepoPreview(true);
    setRepoPreviewError(null);
    setRepoPreviewNotice(null);

    try {
      const res = await fetch('/api/projects/github-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: parsed.canonicalUrl, forceRefresh }),
      });
      const payload = (await res.json().catch(() => null)) as unknown;

      if (requestId !== repoFetchRequestIdRef.current) return;

      if (!res.ok) {
        const errorText =
          typeof payload === 'object' &&
          payload !== null &&
          'error' in payload &&
          typeof (payload as Record<string, unknown>).error === 'string'
            ? String((payload as Record<string, unknown>).error)
            : `Failed to fetch repository metadata (${res.status}).`;
        setRepoPreviewError(errorText);
        return;
      }

      const freshMeta = normalizeGitHubMetadata(payload);
      if (!freshMeta) {
        setRepoPreviewError('GitHub metadata response was incomplete. You can still enter project details manually.');
        return;
      }

      const currentProject: ProjectItem = {
        id: editingProjectIndex !== null ? projects[editingProjectIndex]?.id : undefined,
        name: projectForm.title,
        title: projectForm.title,
        repoUrl: projectForm.repoUrl,
        liveUrl: projectForm.liveUrl || undefined,
        description: projectForm.description,
        source: projectGithubMeta ? 'github' : undefined,
        githubMetadata: projectGithubMeta ?? undefined,
        userEditedFields: projectUserEdits,
      };

      const { project: merged, preservedFields } = mergeGitHubRefreshIntoProject(
        currentProject,
        freshMeta,
        {
          editedFields: projectUserEdits,
          replaceRepoIfDifferent: true,
        },
      );

      setProjectForm({
        title: merged.title || '',
        repoUrl: merged.repoUrl || parsed.canonicalUrl,
        liveUrl: merged.liveUrl || '',
        description: merged.description || '',
      });
      setProjectGithubMeta(freshMeta);
      setProjectUserEdits(merged.userEditedFields ?? {});

      const noticeParts: string[] = [];
      if (preservedFields.length > 0) {
        noticeParts.push(`Kept your edits for: ${formatPreservedFieldsLabel(preservedFields)}.`);
      }
      if (freshMeta.unavailableChecks && freshMeta.unavailableChecks.length > 0) {
        noticeParts.push(`Unavailable fields: ${freshMeta.unavailableChecks.join(', ')}.`);
      }
      setRepoPreviewNotice(noticeParts.length > 0 ? noticeParts.join(' ') : null);
    } catch (err: unknown) {
      if (requestId !== repoFetchRequestIdRef.current) return;
      setRepoPreviewError(
        err instanceof Error ? err.message : 'Unable to fetch GitHub repository metadata right now.',
      );
    } finally {
      if (requestId === repoFetchRequestIdRef.current) {
        setIsFetchingRepoPreview(false);
      }
    }
  };

  const refreshProjectCard = async (project: ProjectItem, index: number) => {
    if (!user || refreshingProjectIndex !== null) return;
    const rawRepoUrl = project.repoUrl || project.githubUrl || project.repositoryUrl || '';
    const parsed = parseGitHubRepoUrl(rawRepoUrl);
    if (!parsed) {
      toast.error('This project does not have a valid public GitHub repository URL.');
      return;
    }

    setRefreshingProjectIndex(index);
    const toastId = toast.loading(`Refreshing "${project.title || project.name || parsed.fullName}" from GitHub...`);

    try {
      const res = await fetch('/api/projects/github-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: parsed.canonicalUrl, forceRefresh: true }),
      });
      const payload = (await res.json().catch(() => null)) as unknown;

      if (!res.ok) {
        const errorText =
          typeof payload === 'object' &&
          payload !== null &&
          'error' in payload &&
          typeof (payload as Record<string, unknown>).error === 'string'
            ? String((payload as Record<string, unknown>).error)
            : `Failed to refresh repository metadata (${res.status}).`;
        toast.error(errorText, { id: toastId });
        return;
      }

      const freshMeta = normalizeGitHubMetadata(payload);
      if (!freshMeta) {
        toast.error('GitHub metadata response was incomplete. Existing project data was left unchanged.', { id: toastId });
        return;
      }

      const { project: merged, preservedFields } = mergeGitHubRefreshIntoProject(project, freshMeta);
      const updatedList = [...projects];
      updatedList[index] = merged;

      const { error } = await supabase
        .from('profiles')
        .update({
          projects: updatedList,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (error) throw error;

      setProjects(updatedList);
      await hydrate(user.id);

      const notes: string[] = [];
      if (preservedFields.length > 0) {
        notes.push(`Kept your edits for ${formatPreservedFieldsLabel(preservedFields)}`);
      }
      if (freshMeta.unavailableChecks && freshMeta.unavailableChecks.length > 0) {
        notes.push(`Unavailable: ${freshMeta.unavailableChecks.join(', ')}`);
      }
      if (notes.length > 0) {
        toast.success(`GitHub metadata refreshed. ${notes.join('. ')}.`, { id: toastId });
      } else {
        toast.success('GitHub metadata refreshed.', { id: toastId });
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to refresh GitHub metadata.', { id: toastId });
    } finally {
      setRefreshingProjectIndex(null);
    }
  };

  const verifyLiveLink = async (project: ProjectItem, index?: number) => {
    if (!project.liveUrl) return;
    if (typeof index === 'number') setVerifyingProjectIndex(index);
    const toastId = toast.loading(`Verifying live demo for "${project.title || 'project'}"...`);
    try {
      const res = await fetch('/api/projects/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          liveUrl: project.liveUrl,
          projectName: project.title,
          description: project.description,
        }),
      });
      const checkResult = (await res.json()) as {
        passed?: boolean;
        qualityScore?: number;
        claimsMatched?: boolean;
        error?: string;
        recommendations?: string[];
      };
      if (res.ok && checkResult.passed) {
        toast.success(
          `Live link verified! Score: ${checkResult.qualityScore ?? 100}/100 (Claims matched)`,
          { id: toastId }
        );
      } else if (res.ok && !checkResult.passed) {
        const reason = checkResult.claimsMatched === false
          ? 'Live site content does not match project claims/tech stack.'
          : 'Live link check failed (unreachable, blank page, or low quality score).';
        toast.error(
          `${reason} (Quality score: ${checkResult.qualityScore ?? 0}/100)`,
          { id: toastId, duration: 6000 }
        );
      } else {
        toast.error(checkResult.error ?? 'Live link verification failed.', { id: toastId });
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not verify live link at this time.', { id: toastId });
    } finally {
      if (typeof index === 'number') setVerifyingProjectIndex(null);
    }
  };

  const saveProjectModal = async () => {
    if (!user || isSavingProject) return;
    if (!projectForm.title.trim() && !projectForm.description.trim()) {
      toast.error('Please provide a project title or description.');
      return;
    }
    setIsSavingProject(true);

    const title = projectForm.title.trim() || 'Untitled Project';
    const rawRepoUrl = projectForm.repoUrl.trim() || undefined;
    const parsedRepo = parseGitHubRepoUrl(rawRepoUrl);
    const matchesPreviewMeta = Boolean(
      projectGithubMeta &&
        parsedRepo &&
        projectGithubMeta.fullName.toLowerCase() === parsedRepo.fullName.toLowerCase(),
    );
    const canonicalRepoUrl = matchesPreviewMeta && projectGithubMeta
      ? projectGithubMeta.htmlUrl
      : (parsedRepo?.canonicalUrl ?? rawRepoUrl);
    const hasUserEdits = Boolean(
      projectUserEdits.title || projectUserEdits.description || projectUserEdits.liveUrl,
    );
    const existingItem = editingProjectIndex !== null ? projects[editingProjectIndex] : undefined;
    const item: ProjectItem = {
      id: existingItem?.id
        ? existingItem.id
        : `proj-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      name: title,
      title,
      repoUrl: canonicalRepoUrl,
      repositoryUrl: canonicalRepoUrl,
      githubUrl: canonicalRepoUrl,
      liveUrl: projectForm.liveUrl.trim() || undefined,
      description: projectForm.description.trim(),
      source: matchesPreviewMeta || parsedRepo ? 'github' : 'manual',
      ...(matchesPreviewMeta && projectGithubMeta ? { githubMetadata: projectGithubMeta } : {}),
      ...(hasUserEdits ? { userEditedFields: projectUserEdits } : {}),
    };

    let updatedList: ProjectItem[];
    if (editingProjectIndex !== null) {
      updatedList = [...projects];
      updatedList[editingProjectIndex] = item;
    } else {
      updatedList = [...projects, item];
    }

    try {
      const { error } = await supabase
        .from('profiles')
        .update({
          projects: updatedList,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (error) throw error;

      setProjects(updatedList);
      setIsProjectModalOpen(false);
      await hydrate(user.id);
      toast.success(editingProjectIndex !== null ? 'Project updated.' : 'Project added.');

      // Automatically run live-link check when project has a live URL
      if (item.liveUrl) {
        void verifyLiveLink(item);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to save project.');
    } finally {
      setIsSavingProject(false);
    }
  };

  const handleDeleteProject = async (index: number) => {
    if (!user) return;
    const updatedList = projects.filter((_, i) => i !== index);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({
          projects: updatedList,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);

      if (error) throw error;
      setProjects(updatedList);
      await hydrate(user.id);
      toast.success('Project deleted.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete project.');
    }
  };

  // Delete Account Action (Storage API purge + DB cascade via DELETE /api/profile/delete)
  const handleDeleteAccount = async () => {
    if (confirmDeleteText !== 'DELETE') {
      toast.error('Please type DELETE to confirm account deletion.');
      return;
    }

    const deletedUserId = user?.id;
    setIsDeletingAccount(true);
    try {
      const response = await fetch('/api/profile/delete', { method: 'DELETE' });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(payload?.error || 'Failed to delete account.');
      }

      await useAuthStore.getState().signOut();
      clearClientBrowserCaches(deletedUserId);
      toast.success('Your account and all associated data have been permanently deleted.');
      router.replace('/signin');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to delete account.';
      toast.error(message);
    } finally {
      setIsDeletingAccount(false);
      setIsDeleteAccountModalOpen(false);
    }
  };

  // Full Profile Form Save (Basic goals + document drops)
  const handleSave = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    let currentUser = user;
    if (!currentUser) {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        currentUser = useAuthStore.getState().user;
        if (!currentUser) {
          useAuthStore.getState().hydrate();
          currentUser = useAuthStore.getState().user;
        }
      }
    }

    if (!currentUser) {
      toast.info('Please sign in or create an account to save your profile.');
      router.push('/auth?mode=login');
      return;
    }

    const trimmedDisplayName = displayName.trim();
    if (!trimmedDisplayName) {
      toast.error('Display name cannot be empty.');
      return;
    }

    const normalizedCodingProfile = normalizeCodingProfileUrl(leetcodeUrl);
    if (normalizedCodingProfile.error) {
      toast.error(normalizedCodingProfile.error);
      return;
    }

    let profileSaved = false;
    const previousMatchKey = buildProfileMatchKey(candidate);
    let savedProfileFromPatch: UserProfile | null = null;
    const previousResumePath = candidate?.resumePdfPath;
    const previousLinkedinPath = candidate?.linkedinPdfPath;
    const partialWarnings: string[] = [];
    setIsSaving(true);
    try {
      let resumePath = candidate?.resumePdfPath;
      let linkedinPath = candidate?.linkedinPdfPath;

      if (newResume) {
        const isDocx = isDocxFile(newResume);
        const ext = isDocx ? 'docx' : 'pdf';
        const path = `${currentUser.id}/resume.${ext}`;
        const contentType = isDocx
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf';

        const { error: uploadError } = await supabase.storage
          .from('candidate-documents')
          .upload(path, newResume, { upsert: true, contentType, cacheControl: '0' });
        if (uploadError) throw uploadError;
        resumePath = path;
      }

      if (newLinkedIn) {
        const path = `${currentUser.id}/linkedin.pdf`;
        const { error: uploadError } = await supabase.storage
          .from('candidate-documents')
          .upload(path, newLinkedIn, { upsert: true, contentType: 'application/pdf', cacheControl: '0' });
        if (uploadError) throw uploadError;
        linkedinPath = path;
      }

      let updateSuccessful = false;
      let shouldFallbackToSupabase = false;
      try {
        const patchRes = await fetch('/api/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: currentUser.id,
            displayName: trimmedDisplayName,
            targetRole: targetRole.trim(),
            githubUsername: github ? sanitizeUsername(github) : null,
            leetcodeUrl: normalizedCodingProfile.url,
            linkedinUrl: linkedinUrl.trim() || null,
            linkedinText: linkedinText.trim() || null,
            resumeText: resumeText.trim() || null,
            projects: projects.length > 0 ? projects : null,
            resumePath,
            linkedinPath,
          }),
        });
        const patchBody = (await patchRes.json().catch(() => null)) as {
          error?: string;
          partial?: boolean;
          warnings?: string[];
          droppedFields?: string[];
          profile?: unknown;
        } | null;

        if (patchRes.ok) {
          updateSuccessful = true;
          savedProfileFromPatch = normalizeUserProfile(patchBody?.profile);
          const warnings = patchBody?.warnings;
          if (Array.isArray(warnings) && warnings.length > 0) {
            partialWarnings.push(...warnings);
          } else if (patchBody?.partial && Array.isArray(patchBody.droppedFields) && patchBody.droppedFields.length > 0) {
            partialWarnings.push(`Some fields could not be saved: ${patchBody.droppedFields.join(', ')}.`);
          }
        } else {
          throw new Error(patchBody?.error || 'Failed to save profile.');
        }
      } catch (apiError: unknown) {
        // Fall back to direct Supabase upsert only when the API request itself fails due to network issues.
        if (apiError instanceof TypeError) {
          shouldFallbackToSupabase = true;
        } else {
          throw apiError;
        }
      }

      if (!updateSuccessful && shouldFallbackToSupabase) {
        const fullPayload: Record<string, unknown> = {
          id: currentUser.id,
          email: currentUser.email,
          role: currentUser.role || 'student',
          display_name: trimmedDisplayName,
          target_role: targetRole.trim() || null,
          github_username: github ? sanitizeUsername(github) : null,
          leetcode_url: normalizedCodingProfile.url,
          linkedin_url: linkedinUrl.trim() || null,
          linkedin_text: linkedinText.trim() || null,
          resume_text: resumeText.trim() || null,
          projects: projects.length > 0 ? projects : null,
          resume_pdf_path: resumePath,
          linkedin_pdf_path: linkedinPath,
          updated_at: new Date().toISOString(),
        };

        const droppedColumns: OptionalProfileColumn[] = [];
        for (let attempt = 0; attempt <= OPTIONAL_PROFILE_COLUMNS.length; attempt += 1) {
          const { error: profileError } = await supabase
            .from('profiles')
            .upsert(fullPayload, { onConflict: 'id' });

          if (!profileError) {
            break;
          }

          const missingColumn = getMissingOptionalProfileColumn(profileError, fullPayload);
          if (!missingColumn) {
            throw profileError;
          }

          delete fullPayload[missingColumn];
          droppedColumns.push(missingColumn);
        }

        if (droppedColumns.length > 0) {
          partialWarnings.push(
            `Saved core profile, but could not save ${droppedColumns.join(', ')} because the database schema is missing those column(s).`,
          );
        }
      }

      profileSaved = true;

      if (newResume && resumePath) {
        const cleanupError = await cleanupSupersededStorageFile(previousResumePath, resumePath);
        if (cleanupError) {
          partialWarnings.push(`Failed to remove old resume file (${cleanupError}).`);
        }
      }
      if (newLinkedIn && linkedinPath) {
        const cleanupError = await cleanupSupersededStorageFile(previousLinkedinPath, linkedinPath);
        if (cleanupError) {
          partialWarnings.push(`Failed to remove old LinkedIn file (${cleanupError}).`);
        }
      }

      const currentUserId = currentUser.id;
      const syncAuthUserProfile = (nextProfile: UserProfile | null) => {
        if (!nextProfile || nextProfile.id !== currentUserId) return;
        if (typeof useAuthStore.setState === 'function') {
          useAuthStore.setState((prev) => ({
            user: prev.user && prev.user.id === currentUserId ? nextProfile : prev.user,
          }));
        }
      };

      const refreshMatchesInBackground = (message: string) => {
        toast.info(message);
        void (async () => {
          try {
            const invalidateRes = await fetch('/api/jobs/invalidate', { method: 'POST' });
            if (!invalidateRes.ok) {
              throw new Error(`Cache invalidation failed (${invalidateRes.status}).`);
            }
            const discoverRes = await fetch('/api/jobs/discover', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ force_refresh: true }),
            });
            if (!discoverRes.ok) {
              throw new Error(`Job discovery refresh failed (${discoverRes.status}).`);
            }
          } catch {
            toast.warning('Profile saved, but job matches could not be refreshed automatically. Refresh from the Jobs page.');
          }
        })();
      };

      syncAuthUserProfile(savedProfileFromPatch);

      // Invalidate stale job cache and trigger discovery whenever target role,
      // skills, or target locations change (both on direct profile save and post-analysis).
      const postSaveCriteria = {
        targetRole: savedProfileFromPatch?.targetRole ?? targetRole.trim(),
        skills: savedProfileFromPatch?.skills ?? candidate?.skills,
        targetLocations: savedProfileFromPatch?.targetLocations ?? candidate?.targetLocations,
      };
      const postSaveMatchKey = buildProfileMatchKey(postSaveCriteria);
      let lastInvalidatedKey = previousMatchKey;
      if (postSaveMatchKey !== previousMatchKey) {
        lastInvalidatedKey = postSaveMatchKey;
        const roleChanged = (postSaveCriteria.targetRole ?? '').trim() !== (candidate?.targetRole ?? '').trim();
        refreshMatchesInBackground(
          roleChanged
            ? `Target role updated to "${(postSaveCriteria.targetRole ?? '').trim()}". Refreshing job matches…`
            : 'Match preferences updated. Refreshing job matches…',
        );
      }

      setNewResume(null);
      setNewLinkedIn(null);
      const recalculated = await analyze(currentUserId);

      const postAnalyzeProfile = useProfileStore.getState().profile;
      syncAuthUserProfile(postAnalyzeProfile);
      if (postAnalyzeProfile) {
        const postAnalyzeMatchKey = buildProfileMatchKey(postAnalyzeProfile);
        if (postAnalyzeMatchKey !== lastInvalidatedKey) {
          refreshMatchesInBackground('Profile skills and match preferences updated. Refreshing job matches…');
        }
      }

      if (partialWarnings.length > 0) {
        const recalcSuffix = recalculated
          ? ''
          : useProfileStore.getState().analysisStage === 'cancelled'
            ? ' Analysis was cancelled.'
            : ' Score recalculation also failed.';
        toast.warning(`${partialWarnings.join(' ')}${recalcSuffix}`);
      } else if (recalculated) {
        const latestReview = useProfileStore.getState().review?.result as Record<string, unknown> | undefined;
        const hasInvalidLinks = Boolean(latestReview?.github_error) || Boolean(latestReview?.leetcode_error);
        if (hasInvalidLinks) {
          toast.warning('Profile evaluated, but some links were invalid. Please check your GitHub/LeetCode URLs.');
        } else {
          toast.success('Profile updated and scores recalculated.');
        }
      } else if (useProfileStore.getState().analysisStage === 'cancelled') {
        toast.info('Analysis cancelled. Previously saved scores remain unchanged.');
      } else {
        toast.warning('Profile saved, but score recalculation failed. Use Re-Evaluate after checking the analysis service.');
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to update profile.';
      if (profileSaved) {
        toast.warning(`Profile saved, but score recalculation failed: ${message}`);
      } else {
        toast.error(message);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAllProfile = handleSave;

  return (
    <div className="mx-auto max-w-4xl space-y-8 pb-20">
      {/* Hidden file inputs for direct replacement in Manage Data */}
      <input
        id="resume-file-input"
        name="resumeFile"
        aria-label="Upload resume PDF or DOCX"
        ref={resumeFileInputRef}
        type="file"
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="sr-only"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) void handleDirectUploadDocument('resume', file);
          e.currentTarget.value = '';
        }}
      />
      <input
        id="linkedin-file-input"
        name="linkedinFile"
        aria-label="Upload LinkedIn PDF"
        ref={linkedinFileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="sr-only"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) void handleDirectUploadDocument('linkedin', file);
          e.currentTarget.value = '';
        }}
      />

      {/* Header */}
      <div>
        <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs font-semibold text-orange-400">
          <ShieldCheck className="h-3.5 w-3.5 text-orange-500" />
          <span>Verified candidate profile</span>
        </div>
        <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-stone-100 sm:text-4xl">
          Candidate Profile & Evidence
        </h1>
        <p className="mt-1 text-sm text-stone-400">
          Manage your verified evidence, re-upload documents, configure coding profiles, and control your placement data.
        </p>
      </div>

      {!user && !hasSession && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-orange-500/30 bg-orange-950/30 p-4 text-xs text-stone-300">
          <div>
            <p className="font-semibold text-orange-400">Preview Mode — You are not signed in</p>
            <p className="mt-0.5 text-stone-400">Sign in to your account or register to save your profile changes and unlock full placement features.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => router.push('/auth?mode=login')}
              className="rounded-lg border border-stone-700 bg-stone-900 px-3 py-1.5 font-medium text-stone-200 hover:border-stone-600 hover:text-white"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => router.push('/auth?mode=signup')}
              className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-500"
            >
              Create Account
            </button>
          </div>
        </div>
      )}

      {/* Current Readiness Scores Panel */}
      <section aria-labelledby="profile-readiness-heading" className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-5 border-b border-stone-800 pb-5">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-orange-500/10 text-orange-500">
              <Gauge className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-orange-400">Read-only score summary</p>
              <h2 id="profile-readiness-heading" className="mt-1 text-xl font-bold text-stone-100">Current readiness scores</h2>
              <p className="mt-1 text-xs text-stone-400">{formatScoreUpdatedAt(readiness?.updatedAt)}</p>
            </div>
          </div>
          <div className="rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-right">
            <p className="font-mono text-2xl font-bold text-stone-100">
              {Math.round(readiness?.totalScore ?? 0)}
              <span className="text-sm text-stone-400">/100</span>
            </p>
            <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-stone-400">
              {readinessTier(readiness?.totalScore, readiness?.readinessLevel)}
            </p>
          </div>
        </div>
        <div className="mt-6 grid gap-x-8 gap-y-5 md:grid-cols-2">
          {READINESS_CATEGORY_LABELS.map(({ key, label }) => (
            <BreakdownMeter key={key} label={label} value={readiness?.breakdown[key]} />
          ))}
        </div>
        {showAnalysisProgress && analysisPillars && (
          <AnalysisProgressPanel
            stage={analysisStage}
            message={analysisMessage}
            pillars={analysisPillars}
            isAnalyzing={isAnalyzing}
            onCancel={cancelAnalysis}
          />
        )}
      </section>

      {/* Main Profile Form */}
      <form onSubmit={handleSave} className="space-y-6">
        {/* Personal & Career Goals Panel */}
        <div className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
          <h2 className="font-display text-lg font-bold text-stone-100">
            Personal & Career Goals
          </h2>

          <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-display-name" className="mb-1.5 block text-xs font-semibold text-stone-300">
                Display Name
              </label>
              <div className="relative">
                <input
                  id="profile-display-name"
                  name="displayName"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-sm text-stone-100 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50"
                />
                <User className="pointer-events-none absolute right-4 top-3.5 h-4 w-4 text-stone-400" />
              </div>
            </div>

            <div>
              <label htmlFor="profile-target-role" className="mb-1.5 block text-xs font-semibold text-stone-300">
                Target Role
              </label>
              <input
                id="profile-target-role"
                name="targetRole"
                type="text"
                value={targetRole}
                onChange={(e) => setTargetRole(e.target.value)}
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-sm text-stone-100 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50"
              />
            </div>

            <div>
              <label htmlFor="profile-github" className="mb-1.5 block text-xs font-semibold text-stone-300">
                GitHub Handle / Profile
              </label>
              <div className="relative">
                <input
                  id="profile-github"
                  name="github"
                  type="text"
                  value={github}
                  onChange={(e) => setGithub(e.target.value)}
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-sm text-stone-100 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50"
                />
                <GitBranch className="pointer-events-none absolute right-4 top-3.5 h-4 w-4 text-stone-400" />
              </div>
            </div>

            <div>
              <label htmlFor="profile-leetcode-url" className="mb-1.5 block text-xs font-semibold text-stone-300">
                LeetCode / Coding Profile URL
              </label>
              <div className="relative">
                <input
                  id="profile-leetcode-url"
                  name="leetcodeUrl"
                  type="text"
                  value={leetcodeUrl}
                  onChange={(e) => setLeetcodeUrl(e.target.value)}
                  placeholder="https://leetcode.com/u/yourhandle"
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-sm text-stone-100 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50"
                />
                <Code2 className="pointer-events-none absolute right-4 top-3.5 h-4 w-4 text-stone-400" />
              </div>
            </div>
          </div>
        </div>

        {/* Document Ingestion Re-upload Panel */}
        <div className="rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40 sm:p-8">
          <h2 className="font-display text-lg font-bold text-stone-100">
            Document Ingestion & Proof of Work
          </h2>
          <p className="mt-1 text-xs text-stone-400">
            Upload files or paste plain text if your PDF is scanned/unreadable. Re-running profile review is always free and never uses interview credits.
          </p>

          <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
            {/* Resume Dropzone */}
            <div>
              <label htmlFor="profile-resume-input" className="mb-2 block text-xs font-semibold text-stone-300">
                Resume PDF or DOCX (Active in copilot)
              </label>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingResume(true);
                }}
                onDragLeave={() => setIsDraggingResume(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingResume(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) selectDocument('resume', file);
                }}
                className={`relative rounded-xl border border-dashed bg-stone-950 p-5 transition-all ${
                  isDraggingResume
                    ? 'border-orange-500 bg-orange-500/15'
                    : 'border-orange-500/30 hover:border-orange-500 hover:bg-orange-500/10 active:border-orange-500'
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => document.getElementById('profile-resume-input')?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      document.getElementById('profile-resume-input')?.click();
                    }
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center focus:outline-none"
                >
                  <input
                    id="profile-resume-input"
                    type="file"
                    accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      if (file) selectDocument('resume', file);
                      e.currentTarget.value = '';
                    }}
                  />
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500/10 text-orange-500">
                    {newResume ? <FileCheck2 className="h-5 w-5 text-orange-500" /> : <FileUp className="h-5 w-5 text-orange-500" />}
                  </div>
                  <p className="mt-2 max-w-full truncate text-xs font-semibold text-stone-100">
                    {newResume ? newResume.name : 'Upload New Resume (PDF / DOCX)'}
                  </p>
                  <p className="text-[10px] text-stone-400">Drag & drop or browse • Max 10 MB</p>
                </div>
                {newResume && (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setNewResume(null);
                      }}
                      aria-label="Cancel selected resume"
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-stone-300 transition-colors hover:border-stone-600 hover:text-stone-100"
                    >
                      <X className="h-3 w-3" />
                      <span>Cancel</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* LinkedIn Dropzone */}
            <div>
              <label htmlFor="profile-linkedin-input" className="mb-2 block text-xs font-semibold text-stone-300">
                LinkedIn Export PDF
              </label>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingLinkedin(true);
                }}
                onDragLeave={() => setIsDraggingLinkedin(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingLinkedin(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) selectDocument('linkedin', file);
                }}
                className={`relative rounded-xl border border-dashed bg-stone-950 p-5 transition-all ${
                  isDraggingLinkedin
                    ? 'border-orange-500 bg-orange-500/15'
                    : 'border-orange-500/30 hover:border-orange-500 hover:bg-orange-500/10 active:border-orange-500'
                }`}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => document.getElementById('profile-linkedin-input')?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      document.getElementById('profile-linkedin-input')?.click();
                    }
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center focus:outline-none"
                >
                  <input
                    id="profile-linkedin-input"
                    type="file"
                    accept="application/pdf,.pdf"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      if (file) selectDocument('linkedin', file);
                      e.currentTarget.value = '';
                    }}
                  />
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500/10 text-orange-500">
                    {newLinkedIn ? <FileCheck2 className="h-5 w-5 text-orange-500" /> : <FolderSync className="h-5 w-5 text-orange-500" />}
                  </div>
                  <p className="mt-2 max-w-full truncate text-xs font-semibold text-stone-100">
                    {newLinkedIn ? newLinkedIn.name : 'Upload New LinkedIn PDF'}
                  </p>
                  <p className="text-[10px] text-stone-400">Drag & drop or browse • PDF only</p>
                </div>
                {newLinkedIn && (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setNewLinkedIn(null);
                      }}
                      aria-label="Cancel selected LinkedIn PDF"
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-stone-300 transition-colors hover:border-stone-600 hover:text-stone-100"
                    >
                      <X className="h-3 w-3" />
                      <span>Cancel</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-resume-text" className="mb-1.5 block text-xs font-semibold text-stone-300">
                Pasted Resume Text (fallback if PDF/DOCX is unreadable or unavailable)
              </label>
              <textarea
                id="profile-resume-text"
                name="resumeText"
                value={resumeText}
                onChange={(e) => setResumeText(e.target.value)}
                rows={4}
                placeholder="Paste your resume text here (Experience, Projects, Skills, Education)..."
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Used automatically when no readable PDF/DOCX file is present. Layout/page-count checks are skipped for pasted text.
              </p>
            </div>

            <div>
              <label htmlFor="profile-linkedin-text" className="mb-1.5 block text-xs font-semibold text-stone-300">
                Pasted LinkedIn Profile Text (evaluated directly if no PDF uploaded)
              </label>
              <textarea
                id="profile-linkedin-text"
                name="linkedinText"
                value={linkedinText}
                onChange={(e) => setLinkedinText(e.target.value)}
                rows={4}
                placeholder="Paste your LinkedIn Headline, About section, Experience, and Skills..."
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Evaluated directly on every free re-check when no LinkedIn PDF export is available.
              </p>
            </div>
          </div>
        </div>

        {/* Submit Button */}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isSaving || isAnalyzing}
            className="flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 px-7 py-3 text-xs font-bold text-white shadow-md shadow-black/40 transition-all active:scale-[0.98] disabled:opacity-50"
          >
            {isAnalyzing || isSaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            <span>{isAnalyzing ? 'Recalculating Scores...' : isSaving ? 'Saving Changes...' : 'Save Profile Changes'}</span>
          </button>
        </div>
      </form>

      {/* PHASE 2: COMPREHENSIVE MANAGE DATA SECTION */}
      <section aria-labelledby="manage-data-heading" className="rounded-2xl border border-stone-800 bg-stone-900/90 p-6 shadow-md shadow-black/40 sm:p-8 space-y-6">
        <div className="flex items-center justify-between border-b border-stone-800 pb-4">
          <div>
            <h2 id="manage-data-heading" className="font-display text-xl font-bold text-stone-100">
              Manage Candidate Data
            </h2>
            <p className="mt-1 text-xs text-stone-400">
              Directly edit or delete active PDFs, parsed text, coding profiles, and linked projects.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* Active Resume PDF / DOCX */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">Active Resume File</span>
                <span className={candidate?.resumePdfPath ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {candidate?.resumePdfPath ? 'Active' : 'Missing'}
                </span>
              </div>
              <p className="mt-2 truncate text-xs text-stone-400 font-mono">
                {candidate?.resumePdfPath || 'No resume file currently linked'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => resumeFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit / Replace</span>
              </button>
              <button
                type="button"
                disabled={!candidate?.resumePdfPath}
                onClick={() => void handleDeleteDocument('resume')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* Active LinkedIn PDF */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">Active LinkedIn PDF</span>
                <span className={candidate?.linkedinPdfPath ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {candidate?.linkedinPdfPath ? 'Active' : 'Missing'}
                </span>
              </div>
              <p className="mt-2 truncate text-xs text-stone-400 font-mono">
                {candidate?.linkedinPdfPath || 'No LinkedIn PDF currently linked'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => linkedinFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit / Replace</span>
              </button>
              <button
                type="button"
                disabled={!candidate?.linkedinPdfPath}
                onClick={() => void handleDeleteDocument('linkedin')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* Active Resume Pasted Text */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">Pasted Resume Text</span>
                <span className={resumeText ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {resumeText ? 'Present' : 'Empty'}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-stone-400">
                {resumeText || 'No pasted resume text saved (optional fallback for scanned PDFs).'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => openFieldEditor('resumeText')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={!resumeText}
                onClick={() => void handleDeleteField('resumeText')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* Extracted / Pasted LinkedIn Text */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">Extracted / Pasted Bio Text</span>
                <span className={linkedinText ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {linkedinText ? 'Present' : 'Empty'}
                </span>
              </div>
              <p className="mt-2 line-clamp-2 text-xs text-stone-400">
                {linkedinText || 'No custom text or experience bullets provided.'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => openFieldEditor('linkedinText')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={!linkedinText}
                onClick={() => void handleDeleteField('linkedinText')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* LinkedIn Profile URL */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">LinkedIn Profile URL</span>
                <span className={linkedinUrl ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {linkedinUrl ? 'Linked' : 'Not set'}
                </span>
              </div>
              <p className="mt-2 truncate text-xs text-stone-400 font-mono">
                {linkedinUrl || 'No LinkedIn profile connected'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => openFieldEditor('linkedinUrl')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={!linkedinUrl}
                onClick={() => void handleDeleteField('linkedinUrl')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* GitHub Coding Profile */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">GitHub Identity</span>
                <span className={github ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {github ? 'Linked' : 'Not set'}
                </span>
              </div>
              <p className="mt-2 truncate text-xs text-stone-400 font-mono">
                {github ? `@${github}` : 'No GitHub profile connected'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => openFieldEditor('github')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={!github}
                onClick={() => void handleDeleteField('github')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>

          {/* LeetCode / Coding Profile */}
          <div className="rounded-xl border border-stone-800 bg-stone-900/80 p-4 flex flex-col justify-between sm:col-span-2">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-stone-200">LeetCode / Coding Profile URL</span>
                <span className={leetcodeUrl ? 'text-orange-400 bg-orange-500/10 border border-orange-500/20 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider' : 'text-stone-400 bg-stone-900/80 border border-stone-800 px-2 py-1 rounded-md text-xs font-medium uppercase tracking-wider'}>
                  {leetcodeUrl ? 'Linked' : 'Not set'}
                </span>
              </div>
              <p className="mt-2 truncate text-xs text-stone-400 font-mono">
                {leetcodeUrl || 'No coding profile URL connected'}
              </p>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2 border-t border-stone-800/80 pt-3">
              <button
                type="button"
                onClick={() => openFieldEditor('leetcode')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-700 bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700"
              >
                <Edit3 className="h-3 w-3" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                disabled={!leetcodeUrl}
                onClick={() => void handleDeleteField('leetcode')}
                className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>

        {/* Parsed / Added Projects List in Manage Data */}
        <div className="border-t border-stone-800 pt-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-stone-200">Parsed & Linked Projects</h3>
              <p className="text-xs text-stone-400">Projects linked to your portfolio graph and readiness evaluation.</p>
            </div>
            <button
              type="button"
              onClick={openAddProjectModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D93829] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Project</span>
            </button>
          </div>

          <div className="mt-4 space-y-3">
            {projects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-stone-800 p-6 text-center text-xs text-stone-400">
                No projects added yet. Click &ldquo;Add Project&rdquo; to import a public GitHub repo or add a manual/non-code project.
              </div>
            ) : (
              projects.map((item, idx) => {
                const rawRepoUrl = item.repoUrl || item.githubUrl || item.repositoryUrl || '';
                const safeRepoUrl = readSafeHttpUrl(rawRepoUrl);
                const safeLiveUrl = readSafeHttpUrl(item.liveUrl);
                const parsedGitHub = parseGitHubRepoUrl(rawRepoUrl);
                const meta = item.githubMetadata;
                const isGitHubSource = Boolean(meta || item.source === 'github' || parsedGitHub);
                return (
                  <div
                    key={item.id || idx}
                    className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-stone-800 bg-stone-900/70 p-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-xs text-stone-100">{item.title || item.name}</span>
                        <span className={
                          isGitHubSource
                            ? 'rounded border border-orange-500/20 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-medium text-orange-400'
                            : 'rounded border border-stone-700 bg-stone-800 px-1.5 py-0.5 text-[10px] font-medium text-stone-300'
                        }>
                          {isGitHubSource ? 'GitHub' : 'Manual'}
                        </span>
                        {safeRepoUrl && (
                          <a
                            href={safeRepoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded bg-stone-800 px-2 py-0.5 text-[10px] text-stone-300 hover:text-stone-100"
                          >
                            <GitBranch className="h-3 w-3" /> Repo
                          </a>
                        )}
                        {safeLiveUrl && (
                          <a
                            href={safeLiveUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded bg-stone-800 px-2 py-0.5 text-[10px] text-stone-300 hover:text-stone-100"
                          >
                            <ExternalLink className="h-3 w-3" /> Live
                          </a>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-stone-400">
                        {item.description && item.description.length > 240
                          ? `${item.description.slice(0, 240).trimEnd()}…`
                          : item.description}
                      </p>
                      {meta && (
                        <div className="mt-2 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-400">
                            <span className="font-mono text-stone-300">{meta.fullName}</span>
                            {meta.defaultBranch && (
                              <span className="inline-flex items-center gap-1">
                                <GitBranch className="h-3 w-3" /> {meta.defaultBranch}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1">
                              <Star className="h-3 w-3" /> {meta.stars}
                            </span>
                            <span>{formatGitHubActivityLabel(meta)}</span>
                            <span>
                              Fetched {formatFetchedAtLabel(meta.fetchedAt)}
                              {meta.cacheHit ? ' (cached)' : ''}
                            </span>
                          </div>
                          {(meta.languages.length > 0 || meta.topics.length > 0) && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {meta.languages.slice(0, 4).map((lang) => (
                                <span
                                  key={`lang-${lang}`}
                                  className="rounded border border-stone-700 bg-stone-800 px-1.5 py-0.5 text-[10px] text-stone-200"
                                >
                                  {lang}
                                </span>
                              ))}
                              {meta.topics.slice(0, 4).map((topic) => (
                                <span
                                  key={`topic-${topic}`}
                                  className="rounded border border-stone-800 bg-stone-950 px-1.5 py-0.5 text-[10px] text-stone-400"
                                >
                                  #{topic}
                                </span>
                              ))}
                            </div>
                          )}
                          {meta.unavailableChecks && meta.unavailableChecks.length > 0 && (
                            <p className="text-[11px] text-amber-400">
                              Some GitHub fields were unavailable: {meta.unavailableChecks.join(', ')}
                            </p>
                          )}
                          {meta.readmePreview && (
                            <p className="line-clamp-2 rounded-lg border border-stone-800 bg-stone-950/70 px-2.5 py-1.5 text-[11px] text-stone-400">
                              {meta.readmePreview}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                      {parsedGitHub && (
                        <button
                          type="button"
                          disabled={refreshingProjectIndex === idx}
                          onClick={() => void refreshProjectCard(item, idx)}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-2.5 py-1 text-xs text-stone-200 hover:bg-stone-700 transition-colors disabled:opacity-50"
                          title="Refresh GitHub metadata without overwriting your edits"
                        >
                          {refreshingProjectIndex === idx ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          Refresh
                        </button>
                      )}
                      {safeLiveUrl && (
                        <button
                          type="button"
                          disabled={verifyingProjectIndex === idx}
                          onClick={() => void verifyLiveLink(item, idx)}
                          className="inline-flex items-center gap-1 rounded-lg border border-orange-500/30 bg-orange-500/10 px-2.5 py-1 text-xs text-orange-400 hover:bg-orange-500/20 transition-colors disabled:opacity-50"
                          title="Run live-link claims verification"
                        >
                          {verifyingProjectIndex === idx ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          Verify Link
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditProjectModal(idx)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-700 bg-stone-800 px-2.5 py-1 text-xs text-stone-300 hover:bg-stone-700"
                      >
                        <Edit3 className="h-3 w-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProject(idx)}
                        className="text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/20 transition-all px-3 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Danger Zone: Delete Account */}
        <div className="mt-8 rounded-2xl border border-red-950/80 bg-red-950/20 p-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-400">
                <ShieldAlert className="h-4 w-4" />
                <span>Danger Zone</span>
              </div>
              <h3 className="mt-1 text-base font-bold text-stone-100">Permanent Account Deletion</h3>
              <p className="mt-1 text-xs text-stone-400">
                Irreversibly delete your account, saved files, application tracking, and all interview records.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsDeleteAccountModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-red-600 bg-red-600/20 px-4 py-2.5 text-xs font-bold text-red-300 transition-colors hover:bg-red-600 hover:text-white"
            >
              <Trash2 className="h-4 w-4" />
              <span>Delete Account</span>
            </button>
          </div>
        </div>
      </section>

      {/* Field Editor Modal */}
      {editingField && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40">
            <div className="flex items-center justify-between border-b border-stone-800 pb-3">
              <h3 className="font-display text-base font-bold text-stone-100">
                {editingField === 'github'
                  ? 'Edit GitHub Handle'
                  : editingField === 'leetcode'
                    ? 'Edit LeetCode Profile URL'
                    : editingField === 'linkedinUrl'
                      ? 'Edit LinkedIn Profile URL'
                      : editingField === 'resumeText'
                        ? 'Edit Pasted Resume Text'
                        : 'Edit Extracted / Bio Text'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingField(null)}
                className="rounded p-1 text-stone-400 hover:text-stone-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4">
              {editingField === 'linkedinText' || editingField === 'resumeText' ? (
                <textarea
                  id="profile-field-editor-textarea"
                  name="fieldValue"
                  aria-label={editingField === 'resumeText' ? 'Pasted resume text' : 'LinkedIn bio and experience'}
                  value={fieldValueDraft}
                  onChange={(e) => setFieldValueDraft(e.target.value)}
                  rows={editingField === 'resumeText' ? 8 : 5}
                  placeholder={
                    editingField === 'resumeText'
                      ? 'Paste or edit plain resume text...'
                      : 'Paste or edit bio and experience bullets...'
                  }
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
                />
              ) : (
                <input
                  id="profile-field-editor-input"
                  name="fieldValue"
                  aria-label="Profile field value"
                  type="text"
                  value={fieldValueDraft}
                  onChange={(e) => setFieldValueDraft(e.target.value)}
                  placeholder={
                    editingField === 'github'
                      ? 'octocat or github.com/octocat'
                      : editingField === 'linkedinUrl'
                        ? 'https://linkedin.com/in/username'
                        : 'https://leetcode.com/u/handle'
                  }
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-4 py-3 text-sm text-stone-100 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/50"
                />
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setEditingField(null)}
                className="rounded-lg border border-stone-800 bg-stone-900 px-4 py-2 text-xs font-semibold text-stone-300 hover:bg-stone-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingField}
                onClick={() => void saveFieldEditor()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-50"
              >
                {isSavingField && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Changes</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Project Modal (Add/Edit) */}
      {isProjectModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-stone-800 bg-stone-900 p-6 shadow-md shadow-black/40">
            <div className="flex items-center justify-between border-b border-stone-800 pb-3">
              <div>
                <h3 className="font-display text-base font-bold text-stone-100">
                  {editingProjectIndex !== null ? 'Edit Project' : 'Add Project Details'}
                </h3>
                <p className="mt-0.5 text-[11px] text-stone-400">
                  Paste a public GitHub repo URL for an editable preview, or enter any manual/non-code project.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close project modal"
                onClick={() => setIsProjectModalOpen(false)}
                className="rounded p-1 text-stone-400 hover:text-stone-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <label htmlFor="project-repo-url" className="mb-1 block text-xs font-medium text-stone-300">
                  Repository URL <span className="font-normal text-stone-400">(optional · paste GitHub URL to autofill)</span>
                </label>
                <div className="flex gap-2">
                  <input
                    id="project-repo-url"
                    name="projectRepoUrl"
                    type="url"
                    value={projectForm.repoUrl}
                    onChange={(e) => {
                      const nextUrl = e.target.value;
                      setProjectForm((prev) => ({ ...prev, repoUrl: nextUrl }));
                      setRepoPreviewError(null);
                      const parsedNext = parseGitHubRepoUrl(nextUrl);
                      if (
                        projectGithubMeta &&
                        (!parsedNext ||
                          parsedNext.fullName.toLowerCase() !== projectGithubMeta.fullName.toLowerCase())
                      ) {
                        setProjectGithubMeta(null);
                        setRepoPreviewNotice(null);
                      }
                    }}
                    onPaste={(e) => {
                      const pastedText = e.clipboardData.getData('text').trim();
                      if (parseGitHubRepoUrl(pastedText)) {
                        e.preventDefault();
                        setProjectForm((prev) => ({ ...prev, repoUrl: pastedText }));
                        void fetchRepoPreview(pastedText, false);
                      }
                    }}
                    placeholder="https://github.com/owner/repo"
                    className="min-w-0 flex-1 rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isFetchingRepoPreview || !projectForm.repoUrl.trim()}
                    onClick={() => void fetchRepoPreview(projectForm.repoUrl, Boolean(projectGithubMeta))}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-stone-700 bg-stone-800 px-3 py-2 text-xs font-medium text-stone-200 transition-colors hover:bg-stone-700 disabled:opacity-50"
                  >
                    {isFetchingRepoPreview ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{projectGithubMeta ? 'Refresh' : 'Fetch Preview'}</span>
                  </button>
                </div>
                {repoPreviewError && (
                  <p role="alert" className="mt-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                    {repoPreviewError}
                  </p>
                )}
                {repoPreviewNotice && (
                  <p className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                    {repoPreviewNotice}
                  </p>
                )}
              </div>

              {projectGithubMeta && (
                <div
                  data-testid="github-repo-preview"
                  className="space-y-2 rounded-xl border border-stone-800 bg-stone-950/80 p-3 text-[11px] text-stone-300"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a
                      href={readSafeHttpUrl(projectGithubMeta.htmlUrl) || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono font-semibold text-orange-400 hover:text-orange-300"
                    >
                      <span>{projectGithubMeta.fullName}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <span className="text-stone-400">
                      Fetched {formatFetchedAtLabel(projectGithubMeta.fetchedAt)}
                      {projectGithubMeta.cacheHit ? ' · cached' : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-stone-400">
                    <div>
                      <span className="text-stone-300">Owner:</span> {projectGithubMeta.owner}
                    </div>
                    <div>
                      <span className="text-stone-300">Branch:</span> {projectGithubMeta.defaultBranch || 'Unavailable'}
                    </div>
                    <div>
                      <span className="text-stone-300">Stars:</span> {projectGithubMeta.stars}
                    </div>
                    <div>
                      <span className="text-stone-300">Activity:</span> {formatGitHubActivityLabel(projectGithubMeta)}
                    </div>
                  </div>
                  <div>
                    <span className="text-stone-300">Languages:</span>{' '}
                    {projectGithubMeta.unavailableChecks?.includes('languages')
                      ? 'Unavailable'
                      : projectGithubMeta.languages.length > 0
                        ? projectGithubMeta.languages.join(', ')
                        : 'None detected'}
                  </div>
                  <div>
                    <span className="text-stone-300">Topics:</span>{' '}
                    {projectGithubMeta.unavailableChecks?.includes('topics')
                      ? 'Unavailable'
                      : projectGithubMeta.topics.length > 0
                        ? projectGithubMeta.topics.join(', ')
                        : 'None'}
                  </div>
                  <div>
                    <span className="text-stone-300">Demo URL:</span>{' '}
                    {projectGithubMeta.homepage ? (
                      <a
                        href={readSafeHttpUrl(projectGithubMeta.homepage) || '#'}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-orange-400 hover:text-orange-300"
                      >
                        {projectGithubMeta.homepage}
                      </a>
                    ) : (
                      'None listed'
                    )}
                  </div>
                  <div>
                    <span className="text-stone-300">README preview:</span>{' '}
                    {projectGithubMeta.unavailableChecks?.includes('readme')
                      ? 'Unavailable'
                      : projectGithubMeta.readmePreview ? (
                        <p className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded border border-stone-800 bg-stone-900 p-2 font-mono text-[10px] text-stone-300">
                          {projectGithubMeta.readmePreview}
                        </p>
                      ) : (
                        'No README found'
                      )}
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="project-title" className="mb-1 block text-xs font-medium text-stone-300">
                  Project Title <span className="text-red-400">*</span>
                </label>
                <input
                  id="project-title"
                  name="projectTitle"
                  type="text"
                  value={projectForm.title}
                  onChange={(e) => {
                    const value = e.target.value;
                    setProjectForm((prev) => ({ ...prev, title: value }));
                    setProjectUserEdits((prev) => ({ ...prev, title: true }));
                  }}
                  placeholder="e.g. Distributed Task Queue or User Research Study"
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="project-live-url" className="mb-1 block text-xs font-medium text-stone-300">
                  Live Demo Link <span className="font-normal text-stone-400">(optional)</span>
                </label>
                <input
                  id="project-live-url"
                  name="projectLiveUrl"
                  type="url"
                  value={projectForm.liveUrl}
                  onChange={(e) => {
                    const value = e.target.value;
                    setProjectForm((prev) => ({ ...prev, liveUrl: value }));
                    setProjectUserEdits((prev) => ({ ...prev, liveUrl: true }));
                  }}
                  placeholder="https://my-app.vercel.app"
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="project-description" className="mb-1 block text-xs font-medium text-stone-300">
                  Project Description
                </label>
                <textarea
                  id="project-description"
                  name="projectDescription"
                  value={projectForm.description}
                  onChange={(e) => {
                    const value = e.target.value;
                    setProjectForm((prev) => ({ ...prev, description: value }));
                    setProjectUserEdits((prev) => ({ ...prev, description: true }));
                  }}
                  placeholder="Key features, methodology, tools used, and measurable impact..."
                  rows={3}
                  className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsProjectModalOpen(false)}
                className="rounded-lg border border-stone-800 bg-stone-900 px-4 py-2 text-xs font-semibold text-stone-300 hover:bg-stone-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingProject}
                onClick={() => void saveProjectModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-orange-500 disabled:opacity-50"
              >
                {isSavingProject && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Project</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Account Confirmation Modal */}
      {isDeleteAccountModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-900 bg-stone-900 p-6 shadow-md shadow-black/40">
            <div className="flex items-center gap-3 text-red-500">
              <AlertTriangle className="h-6 w-6" />
              <h3 className="font-display text-lg font-bold text-stone-100">Delete Account & Data</h3>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-stone-300">
              This action cannot be undone. All your uploaded resumes, parsed scores, application history, and interview recordings will be permanently purged via database cascade.
            </p>

            <div className="mt-4">
              <label htmlFor="confirm-delete-input" className="mb-1 block text-xs font-medium text-stone-400">
                To confirm, please type <span className="font-mono font-bold text-red-400">DELETE</span> below:
              </label>
              <input
                id="confirm-delete-input"
                name="confirmDelete"
                type="text"
                value={confirmDeleteText}
                onChange={(e) => setConfirmDeleteText(e.target.value)}
                placeholder="DELETE"
                className="w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-xs text-stone-100 focus:border-red-500 focus:outline-none"
              />
            </div>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={() => setIsDeleteAccountModalOpen(false)}
                className="rounded-lg border border-stone-800 bg-stone-900 px-4 py-2 text-xs font-semibold text-stone-300 hover:bg-stone-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmDeleteText !== 'DELETE' || isDeletingAccount}
                onClick={() => void handleDeleteAccount()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-red-700 disabled:opacity-40"
              >
                {isDeletingAccount && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Permanently Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
