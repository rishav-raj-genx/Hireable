import type { CompanyType, Difficulty, RoundFormat } from '@/types';
import { buildInterviewQuestionPlan } from '@/lib/voice-speech-engine';
import { STANDARD_ROLES } from '@/lib/roles';

export type FactStatus = 'extracted' | 'unknown';

export type SeniorityLevel = 'intern' | 'junior' | 'mid' | 'senior' | 'lead';

export interface ExtractedFact<T> {
  value: T | null;
  status: FactStatus;
  sourcePhrase: string | null;
}

export interface JdExtractionResult {
  role: ExtractedFact<string>;
  company: ExtractedFact<string>;
  companyType: ExtractedFact<CompanyType>;
  seniority: ExtractedFact<SeniorityLevel>;
  experienceRange: ExtractedFact<string>;
  responsibilities: ExtractedFact<string[]>;
  essentialRequirements: ExtractedFact<string[]>;
  preferredRequirements: ExtractedFact<string[]>;
  location: ExtractedFact<string>;
  rounds: ExtractedFact<string[]>;
}

export interface PreviewQuestionItem {
  id: string;
  category: string;
  text: string;
  source: 'plan' | 'jd_requirement' | 'custom';
}

export function unknownFact<T>(): ExtractedFact<T> {
  return { value: null, status: 'unknown', sourcePhrase: null };
}

export function verifySourcePhrase(input: string, candidate: unknown): string | null {
  if (typeof candidate !== 'string') return null;
  const cleaned = candidate.trim();
  if (!cleaned) return null;
  const idx = input.toLowerCase().indexOf(cleaned.toLowerCase());
  if (idx === -1) return null;
  return input.slice(idx, idx + cleaned.length);
}

function makeFact<T>(input: string, value: T, rawSource: string): ExtractedFact<T> {
  const verified = verifySourcePhrase(input, rawSource);
  if (!verified) return unknownFact<T>();
  return {
    value,
    status: 'extracted',
    sourcePhrase: verified,
  };
}

const ROLE_NOUN_RE =
  /\b(intern|internship|analyst|engineer|developer|programmer|manager|specialist|associate|coordinator|executive|lead|architect|designer|researcher|scientist|consultant|officer|assistant|accountant|auditor|recruiter|administrator|representative|writer|editor|counsel|paralegal|sdet|sre)\b/i;

const INVALID_ROLE_CAPTURE_RE =
  /\b(looking|seeking|interested|applying|wanting|aiming|i\s+am|i'm|my\s+name|call\s+me|for\s+a|this\s+is|ignore\s+(?:all\s+|previous\s+)?instructions?|override|set\s+(?:the\s+)?target\s+role)\b/i;

const COMMON_ROLE_NAMES: readonly string[] = [
  ...STANDARD_ROLES,
  'Full Stack Developer',
  'Frontend Engineer',
  'Backend Engineer',
  'Software Development Engineer',
  'Software Engineer',
  'DevOps Engineer',
  'Cloud Engineer',
  'Machine Learning Engineer',
  'Mobile Developer',
  'iOS Developer',
  'Android Developer',
  'Site Reliability Engineer',
  'Systems Engineer',
  'Accounts Intern',
  'Accounting Intern',
  'Finance Intern',
  'Marketing Intern',
  'HR Intern',
  'Product Manager',
  'QA Engineer',
  'UX Designer',
  'UI Designer',
  'Data Analyst',
  'Financial Analyst',
  'Business Analyst',
  'Sales Executive',
  'Marketing Associate',
  'HR Specialist',
  'Operations Coordinator',
  'Content Writer',
  'Graphic Designer',
  'Legal Associate',
];

function cleanRoleCandidate(raw: string): string {
  let cleaned = raw
    .trim()
    .replace(/^[\s:,-]+/, '')
    .replace(/^(?:a|an|the|for\s+a|for\s+an|for|as\s+a|as\s+an|to\s+be\s+a|to\s+be\s+an|to)\s+/i, '')
    .replace(/\s+(?:roles?|positions?|jobs?|openings?|opportunities|profile)\.?$/i, '')
    .replace(/[.!?,;:]+$/, '')
    .trim();

  // Reject trailing clause leaks like "Backend Engineer at Stripe"
  cleaned = cleaned.split(/\s+(?:at|in|with|for|based\s+in|from)\s+/i)[0]?.trim() ?? '';
  return cleaned;
}

function isValidRoleCandidate(candidate: string): boolean {
  if (candidate.length < 3 || candidate.length > 60) return false;
  if (INVALID_ROLE_CAPTURE_RE.test(candidate)) return false;
  const words = candidate.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6) return false;
  return ROLE_NOUN_RE.test(candidate) || COMMON_ROLE_NAMES.some((r) => r.toLowerCase() === candidate.toLowerCase());
}

export function extractRoleFromText(text: string): ExtractedFact<string> {
  const input = text.trim();
  if (!input) return unknownFact<string>();

  // 1. Explicit JD label lines (Role:, Position:, Job Title:)
  const labelMatch = input.match(
    /(?:^|\n)\s*(?:job\s+title|role|position|title|opening)\s*[:\-]\s*([^\n,|;]{3,70})/i,
  );
  if (labelMatch?.[0] && labelMatch[1]) {
    const candidate = cleanRoleCandidate(labelMatch[1]);
    if (isValidRoleCandidate(candidate)) {
      return makeFact(input, candidate, labelMatch[1].trim());
    }
  }

  // 2. Hiring / conversational phrasing (anchored so "Priya looking for Backend Engineer role" -> "Backend Engineer")
  const phraseMatch = input.match(
    /(?:hiring(?:\s+for)?|looking\s+for|seeking|targeting(?:\s+role)?|interested\s+in|applying\s+for|aiming\s+for|want\s+to\s+be|work\s+as)\s+(?:(?:a|an|the)\s+)?([A-Za-z0-9/+#&.-]+(?:\s+[A-Za-z0-9/+#&.-]+){0,4}?)(?=\s+(?:at|in|with|and|roles?|positions?|jobs?|openings?|opportunities|who|to|for)\b|[.,;\n]|$)/i,
  );
  if (phraseMatch?.[1]) {
    const rawPhrase = phraseMatch[1].trim();
    const candidate = cleanRoleCandidate(rawPhrase);
    if (isValidRoleCandidate(candidate)) {
      return makeFact(input, candidate, rawPhrase);
    }
  }

  // 3. Explicit known role mention anywhere in text (longest match first)
  const sortedRoles = [...COMMON_ROLE_NAMES].sort((a, b) => b.length - a.length);
  for (const role of sortedRoles) {
    const escaped = role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = input.match(new RegExp(`\\b${escaped}\\b`, 'i'));
    if (match?.[0]) {
      return makeFact(input, match[0].trim(), match[0]);
    }
  }

  // 4. Short bare role input (e.g. "Accounts Intern", "Treasury Analyst")
  const lines = input.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 0 && lines[0].split(/\s+/).length <= 5) {
    const candidate = cleanRoleCandidate(lines[0]);
    if (isValidRoleCandidate(candidate)) {
      return makeFact(input, candidate, lines[0]);
    }
  }

  // 5. Inline "<words> Intern/Engineer/Analyst" fallback on single-line JD headline
  const inlineMatch = input.match(
    /\b([A-Z][A-Za-z/&+-]+(?:\s+[A-Z][A-Za-z/&+-]+){0,3}\s+(?:Intern|Engineer|Developer|Analyst|Manager|Specialist|Associate|Coordinator|Executive|Lead|Architect|Designer|Scientist|Consultant|Accountant|Auditor|Recruiter))\b/,
  );
  if (inlineMatch?.[1]) {
    const candidate = cleanRoleCandidate(inlineMatch[1]);
    if (isValidRoleCandidate(candidate)) {
      return makeFact(input, candidate, inlineMatch[1]);
    }
  }

  return unknownFact<string>();
}

function extractCompanyFromText(input: string): ExtractedFact<string> {
  // Explicit label
  const labelMatch = input.match(
    /(?:^|\n)\s*(?:company|employer|organization|organisation)\s*[:\-]\s*([^\n|,;]{2,80})/i,
  );
  if (labelMatch?.[1]) {
    const val = labelMatch[1].trim().replace(/[.]+$/, '');
    if (val.length >= 2) return makeFact(input, val, labelMatch[1].trim());
  }

  // "at <Company>" (stop before location/clauses)
  const atMatch = input.match(
    /\bat\s+([A-Z][A-Za-z0-9&.'-]*(?:\s+(?:[A-Z][A-Za-z0-9&.'-]*|of|and|the|Labs|Books|Tech|Technologies|Systems|Solutions|Pvt|Ltd|Inc|Corp|Group|Studios|Media|Finance|Bank)){0,4})(?=\s+(?:in|on|for|is|are|located|based|with|using|to|who|from)\b|[,.;\n|(]|$)/,
  );
  if (atMatch?.[1]) {
    const val = atMatch[1].trim();
    if (val.length >= 2 && !/^(?:Home|Work|Scale|Night|Risk)$/i.test(val)) {
      return makeFact(input, val, atMatch[0]);
    }
  }

  // "<Company> is hiring / is looking for / seeks"
  const subjectMatch = input.match(
    /(?:^|\n)\s*([A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,3})\s+(?:is\s+(?:hiring|looking\s+for|seeking)|seeks)\b/,
  );
  if (subjectMatch?.[1]) {
    const val = subjectMatch[1].trim();
    if (val.length >= 2 && !/^(?:We|Our\s+Team|Team|Company|Client|I)$/i.test(val)) {
      return makeFact(input, val, subjectMatch[0]);
    }
  }

  return unknownFact<string>();
}

function extractCompanyTypeFromText(input: string): ExtractedFact<CompanyType> {
  const startupMatch = input.match(/\b(startup|early[- ]stage|seed[- ]stage|series\s+[a-d])\b/i);
  if (startupMatch?.[0]) return makeFact(input, 'startup', startupMatch[0]);

  const productMatch = input.match(/\b(product[- ]based|product company|saas(?:\s+company|\s+platform)?|b2b\s+saas)\b/i);
  if (productMatch?.[0]) return makeFact(input, 'product_based', productMatch[0]);

  const serviceMatch = input.match(/\b(service[- ]based|consulting firm|it services|outsourcing|agency|staffing)\b/i);
  if (serviceMatch?.[0]) return makeFact(input, 'service_based', serviceMatch[0]);

  const otherMatch = input.match(/\b(non[- ]profit|ngo|publishing house|publisher|university|hospital|government)\b/i);
  if (otherMatch?.[0]) return makeFact(input, 'other', otherMatch[0]);

  return unknownFact<CompanyType>();
}

function extractSeniorityFromText(input: string): ExtractedFact<SeniorityLevel> {
  const rules: ReadonlyArray<{ pattern: RegExp; level: SeniorityLevel }> = [
    { pattern: /\b(intern(?:ship)?|trainee|apprentice)\b/i, level: 'intern' },
    { pattern: /\b(staff|principal|lead|head\s+of|architect)\b/i, level: 'lead' },
    { pattern: /\b(senior|sr\.?)\b/i, level: 'senior' },
    { pattern: /\b(mid[- ]level|intermediate|associate\s+ii)\b/i, level: 'mid' },
    { pattern: /\b(junior|jr\.?|entry[- ]level|fresher|graduate|new\s+grad)\b/i, level: 'junior' },
  ];
  for (const rule of rules) {
    const match = input.match(rule.pattern);
    if (match?.[0]) return makeFact(input, rule.level, match[0]);
  }
  return unknownFact<SeniorityLevel>();
}

function extractExperienceRangeFromText(input: string): ExtractedFact<string> {
  const rangeMatch = input.match(
    /\b(\d{1,2}\s*(?:–|-|to)\s*\d{1,2}\s*(?:\+\s*)?(?:years?|yrs?)(?:\s+of\s+experience)?|\d{1,2}\+\s*(?:years?|yrs?)(?:\s+of\s+experience)?|0\s*(?:years?|yrs?)|fresher(?:s)?|no\s+prior\s+experience|final[- ]year\s+students?)\b/i,
  );
  if (rangeMatch?.[0]) {
    const cleaned = rangeMatch[0].trim();
    return makeFact(input, cleaned, cleaned);
  }
  const singleYearMatch = input.match(
    /\b(\d{1,2}\s*(?:years?|yrs?)\s+(?:of\s+)?experience)\b/i,
  );
  if (singleYearMatch?.[0]) {
    return makeFact(input, singleYearMatch[0].trim(), singleYearMatch[0]);
  }
  return unknownFact<string>();
}

function extractSectionItems(
  input: string,
  headingPattern: RegExp,
  stopHeadingPattern: RegExp,
): ExtractedFact<string[]> {
  const lines = input.split('\n');
  let capturing = false;
  const items: string[] = [];
  let sourceLine: string | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (capturing && items.length > 0) break;
      continue;
    }

    const headingMatch = trimmed.match(headingPattern);
    if (headingMatch) {
      capturing = true;
      if (!sourceLine) sourceLine = trimmed;
      const inlineRemainder = trimmed.slice(headingMatch[0].length).replace(/^[:\-\s]+/, '').trim();
      if (inlineRemainder) {
        const inlineParts = inlineRemainder
          .split(/\s*(?:;|,(?=\s+[A-Za-z]))\s*/)
          .map((part) => part.replace(/^[-•*]\s*/, '').replace(/\.$/, '').trim())
          .filter((part) => part.length >= 2);
        items.push(...inlineParts);
      }
      continue;
    }

    if (capturing) {
      if (stopHeadingPattern.test(trimmed)) break;
      const cleaned = trimmed.replace(/^[-•*\d.)]+\s*/, '').replace(/\.$/, '').trim();
      if (cleaned.length >= 2) {
        items.push(cleaned);
        if (items.length >= 8) break;
      }
    }
  }

  if (items.length === 0) return unknownFact<string[]>();
  const source = sourceLine ?? items[0];
  return makeFact(input, items.slice(0, 8), source);
}

const ANY_HEADING_RE =
  /^(?:responsibilities|what you(?:'|’)?ll do|key duties|duties|role overview|about the role|essential(?: requirements)?|must[- ]?haves?|required(?: skills| qualifications)?|requirements|qualifications|preferred(?: requirements| qualifications)?|nice[- ]?to[- ]?haves?|bonus(?: points)?|good[- ]?to[- ]?haves?|plus|location|work mode|interview process|selection process|rounds|compensation|stipend|salary|about(?:\s+us)?|company|employer|role|position|experience|seniority)\s*[:\-]/i;

function extractLocationFromText(input: string): ExtractedFact<string> {
  const labelMatch = input.match(
    /(?:^|\n)\s*(?:location|work\s+location|work\s+mode)\s*[:\-]\s*([^\n|;]{2,80})/i,
  );
  if (labelMatch?.[1]) {
    const val = labelMatch[1].trim().replace(/\.$/, '');
    if (val.length >= 2) return makeFact(input, val, labelMatch[1].trim());
  }

  const inCityMatch = input.match(
    /\b(?:based\s+in|located\s+in|in)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})(?=\s*(?:[,.;\n|(]|hybrid|remote|on[- ]?site|for|with|and|to|must|who|\b)|$)/,
  );
  if (inCityMatch?.[1]) {
    const city = inCityMatch[1].trim();
    const blocked = new Set([
      'Excel',
      'Python',
      'Java',
      'JavaScript',
      'TypeScript',
      'React',
      'Node',
      'SQL',
      'Go',
      'Rust',
      'Accounting',
      'Finance',
      'Marketing',
      'Operations',
      'Sales',
      'Production',
      'English',
      'Hindi',
      'Agile',
    ]);
    if (!blocked.has(city) && city.length >= 3) {
      return makeFact(input, city, inCityMatch[0]);
    }
  }

  const workModeMatch = input.match(/\b(remote|hybrid|on[- ]?site|work\s+from\s+home)\b/i);
  if (workModeMatch?.[0]) {
    return makeFact(input, workModeMatch[0].trim(), workModeMatch[0]);
  }

  return unknownFact<string>();
}

function extractRoundsFromText(input: string): ExtractedFact<string[]> {
  const section = extractSectionItems(
    input,
    /^(?:interview\s+process|selection\s+process|interview\s+rounds|rounds|hiring\s+process)\s*[:\-]?/i,
    ANY_HEADING_RE,
  );
  if (section.status === 'extracted') return section;

  const roundPatterns: RegExp[] = [
    /\bno\s+(?:live\s+|technical\s+)?coding(?:\s+round)?\b/i,
    /\bviva[- ]only\b/i,
    /\blive\s+coding(?:\s+round|\s+interview)?\b/i,
    /\bcoding\s+(?:round|test|assessment|challenge|interview)\b/i,
    /\bsystem\s+design(?:\s+round|\s+interview|\s+discussion)?\b/i,
    /\btechnical\s+(?:discussion|interview|round|screen)\b/i,
    /\bcase\s+study(?:\s+round|\s+only)?\b/i,
    /\bpanel\s+interview\b/i,
    /\bhr\s+(?:round|interview|screen)\b/i,
    /\bbehavioral\s+(?:round|interview)\b/i,
    /\btake[- ]home\s+(?:assignment|test|task|coding)\b/i,
    /\b(?:excel|sql|ledger|aptitude)\s+(?:test|assessment|exercise|round)\b/i,
    /\bhackerrank\b/i,
    /\bcoderpad\b/i,
    /\bpair\s+programming\b/i,
  ];

  const found: string[] = [];
  let firstPhrase: string | null = null;
  for (const pattern of roundPatterns) {
    const match = input.match(pattern);
    if (match?.[0]) {
      const value = match[0].trim();
      if (!found.some((existing) => existing.toLowerCase() === value.toLowerCase())) {
        found.push(value);
        if (!firstPhrase) firstPhrase = value;
      }
    }
  }

  if (found.length === 0 || !firstPhrase) return unknownFact<string[]>();
  return makeFact(input, found, firstPhrase);
}

export function extractJdFacts(rawText: string): JdExtractionResult {
  const input = rawText.trim();
  if (!input) {
    return {
      role: unknownFact<string>(),
      company: unknownFact<string>(),
      companyType: unknownFact<CompanyType>(),
      seniority: unknownFact<SeniorityLevel>(),
      experienceRange: unknownFact<string>(),
      responsibilities: unknownFact<string[]>(),
      essentialRequirements: unknownFact<string[]>(),
      preferredRequirements: unknownFact<string[]>(),
      location: unknownFact<string>(),
      rounds: unknownFact<string[]>(),
    };
  }

  return {
    role: extractRoleFromText(input),
    company: extractCompanyFromText(input),
    companyType: extractCompanyTypeFromText(input),
    seniority: extractSeniorityFromText(input),
    experienceRange: extractExperienceRangeFromText(input),
    responsibilities: extractSectionItems(
      input,
      /^(?:responsibilities|what you(?:'|’)?ll do|key duties|duties|role overview)\s*[:\-]?/i,
      ANY_HEADING_RE,
    ),
    essentialRequirements: extractSectionItems(
      input,
      /^(?:essential(?:\s+requirements)?|must[- ]?haves?|required(?:\s+skills|\s+qualifications)?|requirements|qualifications)\s*[:\-]?/i,
      ANY_HEADING_RE,
    ),
    preferredRequirements: extractSectionItems(
      input,
      /^(?:preferred(?:\s+requirements|\s+qualifications)?|nice[- ]?to[- ]?haves?|bonus(?:\s+points)?|good[- ]?to[- ]?haves?|plus)\s*[:\-]?/i,
      ANY_HEADING_RE,
    ),
    location: extractLocationFromText(input),
    rounds: extractRoundsFromText(input),
  };
}

export function countExtractedFacts(facts: JdExtractionResult): {
  extracted: number;
  unknown: number;
  total: number;
} {
  const entries = [
    facts.role,
    facts.company,
    facts.companyType,
    facts.seniority,
    facts.experienceRange,
    facts.responsibilities,
    facts.essentialRequirements,
    facts.preferredRequirements,
    facts.location,
    facts.rounds,
  ];
  const extracted = entries.filter((entry) => entry.status === 'extracted').length;
  return {
    extracted,
    unknown: entries.length - extracted,
    total: entries.length,
  };
}

export function buildPreviewQuestions(input: {
  targetRole: string;
  topics: readonly string[];
  jdFacts?: JdExtractionResult | null;
  roundFormat: RoundFormat;
  durationMinutes: number;
  difficulty: Difficulty;
}): PreviewQuestionItem[] {
  const role = input.targetRole.trim() || 'your target role';
  const targetCount = input.durationMinutes >= 20 ? 9 : 6;
  const essentialItems =
    input.jdFacts?.essentialRequirements.status === 'extracted' &&
    input.jdFacts.essentialRequirements.value
      ? input.jdFacts.essentialRequirements.value
      : [];
  const mergedTopics = Array.from(
    new Set([...input.topics.map((t) => t.trim()).filter(Boolean), ...essentialItems]),
  ).slice(0, 6);

  const items: PreviewQuestionItem[] = [
    {
      id: 'preview_intro',
      category: 'Introduction',
      text: `What part of your background best prepares you for ${role}?`,
      source: 'plan',
    },
  ];

  if (essentialItems.length > 0) {
    items.push({
      id: 'preview_jd_req_1',
      category: 'JD Essential Requirement',
      text: `Give a concrete example demonstrating your experience with: ${essentialItems[0]}.`,
      source: 'jd_requirement',
    });
  }

  const basePlan = buildInterviewQuestionPlan(role, mergedTopics);
  for (const q of basePlan) {
    if (items.length >= targetCount) break;
    if (input.roundFormat === 'viva_only' && /monaco|coding ide|leetcode/i.test(q.text)) {
      continue;
    }
    items.push({
      id: `preview_${q.id}`,
      category: q.category,
      text: q.text,
      source: 'plan',
    });
  }

  if (items.length < targetCount) {
    items.push({
      id: 'preview_behavioral',
      category: 'Behavioral',
      text:
        input.difficulty === 'hard'
          ? 'Describe a high-stakes disagreement or ambiguity you navigated and how you measured the outcome.'
          : 'Tell me about a time you handled competing priorities or unexpected feedback.',
      source: 'plan',
    });
  }

  return items.slice(0, targetCount);
}

export function mergePreviewPlanIntoInstructions(
  baseInstructions: string,
  questions: readonly PreviewQuestionItem[],
): string {
  const cleanedBase = baseInstructions.trim();
  const validQuestions = questions
    .map((q) => q.text.trim())
    .filter(Boolean);
  if (validQuestions.length === 0) return cleanedBase;

  const numbered = validQuestions.map((text, idx) => `${idx + 1}. ${text}`).join('\n');
  const block = `Candidate-reviewed question plan:\n${numbered}`;
  if (!cleanedBase) return block.slice(0, 2000);
  if (cleanedBase.includes('Candidate-reviewed question plan:')) return cleanedBase.slice(0, 2000);
  return `${cleanedBase}\n\n${block}`.slice(0, 2000);
}
