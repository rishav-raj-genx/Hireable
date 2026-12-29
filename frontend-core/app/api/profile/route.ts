import { NextResponse } from 'next/server';
import { createServerSessionClient } from '@/lib/supabase-session-server';
import { createAdminClient } from '@/lib/supabase-server';
import { normalizeUserProfile, PROFILE_SELECT_COLUMNS } from '@/lib/profile-adapters';
import { normalizeCodingProfileUrl, sanitizeUsername } from '@/lib/onboarding';

export const runtime = 'nodejs';

const OPTIONAL_SCHEMA_COLUMNS = [
  'leetcode_url',
  'coding_profile_url',
  'resume_text',
  'linkedin_text',
  'linkedin_url',
] as const;

type OptionalSchemaColumn = (typeof OPTIONAL_SCHEMA_COLUMNS)[number];

interface SanitizeResult {
  payload: Record<string, unknown>;
  validationError?: string;
}

interface DbErrorLike {
  message?: string;
  code?: string;
}

function getMissingOptionalColumn(
  error: DbErrorLike,
  payload: Record<string, unknown>,
): OptionalSchemaColumn | null {
  const message = error.message || '';
  const isMissingColumnError =
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    /could not find the ['"]?\w+['"]? column/i.test(message) ||
    /column ['"]?(?:\w+\.)?\w+['"]? (?:of relation .+? )?does not exist/i.test(message);

  if (!isMissingColumnError) return null;

  const matchedCol =
    message.match(/could not find the ['"]?(\w+)['"]? column/i)?.[1] ??
    message.match(/column ['"]?(?:\w+\.)?(\w+)['"]? (?:of relation .+? )?does not exist/i)?.[1];

  if (matchedCol) {
    const normalized = matchedCol.toLowerCase();
    const match = OPTIONAL_SCHEMA_COLUMNS.find(
      (col) => col === normalized && Object.prototype.hasOwnProperty.call(payload, col),
    );
    return match ?? null;
  }

  return null;
}

function countUserFields(payload: Record<string, unknown>, excludedKeys: ReadonlySet<string>): number {
  return Object.keys(payload).filter((key) => !excludedKeys.has(key)).length;
}

const UPDATE_META_KEYS = new Set(['updated_at']);
const UPSERT_META_KEYS = new Set(['id', 'email', 'role', 'created_at', 'updated_at']);

/**
 * Strips unrecognized, undefined, and non-whitelisted fields before passing to Supabase
 * while failing visibly on invalid/empty required fields instead of silently dropping edits.
 */
function sanitizeProfilePayload(body: Record<string, unknown>): SanitizeResult {
  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (typeof body.displayName === 'string') {
    const trimmed = body.displayName.trim();
    if (!trimmed) {
      return { payload, validationError: 'Display name cannot be empty.' };
    }
    payload.display_name = trimmed;
  } else if (typeof body.display_name === 'string') {
    const trimmed = body.display_name.trim();
    if (!trimmed) {
      return { payload, validationError: 'Display name cannot be empty.' };
    }
    payload.display_name = trimmed;
  }

  if (typeof body.targetRole === 'string') {
    payload.target_role = body.targetRole.trim() || null;
  } else if (typeof body.target_role === 'string') {
    payload.target_role = body.target_role.trim() || null;
  }

  if (typeof body.githubUsername === 'string') {
    const cleanGh = sanitizeUsername(body.githubUsername) || null;
    payload.github_username = cleanGh;
    payload.github_handle = cleanGh;
  } else if (typeof body.github_username === 'string') {
    const cleanGh = sanitizeUsername(body.github_username) || null;
    payload.github_username = cleanGh;
    payload.github_handle = cleanGh;
  } else if (typeof body.github_handle === 'string') {
    const cleanGh = sanitizeUsername(body.github_handle) || null;
    payload.github_username = cleanGh;
    payload.github_handle = cleanGh;
  }

  if (typeof body.leetcodeUrl === 'string') {
    const normalized = normalizeCodingProfileUrl(body.leetcodeUrl);
    if (normalized.error) {
      return { payload, validationError: normalized.error };
    }
    payload.leetcode_url = normalized.url;
  } else if (typeof body.leetcode_url === 'string') {
    const normalized = normalizeCodingProfileUrl(body.leetcode_url);
    if (normalized.error) {
      return { payload, validationError: normalized.error };
    }
    payload.leetcode_url = normalized.url;
  }

  if (typeof body.codingProfileUrl === 'string') {
    const normalized = normalizeCodingProfileUrl(body.codingProfileUrl);
    if (normalized.error) {
      return { payload, validationError: normalized.error };
    }
    payload.coding_profile_url = normalized.url;
  } else if (typeof body.coding_profile_url === 'string') {
    const normalized = normalizeCodingProfileUrl(body.coding_profile_url);
    if (normalized.error) {
      return { payload, validationError: normalized.error };
    }
    payload.coding_profile_url = normalized.url;
  }

  if (typeof body.resumeText === 'string') {
    payload.resume_text = body.resumeText.trim() || null;
  } else if (typeof body.resume_text === 'string') {
    payload.resume_text = body.resume_text.trim() || null;
  }

  if (typeof body.linkedinText === 'string') {
    payload.linkedin_text = body.linkedinText.trim() || null;
  } else if (typeof body.linkedin_text === 'string') {
    payload.linkedin_text = body.linkedin_text.trim() || null;
  }

  if (typeof body.linkedinUrl === 'string') {
    payload.linkedin_url = body.linkedinUrl.trim() || null;
  } else if (typeof body.linkedin_url === 'string') {
    payload.linkedin_url = body.linkedin_url.trim() || null;
  }

  if (typeof body.resumePath === 'string') {
    payload.resume_pdf_path = body.resumePath.trim() || null;
  } else if (typeof body.resumePdfPath === 'string') {
    payload.resume_pdf_path = body.resumePdfPath.trim() || null;
  } else if (typeof body.resume_pdf_path === 'string') {
    payload.resume_pdf_path = body.resume_pdf_path.trim() || null;
  } else if (typeof body.resume_path === 'string') {
    payload.resume_pdf_path = body.resume_path.trim() || null;
  }

  if (typeof body.linkedinPath === 'string') {
    payload.linkedin_pdf_path = body.linkedinPath.trim() || null;
  } else if (typeof body.linkedinPdfPath === 'string') {
    payload.linkedin_pdf_path = body.linkedinPdfPath.trim() || null;
  } else if (typeof body.linkedin_pdf_path === 'string') {
    payload.linkedin_pdf_path = body.linkedin_pdf_path.trim() || null;
  } else if (typeof body.linkedin_path === 'string') {
    payload.linkedin_pdf_path = body.linkedin_path.trim() || null;
  }

  if (Array.isArray(body.projects)) {
    payload.projects = body.projects;
  }

  if (Array.isArray(body.skills)) {
    payload.skills = body.skills;
  }

  if (Array.isArray(body.targetLocations)) {
    payload.target_locations = body.targetLocations;
  } else if (Array.isArray(body.target_locations)) {
    payload.target_locations = body.target_locations;
  }

  return { payload };
}

export async function GET(): Promise<NextResponse> {
  try {
    const sessionClient = createServerSessionClient();
    const { data: { user } } = await sessionClient.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 });
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from('profiles')
      .select(PROFILE_SELECT_COLUMNS)
      .eq('id', user.id)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, profile: normalizeUserProfile(data) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to retrieve profile.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

async function handleProfileUpdate(request: Request): Promise<NextResponse> {
  try {
    const sessionClient = createServerSessionClient();
    const { data: { user } } = await sessionClient.auth.getUser();

    let studentId = user?.id ?? null;

    // Service key authorization fallback
    if (!studentId) {
      const authHeader = request.headers.get('authorization') ?? '';
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      const internalSecret = (
        process.env.INTERNAL_SERVICE_SECRET ||
        process.env.INTERNAL_SERVICE_KEY ||
        ''
      ).trim();
      if (internalSecret && token && token === internalSecret) {
        // Will be extracted from body
      } else {
        return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401 });
      }
    }

    const rawBody: unknown = await request.json().catch(() => ({}));
    if (typeof rawBody !== 'object' || rawBody === null) {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    const body = rawBody as Record<string, unknown>;

    if (!studentId && typeof body.userId === 'string') {
      studentId = body.userId.trim();
    }

    if (!studentId) {
      return NextResponse.json({ error: 'Missing candidate identifier' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { payload: sanitizedPayload, validationError } = sanitizeProfilePayload(body);

    if (validationError) {
      return NextResponse.json(
        { error: validationError, code: 'VALIDATION_ERROR' },
        { status: 400 },
      );
    }

    const droppedColumns: OptionalSchemaColumn[] = [];
    let updatePayload: Record<string, unknown> = { ...sanitizedPayload };
    let updateError: DbErrorLike | null = null;

    for (let attempt = 0; attempt <= OPTIONAL_SCHEMA_COLUMNS.length; attempt += 1) {
      const { error } = await admin
        .from('profiles')
        .update(updatePayload)
        .eq('id', studentId);

      if (!error) {
        updateError = null;
        break;
      }

      const missingColumn = getMissingOptionalColumn(error, updatePayload);
      if (!missingColumn) {
        updateError = error;
        break;
      }

      const nextPayload = { ...updatePayload };
      delete nextPayload[missingColumn];
      updatePayload = nextPayload;
      droppedColumns.push(missingColumn);

      if (countUserFields(updatePayload, UPDATE_META_KEYS) === 0) {
        updateError = {
          code: error.code,
          message: `Cannot save profile: database schema is missing column(s): ${droppedColumns.join(', ')}.`,
        };
        break;
      }
    }

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message || 'Failed to update profile record in database.' },
        { status: 500 }
      );
    }

    const { data: updatedProfile } = await admin
      .from('profiles')
      .select(PROFILE_SELECT_COLUMNS)
      .eq('id', studentId)
      .maybeSingle();

    if (!updatedProfile) {
      const fallbackEmail =
        user?.email ||
        (typeof body.email === 'string' && body.email.trim() ? body.email.trim() : 'candidate@prepcopilot.local');
      const fallbackDisplayName =
        (typeof body.displayName === 'string' && body.displayName.trim()) ||
        (typeof body.display_name === 'string' && body.display_name.trim()) ||
        (user?.user_metadata?.display_name as string | undefined) ||
        fallbackEmail.split('@')[0] ||
        'Candidate';

      let upsertPayload: Record<string, unknown> = {
        id: studentId,
        email: fallbackEmail,
        display_name: fallbackDisplayName,
        role: 'student',
        ...sanitizedPayload,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const profilesTable = admin.from('profiles') as unknown as {
        upsert?: (payload: Record<string, unknown>, opts?: { onConflict: string }) => Promise<{ error: DbErrorLike | null }>;
      };

      const upsertDroppedColumns: OptionalSchemaColumn[] = [];
      let upsertError: DbErrorLike | null = null;

      if (typeof profilesTable.upsert === 'function') {
        for (let attempt = 0; attempt <= OPTIONAL_SCHEMA_COLUMNS.length; attempt += 1) {
          const { error } = await profilesTable.upsert(upsertPayload, { onConflict: 'id' });
          if (!error) {
            upsertError = null;
            break;
          }

          const missingColumn = getMissingOptionalColumn(error, upsertPayload);
          if (!missingColumn) {
            upsertError = error;
            break;
          }

          const nextUpsertPayload = { ...upsertPayload };
          delete nextUpsertPayload[missingColumn];
          upsertPayload = nextUpsertPayload;
          upsertDroppedColumns.push(missingColumn);

          if (countUserFields(upsertPayload, UPSERT_META_KEYS) === 0 && countUserFields(sanitizedPayload, UPDATE_META_KEYS) > 0) {
            upsertError = {
              code: error.code,
              message: `Cannot create profile: database schema is missing column(s): ${upsertDroppedColumns.join(', ')}.`,
            };
            break;
          }
        }
      }

      if (upsertError) {
        return NextResponse.json(
          { error: upsertError.message || 'Failed to create profile record in database.' },
          { status: 500 },
        );
      }

      const { data: createdProfile } = await admin
        .from('profiles')
        .select(PROFILE_SELECT_COLUMNS)
        .eq('id', studentId)
        .maybeSingle();

      if (upsertDroppedColumns.length > 0) {
        const warning = `Saved core profile, but could not save ${upsertDroppedColumns.join(', ')} because the database schema is missing those column(s).`;
        return NextResponse.json({
          success: true,
          partial: true,
          droppedFields: upsertDroppedColumns,
          warnings: [warning],
          message: warning,
          profile: normalizeUserProfile(createdProfile ?? upsertPayload),
        });
      }

      return NextResponse.json({
        success: true,
        message: 'Profile created successfully.',
        profile: normalizeUserProfile(createdProfile ?? upsertPayload),
      });
    }

    if (droppedColumns.length > 0) {
      const warning = `Saved other changes, but could not save ${droppedColumns.join(', ')} because the database schema is missing those column(s).`;
      return NextResponse.json({
        success: true,
        partial: true,
        droppedFields: droppedColumns,
        warnings: [warning],
        message: warning,
        profile: normalizeUserProfile(updatedProfile),
      });
    }

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully.',
      profile: normalizeUserProfile(updatedProfile),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error while saving profile.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  return handleProfileUpdate(request);
}

export async function PATCH(request: Request): Promise<NextResponse> {
  return handleProfileUpdate(request);
}

export async function PUT(request: Request): Promise<NextResponse> {
  return handleProfileUpdate(request);
}
