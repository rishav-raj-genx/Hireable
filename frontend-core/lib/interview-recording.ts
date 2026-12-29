export const INTERVIEW_RECORDING_BUCKET = 'interview_recordings';

// Matches docs/PRIVACY_POLICY.md: signed recording URLs expire after 15 minutes.
export const INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS = 15 * 60;

export const INTERVIEW_RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
] as const;

export function selectInterviewRecordingMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): string | null {
  for (const mimeType of INTERVIEW_RECORDING_MIME_TYPES) {
    if (isTypeSupported(mimeType)) return mimeType;
  }
  return null;
}

function sanitizePathSegment(value: string, label: string): string {
  const sanitized = value.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!sanitized) {
    throw new Error(`${label} is required to store the interview recording.`);
  }
  return sanitized;
}

export function createInterviewRecordingPath(
  userId: string,
  interviewId: string,
  recordingId: string,
): string {
  const owner = sanitizePathSegment(userId, 'User ID');
  const interview = sanitizePathSegment(interviewId, 'Interview ID');
  const recording = sanitizePathSegment(recordingId, 'Recording ID');
  return `${owner}/${interview}-${recording}.webm`;
}

const SIGNED_OR_PUBLIC_RECORDING_PATTERN = new RegExp(
  `/storage/v1/object/(?:sign|public|authenticated)/${INTERVIEW_RECORDING_BUCKET}/([^?#]+)`,
);

function decodeSafePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/^\/+/, '');
  if (!normalized || normalized.includes('\\')) return null;
  const decodedSegments: string[] = [];
  for (const segment of normalized.split('/')) {
    if (!segment) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      return null;
    }
    decodedSegments.push(decoded);
  }
  return decodedSegments.length > 0 ? decodedSegments.join('/') : null;
}

export function extractInterviewRecordingPath(value: unknown): string | null {
  const candidate = typeof value === 'string' ? value.trim() : '';
  if (!candidate) return null;

  if (/^https?:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      const match = url.pathname.match(SIGNED_OR_PUBLIC_RECORDING_PATTERN);
      return match && match[1] ? decodeSafePath(match[1]) : null;
    } catch {
      return null;
    }
  }

  // Reject URI schemes such as javascript:, data:, blob:, file:
  if (candidate.includes(':')) return null;

  const withoutLeadingSlash = candidate.replace(/^\/+/, '');
  const withoutBucketPrefix = withoutLeadingSlash.startsWith(`${INTERVIEW_RECORDING_BUCKET}/`)
    ? withoutLeadingSlash.slice(INTERVIEW_RECORDING_BUCKET.length + 1)
    : withoutLeadingSlash;

  if (!/^[a-zA-Z0-9._\-/]+$/.test(withoutBucketPrefix)) return null;
  if (!withoutBucketPrefix.includes('/') && !/\.(?:webm|mp3|wav|m4a|ogg|opus|mp4)$/i.test(withoutBucketPrefix)) {
    return null;
  }

  return decodeSafePath(withoutBucketPrefix);
}

function decodeBase64Url(segment: string): string | null {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    if (typeof atob === 'function') {
      return atob(padded);
    }
    return null;
  } catch {
    return null;
  }
}

export function isSignedRecordingUrlExpired(rawUrl: string, nowMs = Date.now()): boolean {
  try {
    const parsed = new URL(rawUrl);
    const token = parsed.searchParams.get('token');
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const decoded = decodeBase64Url(parts[1]);
    if (!decoded) return false;
    const payload: unknown = JSON.parse(decoded);
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
    const exp = (payload as Record<string, unknown>).exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return false;
    return exp * 1000 <= nowMs;
  } catch {
    return false;
  }
}

export function clampRecordingSignedUrlTtl(ttlSeconds?: number): number {
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    return INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(Math.floor(ttlSeconds), INTERVIEW_RECORDING_SIGNED_URL_TTL_SECONDS);
}
