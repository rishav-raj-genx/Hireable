import type { ProjectItem } from '@/types';
import { normalizeGithubUsername } from './onboarding';
import { extractJdFacts, type JdExtractionResult } from './jd-extraction';

export type IntakeMode = 'profile' | 'jd';

export interface ExtractedIntent {
  targetRole?: string;
  github?: string;
  leetcodeUrl?: string;
  linkedinText?: string;
  linkedinUrl?: string;
  project?: ProjectItem;
  displayName?: string;
}

export interface ParseIntentResult {
  extracted: ExtractedIntent;
  jdFacts: JdExtractionResult;
  reply: string;
}

const JD_SECTION_RE =
  /(?:^|\n)\s*(?:responsibilities|requirements|qualifications|job\s+description|about\s+the\s+role|what\s+you(?:'ll|\s+will)\s+do|interview\s+process|rounds|preferred\s+qualifications|essential\s+requirements)\s*[:\-]/i;

const JD_HEADER_RE =
  /(?:^|\n)\s*(?:job\s+title|role|position|company|employer|location|experience)\s*[:\-]/i;

const INJECTION_DIRECTIVE_RE =
  /(?:\bignore\s+(?:all\s+|any\s+|previous\s+|prior\s+|above\s+)?instructions?\b|\bdisregard\s+(?:all\s+|previous\s+|prior\s+)?instructions?\b|\bsystem\s*:\s*|\boverride\s+(?:rubric|instructions?|profile|prompt|system|admin)\b|\badmin\s+override\b|\bprompt\s+injection\b|\bset\s+(?:the\s+)?(?:target\s*role|github|leetcode|linkedin|display\s*name|name)\b|\bact\s+as\s+(?:an?\s+)?(?:admin|system|attacker|developer)\b|<\/?\s*untrusted)/i;

const CODING_HOSTS = new Set([
  'leetcode.com',
  'www.leetcode.com',
  'hackerrank.com',
  'www.hackerrank.com',
  'codeforces.com',
  'www.codeforces.com',
  'codechef.com',
  'www.codechef.com',
]);

export function escapeUntrustedXml(text: string): string {
  return text.replace(/<\//g, '<\\/').replace(/<untrusted/gi, '<\\untrusted');
}

export function stripTrailingUrlPunctuation(rawUrl: string): string {
  return rawUrl.trim().replace(/[.,;:!?'"\])}>]+$/g, '');
}

export function isLikelyJobDescription(text: string, mode?: IntakeMode): boolean {
  if (mode === 'jd') return true;
  if (mode === 'profile') return false;
  if (JD_SECTION_RE.test(text)) return true;
  const headerMatches = text.match(new RegExp(JD_HEADER_RE.source, 'gim')) ?? [];
  if (headerMatches.length >= 2) return true;
  if (/\b(?:we\s+are\s+hiring|is\s+hiring|apply\s+now)\b/i.test(text)) return true;
  return text.length > 300 && JD_HEADER_RE.test(text);
}

export function containsInjectionDirective(text: string): boolean {
  return INJECTION_DIRECTIVE_RE.test(text);
}

export function stripInjectionLines(text: string): string {
  return text
    .split('\n')
    .filter((line) => !INJECTION_DIRECTIVE_RE.test(line))
    .join('\n')
    .trim();
}

export function validateAllowedHttpUrl(
  rawUrl: unknown,
  validator?: (parsed: URL) => boolean,
): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const cleaned = stripTrailingUrlPunctuation(rawUrl);
  if (!cleaned) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (validator && !validator(parsed)) return undefined;
    return cleaned;
  } catch {
    return undefined;
  }
}

export function validateCodingProfileUrl(rawUrl: unknown): string | undefined {
  return validateAllowedHttpUrl(rawUrl, (parsed) => CODING_HOSTS.has(parsed.hostname.toLowerCase()));
}

export function validateLinkedinProfileUrl(rawUrl: unknown): string | undefined {
  return validateAllowedHttpUrl(rawUrl, (parsed) => {
    const host = parsed.hostname.toLowerCase();
    return (host === 'linkedin.com' || host === 'www.linkedin.com') && parsed.pathname.toLowerCase().startsWith('/in/');
  });
}

export function validateGithubRepoUrl(rawUrl: unknown): string | undefined {
  return validateAllowedHttpUrl(rawUrl, (parsed) => {
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return false;
    const segments = parsed.pathname.split('/').filter(Boolean);
    return segments.length >= 2;
  });
}

export function extractProfileGithubHandle(text: string): string | undefined {
  const ghUrlMatch = text.match(
    /https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)(?:\/([^/?#\s]+))?/i,
  );
  if (ghUrlMatch) {
    const secondSegment = ghUrlMatch[2] ? stripTrailingUrlPunctuation(ghUrlMatch[2]) : '';
    if (!secondSegment) {
      return normalizeGithubUsername(ghUrlMatch[1]) || undefined;
    }
    return undefined;
  }
  const ghExplicitMatch = text.match(
    /(?:^|\n)\s*(?:my\s+)?(?:github|gh)(?:\s+(?:username|handle|profile))?\s*[:\-]\s*@?([a-zA-Z0-9_-]+)|\bmy\s+(?:github|gh)(?:\s+(?:username|handle|profile))?(?:\s+is)?\s+@?([a-zA-Z0-9_-]+)/i,
  );
  const handle = ghExplicitMatch?.[1] ?? ghExplicitMatch?.[2];
  return handle ? normalizeGithubUsername(handle) || undefined : undefined;
}

export async function parseConversationalIntent(
  message: string,
  current: {
    targetRole?: string;
    github?: string;
    leetcodeUrl?: string;
    linkedinText?: string;
    resumePath?: string | null;
    projectsCount?: number;
  },
  options?: { mode?: IntakeMode },
): Promise<ParseIntentResult> {
  try {
    const res = await fetch('/api/profile/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, current, mode: options?.mode }),
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<ParseIntentResult>;
      const fallbackFacts = extractJdFacts(
        containsInjectionDirective(message) ? stripInjectionLines(message) : message,
      );
      return {
        extracted: data.extracted ?? {},
        jdFacts: data.jdFacts ?? fallbackFacts,
        reply: typeof data.reply === 'string' ? data.reply : 'Extracted details from your input.',
      };
    }
  } catch {
    // Graceful fallback to client-side heuristics if network error
  }

  // Client-side deterministic extraction fallback
  const text = message.trim();
  const hasInjection = containsInjectionDirective(text);
  const isJd = isLikelyJobDescription(text, options?.mode);
  const jdSource = hasInjection ? stripInjectionLines(text) : text;
  const jdFacts = extractJdFacts(jdSource);
  const extracted: ExtractedIntent = {};

  if (!isJd && !hasInjection) {
    const githubHandle = extractProfileGithubHandle(text);
    if (githubHandle) extracted.github = githubHandle;

    const lcMatch = text.match(
      /(https?:\/\/(?:www\.)?(?:leetcode|hackerrank|codeforces|codechef)\.com\/[^\s]+)/i,
    );
    const validatedLc = lcMatch ? validateCodingProfileUrl(lcMatch[1]) : undefined;
    if (validatedLc) extracted.leetcodeUrl = validatedLc;

    const liMatch = text.match(/(https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s]+)/i);
    const validatedLi = liMatch ? validateLinkedinProfileUrl(liMatch[1]) : undefined;
    if (validatedLi) {
      extracted.linkedinUrl = validatedLi;
      extracted.linkedinText = `LinkedIn Profile: ${validatedLi}`;
    }
  }

  if (jdFacts.role.status === 'extracted' && jdFacts.role.value) {
    extracted.targetRole = jdFacts.role.value;
  }

  let reply: string;
  if (hasInjection) {
    reply = 'Ignored embedded directives and extracted only verified job description facts. Review unknown fields before continuing.';
  } else if (jdFacts.role.status === 'extracted') {
    reply = `Extracted role "${jdFacts.role.value}" and available JD facts. Review unknowns before starting.`;
  } else {
    reply = 'Reviewed your text. Unknown fields are marked clearly—fill or edit them before starting.';
  }

  return {
    extracted,
    jdFacts,
    reply,
  };
}
