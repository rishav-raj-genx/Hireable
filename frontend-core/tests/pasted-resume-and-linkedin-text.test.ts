import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReviewFindingsList } from '@/components/profile/review-findings-list';
import { normalizeUserProfile, PROFILE_SELECT_COLUMNS } from '@/lib/profile-adapters';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  serviceRequest: vi.fn(),
  createAdminClient: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
    },
  }),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: hoisted.createAdminClient,
}));

vi.mock('@/lib/backend-services', () => ({
  getAutomationBaseUrl: () => 'http://127.0.0.1:8001',
  getProfileReviewBaseUrl: () => 'http://127.0.0.1:8000',
  serviceRequest: hoisted.serviceRequest,
}));

function buildAdminMock(profile: Record<string, unknown>) {
  return {
    from: (table: string) => ({
      select: () => {
        if (table === 'profiles') {
          return {
            eq: () => ({
              single: async () => ({ data: profile, error: null }),
            }),
          };
        }
        if (table === 'interview_sessions' || table === 'project_live_checks') {
          const chain = {
            or: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: async () => ({ data: [], error: null }),
          };
          return chain;
        }
        return {
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        };
      },
      update: () => ({ eq: async () => ({ error: null }) }),
      upsert: async () => ({ error: null }),
    }),
    storage: {
      from: () => ({
        download: async () => ({ data: null, error: { message: 'not found' } }),
      }),
    },
  };
}

describe('Issue #89: pasted resume text, linkedin_text forwarding, and quoted findings', () => {
  const originalSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_SERVICE_SECRET = 'test-secret-89';
    hoisted.getUser.mockResolvedValue({
      data: { user: { id: 'student-89', email: 'student89@example.com' } },
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    process.env.INTERNAL_SERVICE_SECRET = originalSecret;
  });

  it('normalizes resume_text and includes it in PROFILE_SELECT_COLUMNS', () => {
    expect(PROFILE_SELECT_COLUMNS.split(',')).toContain('resume_text');
    const profile = normalizeUserProfile({
      id: 'u-89',
      email: 'u89@example.com',
      display_name: 'Sam',
      role: 'student',
      created_at: '2026-12-29T00:00:00.000Z',
      resume_text: 'Experience\nBuilt APIs with Python.',
    });
    expect(profile?.resumeText).toBe('Experience\nBuilt APIs with Python.');
    expect(profile?.resume_text).toBe('Experience\nBuilt APIs with Python.');
  });

  it('forwards resume_text and linkedin_text to profile-review-api and accepts evaluated linkedin_text scores', async () => {
    const pastedResume = 'Experience\nBuilt Python FastAPI services and PostgreSQL schemas.';
    const pastedLinkedin = 'Headline: Backend Engineer | Python, FastAPI\nAbout: Builds reliable APIs.\nSkills: Python, FastAPI';

    hoisted.createAdminClient.mockReturnValue(
      buildAdminMock({
        id: 'student-89',
        email: 'student89@example.com',
        display_name: 'Student 89',
        role: 'student',
        github_username: null,
        leetcode_url: null,
        linkedin_url: 'https://linkedin.com/in/student-89',
        linkedin_text: pastedLinkedin,
        linkedin_pdf_path: null,
        resume_pdf_path: null,
        resume_text: pastedResume,
        onboarding_completed_at: '2026-10-01T00:00:00.000Z',
        created_at: '2026-10-01T00:00:00.000Z',
        projects: [],
      }),
    );

    hoisted.serviceRequest.mockImplementation(async (url: string, options?: { body?: FormData }) => {
      if (url.endsWith('/analyze-profile')) {
        expect(options?.body?.get('resume_text')).toBe(pastedResume);
        expect(options?.body?.get('linkedin_text')).toBe(pastedLinkedin);
        return {
          resume_review: { score: 58, source: 'pasted_text', page_count: 0, is_one_page: true },
          linkedin_review: { score: 70, source: 'pasted_text', has_complete_profile: true, skills_relevant: true },
          extracted_projects: [],
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const { POST } = await import('@/app/api/profile-review/analyze/route');
    const res = await POST(
      new Request('http://localhost:3000/api/profile-review/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'student-89' }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scores: Record<string, number>;
      review: Record<string, unknown>;
    };
    expect(body.scores.resume).toBe(58);
    expect(body.scores.linkedin).toBe(70);
    expect(body.review.resume_error).toBeNull();
    expect(body.review.linkedin_error).toBeNull();
    expect(body.review.linkedin_review).toMatchObject({ score: 70, source: 'pasted_text' });
  });

  it('renders quoted_passage inside ReviewFindingsList when provided and omits it when null', () => {
    render(
      React.createElement(ReviewFindingsList, {
        findings: [
          {
            path: 'resume:experience',
            quoted_passage: 'Worked on backend APIs',
            evidence: '0 quantifiable metrics matched.',
            why_it_matters: 'Hiring managers look for impact.',
            fix: 'Add [your real metric] without inventing numbers.',
            retest: 'Re-run review (free).',
          },
          {
            path: 'uninspected',
            quoted_passage: null,
            evidence: 'Layout not inspected for pasted text.',
            why_it_matters: 'Visual layout matters for PDF exports.',
            fix: 'Export a 1-page PDF later.',
            retest: 'Re-run review (free).',
          },
        ],
      }),
    );

    expect(screen.getByText(/Worked on backend APIs/)).toBeTruthy();
    expect(screen.getByText(/Quoted:/)).toBeTruthy();
    expect(screen.getAllByText(/Re-run review \(free\)\./)).toHaveLength(2);
  });
});
