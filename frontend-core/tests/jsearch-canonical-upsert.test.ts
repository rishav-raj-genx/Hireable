import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DiscoveredJobWriteRow,
  canonicalizeJobUrl,
  discoverAndCacheJobs,
  mergeJobRowPreservingOwnership,
} from '@/lib/jsearch-service';
import type { DiscoveredJob } from '@/types';

describe('Issue #21: JSearch canonical URLs and conflict-safe upserts', () => {
  beforeEach(() => {
    process.env.JSEARCH_API_KEY = 'test-key';
  });

  afterEach(() => {
    delete process.env.JSEARCH_API_KEY;
    vi.unstubAllGlobals();
  });

  it('canonicalizes http/https, host case, trailing slash, fragment, and tracking params while preserving req IDs', () => {
    expect(
      canonicalizeJobUrl('http://BOARDS.GREENHOUSE.IO/acme/?utm_source=rss&ref=abc&gh_jid=111#apply'),
    ).toBe('https://boards.greenhouse.io/acme?gh_jid=111');
    expect(
      canonicalizeJobUrl('https://boards.greenhouse.io/acme?gh_jid=222'),
    ).not.toBe(
      canonicalizeJobUrl('https://boards.greenhouse.io/acme?gh_jid=111'),
    );
    expect(
      canonicalizeJobUrl('https://acme.com/jobs?req=9&jid=AbC&fbclid=xyz'),
    ).toBe(
      canonicalizeJobUrl('http://ACME.COM:80/jobs/?jid=AbC&req=9&utm_campaign=x#top'),
    );
  });

  it('preserves existing student_id, is_msot_post, and unpublished status on merge', () => {
    const incoming: DiscoveredJobWriteRow = {
      id: 'jsearch_new',
      student_id: 'student-b',
      title: 'SWE',
      company: 'Acme',
      location: 'Remote',
      url: 'https://acme.com/jobs/77',
      source: 'jsearch_api',
      description: 'Desc',
      required_skills: [],
      matched_skills: [],
      relevance_score: 85,
      match_reason: '',
      is_remote: true,
      job_type: 'full_time',
      employment_type: 'full_time',
      publication_status: 'published',
      is_msot_post: false,
      posted_at: '2026-12-20T00:00:00.000Z',
    };

    const merged = mergeJobRowPreservingOwnership(incoming, {
      id: 'existing-id',
      url: 'https://acme.com/jobs/77',
      student_id: 'student-a',
      publication_status: 'unpublished',
      is_msot_post: true,
    });
    expect(merged).toMatchObject({
      id: 'existing-id',
      student_id: 'student-a',
      publication_status: 'unpublished',
      is_msot_post: true,
    });

    const mergedGlobalMsot = mergeJobRowPreservingOwnership(incoming, {
      id: 'msot-id',
      url: 'https://acme.com/jobs/77',
      student_id: null,
      publication_status: 'published',
      is_msot_post: true,
    });
    expect(mergedGlobalMsot.student_id).toBeNull();
    expect(mergedGlobalMsot.is_msot_post).toBe(true);
  });

  it('uses ignoreDuplicates for new rows and preserves existing ownership/status in discoverAndCacheJobs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                job_id: '1',
                job_title: 'Backend Engineer',
                employer_name: 'Acme',
                job_apply_link: 'http://ACME.com/jobs/77/?utm_source=jsearch',
              },
              {
                job_id: '2',
                job_title: 'Frontend Engineer',
                employer_name: 'Beta',
                job_apply_link: 'https://boards.greenhouse.io/beta?gh_jid=222',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const upsertCalls: Array<{ rows: DiscoveredJob[]; opts: Record<string, unknown> }> = [];
    const fakeSupabase = {
      from: () => ({
        select: () => ({
          in: async () => ({
            data: [
              {
                id: 'existing-77',
                url: 'https://acme.com/jobs/77',
                student_id: 'owner-a',
                publication_status: 'unpublished',
                is_msot_post: true,
              },
            ],
            error: null,
          }),
        }),
        upsert: async (rows: DiscoveredJob[], opts: Record<string, unknown>) => {
          upsertCalls.push({ rows, opts });
          return { error: null };
        },
      }),
    };

    await discoverAndCacheJobs({
      supabase: fakeSupabase as unknown as Parameters<typeof discoverAndCacheJobs>[0]['supabase'],
      studentId: 'owner-b',
      targetRole: 'Software Engineer',
      skills: ['TypeScript'],
    });

    expect(upsertCalls).toHaveLength(2);
    expect(upsertCalls[0].opts).toEqual({ onConflict: 'url', ignoreDuplicates: true });
    expect(upsertCalls[0].rows[0].url).toBe('https://boards.greenhouse.io/beta?gh_jid=222');

    expect(upsertCalls[1].opts).toEqual({ onConflict: 'url' });
    expect(upsertCalls[1].rows[0]).toMatchObject({
      id: 'existing-77',
      student_id: 'owner-a',
      publication_status: 'unpublished',
      is_msot_post: true,
    });
  });
});
