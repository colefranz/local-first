import { describe, expect, it, vi } from 'vitest';
import { GistError, isGistError } from './errors.js';
import { createGistRemote, verifyGistToken } from './gist.js';

const FILE_NAME = 'snapshot.json';
const DESCRIPTION = 'Test snapshot';

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function createFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function gist(
  id: string,
  fileName = FILE_NAME,
  file: {
    readonly content?: string;
    readonly truncated?: boolean;
    readonly raw_url?: string;
  } = { content: '{"ok":true}' },
) {
  return {
    id,
    files: {
      [fileName]: {
        filename: fileName,
        ...file,
      },
    },
  };
}

function requestBody(init: RequestInit): unknown {
  return JSON.parse(String(init.body)) as unknown;
}

describe('verifyGistToken', () => {
  it('makes one authenticated request and resolves on success', async () => {
    const { fetch, calls } = createFetch(() => jsonResponse({ login: 'test' }));

    await expect(verifyGistToken('secret', { fetch })).resolves.toBeUndefined();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.github.com/user');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: 'Bearer secret',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    });
  });

  it('reports auth, network, and request failures', async () => {
    const auth = createFetch(() => jsonResponse({}, 401));
    await expect(
      verifyGistToken('bad', { fetch: auth.fetch }),
    ).rejects.toMatchObject({ reason: 'auth', status: 401 });

    const network = createFetch(() => {
      throw new TypeError('offline');
    });
    await expect(
      verifyGistToken('secret', { fetch: network.fetch }),
    ).rejects.toMatchObject({ reason: 'network', status: null });

    const request = createFetch(() => jsonResponse({}, 500));
    await expect(
      verifyGistToken('secret', { fetch: request.fetch }),
    ).rejects.toMatchObject({ reason: 'request', status: 500 });
  });
});

describe('Gist remote', () => {
  it('reads a known gist and does not rediscover it', async () => {
    const { fetch, calls } = createFetch(() =>
      jsonResponse(gist('gist-1', FILE_NAME, { content: '{"items":[1]}' })),
    );
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      onGistId,
      fetch,
    });

    await expect(remote.read()).resolves.toEqual({ items: [1] });
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.github.com/gists/gist-1',
    ]);
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: 'Bearer secret',
    });
    expect(onGistId).not.toHaveBeenCalled();
    expect(remote.carriesSecrets).toBe(false);
  });

  it('discovers a gist by file name across pages and reports its id', async () => {
    const otherFiles = Array.from({ length: 100 }, (_, index) => ({
      id: `other-${index}`,
      files: { 'other.json': { filename: 'other.json', content: '{}' } },
    }));
    const { fetch, calls } = createFetch((url) => {
      if (url.endsWith('page=1')) {
        return jsonResponse(otherFiles);
      }
      return jsonResponse([
        gist('gist-found', FILE_NAME, { content: '{"found":true}' }),
      ]);
    });
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      onGistId,
      fetch,
    });

    await expect(remote.read()).resolves.toEqual({ found: true });
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.github.com/gists?per_page=100&page=1',
      'https://api.github.com/gists?per_page=100&page=2',
    ]);
    expect(onGistId).toHaveBeenCalledWith('gist-found');
  });

  it('returns null when no gist contains the file', async () => {
    const { fetch } = createFetch(() => jsonResponse([]));
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      onGistId,
      fetch,
    });

    await expect(remote.read()).resolves.toBeNull();
    expect(onGistId).not.toHaveBeenCalled();
  });

  it('falls back to discovery when the saved gist is gone', async () => {
    const { fetch, calls } = createFetch((url) => {
      if (url.endsWith('/gists/gist-old')) {
        return jsonResponse({}, 404);
      }
      return jsonResponse([
        gist('gist-new', FILE_NAME, { content: '{"moved":true}' }),
      ]);
    });
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-old',
      onGistId,
      fetch,
    });

    await expect(remote.read()).resolves.toEqual({ moved: true });
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.github.com/gists/gist-old',
      'https://api.github.com/gists?per_page=100&page=1',
    ]);
    expect(onGistId).toHaveBeenCalledWith('gist-new');
  });

  it('downloads truncated content through raw_url', async () => {
    const { fetch, calls } = createFetch((url) => {
      if (url === 'https://raw.example/snapshot') {
        return new Response('{"raw":true}', { status: 200 });
      }
      return jsonResponse(
        gist('gist-1', FILE_NAME, {
          content: 'ignored',
          truncated: true,
          raw_url: 'https://raw.example/snapshot',
        }),
      );
    });
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      fetch,
    });

    await expect(remote.read()).resolves.toEqual({ raw: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe('https://raw.example/snapshot');
    expect(calls[1]?.init.headers).toMatchObject({
      Authorization: 'Bearer secret',
    });
  });

  it('creates a gist and then updates it on later writes', async () => {
    let saved: string | null = null;
    const { fetch, calls } = createFetch((url, init) => {
      if (url === 'https://api.github.com/gists') {
        const body = requestBody(init) as {
          files: Record<string, { content: string }>;
        };
        saved = body.files[FILE_NAME]?.content ?? null;
        return jsonResponse(
          gist('gist-created', FILE_NAME, { content: saved ?? '{}' }),
          201,
        );
      }
      if (url === 'https://api.github.com/gists/gist-created') {
        const body = requestBody(init) as {
          files: Record<string, { content: string }>;
        };
        saved = body.files[FILE_NAME]?.content ?? null;
        return jsonResponse(gist('gist-created'));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      onGistId,
      fetch,
    });

    await remote.write({ step: 1 });
    expect(calls[0]?.init.method).toBe('POST');
    expect(requestBody(calls[0]?.init as RequestInit)).toEqual({
      description: DESCRIPTION,
      public: false,
      files: {
        [FILE_NAME]: { content: JSON.stringify({ step: 1 }) },
      },
    });
    expect(onGistId).toHaveBeenCalledTimes(1);
    expect(onGistId).toHaveBeenCalledWith('gist-created');

    await remote.write({ step: 2 });
    expect(calls[1]?.init.method).toBe('PATCH');
    expect(calls[1]?.url).toBe(
      'https://api.github.com/gists/gist-created',
    );
    expect(saved).toBe(JSON.stringify({ step: 2 }));
    expect(onGistId).toHaveBeenCalledTimes(1);
  });

  it('creates a new gist when updating the saved gist returns 404', async () => {
    const { fetch, calls } = createFetch((url, init) => {
      if (url.endsWith('/gists/gist-old')) {
        return jsonResponse({}, 404);
      }
      if (url === 'https://api.github.com/gists' && init.method === 'POST') {
        return jsonResponse(gist('gist-new'), 201);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const onGistId = vi.fn();
    const remote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-old',
      onGistId,
      fetch,
    });

    await remote.write({ moved: true });
    expect(calls.map((call) => call.init.method)).toEqual(['PATCH', 'POST']);
    expect(onGistId).toHaveBeenCalledWith('gist-new');
  });

  it('rejects malformed content and missing content', async () => {
    const malformed = createFetch(() =>
      jsonResponse(gist('gist-1', FILE_NAME, { content: '{not json' })),
    );
    const malformedRemote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      fetch: malformed.fetch,
    });
    await expect(malformedRemote.read()).rejects.toMatchObject({
      reason: 'invalid-json',
    });

    const nullContent = createFetch(() =>
      jsonResponse(gist('gist-1', FILE_NAME, { content: 'null' })),
    );
    const nullRemote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      fetch: nullContent.fetch,
    });
    await expect(nullRemote.read()).rejects.toMatchObject({
      reason: 'invalid-response',
    });

    const missing = createFetch(() =>
      jsonResponse(gist('gist-1', FILE_NAME, {})),
    );
    const missingRemote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      fetch: missing.fetch,
    });
    await expect(missingRemote.read()).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  });

  it('propagates auth failures from reads and writes', async () => {
    const readAuth = createFetch(() => jsonResponse({}, 401));
    const readRemote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      gistId: 'gist-1',
      fetch: readAuth.fetch,
    });
    await expect(readRemote.read()).rejects.toMatchObject({ reason: 'auth' });

    const writeAuth = createFetch(() => jsonResponse({}, 401));
    const writeRemote = createGistRemote({
      token: 'secret',
      fileName: FILE_NAME,
      description: DESCRIPTION,
      fetch: writeAuth.fetch,
    });
    await expect(writeRemote.write({ a: 1 })).rejects.toMatchObject({
      reason: 'auth',
    });
  });

  it('recognizes Gist errors', () => {
    expect(isGistError(new GistError('network', 'offline'))).toBe(true);
    expect(isGistError(new Error('offline'))).toBe(false);
  });
});
