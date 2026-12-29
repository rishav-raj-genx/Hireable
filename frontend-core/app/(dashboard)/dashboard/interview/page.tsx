'use client';

import React, { useCallback, useEffect, useRef, useState, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Bookmark, Briefcase, Building2, Check, Cloud, Code2, Cpu, FileText, Loader2, Lock, MessageSquare, Mic2, Plus, Radio, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/components/shared/page-header';
import { useAuthStore } from '@/stores/auth-store';
import { useProfileStore } from '@/stores/profile-store';
import { useLiveKitInterviewStore } from '@/stores/livekit-interview-store';
import { useApplicationStore } from '@/stores/application-store';
import { supabase } from '@/lib/supabase-client';
import { DISCOVERED_JOB_COLUMNS, normalizeDiscoveredJobs } from '@/lib/discovered-jobs';
import { parseConversationalIntent } from '@/lib/intake-intent';
import {
  buildPreviewQuestions,
  extractJdFacts,
  mergePreviewPlanIntoInstructions,
  type JdExtractionResult,
  type PreviewQuestionItem,
} from '@/lib/jd-extraction';
import {
  LiveKitApiError,
  createInterviewSession,
  getLiveKitClientConfiguration,
} from '@/lib/livekit-session';
import {
  detectJdRoundSignal,
  extractInterviewSetupDraft,
  normalizeRoundFormat,
  resolveInitialInterviewSetup,
  resolveInterviewFocusTopics,
  resolveRoundFormatPlan,
} from '@/lib/interview-config';
import { RoleCombobox } from '@/components/interview/RoleCombobox';
import { InterviewLimitModal } from '@/components/interview/InterviewLimitModal';
import { JdFactsPanel } from '@/components/interview/JdFactsPanel';
import { InterviewPlanPreview } from '@/components/interview/InterviewPlanPreview';
import { checkRound1Completed } from '@/lib/round-status';
import type {
  CompanyType,
  Difficulty,
  DiscoveredJob,
  ExperienceLevel,
  LiveKitSessionRequest,
  RoundFormat,
} from '@/types';
import { toast } from '@/lib/toast';

const durations = [15, 20] as const;
const difficulties: Difficulty[] = ['easy', 'medium', 'hard', 'adaptive'];

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs font-medium text-stone-300">
        {label}
        {hint && <span className="ml-2 font-normal text-stone-400">{hint}</span>}
      </Label>
      {children}
    </div>
  );
}

function ConfigureInterviewContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryRole = searchParams.get('role');
  const queryCompany = searchParams.get('company');
  const queryCompanyType = searchParams.get('companyType');
  const queryExperienceLevel = searchParams.get('experienceLevel');
  const queryDifficulty = searchParams.get('difficulty');
  const queryDuration = searchParams.get('duration');
  const queryCustomInstructions = searchParams.get('customInstructions');
  const querySkills = searchParams.get('skills');
  const queryJobId = searchParams.get('jobId');
  const queryJd = searchParams.get('jd');
  const queryRound = searchParams.get('round');
  const queryNoCoding = searchParams.get('noCoding');
  const queryMode = searchParams.get('mode');
  const queryProvider = searchParams.get('provider');
  const queryKey = searchParams.toString();

  const user = useAuthStore((state) => state.user);
  const profile = useProfileStore((state) => state.profile);
  const hydrateProfile = useProfileStore((state) => state.hydrate);
  const { startInterview, setCreating, setCreateError, isCreating, createError } = useLiveKitInterviewStore();

  const isPremium = profile?.isPremium === true;
  const interviewCredits =
    typeof profile?.interviewCredits === 'number' && Number.isFinite(profile.interviewCredits)
      ? profile.interviewCredits
      : null;
  const isLocked = !isPremium && interviewCredits !== null && interviewCredits <= 0;

  const initialRoundFormat: RoundFormat =
    queryNoCoding === '1' || queryNoCoding === 'true'
      ? 'viva_only'
      : normalizeRoundFormat(queryRound);

  const [showPaywallModal, setShowPaywallModal] = useState(false);
  const [roundFormat, setRoundFormat] = useState<RoundFormat>(initialRoundFormat);
  const [isRound1Done, setIsRound1Done] = useState(false);
  const [targetRole, setTargetRole] = useState(queryRole || '');
  const [topics, setTopics] = useState<string[]>([]);
  const [topicInput, setTopicInput] = useState('');
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [durationMinutes, setDurationMinutes] = useState<number>(15);
  const [mode, setMode] = useState<'voice' | 'text'>('voice');
  const [provider, setProvider] = useState<'cloud_api' | 'ollama_local'>('cloud_api');
  const [experienceLevel, setExperienceLevel] = useState<ExperienceLevel>('entry_level');
  const [companyType, setCompanyType] = useState<CompanyType>('other');
  const [targetCompany, setTargetCompany] = useState(queryCompany || '');
  const [jobDescription, setJobDescription] = useState(queryJd || '');
  const [customInstructions, setCustomInstructions] = useState(queryCustomInstructions || '');
  const [jobId, setJobId] = useState(queryJobId || '');
  const [isLaunchingRound2, setIsLaunchingRound2] = useState(false);
  const [intakeMode, setIntakeMode] = useState<'role' | 'jd' | 'vacancy' | 'manual'>('manual');
  const [intakeText, setIntakeText] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionError, setExtractionError] = useState<string | null>(null);
  const [jdFacts, setJdFacts] = useState<JdExtractionResult | null>(null);
  const [savedVacancies, setSavedVacancies] = useState<DiscoveredJob[]>([]);
  const [vacanciesLoading, setVacanciesLoading] = useState(false);
  const [vacanciesError, setVacanciesError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [previewQuestions, setPreviewQuestions] = useState<PreviewQuestionItem[]>([]);
  const [readyToPersistKey, setReadyToPersistKey] = useState<string | null>(null);
  const initializedQueryKeyRef = useRef<string | null>(null);
  const livekitConfiguration = getLiveKitClientConfiguration();
  const savedApplications = useApplicationStore((state) => state.applications);

  const effectiveCompany = targetCompany.trim();

  const roundPlan = resolveRoundFormatPlan({
    targetRole: targetRole.trim() || queryRole || '',
    roundFormat,
    jobDescription,
    durationMinutes,
  });
  const canLaunchCodingDirectly =
    roundPlan.allowDirectCoding ||
    isRound1Done ||
    roundFormat === 'coding_only';
  const isCodingOnly = roundPlan.resolvedMode === 'coding_only';
  const isVivaOnly = roundPlan.resolvedMode === 'viva_only';

  useEffect(() => {
    if (user?.id) {
      void checkRound1Completed(user.id).then((done) => setIsRound1Done(done));
      void hydrateProfile(user.id);
    }
  }, [hydrateProfile, user?.id]);

  useEffect(() => {
    if (initializedQueryKeyRef.current === queryKey) return;
    initializedQueryKeyRef.current = queryKey;

    const store = useLiveKitInterviewStore.getState();
    store.hydrate();
    const hydratedState = useLiveKitInterviewStore.getState();
    const queryDraft = extractInterviewSetupDraft({
      targetRole: queryRole,
      jobId: queryJobId,
      config: {
        targetCompany: queryCompany ?? undefined,
        companyType: queryCompanyType ?? undefined,
        experienceLevel: queryExperienceLevel ?? undefined,
        difficulty: queryDifficulty ?? undefined,
        durationMinutes: queryDuration ?? undefined,
        customInstructions: queryCustomInstructions ?? undefined,
        jobDescription: queryJd ?? undefined,
        topics: querySkills ?? undefined,
        mode: queryMode ?? undefined,
        provider: queryProvider ?? undefined,
        roundFormat: queryNoCoding === '1' || queryNoCoding === 'true'
          ? 'viva_only'
          : (queryRound ?? undefined),
      },
    });
    const lastSession = hydratedState.currentInterview;
    const lastSessionDraft = lastSession
      ? extractInterviewSetupDraft({
          targetRole: lastSession.targetRole,
          jobId: lastSession.jobId,
          config: {
            targetCompany: lastSession.targetCompany,
            companyType: lastSession.companyType,
            experienceLevel: lastSession.experienceLevel,
            difficulty: lastSession.difficulty,
            durationMinutes: lastSession.durationMinutes,
            customInstructions: lastSession.customInstructions,
            jobDescription: lastSession.jobDescription,
            topics: lastSession.topics,
            mode: lastSession.mode,
            provider: lastSession.provider,
            roundFormat: lastSession.roundFormat,
          },
        })
      : null;

    const resolved = resolveInitialInterviewSetup({
      queryKey,
      queryDraft,
      storedDraft: hydratedState.setupDraft,
      lastSessionDraft,
      profileDefaults: {
        targetRole: profile?.targetRole,
        skills: profile?.skills,
      },
    });

    if (resolved.targetRole !== undefined) setTargetRole(resolved.targetRole);
    if (resolved.targetCompany !== undefined) setTargetCompany(resolved.targetCompany);
    if (resolved.companyType) setCompanyType(resolved.companyType);
    if (resolved.experienceLevel) setExperienceLevel(resolved.experienceLevel);
    if (resolved.difficulty) setDifficulty(resolved.difficulty);
    if (resolved.durationMinutes) setDurationMinutes(resolved.durationMinutes);
    if (resolved.customInstructions !== undefined) setCustomInstructions(resolved.customInstructions);
    if (resolved.jobDescription !== undefined) setJobDescription(resolved.jobDescription);
    if (resolved.jobId !== undefined) setJobId(resolved.jobId);
    if (resolved.topics && resolved.topics.length > 0) setTopics(resolved.topics.slice(0, 6));
    if (resolved.mode) setMode(resolved.mode);
    if (resolved.provider) setProvider(resolved.provider);
    if (resolved.roundFormat) setRoundFormat(resolved.roundFormat);
    setReadyToPersistKey(queryKey);
  }, [
    queryKey,
    queryRole,
    queryCompany,
    queryCompanyType,
    queryExperienceLevel,
    queryDifficulty,
    queryDuration,
    queryCustomInstructions,
    querySkills,
    queryJobId,
    queryJd,
    queryRound,
    queryNoCoding,
    queryMode,
    queryProvider,
    profile?.targetRole,
    profile?.skills,
  ]);

  useEffect(() => {
    if (readyToPersistKey !== queryKey) return;
    if (!targetRole && profile?.targetRole) {
      setTargetRole(profile.targetRole);
    }
    if (topics.length === 0 && profile?.skills?.length) {
      setTopics(profile.skills.slice(0, 6));
    }
    // Only fill empty defaults once profile hydrates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.targetRole, profile?.skills, readyToPersistKey]);

  useEffect(() => {
    if (readyToPersistKey !== queryKey) return;
    useLiveKitInterviewStore.getState().saveSetupDraft({
      sourceQueryKey: queryKey,
      targetRole: targetRole.trim() || undefined,
      targetCompany: targetCompany.trim() || undefined,
      companyType,
      experienceLevel,
      difficulty,
      durationMinutes: durationMinutes === 20 ? 20 : 15,
      customInstructions: customInstructions.trim() || undefined,
      jobDescription: jobDescription.trim() || undefined,
      jobId: jobId.trim() || undefined,
      topics: topics.length > 0 ? topics : undefined,
      mode,
      provider,
      roundFormat,
    });
  }, [
    readyToPersistKey,
    queryKey,
    targetRole,
    targetCompany,
    companyType,
    experienceLevel,
    difficulty,
    durationMinutes,
    customInstructions,
    jobDescription,
    jobId,
    topics,
    mode,
    provider,
    roundFormat,
  ]);

  const addTopic = () => {
    const topic = topicInput.trim();
    if (topic && !topics.includes(topic)) {
      setTopics((current) => [...current, topic]);
    }
    setTopicInput('');
  };

  const removeTopic = (topicToRemove: string) => {
    setTopics((current) => current.filter((item) => item !== topicToRemove));
  };

  const handleTargetRoleChange = useCallback((value: string) => {
    setTargetRole(value);
  }, []);

  const applyExtractedFacts = useCallback(
    (facts: JdExtractionResult, rawSourceText?: string) => {
      setJdFacts(facts);
      if (facts.role.status === 'extracted' && facts.role.value) {
        setTargetRole(facts.role.value);
      }
      if (facts.company.status === 'extracted' && facts.company.value) {
        setTargetCompany(facts.company.value);
      }
      if (facts.companyType.status === 'extracted' && facts.companyType.value) {
        setCompanyType(facts.companyType.value);
      }
      if (facts.seniority.status === 'extracted' && facts.seniority.value) {
        const seniorityMap: Record<string, ExperienceLevel> = {
          intern: 'internship',
          junior: 'entry_level',
          mid: 'one_to_three',
          senior: 'three_plus',
          lead: 'three_plus',
        };
        const mapped = seniorityMap[facts.seniority.value];
        if (mapped) setExperienceLevel(mapped);
      }
      if (facts.essentialRequirements.status === 'extracted' && facts.essentialRequirements.value) {
        setTopics((current) =>
          Array.from(new Set([...facts.essentialRequirements.value!, ...current])).slice(0, 8),
        );
      }
      if (rawSourceText && rawSourceText.trim()) {
        setJobDescription(rawSourceText.trim());
        const signal = detectJdRoundSignal(rawSourceText);
        if (signal === 'no_coding') setRoundFormat('viva_only');
        else if (signal === 'coding_stated') setRoundFormat('coding_only');
        else if (signal === 'viva_then_coding') setRoundFormat('viva_then_coding');
      }
    },
    [],
  );

  const handleAnalyzeIntake = useCallback(async () => {
    const cleaned = intakeText.trim();
    if (!cleaned) {
      setExtractionError('Enter a role or paste a job description before analyzing.');
      return;
    }
    setExtractionError(null);
    setIsExtracting(true);
    try {
      const result = await parseConversationalIntent(
        cleaned,
        {
          targetRole: targetRole.trim() || undefined,
        },
        { mode: intakeMode === 'jd' ? 'jd' : 'profile' },
      );
      const resolvedFacts = result.jdFacts ?? extractJdFacts(cleaned);
      applyExtractedFacts(resolvedFacts, intakeMode === 'jd' ? cleaned : undefined);
      toast.success('Extracted available facts. Unknown fields are marked clearly.');
    } catch (error) {
      const fallback = extractJdFacts(cleaned);
      applyExtractedFacts(fallback, intakeMode === 'jd' ? cleaned : undefined);
      setExtractionError(
        error instanceof Error
          ? `Remote analyzer unavailable; used local extraction (${error.message}).`
          : 'Remote analyzer unavailable; used local extraction.',
      );
    } finally {
      setIsExtracting(false);
    }
  }, [applyExtractedFacts, intakeMode, intakeText, targetRole]);

  useEffect(() => {
    if (intakeMode !== 'vacancy') return;
    let active = true;

    const loadVacancies = async () => {
      setVacanciesLoading(true);
      setVacanciesError(null);
      try {
        if (user?.id) {
          void useApplicationStore.getState().hydrate(user.id);
        }
        let query = supabase
          .from('discovered_jobs')
          .select(DISCOVERED_JOB_COLUMNS)
          .eq('publication_status', 'published')
          .order('posted_at', { ascending: false })
          .limit(20);
        if (user?.id) {
          query = query.or(`student_id.eq.${user.id},student_id.is.null,is_msot_post.eq.true`);
        } else {
          query = query.or('student_id.is.null,is_msot_post.eq.true');
        }
        const { data, error } = await query;
        if (!active) return;
        if (error) {
          setVacanciesError(`Could not load published vacancies: ${error.message}`);
          setSavedVacancies([]);
        } else {
          setSavedVacancies(normalizeDiscoveredJobs(data));
        }
      } catch (err) {
        if (!active) return;
        setVacanciesError(err instanceof Error ? err.message : 'Unable to load vacancies.');
        setSavedVacancies([]);
      } finally {
        if (active) setVacanciesLoading(false);
      }
    };

    void loadVacancies();
    return () => {
      active = false;
    };
  }, [intakeMode, user?.id]);

  const handleSelectDiscoveredVacancy = (job: DiscoveredJob) => {
    setJobId(job.id);
    setTargetRole(job.title);
    setTargetCompany(job.company);
    if (job.required_skills.length > 0) {
      setTopics(job.required_skills.slice(0, 8));
    }
    const jdText = [
      `Role: ${job.title}`,
      `Company: ${job.company}`,
      job.location ? `Location: ${job.location}` : '',
      job.description || '',
    ]
      .filter(Boolean)
      .join('\n');
    setJobDescription(jdText);
    const facts = extractJdFacts(jdText);
    setJdFacts(facts);
    const signal = detectJdRoundSignal(jdText);
    if (signal === 'no_coding') setRoundFormat('viva_only');
    else if (signal === 'coding_stated') setRoundFormat('coding_only');
    else if (signal === 'viva_then_coding') setRoundFormat('viva_then_coding');
    toast.success(`Loaded "${job.title}" at ${job.company}. Review extracted facts before starting.`);
  };

  const handleSelectSavedApplication = (app: {
    id: string;
    jobId?: string;
    company: string;
    jobTitle: string;
    notes?: string;
  }) => {
    setJobId(app.jobId || '');
    setTargetRole(app.jobTitle);
    setTargetCompany(app.company);
    const jdText = [`Role: ${app.jobTitle}`, `Company: ${app.company}`, app.notes || '']
      .filter(Boolean)
      .join('\n');
    setJobDescription(jdText);
    setJdFacts(extractJdFacts(jdText));
    toast.success(`Loaded saved vacancy "${app.jobTitle}" at ${app.company}.`);
  };

  const handleStartClick = () => {
    if (isLocked) {
      setShowPaywallModal(true);
      return;
    }
    const normalizedTargetRole = targetRole.trim();
    if (!normalizedTargetRole) {
      toast.error('Please select or enter a target role before previewing.');
      return;
    }
    if (!user) {
      toast.error('Your session has expired. Please sign in again.');
      return;
    }
    const currentFacts = jobDescription.trim()
      ? (jdFacts ?? extractJdFacts(jobDescription))
      : jdFacts;
    if (currentFacts && !jdFacts) {
      setJdFacts(currentFacts);
    }
    setPreviewQuestions(
      buildPreviewQuestions({
        targetRole: normalizedTargetRole,
        topics: resolveInterviewFocusTopics(normalizedTargetRole, topics),
        jdFacts: currentFacts,
        roundFormat,
        durationMinutes,
        difficulty,
      }),
    );
    setShowPreview(true);
  };

  const begin = async () => {
    if (isLocked) {
      setShowPaywallModal(true);
      return;
    }

    if (isCodingOnly) {
      setIsLaunchingRound2(true);
      const params = new URLSearchParams();
      if (!isRound1Done) params.set('direct', '1');
      params.set('roundMode', 'coding_only');
      if (targetRole.trim()) params.set('role', targetRole.trim());
      if (jobDescription.trim()) params.set('jd', jobDescription.trim().slice(0, 1500));
      router.push(`/dashboard/interview/coding?${params.toString()}`);
      return;
    }

    const normalizedTargetRole = targetRole.trim();
    if (!normalizedTargetRole) {
      toast.error('Please select a target role.');
      return;
    }
    if (!user) {
      toast.error('Your session has expired. Please sign in again.');
      return;
    }

    const focusTopics = resolveInterviewFocusTopics(normalizedTargetRole, topics);
    const normalizedDuration: 15 | 20 = durationMinutes === 20 ? 20 : 15;
    const normalizedCompany = targetCompany.trim() || undefined;
    const normalizedJd = jobDescription.trim() || undefined;
    const mergedInstructions = mergePreviewPlanIntoInstructions(
      customInstructions,
      previewQuestions,
    );
    const normalizedInstructions = mergedInstructions || undefined;
    const normalizedJobId = jobId.trim() || undefined;

    useLiveKitInterviewStore.getState().saveSetupDraft({
      sourceQueryKey: queryKey,
      targetRole: normalizedTargetRole,
      targetCompany: normalizedCompany,
      companyType,
      experienceLevel,
      difficulty,
      durationMinutes: normalizedDuration,
      customInstructions: normalizedInstructions,
      jobDescription: normalizedJd,
      jobId: normalizedJobId,
      topics: focusTopics,
      mode,
      provider,
      roundFormat,
    });

    setCreating(true);
    setCreateError(null);
    try {
      const request: LiveKitSessionRequest = {
        studentId: user.id,
        targetRole: normalizedTargetRole,
        jobId: normalizedJobId,
        topics: focusTopics,
        focusAreas: focusTopics,
        difficulty,
        durationMinutes: normalizedDuration,
        experienceLevel,
        companyType,
        targetCompany: normalizedCompany,
        jobDescription: normalizedJd,
        customInstructions: normalizedInstructions,
        mode,
        provider,
        roundFormat,
        includeCoding: roundPlan.includeCoding,
        questionCounts: roundPlan.questionCounts,
      };
      const session = await createInterviewSession(request);
      await hydrateProfile(user.id);
      startInterview(
        session.interviewId,
        session.roomName,
        normalizedTargetRole,
        session.serverUrl,
        session.token,
        normalizedDuration,
        focusTopics,
        mode,
        provider,
        {
          targetCompany: normalizedCompany,
          companyType,
          experienceLevel,
          difficulty,
          customInstructions: normalizedInstructions,
          jobDescription: normalizedJd,
          jobId: normalizedJobId,
          roundFormat,
          includeCoding: roundPlan.includeCoding,
        }
      );
      router.push(`/dashboard/interview/session/${session.interviewId}?mode=${mode}&provider=${provider}`);
    } catch (error) {
      if (
        (error instanceof LiveKitApiError && (error.code === 'LIMIT_EXCEEDED' || error.status === 403)) ||
        (error instanceof Error && (error.message.includes('LIMIT_EXCEEDED') || error.message.includes('Free tier limit') || error.message.includes('Out of credits')))
      ) {
        setShowPaywallModal(true);
        return;
      }
      const message = error instanceof Error ? error.message : 'Unable to create the interview.';
      setCreateError(message);
      toast.error(message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title="Interview studio"
        description={
          user
            ? 'Enter a role, paste a JD, pick a saved vacancy, or customize manually—then review your editable plan before using a credit.'
            : 'Preview Mode: Sign in to practice oral vivas, direct coding IDE sessions, or both based on your target role.'
        }
      />

      {/* 4-Mode Intake Panel */}
      <section className="rounded-2xl border border-stone-800 bg-[#28201E] p-4 md:p-5 space-y-4">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Interview intake source">
          {(
            [
              { id: 'role' as const, label: 'Enter Role', icon: Briefcase },
              { id: 'jd' as const, label: 'Paste JD', icon: FileText },
              { id: 'vacancy' as const, label: 'Saved Vacancy', icon: Bookmark },
              { id: 'manual' as const, label: 'Customize Manually', icon: SlidersHorizontal },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = intakeMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`intake-tab-${tab.id}`}
                onClick={() => {
                  setIntakeMode(tab.id);
                  setExtractionError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-[#D93829] bg-[#D93829]/15 text-stone-100'
                    : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {(intakeMode === 'role' || intakeMode === 'jd') && (
          <div className="space-y-2.5">
            {intakeMode === 'role' ? (
              <Input
                data-testid="intake-role-input"
                value={intakeText}
                onChange={(event) => setIntakeText(event.target.value)}
                placeholder="e.g. Accounts Intern, or Priya looking for Backend Engineer role"
                className="border-stone-800 bg-stone-900 text-stone-100 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
              />
            ) : (
              <Textarea
                data-testid="intake-jd-textarea"
                rows={4}
                value={intakeText}
                onChange={(event) => setIntakeText(event.target.value)}
                placeholder="Paste the full job description here (company, responsibilities, requirements, location, rounds)..."
                className="border-stone-800 bg-stone-900 text-xs text-stone-100 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
              />
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-stone-400">
                Extracted facts display verbatim source phrases; anything missing is marked Unknown.
              </p>
              <Button
                type="button"
                data-testid="analyze-intake-button"
                disabled={isExtracting}
                onClick={() => void handleAnalyzeIntake()}
                className="rounded-lg border border-[#D93829]/40 bg-[#D93829]/15 px-3.5 py-1.5 text-xs font-semibold text-stone-100 hover:bg-[#D93829]/25"
              >
                {isExtracting ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="mr-1.5 h-3.5 w-3.5 text-red-400" />
                )}
                {intakeMode === 'jd' ? 'Extract JD Facts' : 'Analyze Role'}
              </Button>
            </div>
            {extractionError && (
              <p role="alert" className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
                {extractionError}
              </p>
            )}
          </div>
        )}

        {intakeMode === 'vacancy' && (
          <div className="space-y-3" data-testid="saved-vacancy-picker">
            {vacanciesLoading && (
              <p className="flex items-center gap-2 text-xs text-stone-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading saved &amp; published vacancies...
              </p>
            )}
            {vacanciesError && (
              <p role="alert" className="rounded-lg border border-red-900/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
                {vacanciesError}
              </p>
            )}
            {savedApplications.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-stone-300">Your tracker vacancies</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {savedApplications.slice(0, 6).map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => handleSelectSavedApplication(app)}
                      className="rounded-lg border border-stone-800 bg-stone-900/80 p-2.5 text-left transition-colors hover:border-[#D93829]/60"
                    >
                      <p className="text-xs font-semibold text-stone-100">{app.jobTitle}</p>
                      <p className="text-[11px] text-stone-400">{app.company} &middot; {app.status}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {savedVacancies.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-stone-300">Published job listings</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {savedVacancies.slice(0, 6).map((job) => (
                    <button
                      key={job.id}
                      type="button"
                      onClick={() => handleSelectDiscoveredVacancy(job)}
                      className="rounded-lg border border-stone-800 bg-stone-900/80 p-2.5 text-left transition-colors hover:border-[#D93829]/60"
                    >
                      <p className="text-xs font-semibold text-stone-100">{job.title}</p>
                      <p className="text-[11px] text-stone-400">
                        {job.company}{job.location ? ` · ${job.location}` : ''}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : !vacanciesLoading && !vacanciesError && savedApplications.length === 0 ? (
              <p className="rounded-lg border border-dashed border-stone-800 px-3 py-4 text-center text-xs text-stone-400">
                No saved or published vacancies found. Paste a JD or customize manually instead.
              </p>
            ) : null}
          </div>
        )}

        {jdFacts && !showPreview && <JdFactsPanel facts={jdFacts} />}
      </section>

      {showPreview ? (
        <InterviewPlanPreview
          targetRole={targetRole}
          targetCompany={targetCompany}
          difficulty={difficulty}
          durationMinutes={durationMinutes}
          roundFormat={roundFormat}
          mode={mode}
          provider={provider}
          customInstructions={customInstructions}
          isCodingOnly={isCodingOnly}
          isPremium={isPremium}
          interviewCredits={interviewCredits}
          isSubmitting={isCreating || isLaunchingRound2}
          jdFacts={jdFacts}
          questions={previewQuestions}
          onTargetRoleChange={setTargetRole}
          onTargetCompanyChange={setTargetCompany}
          onCustomInstructionsChange={setCustomInstructions}
          onQuestionsChange={setPreviewQuestions}
          onBack={() => setShowPreview(false)}
          onConfirmStart={() => void begin()}
        />
      ) : (
        <>

      {effectiveCompany && (
        <div className="flex items-center justify-between rounded-2xl border border-[#D93829]/40 bg-[#D93829]/10 p-5">
          <div className="flex items-center gap-3.5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#D93829]/20 text-red-400">
              <Building2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="text-sm font-semibold text-stone-100">
                Practice setup for {effectiveCompany}
              </p>
              <p className="text-xs text-stone-400">
                Role reference: <span className="font-medium text-stone-200">{targetRole.trim() || queryRole || 'Target role'}</span>. No verified interview-stage process is stored for this company—paste the job description or pick your round format below.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Round Format Selection Cards */}
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              {
                value: 'auto' as const,
                label: 'Auto (JD & role)',
                detail: 'Matches stated JD rounds; asks when uncertain.',
              },
              {
                value: 'viva_only' as const,
                label: 'Viva only (No coding)',
                detail: 'Oral or text interview only; coding IDE skipped.',
              },
              {
                value: 'coding_only' as const,
                label: 'Coding IDE (Direct)',
                detail: 'Jump straight into live coding without a viva.',
              },
              {
                value: 'viva_then_coding' as const,
                label: 'Viva + Coding IDE',
                detail: 'Optional two-step flow when coding is expected.',
              },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              data-testid={`round-format-${option.value}`}
              onClick={() => setRoundFormat(option.value)}
              className={`rounded-xl border p-3.5 text-left transition-colors ${
                roundFormat === option.value
                  ? 'border-[#D93829] bg-[#28201E]'
                  : 'border-stone-800 bg-[#28201E]/60 hover:border-stone-700'
              }`}
            >
              <p className="text-xs font-semibold text-stone-100">{option.label}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-stone-400">{option.detail}</p>
            </button>
          ))}
        </div>

        <p
          role="status"
          data-testid="round-plan-reason"
          className={`rounded-xl border px-3.5 py-2.5 text-xs ${
            roundPlan.needsUserChoice
              ? 'border-amber-500/30 bg-amber-950/20 text-amber-200'
              : 'border-stone-800 bg-stone-900/70 text-stone-300'
          }`}
        >
          {roundPlan.reason}
        </p>
      </div>

      {/* Round Preview Cards */}
      <div className="grid gap-4 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setRoundFormat(isVivaOnly ? 'viva_only' : 'viva_then_coding')}
          className={`flex flex-col rounded-2xl border p-5 text-left transition-colors ${
            !isCodingOnly
              ? 'border-[#D93829] bg-[#28201E]'
              : 'border-stone-800 bg-[#28201E]/60 hover:border-stone-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-lg border border-stone-800 bg-stone-900 text-stone-200">
                <Mic2 className="h-4 w-4" />
              </span>
              <div>
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                  {isVivaOnly ? 'Viva only' : 'Viva session'}
                </span>
                <h3 className="text-sm font-bold text-stone-100">Role &amp; fundamentals viva</h3>
              </div>
            </div>
            {user ? (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                Ready
              </span>
            ) : (
              <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[10px] font-semibold text-orange-400">
                Sign In to Unlock
              </span>
            )}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-stone-400">
            15–20 min voice or text interview covering role fundamentals, experience, trade-offs, and behavioral questions.
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            if (!user) {
              router.push('/signup?redirect=/dashboard/interview');
              return;
            }
            if (isLocked) {
              setShowPaywallModal(true);
              return;
            }
            if (isVivaOnly) {
              toast.info('Coding IDE is skipped in Viva only mode. Switch format to include coding.');
              return;
            }
            setRoundFormat('coding_only');
          }}
          className={`flex flex-col rounded-2xl border p-5 text-left transition-colors ${
            isCodingOnly
              ? 'border-[#D93829] bg-[#28201E]'
              : isVivaOnly
              ? 'border-stone-800 bg-[#28201E]/30 opacity-60'
              : 'border-stone-800 bg-[#28201E]/60 hover:border-stone-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <span className={`grid h-8 w-8 place-items-center rounded-lg border border-stone-800 ${user && !isVivaOnly ? 'bg-stone-900 text-stone-200' : 'bg-stone-900/60 text-stone-400'}`}>
                {user && !isVivaOnly ? <Code2 className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              </span>
              <div>
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                  {isVivaOnly ? 'Skipped · No coding' : canLaunchCodingDirectly ? 'Direct coding available' : 'Optional coding'}
                </span>
                <h3 className="text-sm font-bold text-stone-100">DSA + web dev IDE</h3>
              </div>
            </div>
            {!user ? (
              <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[10px] font-semibold text-orange-400">
                Sign In to Unlock
              </span>
            ) : isVivaOnly ? (
              <span className="rounded-full border border-stone-700 bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-stone-400">
                No Coding
              </span>
            ) : canLaunchCodingDirectly ? (
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                Ready
              </span>
            ) : (
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                Optional · Click to choose
              </span>
            )}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-stone-400">
            {isVivaOnly
              ? 'Excluded because Viva only / no coding is active for this role or selection.'
              : 'Interactive DSA and Web Development code editor (4 curated problems). Start directly when your JD includes coding or you choose coding practice.'}
          </p>
        </button>
      </div>

      <section className="relative overflow-hidden rounded-2xl border border-stone-800 bg-[#28201E] p-5 md:p-7">
        {isLocked && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center rounded-2xl border border-orange-500/30 bg-[#1c1615]/90 p-6 text-center backdrop-blur-md">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-orange-500/40 bg-orange-500/10 text-orange-400 shadow-lg shadow-orange-500/20">
              <Lock className="h-7 w-7" />
            </div>
            <h3 className="mt-4 text-lg font-bold tracking-tight text-white md:text-xl">
              Out of Free Credits. Upgrade to Premium.
            </h3>
            <p className="mt-2.5 max-w-lg text-xs leading-relaxed text-stone-300 md:text-sm">
              You have used your 3 free AI mock interviews. Unlimited interviews, advanced analytics, and priority MSOT job matching require a Premium upgrade. Payment gateway integration is pending—please contact a platform Admin to verify your payment and manually unlock your account.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <div className="inline-flex items-center gap-2 rounded-xl border border-orange-500/40 bg-orange-600/15 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-orange-300">
                <span className="h-2 w-2 rounded-full bg-orange-400 animate-pulse" />
                Admin Verification Required
              </div>
            </div>
          </div>
        )}
        <div className="grid gap-6 md:grid-cols-2">
          {/* Target Role with Searchable Combobox */}
          <Field label="Target role">
            <RoleCombobox value={targetRole} onChange={handleTargetRoleChange} />
          </Field>

          {/* Target Company */}
          <Field label="Target company" hint="Optional" htmlFor="interview-target-company">
            <Input
              id="interview-target-company"
              name="targetCompany"
              value={targetCompany}
              onChange={(event) => setTargetCompany(event.target.value)}
              placeholder="e.g. Stripe, Google, Startup"
              className="border-stone-800 bg-stone-900 text-stone-200 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
            />
          </Field>

          {/* Experience Level */}
          <Field label="Experience level" htmlFor="interview-experience-level">
            <select
              id="interview-experience-level"
              name="experienceLevel"
              className="h-10 w-full rounded-lg border border-stone-800 bg-stone-900 px-3 text-sm text-stone-200 focus:border-[#D93829] focus:outline-none focus:ring-1 focus:ring-[#D93829]"
              value={experienceLevel}
              onChange={(event) => setExperienceLevel(event.target.value as ExperienceLevel)}
            >
              <option value="internship">Internship</option>
              <option value="entry_level">Entry level</option>
              <option value="one_to_three">1–3 years</option>
              <option value="three_plus">3+ years</option>
            </select>
          </Field>

          {/* Company Type */}
          <Field label="Company type" htmlFor="interview-company-type">
            <select
              id="interview-company-type"
              name="companyType"
              className="h-10 w-full rounded-lg border border-stone-800 bg-stone-900 px-3 text-sm text-stone-200 focus:border-[#D93829] focus:outline-none focus:ring-1 focus:ring-[#D93829]"
              value={companyType}
              onChange={(event) => setCompanyType(event.target.value as CompanyType)}
            >
              <option value="product_based">Product</option>
              <option value="startup">Startup</option>
              <option value="service_based">Service</option>
              <option value="other">Other</option>
            </select>
          </Field>
        </div>

        {/* Focus Topics */}
        <div className="mt-6">
          <Label htmlFor="interview-focus-topic" className="text-xs font-medium text-stone-300">Focus topics</Label>
          <div className="mt-2 flex gap-2">
            <Input
              id="interview-focus-topic"
              name="focusTopic"
              value={topicInput}
              onChange={(event) => setTopicInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addTopic();
                }
              }}
              placeholder="Add a topic (e.g. Distributed Systems, React, Algorithms)"
              className="border-stone-800 bg-stone-900 text-stone-200 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
            />
            <Button
              variant="outline"
              type="button"
              onClick={addTopic}
              className="border-stone-800 bg-stone-900 text-stone-200 hover:bg-stone-800"
            >
              <Plus className="h-4 w-4" />
              <span className="sr-only">Add topic</span>
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {topics.map((topic) => (
              <button
                key={topic}
                type="button"
                onClick={() => removeTopic(topic)}
                className="inline-flex items-center rounded-md border border-[#D93829]/30 bg-[#D93829]/10 px-2.5 py-1 text-xs text-stone-200 hover:bg-[#D93829]/20 transition-colors"
              >
                {topic}
                <X className="ml-1.5 h-3 w-3 text-stone-400" />
              </button>
            ))}
          </div>
        </div>

        {/* Difficulty & Duration */}
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <Field label="Difficulty">
            <div className="grid grid-cols-4 gap-2">
              {difficulties.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setDifficulty(item)}
                  className={`rounded-lg border px-2 py-2 text-xs capitalize transition-colors ${
                    difficulty === item
                      ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                      : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                  }`}
                >
                  {difficulty === item && <Check className="mr-1 inline h-3 w-3 text-red-400" />}
                  {item}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Duration">
            <div className="grid grid-cols-2 gap-2">
              {durations.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  onClick={() => setDurationMinutes(minutes)}
                  className={`rounded-lg border px-3 py-2 text-xs font-mono transition-colors ${
                    durationMinutes === minutes
                      ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                      : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                  }`}
                >
                  {minutes} min
                </button>
              ))}
            </div>
          </Field>
        </div>

        {/* Mode & Engine Provider Toggles */}
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <Field label="Interview mode" hint="Select real-time voice or keyboard chat">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode('voice')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                  mode === 'voice'
                    ? 'border-[#D93829] bg-[#D93829]/10 text-stone-100 font-semibold'
                    : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                <Mic2 className="h-3.5 w-3.5 text-red-400" />
                Voice Mode
              </button>
              <button
                type="button"
                onClick={() => setMode('text')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                  mode === 'text'
                    ? 'border-[#D93829] bg-[#D93829]/10 text-stone-100 font-semibold'
                    : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 text-red-400" />
                Text Mode
              </button>
            </div>
          </Field>

          <Field label="AI engine provider" hint="Local mode disables Deepgram cloud audio">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setProvider('cloud_api')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                  provider === 'cloud_api'
                    ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                    : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                <Cloud className="h-3.5 w-3.5 text-orange-400" />
                Cloud API
              </button>
              <button
                type="button"
                onClick={() => setProvider('ollama_local')}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                  provider === 'ollama_local'
                    ? 'border-stone-700 bg-stone-800 text-stone-100 font-semibold'
                    : 'border-stone-800 bg-stone-900 text-stone-400 hover:border-stone-700 hover:text-stone-200'
                }`}
              >
                <Cpu className="h-3.5 w-3.5 text-orange-500" />
                Ollama (Local)
              </button>
            </div>
          </Field>
        </div>

        {/* Job Description */}
        <div className="mt-6">
          <Field
            label="Job description"
            hint="Optional — used to detect stated rounds (e.g. coding round or no coding)"
            htmlFor="interview-job-description"
          >
            <Textarea
              id="interview-job-description"
              name="jobDescription"
              rows={3}
              value={jobDescription}
              onChange={(event) => setJobDescription(event.target.value)}
              placeholder="Paste the role description or stated interview rounds (e.g. 'no coding', 'live coding round', or 'system design + coding')."
              className="border-stone-800 bg-stone-900 text-stone-200 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
            />
          </Field>
        </div>

        {/* Custom Instructions */}
        <div className="mt-6">
          <Field label="Interviewer instructions" hint="Optional">
            <Textarea
              rows={4}
              value={customInstructions}
              onChange={(event) => setCustomInstructions(event.target.value)}
              placeholder="e.g. Focus on role-specific scenarios, concrete examples, and clear trade-off reasoning."
              className="border-stone-800 bg-stone-900 text-stone-200 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
            />
          </Field>
        </div>

        {createError && (
          <p role="alert" className="mt-5 rounded-xl border border-red-900/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-300">
            {createError}
          </p>
        )}

        {!isCodingOnly && livekitConfiguration.status !== 'ready' && (
          <div role="status" className="mt-5 flex items-start gap-2.5 rounded-xl border border-orange-900/40 bg-orange-950/30 px-3.5 py-3 text-xs text-orange-300">
            <Radio className="mt-0.5 h-4 w-4 shrink-0 text-orange-400" />
            <p>
              The LiveKit server stream is initializing. Your interview selections are safe;
              retry shortly if the session does not begin after deployment finishes.
            </p>
          </div>
        )}

        {/* Action Controls */}
        <div className="mt-7 flex flex-wrap items-center justify-between gap-4 border-t border-stone-800/80 pt-5">
          <p className="text-xs text-stone-400">
            Profile skills, target role, and past evidence are automatically applied.
          </p>
          {!user ? (
            <Link
              href="/signup?redirect=/dashboard/interview"
              className="inline-flex items-center rounded-lg bg-[#D93829] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21]"
            >
              Sign up to unlock interview studio
              <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          ) : (
            <Button
              onClick={handleStartClick}
              disabled={isCreating || isLaunchingRound2}
              data-testid="start-interview-button"
              className={
                isLocked
                  ? 'rounded-lg border border-[#D93829]/50 bg-[#D93829]/20 px-4 py-2 text-xs font-semibold text-[#FF6B4A] shadow-[0_0_15px_rgba(217,56,41,0.25)] transition-all hover:bg-[#D93829]/30 hover:border-[#D93829] active:bg-[#D93829]/40 cursor-pointer'
                  : 'rounded-lg bg-[#D93829] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] active:bg-[#AB281B] disabled:opacity-50'
              }
            >
              {isCreating || isLaunchingRound2 ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : isLocked ? (
                <Lock className="mr-2 h-4 w-4 text-[#FF6B4A]" />
              ) : null}
              {isLocked ? (
                <>Start Interview</>
              ) : (
                <>
                  Preview Interview Plan
                  <ArrowRight className="ml-2 h-4 w-4" />
                </>
              )}
            </Button>
          )}
        </div>
      </section>
      </>
      )}

      {/* Paywall Modal for Exhausted Free Tier */}
      <InterviewLimitModal
        isOpen={showPaywallModal}
        onClose={() => setShowPaywallModal(false)}
        onReturnToDashboard={() => {
          setShowPaywallModal(false);
          router.push('/dashboard');
        }}
      />
    </div>
  );
}

export default function ConfigureInterviewPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[400px] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-red-400" />
        </div>
      }
    >
      <ConfigureInterviewContent />
    </Suspense>
  );
}
