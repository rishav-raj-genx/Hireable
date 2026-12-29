import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPTIONAL_BUCKETS,
  REQUIRED_BUCKETS,
  REQUIRED_COLUMNS,
  REQUIRED_TABLES,
  SAFE_RPC_PROBES,
  verifySchemaWithClient,
} from '@/scripts/verify-schema.mjs';

const REPO_ROOT = join(process.cwd(), '..');

interface MockSupabaseOptions {
  tableErrors?: Record<string, { code?: string; message: string }>;
  columnErrors?: Record<string, { code?: string; message: string }>;
  rpcErrors?: Record<string, { code?: string; message: string }>;
  buckets?: Array<{ name: string; public: boolean }> | null;
  bucketError?: { message: string } | null;
}

function makeMockSupabase(opts: MockSupabaseOptions = {}) {
  return {
    from: (table: string) => ({
      select: (cols: string) => ({
        limit: async () => {
          if (cols === '*') {
            return { error: opts.tableErrors?.[table] ?? null };
          }
          return { error: opts.columnErrors?.[table] ?? null };
        },
      }),
    }),
    rpc: async (name: string) => ({
      error: opts.rpcErrors?.[name] ?? null,
    }),
    storage: {
      listBuckets: async () => ({
        data:
          opts.buckets === undefined
            ? [
                { name: 'candidate-documents', public: false },
                { name: 'interview_recordings', public: false },
              ]
            : opts.buckets,
        error: opts.bucketError ?? null,
      }),
    },
  };
}

describe('Issue #70: unified SQL bootstrap and deprecated alternates', () => {
  it('defines all canonical tables, columns, RPCs, buckets, and safe PG17 casts in supabase_complete_setup.sql', () => {
    const sql = readFileSync(join(REPO_ROOT, 'supabase_complete_setup.sql'), 'utf8');

    for (const table of REQUIRED_TABLES) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${table}`);
    }

    // No unsafe uuid = text comparisons on tables with text student_id (or discovered_jobs)
    for (const table of ['interview_sessions', 'readiness_scores', 'project_live_checks', 'application_tracker', 'discovered_jobs', 'mock_interview_results']) {
      const policyRegex = new RegExp(`ON public\\.${table}[^;]*?(?:auth\\.uid\\(\\)\\s*=\\s*student_id\\b(?!::)|\\bstudent_id\\s*=\\s*auth\\.uid\\(\\))`, 'gi');
      expect(sql).not.toMatch(policyRegex);
    }
    expect(sql).not.toMatch(/\bstudent_id\s*=\s*p_user_id\b(?!::)/i);

    // interview_sessions keeps id text, nullable result, evidence/override/credit columns, and no legacy score col
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.interview_sessions\s*\(\s*id text PRIMARY KEY/i);
    expect(sql).not.toMatch(/result\s+jsonb\s+NOT NULL/i);
    for (const col of [
      'transcript jsonb',
      'code_history text',
      'viva_scores jsonb',
      'audio_url text',
      'original_ai_score numeric',
      'admin_score numeric',
      'admin_feedback text',
      'credit_consumed_at timestamptz',
      'credit_committed_at timestamptz',
      'credit_released_at timestamptz',
      'parent_interview_id text',
    ]) {
      expect(sql).toContain(col);
    }

    // application_tracker supports follow_up_date and both TitleCase and lowercase statuses
    expect(sql).toContain('follow_up_date timestamptz');
    expect(sql).toContain("'Saved', 'Applied', 'Shortlisted', 'Interview', 'Offer', 'Rejected'");
    expect(sql).toContain("'saved', 'applied', 'shortlisted', 'interview', 'interviewing', 'offer', 'rejected'");

    // All required RPCs exist and delete_user_account does not directly delete storage.objects
    for (const fn of [
      'is_msot_admin',
      'delete_user_account',
      'override_interview_score',
      'is_countable_logical_interview',
      'count_completed_logical_interviews',
      'consume_interview_credit',
      'commit_interview_credit',
      'release_interview_credit',
      'expire_abandoned_interview_reservations',
    ]) {
      expect(sql).toContain(`CREATE OR REPLACE FUNCTION public.${fn}`);
    }
    expect(sql).not.toMatch(/DELETE FROM storage\.objects/i);

    // Both canonical private storage buckets configured
    expect(sql).toContain("'candidate-documents'");
    expect(sql).toContain("'interview_recordings'");
  });

  it('replaces drifted alternate schemas with deprecation notices pointing to canonical sources', () => {
    for (const relPath of [
      'frontend-core/src/db/schema.sql',
      'automation-and-job-discovery/src/db/schema.sql',
    ]) {
      const content = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(content).toContain('DEPRECATED');
      expect(content).toContain('frontend-core/supabase/migrations/');
      expect(content).toContain('supabase_complete_setup.sql');
      expect(content).not.toMatch(/CREATE\s+TABLE/i);
      expect(content).not.toMatch(/CREATE\s+POLICY/i);
    }
  });
});

describe('Issue #70: verify-schema.mjs accuracy and honest failure handling', () => {
  it('checks canonical objects and treats project-screenshots as optional', async () => {
    expect(REQUIRED_TABLES).toEqual(
      expect.arrayContaining([
        'profiles',
        'candidate_profile_reviews',
        'readiness_scores',
        'interview_sessions',
        'interview_score_overrides',
        'project_live_checks',
        'discovered_jobs',
        'application_tracker',
        'msot_job_audit_logs',
        'student_notifications',
      ]),
    );
    expect(REQUIRED_COLUMNS.application_tracker).toContain('follow_up_date');
    expect(REQUIRED_COLUMNS.interview_sessions).toEqual(
      expect.arrayContaining(['transcript', 'code_history', 'viva_scores', 'admin_score', 'credit_committed_at']),
    );
    expect(REQUIRED_BUCKETS).toEqual([
      { name: 'candidate-documents', expectedPublic: false },
      { name: 'interview_recordings', expectedPublic: false },
    ]);
    expect(OPTIONAL_BUCKETS).toContain('project-screenshots');
    expect(SAFE_RPC_PROBES.map((p) => p.name)).toEqual(['is_msot_admin', 'is_countable_logical_interview']);

    const report = await verifySchemaWithClient(makeMockSupabase());
    expect(report.allPassed).toBe(true);
    expect(report.optionalBucketInfo).toEqual([
      { name: 'project-screenshots', present: false, public: null },
    ]);
  });

  it('never produces false positives on table, column, RPC, or bucket errors', async () => {
    const tableErrReport = await verifySchemaWithClient(
      makeMockSupabase({
        tableErrors: {
          profiles: { code: '42501', message: 'permission denied' },
          student_notifications: { code: 'PGRST205', message: 'Could not find the table' },
        },
      }),
    );
    expect(tableErrReport.allPassed).toBe(false);
    expect(tableErrReport.tableErrors).toHaveLength(1);
    expect(tableErrReport.missingTables).toContain('student_notifications');

    const colErrReport = await verifySchemaWithClient(
      makeMockSupabase({
        columnErrors: {
          interview_sessions: { code: '500', message: 'unexpected gateway error' },
          application_tracker: { code: '42703', message: 'column follow_up_date does not exist' },
        },
      }),
    );
    expect(colErrReport.allPassed).toBe(false);
    expect(colErrReport.columnFailures).toHaveLength(2);
    expect(colErrReport.columnFailures.find((f) => f.table === 'application_tracker')?.missing).toEqual([
      'follow_up_date',
    ]);

    const rpcErrReport = await verifySchemaWithClient(
      makeMockSupabase({
        rpcErrors: { is_msot_admin: { code: 'PGRST202', message: 'Could not find the function' } },
      }),
    );
    expect(rpcErrReport.allPassed).toBe(false);
    expect(rpcErrReport.rpcFailures).toHaveLength(1);

    const publicBucketReport = await verifySchemaWithClient(
      makeMockSupabase({
        buckets: [
          { name: 'candidate-documents', public: true },
          { name: 'interview_recordings', public: false },
        ],
      }),
    );
    expect(publicBucketReport.allPassed).toBe(false);
    expect(publicBucketReport.bucketFailures[0]?.name).toBe('candidate-documents');

    const bucketListErrReport = await verifySchemaWithClient(
      makeMockSupabase({ bucketError: { message: 'storage unavailable' } }),
    );
    expect(bucketListErrReport.allPassed).toBe(false);
    expect(bucketListErrReport.bucketFailures[0]?.name).toBe('*');

    const scriptSource = readFileSync(join(process.cwd(), 'scripts/verify-schema.mjs'), 'utf8');
    expect(scriptSource).not.toContain('src/db/schema.sql');
    expect(scriptSource).toContain('supabase_complete_setup.sql');
    expect(scriptSource).toContain('supabase db push');
    expect(scriptSource).toContain('process.exitCode = 1');
  });
});
