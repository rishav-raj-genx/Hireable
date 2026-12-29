import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase/migrations');
const ROOT_MIGRATIONS_DIR = join(process.cwd(), '../supabase/migrations');

describe('Issue #36: Supabase migration chain hygiene and SQL compatibility', () => {
  it('uses canonical .sql filenames with unique timestamps and no root duplicates', () => {
    const files = readdirSync(MIGRATIONS_DIR).sort();
    expect(files.length).toBeGreaterThanOrEqual(26);

    const timestamps = new Set<string>();
    for (const file of files) {
      expect(file).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/);
      expect(file.endsWith('.sql.sql')).toBe(false);
      const timestamp = file.slice(0, 14);
      expect(timestamps.has(timestamp)).toBe(false);
      timestamps.add(timestamp);
    }

    expect(files).toContain('20261011013738_create_interview_sessions_table.sql');
    expect(files).not.toContain('20261011013738_create_interview_sessions_table.sql.sql');

    if (existsSync(ROOT_MIGRATIONS_DIR)) {
      const rootFiles = readdirSync(ROOT_MIGRATIONS_DIR);
      for (const file of rootFiles) {
        expect(files).not.toContain(file);
      }
    }
  });

  it('guards optional mock_interview_results and uses valid candidate_profile_reviews columns/types', () => {
    const sql = readFileSync(
      join(MIGRATIONS_DIR, '20261022010000_storage_security_and_cascade_deletion.sql'),
      'utf8',
    );

    expect(sql).toMatch(/table_name\s*=\s*'mock_interview_results'/);
    expect(sql).toContain('DELETE FROM public.mock_interview_results WHERE student_id::text = $1');
    expect(sql).not.toMatch(/candidate_profile_reviews[^;]*?\buser_id\b/);
    expect(sql).toContain('USING (auth.uid() = student_id);');
    expect(sql).toMatch(/DELETE FROM public\.candidate_profile_reviews\s+WHERE student_id = calling_user_id;/);
  });

  it('casts student_id comparisons to text for discovered_jobs and interview_sessions RLS compatibility', () => {
    const migrations = [
      '20261022020000_scope_discovered_jobs_to_student.sql',
      '20261022060000_allow_msot_jobs_for_students.sql',
      '20261022110000_interview_privacy_and_jobs_rls.sql',
      '20261229000000_msot_job_lifecycle_rls_audit.sql',
    ];

    for (const file of migrations) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      expect(sql).not.toMatch(/ON\s+public\.(?:discovered_jobs|interview_sessions)[^;]*?student_id\s*=\s*auth\.uid\(\)/);
      expect(sql).not.toMatch(/ON\s+public\.(?:discovered_jobs|interview_sessions)[^;]*?auth\.uid\(\)\s*=\s*student_id\b/);
      expect(sql).toContain('student_id::text');
      expect(sql).toContain('auth.uid()::text');
    }
  });
});
