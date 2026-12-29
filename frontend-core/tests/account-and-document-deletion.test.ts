import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  purgeUserStorageObjects,
  removeDocumentFromBuckets,
  stripKnownBucketPrefix,
  type StorageBucketClient,
  type StorageClientLike,
} from '@/lib/document-storage';
import { clearClientBrowserCaches } from '@/lib/client-cleanup';

const hoisted = vi.hoisted(() => ({
  getUser: vi.fn(),
  sessionRpc: vi.fn(),
  sessionSignOut: vi.fn(),
  profileSelect: vi.fn(),
  adminStorageFrom: vi.fn(),
  clientSignOut: vi.fn(),
}));

vi.mock('@/lib/supabase-session-server', () => ({
  createServerSessionClient: () => ({
    auth: {
      getUser: hoisted.getUser,
      signOut: hoisted.sessionSignOut,
    },
    rpc: hoisted.sessionRpc,
  }),
}));

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table !== 'profiles') throw new Error(`Unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => hoisted.profileSelect(),
          }),
        }),
      };
    },
    storage: {
      from: (bucket: string) => hoisted.adminStorageFrom(bucket),
    },
  }),
}));

vi.mock('@/lib/supabase-client', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      signOut: hoisted.clientSignOut,
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
    },
  },
}));

import { DELETE } from '@/app/api/profile/delete/route';
import { useAuthStore } from '@/stores/auth-store';

function makeStorage(map: Record<string, StorageBucketClient>): StorageClientLike {
  return {
    from: (bucket: string) => {
      const client = map[bucket];
      if (!client) {
        return {
          list: async () => ({ data: null, error: { message: 'Bucket not found', statusCode: '404' } }),
          remove: async () => ({ error: { message: 'Bucket not found', statusCode: '404' } }),
        };
      }
      return client;
    },
  };
}

describe('Issue #32: document storage deletion, account DELETE route, and cache cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    hoisted.getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    hoisted.profileSelect.mockResolvedValue({
      data: { resume_pdf_path: 'resumes/user-1/resume.pdf', linkedin_pdf_path: 'user-1/linkedin.pdf' },
      error: null,
    });
    hoisted.sessionRpc.mockResolvedValue({ error: null });
    hoisted.sessionSignOut.mockResolvedValue({ error: null });
    hoisted.clientSignOut.mockResolvedValue({ error: null });
  });

  it('removes a document from both candidate-documents and resumes and strips bucket prefixes', async () => {
    expect(stripKnownBucketPrefix('resumes/user-1/resume.pdf')).toBe('user-1/resume.pdf');
    expect(stripKnownBucketPrefix('/candidate-documents/user-1/cv.docx')).toBe('user-1/cv.docx');

    const calls: Array<{ bucket: string; paths: string[] }> = [];
    const storage = makeStorage({
      'candidate-documents': {
        remove: async (paths) => {
          calls.push({ bucket: 'candidate-documents', paths });
          return { error: null };
        },
      },
      resumes: {
        remove: async (paths) => {
          calls.push({ bucket: 'resumes', paths });
          return { error: null };
        },
      },
    });

    const result = await removeDocumentFromBuckets(storage, 'resumes/user-1/resume.pdf');
    expect(result).toEqual({ error: null });
    expect(calls).toEqual([
      { bucket: 'candidate-documents', paths: ['user-1/resume.pdf'] },
      { bucket: 'resumes', paths: ['user-1/resume.pdf'] },
    ]);
  });

  it('tolerates a single missing bucket but reports real errors or when both buckets are missing', async () => {
    const onlyResumes = makeStorage({
      resumes: { remove: async () => ({ error: null }) },
    });
    expect(await removeDocumentFromBuckets(onlyResumes, 'user-1/resume.pdf')).toEqual({ error: null });

    const failing = makeStorage({
      'candidate-documents': { remove: async () => ({ error: null }) },
      resumes: { remove: async () => ({ error: { message: 'resumes denied' } }) },
    });
    expect(await removeDocumentFromBuckets(failing, 'user-1/resume.pdf')).toEqual({
      error: 'resumes denied',
    });

    const noneExist = makeStorage({});
    expect(await removeDocumentFromBuckets(noneExist, 'user-1/resume.pdf')).toEqual({
      error: 'Document storage buckets were not found.',
    });
  });

  it('recursively purges user objects across all three buckets and ignores cross-user extra paths', async () => {
    const removedByBucket = new Map<string, string[]>();
    const storage = makeStorage({
      'candidate-documents': {
        list: async (prefix) => {
          if (prefix === 'user-1') {
            return {
              data: [
                { name: 'resume.pdf', id: 'obj-1' },
                { name: 'nested', id: null },
              ],
              error: null,
            };
          }
          if (prefix === 'user-1/nested') {
            return {
              data: [{ name: 'portfolio.pdf', id: 'obj-2' }],
              error: null,
            };
          }
          return { data: [], error: null };
        },
        remove: async (paths) => {
          removedByBucket.set('candidate-documents', paths);
          return { error: null };
        },
      },
      resumes: {
        list: async () => ({ data: [{ name: 'resume.docx', id: 'obj-3' }], error: null }),
        remove: async (paths) => {
          removedByBucket.set('resumes', paths);
          return { error: null };
        },
      },
      interview_recordings: {
        list: async () => ({ data: [{ name: 'session-1.webm', id: 'obj-4' }], error: null }),
        remove: async (paths) => {
          removedByBucket.set('interview_recordings', paths);
          return { error: null };
        },
      },
    });

    const result = await purgeUserStorageObjects(storage, 'user-1', [
      'user-1/extra.pdf',
      'other-user/secret.pdf',
    ]);

    expect(result).toEqual({ removedCount: 6, skippedBuckets: [], error: null });
    expect(removedByBucket.get('candidate-documents')).toEqual([
      'user-1/resume.pdf',
      'user-1/nested/portfolio.pdf',
      'user-1/extra.pdf',
    ]);
    expect(removedByBucket.get('resumes')).toEqual(['user-1/resume.docx', 'user-1/extra.pdf']);
    expect(removedByBucket.get('interview_recordings')).toEqual(['user-1/session-1.webm']);
  });

  it('DELETE /api/profile/delete enforces auth, purges storage before RPC, and fails cleanly on error', async () => {
    hoisted.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const unauth = await DELETE();
    expect(unauth.status).toBe(401);
    expect(hoisted.adminStorageFrom).not.toHaveBeenCalled();

    const callOrder: string[] = [];
    hoisted.adminStorageFrom.mockImplementation((bucket: string) => ({
      list: async () => {
        callOrder.push(`list:${bucket}`);
        return { data: [{ name: 'file.pdf', id: '1' }], error: null };
      },
      remove: async (paths: string[]) => {
        callOrder.push(`remove:${bucket}:${paths.length}`);
        return { error: null };
      },
    }));
    hoisted.sessionRpc.mockImplementation(async (name: string) => {
      callOrder.push(`rpc:${name}`);
      return { error: null };
    });

    const okRes = await DELETE();
    expect(okRes.status).toBe(200);
    expect(callOrder.slice(-1)).toEqual(['rpc:delete_user_account']);
    expect(callOrder).toContain('list:candidate-documents');
    expect(callOrder).toContain('list:resumes');
    expect(callOrder).toContain('list:interview_recordings');

    hoisted.sessionRpc.mockClear();
    hoisted.adminStorageFrom.mockImplementationOnce(() => ({
      list: async () => ({ data: [{ name: 'file.pdf', id: '1' }], error: null }),
      remove: async () => ({ error: { message: 'storage outage' } }),
    }));
    const storageFail = await DELETE();
    expect(storageFail.status).toBe(502);
    expect(await storageFail.json()).toEqual({
      error: 'Failed to remove objects from candidate-documents: storage outage',
    });
    expect(hoisted.sessionRpc).not.toHaveBeenCalled();
  });

  it('clears user browser caches on cleanup and signOut while preserving other accounts', async () => {
    window.localStorage.setItem(
      'msot-v1-applications',
      JSON.stringify([
        { id: 'a1', userId: 'user-1', company: 'Acme', jobTitle: 'SWE' },
        { id: 'b1', userId: 'user-2', company: 'Beta', jobTitle: 'SWE' },
      ]),
    );
    window.localStorage.setItem(
      'msot-v1-interview-sessions',
      JSON.stringify([
        { id: 's1', userId: 'user-1' },
        { id: 's2', userId: 'user-2' },
      ]),
    );
    window.localStorage.setItem('msot-v1-jobs', '[]');
    window.localStorage.setItem('msot-v1-interview_result_intv-1', '{}');
    window.localStorage.setItem('msot-v1-hireable_tour_user-1', 'true');
    window.localStorage.setItem('msot-v1-hireable_tour_user-2', 'true');
    window.localStorage.setItem('hireable:pending-signup', '{}');
    window.sessionStorage.setItem('draft', 'secret');

    clearClientBrowserCaches('user-1');

    expect(JSON.parse(window.localStorage.getItem('msot-v1-applications') ?? '[]')).toEqual([
      { id: 'b1', userId: 'user-2', company: 'Beta', jobTitle: 'SWE' },
    ]);
    expect(JSON.parse(window.localStorage.getItem('msot-v1-interview-sessions') ?? '[]')).toEqual([
      { id: 's2', userId: 'user-2' },
    ]);
    expect(window.localStorage.getItem('msot-v1-jobs')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-interview_result_intv-1')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-hireable_tour_user-1')).toBeNull();
    expect(window.localStorage.getItem('msot-v1-hireable_tour_user-2')).toBe('true');
    expect(window.localStorage.getItem('hireable:pending-signup')).toBeNull();
    expect(window.sessionStorage.length).toBe(0);

    window.localStorage.setItem('msot-v1-jobs', '[{"id":"j1"}]');
    useAuthStore.setState({
      user: {
        id: 'user-1',
        email: 'u1@example.com',
        displayName: 'User 1',
        role: 'student',
        createdAt: '',
        targetLocations: [],
        skills: [],
        projects: [],
      },
    });
    await useAuthStore.getState().signOut();
    expect(window.localStorage.getItem('msot-v1-jobs')).toBeNull();
  });
});
