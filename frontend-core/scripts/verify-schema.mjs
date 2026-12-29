/**
 * scripts/verify-schema.mjs
 *
 * Connects to the live Supabase database and checks canonical tables,
 * required columns, read-only RPCs, and private storage buckets defined by
 * frontend-core/supabase/migrations/ and supabase_complete_setup.sql.
 *
 * Run with:
 *   node scripts/verify-schema.mjs
 */

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dir = dirname(fileURLToPath(import.meta.url));
const defaultEnvPath = resolve(__dir, '../.env.local');

export function loadEnvLocal(envPath = defaultEnvPath) {
  if (!existsSync(envPath)) return false;
  const envLines = readFileSync(envPath, 'utf8').split('\n');
  for (const line of envLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key && val && !process.env[key]) {
      process.env[key] = val;
    }
  }
  return true;
}

export const REQUIRED_TABLES = [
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
];

export const REQUIRED_COLUMNS = {
  profiles: [
    'id', 'email', 'display_name', 'name', 'role', 'target_role',
    'target_locations', 'skills', 'projects', 'co_curricular',
    'github_username', 'github_handle', 'leetcode_url', 'coding_profile_url',
    'linkedin_url', 'linkedin_text', 'resume_pdf_path', 'linkedin_pdf_path',
    'scores', 'interview_credits', 'is_premium', 'onboarding_completed_at',
    'created_at', 'updated_at',
  ],
  candidate_profile_reviews: [
    'student_id', 'status', 'result', 'error_message',
    'started_at', 'completed_at', 'created_at', 'updated_at',
  ],
  readiness_scores: [
    'id', 'student_id', 'total_score', 'readiness_level', 'breakdown',
    'top_actions', 'raw_inputs', 'algorithm_version', 'updated_at',
  ],
  interview_sessions: [
    'id', 'user_id', 'student_id', 'livekit_room_name', 'target_role',
    'config', 'status', 'result', 'transcript', 'code_history', 'viva_scores',
    'contract_version', 'interview_score', 'audio_url',
    'original_ai_score', 'score_override_reason', 'score_overridden_by',
    'score_overridden_by_name', 'score_overridden_at',
    'admin_score', 'admin_feedback', 'admin_scored_by',
    'admin_scored_by_name', 'admin_scored_at',
    'credit_consumed_at', 'credit_committed_at', 'credit_released_at',
    'parent_interview_id', 'started_at', 'completed_at', 'created_at',
  ],
  interview_score_overrides: [
    'id', 'interview_id', 'previous_score', 'override_score',
    'reason', 'faculty_id', 'faculty_name', 'created_at',
  ],
  project_live_checks: [
    'id', 'student_id', 'project_name', 'project_url', 'status_code', 'is_live',
    'load_time_ms', 'mobile_friendly', 'screenshot_url', 'console_errors',
    'network_errors', 'content_evaluation', 'quality_score', 'created_at',
  ],
  discovered_jobs: [
    'id', 'student_id', 'title', 'company', 'location', 'url', 'source',
    'description', 'required_skills', 'matched_skills', 'relevance_score',
    'match_reason', 'is_remote', 'job_type', 'employment_type',
    'compensation_type', 'compensation_currency', 'compensation_min',
    'compensation_max', 'application_deadline', 'experience_level', 'field',
    'work_mode', 'remote_eligibility', 'source_publisher',
    'source_attribution_url', 'publication_status', 'is_msot_post',
    'is_sample', 'posted_at', 'last_checked_at', 'closed_at', 'expires_at',
    'created_at', 'updated_at',
  ],
  application_tracker: [
    'id', 'student_id', 'job_id', 'company', 'role', 'url', 'status',
    'applied_at', 'follow_up_date', 'notes', 'created_at', 'updated_at',
  ],
  msot_job_audit_logs: [
    'id', 'job_id', 'action', 'previous_status', 'next_status',
    'actor_id', 'actor_name', 'summary', 'changes', 'created_at',
  ],
  student_notifications: [
    'id', 'student_id', 'job_id', 'kind', 'title', 'message', 'read_at', 'created_at',
  ],
};

export const REQUIRED_BUCKETS = [
  { name: 'candidate-documents', expectedPublic: false },
  { name: 'interview_recordings', expectedPublic: false },
];

export const OPTIONAL_BUCKETS = ['project-screenshots'];

export const SAFE_RPC_PROBES = [
  {
    name: 'is_msot_admin',
    args: {},
  },
  {
    name: 'is_countable_logical_interview',
    args: {
      p_status: 'created',
      p_config: {},
      p_result: null,
      p_parent_interview_id: null,
    },
  },
];

function isNotFoundError(error) {
  const msg = String(error?.message || '').toLowerCase();
  const code = String(error?.code || '');
  return (
    code === 'PGRST205' ||
    code === 'PGRST200' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the function') ||
    msg.includes('schema cache')
  );
}

export async function probeTable(supabase, name) {
  const { error } = await supabase.from(name).select('*').limit(0);
  if (!error) return { ok: true, status: 'present', error: null };
  if (isNotFoundError(error)) {
    return { ok: false, status: 'missing', error: error.message || 'Table not found' };
  }
  return { ok: false, status: 'error', error: error.message || 'Query failed' };
}

export async function probeColumns(supabase, table, expected) {
  const { error } = await supabase.from(table).select(expected.join(', ')).limit(0);
  if (!error) return { ok: true, missing: [], error: null };
  const msg = String(error.message || '');
  const missing = expected.filter((col) => {
    const pattern = new RegExp(`\\b${col}\\b`);
    return pattern.test(msg);
  });
  return { ok: false, missing, error: msg || 'Column verification failed' };
}

export async function probeRpc(supabase, probe) {
  if (typeof supabase.rpc !== 'function') {
    return { ok: false, status: 'error', error: 'RPC client unavailable' };
  }
  const { error } = await supabase.rpc(probe.name, probe.args);
  if (!error) return { ok: true, status: 'present', error: null };
  if (isNotFoundError(error)) {
    return { ok: false, status: 'missing', error: error.message || 'RPC not found' };
  }
  return { ok: false, status: 'error', error: error.message || 'RPC probe failed' };
}

export async function verifySchemaWithClient(supabase) {
  const missingTables = [];
  const tableErrors = [];
  const columnFailures = [];
  const rpcFailures = [];
  const bucketFailures = [];
  const optionalBucketInfo = [];
  const tableStatus = new Map();

  for (const table of REQUIRED_TABLES) {
    const res = await probeTable(supabase, table);
    tableStatus.set(table, res);
    if (!res.ok) {
      if (res.status === 'missing') missingTables.push(table);
      else tableErrors.push({ table, error: res.error });
    }
  }

  for (const [table, expectedCols] of Object.entries(REQUIRED_COLUMNS)) {
    const status = tableStatus.get(table);
    if (!status?.ok) continue;
    const res = await probeColumns(supabase, table, expectedCols);
    if (!res.ok) {
      columnFailures.push({ table, missing: res.missing, error: res.error });
    }
  }

  for (const probe of SAFE_RPC_PROBES) {
    const res = await probeRpc(supabase, probe);
    if (!res.ok) {
      rpcFailures.push({ name: probe.name, status: res.status, error: res.error });
    }
  }

  const { data: buckets, error: bucketErr } = await supabase.storage.listBuckets();
  if (bucketErr) {
    bucketFailures.push({ name: '*', error: bucketErr.message || 'Could not list storage buckets' });
  } else {
    const bucketList = Array.isArray(buckets) ? buckets : [];
    for (const req of REQUIRED_BUCKETS) {
      const found = bucketList.find((b) => b.name === req.name);
      if (!found) {
        bucketFailures.push({ name: req.name, error: 'Bucket not found' });
      } else if (found.public !== req.expectedPublic) {
        bucketFailures.push({
          name: req.name,
          error: `Expected public=${req.expectedPublic}, got public=${found.public}`,
        });
      }
    }
    for (const opt of OPTIONAL_BUCKETS) {
      const found = bucketList.find((b) => b.name === opt);
      optionalBucketInfo.push({
        name: opt,
        present: Boolean(found),
        public: found ? Boolean(found.public) : null,
      });
    }
  }

  const allPassed =
    missingTables.length === 0 &&
    tableErrors.length === 0 &&
    columnFailures.length === 0 &&
    rpcFailures.length === 0 &&
    bucketFailures.length === 0;

  return {
    allPassed,
    missingTables,
    tableErrors,
    columnFailures,
    rpcFailures,
    bucketFailures,
    optionalBucketInfo,
  };
}

const R = '\x1b[0m';
const G = '\x1b[32m';
const RED = '\x1b[31m';
const Y = '\x1b[33m';
const B = '\x1b[1m';
const D = '\x1b[2m';

const ok = (m) => console.log(`  ${G}✔${R}  ${m}`);
const fail = (m) => console.log(`  ${RED}✘${R}  ${m}`);
const info = (m) => console.log(`  ${Y}ℹ${R}  ${m}`);

async function main() {
  loadEnvLocal();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('❌  Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  console.log(`\n${B}Hireable — Live Supabase Schema Verification${R}`);
  console.log(`${D}Project: ${supabaseUrl}${R}\n`);

  const report = await verifySchemaWithClient(supabase);

  console.log(`${B}── Tables ──────────────────────────────────────────${R}`);
  for (const table of REQUIRED_TABLES) {
    if (report.missingTables.includes(table)) fail(`${table}  ${D}← NOT FOUND${R}`);
    else {
      const err = report.tableErrors.find((item) => item.table === table);
      if (err) fail(`${table}  ${D}← ERROR: ${err.error}${R}`);
      else ok(table);
    }
  }

  console.log(`\n${B}── Columns ─────────────────────────────────────────${R}`);
  for (const [table, expectedCols] of Object.entries(REQUIRED_COLUMNS)) {
    if (report.missingTables.includes(table) || report.tableErrors.some((e) => e.table === table)) {
      info(`${table}  ${D}(skipped — table unavailable)${R}`);
      continue;
    }
    const colFail = report.columnFailures.find((item) => item.table === table);
    if (!colFail) {
      ok(`${table}  ${D}(all ${expectedCols.length} required columns present)${R}`);
    } else if (colFail.missing.length > 0) {
      fail(`${table} — missing columns: ${colFail.missing.join(', ')}`);
    } else {
      fail(`${table} — verification error: ${colFail.error}`);
    }
  }

  console.log(`\n${B}── RPCs (read-only probes) ─────────────────────────${R}`);
  for (const probe of SAFE_RPC_PROBES) {
    const rpcFail = report.rpcFailures.find((item) => item.name === probe.name);
    if (!rpcFail) ok(probe.name);
    else fail(`${probe.name} — ${rpcFail.error}`);
  }

  console.log(`\n${B}── Storage Buckets ─────────────────────────────────${R}`);
  const globalBucketErr = report.bucketFailures.find((b) => b.name === '*');
  if (globalBucketErr) {
    fail(`Could not list buckets: ${globalBucketErr.error}`);
  } else {
    for (const req of REQUIRED_BUCKETS) {
      const failure = report.bucketFailures.find((b) => b.name === req.name);
      if (!failure) ok(`${req.name}  ${D}(private)${R}`);
      else fail(`${req.name} — ${failure.error}`);
    }
    for (const opt of report.optionalBucketInfo) {
      if (opt.present) ok(`${opt.name}  ${D}(optional, public: ${opt.public})${R}`);
      else info(`${opt.name}  ${D}(optional worker bucket — not configured)${R}`);
    }
  }

  console.log(`\n${B}────────────────────────────────────────────────────${R}`);
  if (report.allPassed) {
    console.log(`${G}${B}✔  All canonical schema objects verified — database is ready!${R}\n`);
    return;
  }

  console.log(`${RED}${B}✘  Schema verification failed.${R}`);
  console.log(`\n   Apply canonical migrations with Supabase CLI:`);
  console.log(`   ${Y}cd frontend-core && supabase db push${R}`);
  console.log(`\n   Or run the unified bootstrap ${Y}supabase_complete_setup.sql${R} (repo root) in the Supabase SQL Editor:`);
  console.log(`   ${D}${supabaseUrl.replace('https://', 'https://supabase.com/dashboard/project/')}/sql/new${R}\n`);
  process.exitCode = 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('\n❌ Unexpected error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
