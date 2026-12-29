import type { JobPosting } from '@/types';

export interface JobMatchProfile {
  id?: string;
  targetRole: string;
  skills: string[];
}

const EMPLOYMENT_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  employmentType: JobPosting['employmentType'];
}> = [
  { pattern: /\b(intern|internship|co-op)\b/i, employmentType: 'internship' },
  { pattern: /\bpart[\s-]?time\b/i, employmentType: 'part_time' },
  { pattern: /\bcontract(or)?\b/i, employmentType: 'contract' },
  { pattern: /\bfull[\s-]?time\b/i, employmentType: 'full_time' },
];

const TARGET_ROLE_STOP_WORDS = new Set([
  'and',
  'apprentice',
  'assistant',
  'associate',
  'co',
  'co-op',
  'coop',
  'coordinator',
  'developer',
  'director',
  'engineer',
  'engineering',
  'entry',
  'executive',
  'for',
  'fresher',
  'full',
  'graduate',
  'head',
  'in',
  'intern',
  'internship',
  'jr',
  'junior',
  'lead',
  'level',
  'manager',
  'mid',
  'of',
  'officer',
  'op',
  'part',
  'principal',
  'representative',
  'role',
  'senior',
  'specialist',
  'sr',
  'staff',
  'the',
  'time',
  'trainee',
  'with',
]);

interface PhraseSynonymRule {
  pattern: RegExp;
  synonyms: readonly string[];
  consumeTokens: readonly string[];
}

const PHRASE_SYNONYM_RULES: readonly PhraseSynonymRule[] = [
  {
    pattern: /\bfront[\s-]?end\b/,
    synonyms: ['frontend', 'front end', 'react', 'ui'],
    consumeTokens: ['front', 'end', 'frontend'],
  },
  {
    pattern: /\bback[\s-]?end\b/,
    synonyms: ['backend', 'back end', 'api', 'server'],
    consumeTokens: ['back', 'end', 'backend'],
  },
  {
    pattern: /\bfull[\s-]?stack\b/,
    synonyms: ['fullstack', 'full stack', 'frontend', 'backend'],
    consumeTokens: ['full', 'stack', 'fullstack'],
  },
  {
    pattern: /\btechnical\s+(?:writer|documentation|docs?)\b|\btech\s+docs?\b/,
    synonyms: ['technical writer', 'technical documentation', 'tech docs', 'docs engineer', 'documentation'],
    consumeTokens: ['technical', 'tech', 'writer', 'documentation', 'docs', 'doc'],
  },
  {
    pattern: /\bhuman\s+resources?\b|\bpeople\s+op(?:s|erations)\b|\btalent\s+acquisition\b/,
    synonyms: ['hr', 'human resources', 'human resource', 'people ops', 'people operations', 'talent acquisition', 'recruiter', 'recruiting', 'recruitment'],
    consumeTokens: ['human', 'resource', 'resources', 'people', 'ops', 'operations', 'talent', 'acquisition'],
  },
  {
    pattern: /\bmachine\s+learning\b|\bartificial\s+intelligence\b/,
    synonyms: ['machine learning', 'ml', 'ai', 'artificial intelligence', 'deep learning', 'nlp'],
    consumeTokens: ['machine', 'learning', 'artificial', 'intelligence'],
  },
  {
    pattern: /\bsite\s+reliability\b/,
    synonyms: ['devops', 'sre', 'site reliability', 'platform', 'cloud'],
    consumeTokens: ['site', 'reliability'],
  },
  {
    pattern: /\baccounts?\s+(?:payable|receivable)\b|\bgeneral\s+ledger\b/,
    synonyms: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable', 'general ledger', 'ledger', 'tally', 'gst', 'audit', 'auditor'],
    consumeTokens: ['account', 'accounts', 'payable', 'receivable', 'general', 'ledger'],
  },
  {
    pattern: /\bwet\s+lab\b|\blife\s+sciences?\b|\bmolecular\s+biology\b/,
    synonyms: ['biology', 'biotech', 'biotechnology', 'bioinformatics', 'wet lab', 'laboratory', 'lab', 'life sciences', 'molecular biology', 'microbiology', 'biochemistry'],
    consumeTokens: ['wet', 'lab', 'life', 'science', 'sciences', 'molecular', 'biology'],
  },
  {
    pattern: /\bsoftware\b/,
    synonyms: ['software', 'software engineer', 'software developer', 'swe', 'sde', 'programmer'],
    consumeTokens: ['software'],
  },
];

const TOKEN_SYNONYM_MAP: Readonly<Record<string, readonly string[]>> = {
  accounts: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable', 'general ledger', 'ledger', 'tally', 'gst', 'audit', 'auditor'],
  accountant: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable', 'general ledger', 'ledger', 'tally', 'gst', 'audit', 'auditor'],
  accounting: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable', 'general ledger', 'ledger', 'tally', 'gst', 'audit', 'auditor'],
  bookkeeper: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable'],
  bookkeeping: ['accounts', 'accountant', 'accounting', 'bookkeeper', 'bookkeeping', 'accounts payable', 'accounts receivable'],
  hr: ['hr', 'human resources', 'human resource', 'people ops', 'people operations', 'talent acquisition', 'recruiter', 'recruiting', 'recruitment'],
  recruiter: ['hr', 'human resources', 'talent acquisition', 'recruiter', 'recruiting', 'recruitment'],
  recruiting: ['hr', 'human resources', 'talent acquisition', 'recruiter', 'recruiting', 'recruitment'],
  data: ['data', 'analytics', 'analyst', 'business intelligence', 'bi'],
  ml: ['machine learning', 'ml', 'ai', 'artificial intelligence'],
  ai: ['machine learning', 'ml', 'ai', 'artificial intelligence'],
  devops: ['devops', 'sre', 'site reliability', 'platform', 'cloud'],
  sre: ['devops', 'sre', 'site reliability', 'platform', 'cloud'],
  cloud: ['cloud', 'aws', 'azure', 'gcp', 'devops', 'sre', 'platform', 'infrastructure'],
  mobile: ['mobile', 'android', 'ios', 'react native', 'flutter'],
  android: ['mobile', 'android', 'kotlin'],
  ios: ['mobile', 'ios', 'swift'],
  biology: ['biology', 'biotech', 'biotechnology', 'bioinformatics', 'wet lab', 'laboratory', 'lab', 'life sciences', 'molecular biology', 'microbiology', 'biochemistry'],
  biotech: ['biology', 'biotech', 'biotechnology', 'bioinformatics', 'wet lab', 'laboratory', 'life sciences'],
  lab: ['lab', 'laboratory', 'wet lab', 'biology', 'biotech', 'bioinformatics'],
  laboratory: ['lab', 'laboratory', 'wet lab', 'biology', 'biotech', 'bioinformatics'],
  documentation: ['documentation', 'docs', 'technical writer', 'technical documentation', 'tech docs', 'scientific writer', 'medical writer'],
  docs: ['documentation', 'docs', 'technical writer', 'technical documentation', 'tech docs'],
  writer: ['writer', 'technical writer', 'content writer', 'documentation'],
  aerospace: ['aerospace', 'aeronautical', 'avionics', 'propulsion', 'spacecraft', 'flight dynamics'],
  aeronautical: ['aerospace', 'aeronautical', 'avionics', 'propulsion'],
};

const SENIORITY_LEVEL_SET = new Set([
  'senior',
  'lead',
  'principal',
  'staff',
  'executive',
  'director',
  'manager',
]);

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function canonicalSkill(value: string): string {
  return normalize(value).replace(/(?:\.js|\s+js)$/i, '').trim();
}

export function isEntryLevelTargetRole(targetRole: string): boolean {
  return /\b(intern|internship|co[\s-]?op|trainee|apprentice|fresher|graduate|junior|jr\.?|entry[\s-]?level)\b/i.test(
    targetRole,
  );
}

export function isSeniorJobRole(title: string, experienceLevel?: string | null): boolean {
  const normalizedLevel = experienceLevel?.trim().toLowerCase() ?? '';
  if (normalizedLevel && SENIORITY_LEVEL_SET.has(normalizedLevel)) return true;
  if (/\b(senior|sr\.?|staff|principal|lead|director|vp|vice president|head of|chief)\b/i.test(title)) {
    return true;
  }
  if (/\bmanager\b/i.test(title) && !/\b(assistant|associate|trainee|intern)\s+manager\b/i.test(title)) {
    return true;
  }
  return false;
}

export function extractRoleTermGroups(targetRole: string): string[][] {
  const normalizedRole = normalize(targetRole);
  if (!normalizedRole) return [];

  const groups: string[][] = [];
  const consumed = new Set<string>();

  for (const rule of PHRASE_SYNONYM_RULES) {
    if (rule.pattern.test(normalizedRole)) {
      groups.push(Array.from(new Set(rule.synonyms.map(normalize).filter(Boolean))));
      for (const token of rule.consumeTokens) consumed.add(token);
    }
  }

  const tokens = normalizedRole.split(/\s+/).filter((term) => term.length > 1);
  for (const token of tokens) {
    if (consumed.has(token) || TARGET_ROLE_STOP_WORDS.has(token)) continue;
    const mapped = TOKEN_SYNONYM_MAP[token];
    if (mapped) {
      groups.push(Array.from(new Set(mapped.map(normalize).filter(Boolean))));
    } else {
      groups.push([token]);
    }
  }

  if (groups.length > 0) return groups;

  const fallbackTokens = tokens.filter(
    (term) =>
      term.length > 2
      && !['and', 'assistant', 'associate', 'entry', 'for', 'fresher', 'full', 'graduate', 'intern', 'internship', 'junior', 'lead', 'level', 'mid', 'part', 'principal', 'role', 'senior', 'specialist', 'staff', 'the', 'time', 'trainee', 'with'].includes(term),
  );
  if (fallbackTokens.length > 0) {
    return [Array.from(new Set(fallbackTokens))];
  }
  return [];
}

export function extractRoleTerms(targetRole: string): string[] {
  const groups = extractRoleTermGroups(targetRole);
  return Array.from(new Set(groups.flat()));
}

function titleMatchesGroup(paddedTitle: string, group: readonly string[]): boolean {
  return group.some((term) => term.length > 0 && paddedTitle.includes(` ${term} `));
}

export function titleMatchesRoleGroups(title: string, groups: ReadonlyArray<readonly string[]>): boolean {
  if (groups.length === 0) return false;
  const paddedTitle = ` ${normalize(title)} `;
  return groups.every((group) => titleMatchesGroup(paddedTitle, group));
}

export function titleMatchesRoleTerms(title: string, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  const paddedTitle = ` ${normalize(title)} `;
  return terms.some((term) => paddedTitle.includes(` ${term} `));
}

export function inferEmploymentType(targetRole: string): JobPosting['employmentType'] | null {
  return EMPLOYMENT_PATTERNS.find(({ pattern }) => pattern.test(targetRole))?.employmentType ?? null;
}

export function matchesJobProfile(job: JobPosting, profile: JobMatchProfile): boolean {
  if (job.status !== 'published') return false;

  if (isEntryLevelTargetRole(profile.targetRole) && isSeniorJobRole(job.title, job.experienceLevel)) {
    return false;
  }

  const preferredEmploymentType = inferEmploymentType(profile.targetRole);
  if (preferredEmploymentType && job.employmentType !== preferredEmploymentType) return false;

  const groups = extractRoleTermGroups(profile.targetRole);
  if (!titleMatchesRoleGroups(job.title, groups)) return false;

  const normalizedSkills = profile.skills.map(canonicalSkill).filter(Boolean);
  const normalizedRequirements = job.requiredSkills.map(canonicalSkill).filter(Boolean);
  if (normalizedSkills.length === 0 || normalizedRequirements.length === 0) return true;

  return normalizedSkills.some((skill) => normalizedRequirements.includes(skill));
}
