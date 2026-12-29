import { NextRequest, NextResponse } from 'next/server';
import { AccessToken, AgentDispatchClient, RoomServiceClient } from 'livekit-server-sdk';
import { randomUUID } from 'crypto';

import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createSupabaseServiceClient } from '@/lib/supabase-service-server';
import {
  normalizeRoundFormat,
  resolveRoundFormatPlan,
} from '@/lib/interview-config';
import {
  COUNTABLE_INTERVIEW_SELECT,
  FREE_INTERVIEW_LIMIT,
  countCompletedLogicalInterviews,
} from '@/lib/interview-credits';
import type {
  CompanyType,
  Difficulty,
  ExperienceLevel,
  InterviewQuestionCounts,
  RoundFormat,
} from '@/types';

type InterviewMode = 'voice' | 'text';
type InterviewProvider = 'cloud_api' | 'ollama_local';

export const runtime = 'nodejs';

interface SessionStartPayload {
  studentId?: string;
  targetRole?: string;
  jobId?: string;
  resumeId?: string;
  topics?: string[];
  focusAreas?: string[];
  difficulty?: Difficulty;
  durationMinutes?: number;
  experienceLevel?: ExperienceLevel;
  companyType?: CompanyType;
  targetCompany?: string;
  jobDescription?: string;
  customInstructions?: string;
  mode?: InterviewMode;
  provider?: InterviewProvider;
  roundFormat?: RoundFormat;
  includeCoding?: boolean;
  questionCounts?: InterviewQuestionCounts;
}

function clampCount(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isValidLiveKitUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'wss:' || protocol === 'ws:';
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerSessionClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Your session is invalid or expired.' }, { status: 401 });
    }

    const payload: unknown = await request.json().catch(() => null);
    const body: SessionStartPayload =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as SessionStartPayload)
        : {};

    const targetRole = typeof body.targetRole === 'string' ? body.targetRole.trim() : '';
    if (!targetRole) {
      return NextResponse.json({ error: 'targetRole is required.' }, { status: 400 });
    }

    const difficulty: Difficulty =
      body.difficulty === 'easy' || body.difficulty === 'medium' || body.difficulty === 'hard' || body.difficulty === 'adaptive'
        ? body.difficulty
        : 'medium';

    const experienceLevel: ExperienceLevel =
      body.experienceLevel === 'internship' || body.experienceLevel === 'entry_level' || body.experienceLevel === 'one_to_three' || body.experienceLevel === 'three_plus'
        ? body.experienceLevel
        : 'entry_level';

    const durationMinutes = body.durationMinutes === 20 ? 20 : 15;
    const focusTopics = Array.isArray(body.focusAreas ?? body.topics)
      ? Array.from(
          new Set(
            (body.focusAreas ?? body.topics ?? [])
              .filter((item): item is string => typeof item === 'string')
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ).slice(0, 8)
      : [];

    const mode = body.mode === 'text' ? 'text' : 'voice';
    const provider = body.provider === 'ollama_local' ? 'ollama_local' : 'cloud_api';
    const companyType: CompanyType =
      body.companyType === 'product_based'
      || body.companyType === 'startup'
      || body.companyType === 'service_based'
      || body.companyType === 'other'
        ? body.companyType
        : 'other';
    const jobId = typeof body.jobId === 'string' ? body.jobId.trim().slice(0, 200) : '';
    const resumeId = typeof body.resumeId === 'string' ? body.resumeId.trim().slice(0, 200) : '';
    const customInstructions =
      typeof body.customInstructions === 'string' ? body.customInstructions.trim().slice(0, 2000) : '';
    const targetCompany = typeof body.targetCompany === 'string' ? body.targetCompany.trim().slice(0, 120) : '';
    const jobDescription = typeof body.jobDescription === 'string' ? body.jobDescription.trim().slice(0, 8000) : '';
    const requestedRoundFormat = normalizeRoundFormat(body.roundFormat);
    const roundPlan = resolveRoundFormatPlan({
      targetRole,
      roundFormat: requestedRoundFormat,
      jobDescription,
      durationMinutes,
    });
    const includeCoding =
      typeof body.includeCoding === 'boolean'
        ? body.includeCoding
        : roundPlan.includeCoding;
    const rawCounts =
      typeof body.questionCounts === 'object' && body.questionCounts !== null
        ? body.questionCounts
        : {};
    const questionCounts = {
      technical: clampCount(rawCounts.technical, roundPlan.questionCounts.technical, 1, 12),
      project: clampCount(rawCounts.project, roundPlan.questionCounts.project, 1, 3),
      hr: clampCount(rawCounts.hr, roundPlan.questionCounts.hr, 1, 3),
    };

    const adminClient = createSupabaseServiceClient();

    // ── 1. Check Profile Entitlements & Credits ──────────────────────────────
    const { data: profile, error: profileError } = await adminClient
      .from('profiles')
      .select('id, email, display_name, target_role, skills, github_username, resume_pdf_path, projects, interview_credits, is_premium')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'A candidate profile is required before starting an interview.' },
        { status: 409 },
      );
    }

    const isPremium = profile.is_premium === true;
    const availableCredits = typeof profile.interview_credits === 'number'
      ? profile.interview_credits
      : FREE_INTERVIEW_LIMIT;

    // Count completed logical Round 1 / standalone interviews (excludes error, abandoned, and Round 2 coding sub-rows)
    const { data: sessionRows, error: countError } = await adminClient
      .from('interview_sessions')
      .select(COUNTABLE_INTERVIEW_SELECT)
      .or(`user_id.eq.${user.id},student_id.eq.${user.id}`)
      .eq('status', 'completed');

    if (countError || !Array.isArray(sessionRows)) {
      console.error('[Interview Start] Failed to query interview_sessions count:', countError);
      return NextResponse.json(
        {
          error: 'Unable to verify interview credit usage right now. Please try again.',
          code: 'COUNT_CHECK_FAILED',
        },
        { status: 503 },
      );
    }

    const totalSessions = countCompletedLogicalInterviews(sessionRows);

    if (!isPremium && (totalSessions >= FREE_INTERVIEW_LIMIT || availableCredits <= 0)) {
      return NextResponse.json(
        {
          error: 'Free tier limit reached. You have completed your 3 free mock interviews.',
          code: 'LIMIT_EXCEEDED',
          count: totalSessions,
          limit: FREE_INTERVIEW_LIMIT,
        },
        { status: 403 },
      );
    }

    // ── 2. Build Session Identifiers, Resume & Job Metadata ─────────────────
    const sessionUuid = randomUUID();
    const interviewId = `intv_${sessionUuid}`;
    const roomName = `interview_${user.id}_${sessionUuid.slice(0, 8)}`;

    const profileProjects: unknown[] = Array.isArray(profile.projects) ? profile.projects : [];
    const structuredProjects = profileProjects
      .filter((proj): proj is Record<string, unknown> => typeof proj === 'object' && proj !== null && !Array.isArray(proj))
      .map((proj) => ({
        title: typeof proj.name === 'string' ? proj.name : typeof proj.title === 'string' ? proj.title : undefined,
        description: typeof proj.description === 'string' ? proj.description : undefined,
        tech_stack: Array.isArray(proj.tech_stack)
          ? (proj.tech_stack as string[])
          : Array.isArray(proj.skills)
          ? (proj.skills as string[])
          : undefined,
        live_url: typeof proj.liveUrl === 'string' ? proj.liveUrl : typeof proj.live_url === 'string' ? proj.live_url : undefined,
        github_url: typeof proj.repositoryUrl === 'string' ? proj.repositoryUrl : typeof proj.github_url === 'string' ? proj.github_url : undefined,
      }))
      .slice(0, 5);

    let resumePdfUrl = '';
    if (typeof profile.resume_pdf_path === 'string' && profile.resume_pdf_path.trim()) {
      try {
        const { data: signedUrlData, error: signErr } = await adminClient
          .storage
          .from('candidate-documents')
          .createSignedUrl(profile.resume_pdf_path, 1800);
        if (signErr) {
          console.warn('[Interview Start] Failed to create resume signed URL:', signErr.message);
        } else {
          resumePdfUrl = signedUrlData?.signedUrl || '';
        }
      } catch (signException) {
        console.warn('[Interview Start] Unexpected error signing resume PDF:', signException);
      }
    }

    const resumeInfo = {
      parsedText: resumeId ? `Resume reference: ${resumeId}` : '',
      keySkills: Array.isArray(profile.skills) ? profile.skills : [],
      pdfUrl: resumePdfUrl,
      isVerified: false,
      structuredProjects,
    };

    let jobInfo: {
      id?: string;
      title: string;
      company: string;
      location?: string;
      description?: string;
      requiredSkills?: string[];
      minimumThresholdScore: number;
    } = {
      id: jobId || undefined,
      title: targetRole,
      company: targetCompany || 'Target Company',
      description: jobDescription || undefined,
      minimumThresholdScore: 70,
    };

    if (jobId) {
      const { data: job, error: jobError } = await adminClient
        .from('discovered_jobs')
        .select('id, title, company, location, description, required_skills')
        .eq('id', jobId)
        .maybeSingle();

      if (jobError) {
        console.warn('[Interview Start] Failed to look up discovered_jobs record:', jobError.message);
      } else if (job) {
        const resolvedDescription =
          jobDescription || (typeof job.description === 'string' ? job.description.trim().slice(0, 8000) : '');
        jobInfo = {
          id: typeof job.id === 'string' ? job.id : jobId,
          title: targetRole || job.title || 'Target Role',
          company: targetCompany || job.company || 'Target Company',
          location: typeof job.location === 'string' && job.location.trim() ? job.location.trim() : undefined,
          description: resolvedDescription || undefined,
          requiredSkills: Array.isArray(job.required_skills)
            ? job.required_skills.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 12)
            : undefined,
          minimumThresholdScore: 70,
        };
      }
    }

    const effectiveJobDescription = jobDescription || jobInfo.description || undefined;
    const effectiveTargetCompany = targetCompany || (jobInfo.company !== 'Target Company' ? jobInfo.company : undefined);

    const sessionConfig = {
      targetRole,
      jobId: jobId || undefined,
      experienceLevel,
      topics: focusTopics,
      focusAreas: focusTopics,
      durationMinutes,
      difficulty,
      companyType,
      targetCompany: effectiveTargetCompany,
      jobDescription: effectiveJobDescription,
      customInstructions: customInstructions || undefined,
      mode,
      provider,
      roundFormat: requestedRoundFormat,
      resolvedRoundMode: roundPlan.resolvedMode,
      includeCoding,
      noCoding: !includeCoding && requestedRoundFormat === 'viva_only',
      questionCounts,
    };

    const studentInfo = {
      id: user.id,
      name: profile.display_name || user.email?.split('@')[0] || 'Student',
      email: user.email || '',
      targetRole,
      skills: Array.isArray(profile.skills) ? profile.skills : [],
      githubUsername: profile.github_username || '',
    };

    const roomMetadata = {
      interviewId,
      jobId: jobId || undefined,
      student: studentInfo,
      resume: resumeInfo,
      job: jobInfo,
      targetRole,
      targetCompany: effectiveTargetCompany,
      companyType,
      customInstructions: customInstructions || undefined,
      jobDescription: effectiveJobDescription,
      focusAreas: focusTopics,
      difficulty,
      experienceLevel,
      durationMinutes,
      target_duration_minutes: durationMinutes,
      roundFormat: requestedRoundFormat,
      includeCoding,
      noCoding: !includeCoding && requestedRoundFormat === 'viva_only',
      questionCounts,
      config: sessionConfig,
      mode,
      provider,
    };

    // ── 3. Insert Interview Session Record ──────────────────────────────────
    const { error: insertError } = await adminClient
      .from('interview_sessions')
      .insert({
        id: interviewId,
        user_id: user.id,
        student_id: user.id,
        livekit_room_name: roomName,
        target_role: targetRole,
        job_id: jobId || null,
        resume_id: resumeId || null,
        config: sessionConfig,
        room_metadata: roomMetadata,
        status: 'in_progress',
        started_at: new Date().toISOString(),
      });

    if (insertError) {
      console.error('[Interview Start] Failed to insert session:', insertError);
      return NextResponse.json(
        { error: 'Failed to create interview session record.' },
        { status: 500 },
      );
    }

    // ── 4. Generate LiveKit Token & Atomically Reserve Credit ──────────────
    const rawApiKey = process.env.LIVEKIT_API_KEY?.trim() || '';
    const rawApiSecret = process.env.LIVEKIT_API_SECRET?.trim() || '';
    const wsUrl = (process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL || '').trim();
    const hasLiveKitConfig = Boolean(rawApiKey && rawApiSecret && isValidLiveKitUrl(wsUrl));
    let roomService: RoomServiceClient | null = null;
    let roomCreated = false;
    let creditReserved = false;

    const markSessionErrored = async (): Promise<void> => {
      if (roomService && roomCreated) {
        await roomService.deleteRoom(roomName).catch((err: unknown) => {
          console.warn('[Interview Start] Failed to delete room during rollback:', err);
        });
      }
      await adminClient
        .from('interview_sessions')
        .update({ status: 'error' })
        .eq('id', interviewId);
      if (creditReserved) {
        try {
          const { error: releaseError } = await adminClient.rpc('release_interview_credit', {
            p_user_id: user.id,
            p_interview_id: interviewId,
            p_reason: 'error',
          });
          if (releaseError) {
            console.warn('[Interview Start] Failed to release reserved credit during rollback:', releaseError);
          }
        } catch (err: unknown) {
          console.warn('[Interview Start] Unexpected error releasing reserved credit:', err);
        }
      }
    };

    let token = '';
    if (hasLiveKitConfig) {
      try {
        const metadataJson = JSON.stringify(roomMetadata);
        roomService = new RoomServiceClient(wsUrl, rawApiKey, rawApiSecret);
        await roomService.createRoom({
          name: roomName,
          metadata: metadataJson,
          emptyTimeout: 600,
          maxParticipants: 2,
        }).then(() => {
          roomCreated = true;
        }).catch((err: unknown) => {
          console.warn('[Interview Start] createRoom error:', err);
        });

        if (mode === 'voice' && !roomCreated) {
          await markSessionErrored();
          return NextResponse.json(
            { error: 'Unable to create LiveKit interview room. No credit was deducted.', code: 'ROOM_CREATE_FAILED' },
            { status: 502 },
          );
        }

        if (mode === 'voice') {
          const agentName = process.env.MOCK_INTERVIEW_AGENT_NAME?.trim() || 'mock-interview';
          try {
            const dispatchClient = new AgentDispatchClient(wsUrl, rawApiKey, rawApiSecret);
            await dispatchClient.createDispatch(roomName, agentName, {
              metadata: metadataJson,
            });
          } catch (dispatchErr: unknown) {
            console.error('[Interview Start] Worker dispatch error:', dispatchErr);
            await markSessionErrored();
            return NextResponse.json(
              { error: 'LiveKit worker dispatch failed. No credit was deducted.', code: 'WORKER_DISPATCH_FAILED' },
              { status: 502 },
            );
          }
        }

        const at = new AccessToken(rawApiKey, rawApiSecret, {
          identity: `student_${user.id}`,
          name: studentInfo.name,
          metadata: JSON.stringify({ interviewId, role: 'student' }),
          ttl: (durationMinutes + 15) * 60,
        });

        at.addGrant({
          roomJoin: true,
          room: roomName,
          canPublish: true,
          canSubscribe: true,
          canPublishData: true,
        });

        token = await at.toJwt();
      } catch (tokenErr) {
        console.error('[Interview Start] Token creation error:', tokenErr);
        await markSessionErrored();
        return NextResponse.json(
          { error: 'Unable to create LiveKit interview token. No credit was deducted.', code: 'TOKEN_GENERATION_FAILED' },
          { status: 502 },
        );
      }

      if (!token) {
        await markSessionErrored();
        return NextResponse.json(
          { error: 'LiveKit token generation returned an empty token. No credit was deducted.', code: 'TOKEN_EMPTY' },
          { status: 502 },
        );
      }
    } else if (mode === 'voice') {
      await markSessionErrored();
      return NextResponse.json(
        { error: 'Voice interview service is not configured. No credit was deducted.', code: 'LIVEKIT_UNCONFIGURED' },
        { status: 503 },
      );
    }

    // Strict atomic credit reservation via consume_interview_credit RPC (never fall back to direct update)
    let remainingCredits = availableCredits;
    if (!isPremium) {
      const { data: creditBalance, error: creditError } = await adminClient.rpc(
        'consume_interview_credit',
        { p_user_id: user.id, p_interview_id: interviewId },
      );

      if (creditError || typeof creditBalance !== 'number') {
        console.error('[Interview Start] consume_interview_credit failed:', creditError);
        await markSessionErrored();
        const exhausted = creditError?.code === 'P0001';
        return NextResponse.json(
          {
            error: exhausted
              ? 'Free tier limit reached. You have completed your 3 free mock interviews.'
              : 'Unable to reserve an interview credit. Please try again.',
            code: exhausted ? 'LIMIT_EXCEEDED' : 'CREDIT_RESERVATION_FAILED',
          },
          { status: exhausted ? 403 : 503 },
        );
      }

      creditReserved = true;
      remainingCredits = creditBalance;
    }

    return NextResponse.json({
      interviewId,
      roomName,
      token,
      serverUrl: wsUrl,
      remainingCredits,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Interview start failed';
    console.error('[Interview Start] Error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
