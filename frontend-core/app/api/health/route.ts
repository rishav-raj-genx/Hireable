import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

type ServiceName = 'profile' | 'interview' | 'automation';

interface ServiceConfig {
  name: ServiceName;
  url?: string;
  environmentVariable: string;
  healthPath: '/' | '/health';
}

type FailureReason = 'not_configured' | 'invalid_configuration' | 'unhealthy' | 'unreachable';

/** What the public response says about a service. The cause of a failure only goes to the server log. */
interface ServiceHealth {
  status: 'ok' | 'error';
  httpStatus: number | null;
  reason?: FailureReason;
}

function failure(
  service: ServiceConfig,
  reason: FailureReason,
  cause: string,
  httpStatus: number | null = null,
): [ServiceName, ServiceHealth] {
  console.error(`[health] ${service.name} is ${reason}: ${cause}`);
  return [service.name, { status: 'error', httpStatus, reason }];
}

function configuredServices(): readonly ServiceConfig[] {
  return [
    {
      name: 'profile',
      url: process.env.PROFILE_REVIEW_API_URL?.trim() || process.env.PROFILE_ENGINE_URL?.trim(),
      environmentVariable: 'PROFILE_REVIEW_API_URL or PROFILE_ENGINE_URL',
      healthPath: '/health',
    },
    {
      name: 'interview',
      url: process.env.INTERVIEW_SERVICE_URL?.trim(),
      environmentVariable: 'INTERVIEW_SERVICE_URL',
      healthPath: '/health',
    },
    {
      name: 'automation',
      url: process.env.AUTOMATION_API_URL?.trim()
        || process.env.AUTOMATION_SERVICE_URL?.trim(),
      environmentVariable: 'AUTOMATION_API_URL',
      healthPath: '/',
    },
  ];
}

async function checkService(service: ServiceConfig): Promise<[ServiceName, ServiceHealth]> {
  if (!service.url) {
    return failure(service, 'not_configured', `${service.environmentVariable} is not set.`);
  }

  let serviceUrl: URL;
  try {
    serviceUrl = new URL(service.url);
    if (service.healthPath === '/health' && !serviceUrl.pathname.replace(/\/$/, '').endsWith('/health')) {
      serviceUrl.pathname = `${serviceUrl.pathname.replace(/\/$/, '')}/health`;
    }
    serviceUrl.search = '';
    serviceUrl.hash = '';
  } catch {
    return failure(
      service,
      'invalid_configuration',
      `${service.environmentVariable} is not a valid URL.`,
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const response = await fetch(serviceUrl, {
      cache: 'no-store',
      signal: controller.signal,
    });
    await response.body?.cancel();
    if (!response.ok) {
      return failure(service, 'unhealthy', `HTTP ${response.status}`, response.status);
    }
    return [service.name, { status: 'ok', httpStatus: response.status }];
  } catch (error: unknown) {
    return failure(
      service,
      'unreachable',
      error instanceof Error ? error.message : 'Unknown health-check error',
    );
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * `?mode=liveness` (the default) says this app is running and never depends on the backends.
 * `?mode=readiness` checks every backend and answers 503 until all of them are healthy.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('mode') ?? 'liveness';

  if (mode === 'liveness') {
    return NextResponse.json({ status: 'ok', mode });
  }
  if (mode !== 'readiness') {
    return NextResponse.json(
      { status: 'error', message: 'mode must be "liveness" or "readiness".' },
      { status: 400 },
    );
  }

  const entries = await Promise.all(configuredServices().map(checkService));
  const services = Object.fromEntries(entries) as Record<ServiceName, ServiceHealth>;
  const ready = Object.values(services).every((service) => service.status === 'ok');

  return NextResponse.json(
    {
      status: ready ? 'ok' : 'degraded',
      mode,
      ready,
      services,
    },
    { status: ready ? 200 : 503 },
  );
}
