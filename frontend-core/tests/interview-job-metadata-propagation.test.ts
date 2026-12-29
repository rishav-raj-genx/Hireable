import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { cleanup, render, waitFor } from '@testing-library/react';
import { POST as startPost } from '@/app/api/interview/start/route';
import { TextInterviewChat } from '@/components/interview/text-interview-chat';

const mockGetUser = vi.fn();
const mockGetSession = vi.fn();
const mockInsert = vi.fn();
const mockProfileMaybeSingle = vi.fn();
const mockJobMaybeSingle = vi.fn();
const mockCountQuery = vi.fn();
const mockRpc = vi.fn();
const mockCreateSignedUrl = vi.fn();

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: { getUser: mockGetUser },
  }),
}));

vi.mock('@/lib/supabase-service-server', () => ({
  createSupabaseServiceClient: () => ({
    from: (table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: mockProfileMaybeSingle }),
          }),
        };
      }
      if (table === 'discovered_jobs') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: mockJobMaybeSingle }),
          }),
        };
      }
      if (table === 'interview_sessions') {
        return {
          select: () => ({
            or: () => ({
              eq: mockCountQuery,
            }),
          }),
          insert: (row: Record<string, unknown>) => mockInsert(row),
          update: () => ({
            eq: vi.fn().mockResolvedValue({ error: null }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    storage: {
      from: () => ({
        createSignedUrl: mockCreateSignedUrl,
      }),
    },
    rpc: mockRpc,
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  supabase: {
    auth: { getSession: () => mockGetSession() },
  },
}));

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

describe('/api/interview/start job and resume metadata propagation (Issue #51)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: 'student-51', email: 'student@college.edu' } },
      error: null,
    });
    mockProfileMaybeSingle.mockResolvedValue({
      data: {
        id: 'student-51',
        email: 'student@college.edu',
        display_name: 'Riya Verma',
        target_role: 'Backend Engineer',
        skills: ['Go', 'PostgreSQL'],
        github_username: 'riya-dev',
        resume_pdf_path: 'resumes/student-51.pdf',
        projects: [
          {
            name: 'Queue Engine',
            description: 'Idempotent task queue in Go',
            tech_stack: ['Go', 'Redis'],
          },
        ],
        interview_credits: 3,
        is_premium: true,
      },
      error: null,
    });
    mockCountQuery.mockResolvedValue({ data: [], error: null });
    mockInsert.mockResolvedValue({ error: null });
    mockCreateSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/resumes/student-51.pdf?sig=abc' },
      error: null,
    });
    mockJobMaybeSingle.mockResolvedValue({
      data: {
        id: 'job_42',
        title: 'Platform Engineer',
        company: 'Acme Cloud',
        location: 'Bengaluru',
        description: 'Build reliable distributed APIs.',
        required_skills: ['Go', 'Kubernetes'],
      },
      error: null,
    });
    mockRpc.mockResolvedValue({ data: 2, error: null });
  });

  it('persists jobId, company, companyType, customInstructions, job, and resume into interview_sessions', async () => {
    const req = new NextRequest('http://localhost:3000/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetRole: 'Senior Backend Engineer',
        jobId: 'job_42',
        resumeId: 'res_99',
        targetCompany: 'Override Labs',
        companyType: 'startup',
        customInstructions: 'Focus heavily on idempotency and failure recovery.',
        mode: 'text',
      }),
    });

    const res = await startPost(req);
    expect(res.status).toBe(200);
    expect(mockInsert).toHaveBeenCalledTimes(1);

    const inserted = mockInsert.mock.calls[0][0] as {
      job_id: string | null;
      resume_id: string | null;
      config: Record<string, unknown>;
      room_metadata: Record<string, unknown>;
    };
    expect(inserted.job_id).toBe('job_42');
    expect(inserted.resume_id).toBe('res_99');

    expect(inserted.config.jobId).toBe('job_42');
    expect(inserted.config.targetCompany).toBe('Override Labs');
    expect(inserted.config.companyType).toBe('startup');
    expect(inserted.config.customInstructions).toBe(
      'Focus heavily on idempotency and failure recovery.'
    );
    expect(inserted.config.jobDescription).toBe('Build reliable distributed APIs.');

    expect(inserted.room_metadata.jobId).toBe('job_42');
    expect(inserted.room_metadata.targetRole).toBe('Senior Backend Engineer');
    expect(inserted.room_metadata.targetCompany).toBe('Override Labs');
    expect(inserted.room_metadata.companyType).toBe('startup');
    expect(inserted.room_metadata.customInstructions).toBe(
      'Focus heavily on idempotency and failure recovery.'
    );
    expect(inserted.room_metadata.jobDescription).toBe('Build reliable distributed APIs.');

    const job = inserted.room_metadata.job as Record<string, unknown>;
    expect(job.id).toBe('job_42');
    expect(job.title).toBe('Senior Backend Engineer');
    expect(job.company).toBe('Override Labs');
    expect(job.location).toBe('Bengaluru');
    expect(job.description).toBe('Build reliable distributed APIs.');
    expect(job.requiredSkills).toEqual(['Go', 'Kubernetes']);

    const resume = inserted.room_metadata.resume as Record<string, unknown>;
    expect(resume.parsedText).toBe('Resume reference: res_99');
    expect(resume.pdfUrl).toBe('https://storage.example/resumes/student-51.pdf?sig=abc');
    expect(resume.keySkills).toEqual(['Go', 'PostgreSQL']);
    expect(Array.isArray(resume.structuredProjects)).toBe(true);
  });

  it('falls back safely with user overrides when discovered_jobs lookup errors', async () => {
    mockJobMaybeSingle.mockResolvedValueOnce({
      data: null,
      error: { message: 'timeout' },
    });

    const req = new NextRequest('http://localhost:3000/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetRole: 'API Engineer',
        jobId: 'job_missing',
        targetCompany: 'Fallback Corp',
        companyType: 'product_based',
        customInstructions: 'Ask about rate limiting.',
        mode: 'text',
      }),
    });

    const res = await startPost(req);
    expect(res.status).toBe(200);
    const inserted = mockInsert.mock.calls[0][0] as {
      room_metadata: Record<string, unknown>;
    };
    expect(inserted.room_metadata.targetCompany).toBe('Fallback Corp');
    expect(inserted.room_metadata.companyType).toBe('product_based');
    expect(inserted.room_metadata.customInstructions).toBe('Ask about rate limiting.');
  });
});

describe('TextInterviewChat metadata forwarding (Issue #51)', () => {
  const sentMessages: string[] = [];

  class MockWebSocket {
    static OPEN = 1;
    readyState = MockWebSocket.OPEN;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;

    constructor() {
      queueMicrotask(() => {
        this.onopen?.();
      });
    }

    send(data: string) {
      sentMessages.push(data);
    }

    close() {
      this.onclose?.();
    }
  }

  beforeEach(() => {
    sentMessages.length = 0;
    sessionStorage.clear();
    mockGetSession.mockResolvedValue({ data: { session: { access_token: 'jwt-123' } } });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('forwards jobId, targetCompany, companyType, customInstructions, jobDescription, and job on WS start', async () => {
    render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_text_51',
        targetRole: 'Platform Engineer',
        durationMinutes: 15,
        topics: ['Go', 'Queues'],
        jobId: 'job_42',
        targetCompany: 'Acme Cloud',
        companyType: 'startup',
        customInstructions: 'Focus on observability.',
        jobDescription: 'Design low-latency ingestion services.',
        jobLocation: 'Remote',
        candidateName: 'Riya Verma',
        userId: 'student-51',
        onFinish: vi.fn().mockResolvedValue(undefined),
      })
    );

    await waitFor(() => expect(sentMessages.length).toBeGreaterThan(0));
    const parsed = JSON.parse(sentMessages[0]) as {
      event: string;
      session_config: Record<string, unknown>;
      resume: Record<string, unknown>;
    };
    expect(parsed.event).toBe('start');
    expect(parsed.session_config.job_id).toBe('job_42');
    expect(parsed.session_config.target_company).toBe('Acme Cloud');
    expect(parsed.session_config.company_type).toBe('startup');
    expect(parsed.session_config.custom_instructions).toBe('Focus on observability.');
    expect(parsed.session_config.job_description).toBe('Design low-latency ingestion services.');

    expect(parsed.resume.name).toBe('Riya Verma');
    expect(parsed.resume.target_role).toBe('Platform Engineer');
    expect(parsed.resume.jobId).toBe('job_42');
    expect(parsed.resume.targetCompany).toBe('Acme Cloud');
    expect(parsed.resume.companyType).toBe('startup');
    expect(parsed.resume.customInstructions).toBe('Focus on observability.');
    expect(parsed.resume.jobDescription).toBe('Design low-latency ingestion services.');
    expect(parsed.resume.job).toEqual({
      id: 'job_42',
      title: 'Platform Engineer',
      company: 'Acme Cloud',
      location: 'Remote',
      description: 'Design low-latency ingestion services.',
    });
  });

  it('keeps interview-session edge function aligned with roomMetadata and jobDescription', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'supabase/functions/interview-session/index.ts'),
      'utf8'
    );
    expect(source).toContain('jobDescription: optionalText(value.jobDescription, 8000)');
    expect(source).toContain('customInstructions: optionalText(value.customInstructions, 2000)');
    expect(source).toContain('.select("id, title, company, location, description, required_skills")');
    expect(source).toContain('jobId: body.jobId || undefined');
    expect(source).toContain('companyType: body.companyType');
    expect(source).toContain('customInstructions: body.customInstructions');
  });
});
