const SAFE_HOST_PATTERN =
  /^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*)(?::(\d{1,5}))?$/;

function parseForwardedProtocol(value: string | null): 'http:' | 'https:' | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'http' || normalized === 'https') {
    return `${normalized}:`;
  }
  return null;
}

function parseOriginFromHost(
  hostValue: string | null,
  protocol: 'http:' | 'https:'
): string | null {
  if (!hostValue) return null;
  const candidate = hostValue.trim();
  if (!candidate) return null;

  const match = SAFE_HOST_PATTERN.exec(candidate);
  if (!match) return null;

  const portText = match[1];
  if (portText !== undefined) {
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }

  try {
    const parsed = new URL(`${protocol}//${candidate}`);
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildRequestOrigin(request: Request): string {
  const requestUrl = new URL(request.url);
  const fallbackProtocol: 'http:' | 'https:' =
    requestUrl.protocol === 'https:' ? 'https:' : 'http:';
  const protocol =
    parseForwardedProtocol(request.headers.get('x-forwarded-proto')) ?? fallbackProtocol;

  return (
    parseOriginFromHost(request.headers.get('x-forwarded-host'), protocol) ??
    parseOriginFromHost(request.headers.get('host'), protocol) ??
    requestUrl.origin
  );
}
