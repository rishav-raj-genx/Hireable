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
  'co-op',
  'developer',
  'engineer',
  'engineering',
  'intern',
  'internship',
  'junior',
  'role',
  'senior',
  'software',
  'time',
]);

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').trim();
}

export function canonicalSkill(value: string): string {
  return normalize(value).replace(/(?:\.js|\s+js)$/i, '').trim();
}

export function extractRoleTerms(targetRole: string): string[] {
  const normalizedRole = normalize(targetRole);
  if (!normalizedRole) return [];

  const tokens = normalizedRole.split(/\s+/).filter((term) => term.length > 1);
  const specificTerms = tokens.filter((term) => !TARGET_ROLE_STOP_WORDS.has(term));
  const aliases: string[] = [];

  if (/front[\s-]?end/.test(normalizedRole)) aliases.push('frontend', 'front end', 'react', 'ui');
  if (/back[\s-]?end/.test(normalizedRole)) aliases.push('backend', 'back end', 'api', 'server');
  if (/full[\s-]?stack/.test(normalizedRole)) aliases.push('fullstack', 'full stack', 'frontend', 'backend');
  if (/\bdata\b/.test(normalizedRole)) aliases.push('data', 'analytics', 'analyst');
  if (/machine learning|\bml\b|artificial intelligence|\bai\b/.test(normalizedRole)) aliases.push('machine learning', 'ml', 'ai');
  if (/devops|site reliability|\bsre\b/.test(normalizedRole)) aliases.push('devops', 'sre', 'platform', 'cloud');
  if (/\bmobile\b|\bandroid\b|\bios\b/.test(normalizedRole)) aliases.push('mobile', 'android', 'ios');

  if (specificTerms.length > 0 || aliases.length > 0) {
    return Array.from(new Set([...specificTerms, ...aliases]));
  }

  return Array.from(
    new Set(
      tokens.filter(
        (term) =>
          term.length > 2 &&
          !['and', 'intern', 'internship', 'junior', 'role', 'senior', 'time'].includes(term),
      ),
    ),
  );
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

  const preferredEmploymentType = inferEmploymentType(profile.targetRole);
  if (preferredEmploymentType && job.employmentType !== preferredEmploymentType) return false;

  const terms = extractRoleTerms(profile.targetRole);
  if (!titleMatchesRoleTerms(job.title, terms)) return false;

  const normalizedSkills = profile.skills.map(canonicalSkill).filter(Boolean);
  const normalizedRequirements = job.requiredSkills.map(canonicalSkill).filter(Boolean);
  if (normalizedSkills.length === 0 || normalizedRequirements.length === 0) return true;

  return normalizedSkills.some((skill) => normalizedRequirements.includes(skill));
}
