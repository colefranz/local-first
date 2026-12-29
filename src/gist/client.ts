import { GistError } from './errors.js';

export const GITHUB_API_URL = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';
const GIST_PAGE_SIZE = 100;
const MAX_GIST_PAGES = 10;

export type FetchLike = typeof fetch;

export interface GistFile {
  readonly filename?: string;
  readonly content?: string;
  readonly truncated?: boolean;
  readonly raw_url?: string;
}

export interface Gist {
  readonly id: string;
  readonly files: Readonly<Record<string, GistFile | null>>;
}

export function resolveFetch(fetchOption?: FetchLike): FetchLike {
  if (fetchOption) {
    return fetchOption;
  }
  if (typeof globalThis.fetch !== 'function') {
    throw new GistError('network', 'Could not reach GitHub.');
  }
  return globalThis.fetch.bind(globalThis);
}

export function authHeaders(
  token: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    ...extra,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function fetchResponse(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (cause) {
    throw new GistError('network', 'Could not reach GitHub.', { cause });
  }
}

export function assertResponseOk(response: Response): void {
  if (response.ok) {
    return;
  }
  if (response.status === 401) {
    throw new GistError('auth', 'GitHub authentication failed.', {
      status: response.status,
    });
  }
  throw new GistError(
    'request',
    `GitHub request failed with status ${response.status}.`,
    { status: response.status },
  );
}

export async function readJsonResponse(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (cause) {
    throw new GistError('invalid-response', 'GitHub returned an invalid response.', {
      cause,
    });
  }
}

export function parseGist(value: unknown): Gist {
  if (!isRecord(value)) {
    throw new GistError('invalid-response', 'GitHub returned an invalid response.');
  }
  const id = value.id;
  const files = value.files;
  if (typeof id !== 'string' || id.length === 0 || !isRecord(files)) {
    throw new GistError('invalid-response', 'GitHub returned an invalid response.');
  }
  return { id, files: files as Record<string, GistFile | null> };
}

export async function requestGist(
  fetchImpl: FetchLike,
  token: string,
  gistId: string,
): Promise<Gist | null> {
  const response = await fetchResponse(
    fetchImpl,
    `${GITHUB_API_URL}/gists/${encodeURIComponent(gistId)}`,
    {
      method: 'GET',
      headers: authHeaders(token),
      cache: 'no-store',
    },
  );
  if (response.status === 404) {
    return null;
  }
  assertResponseOk(response);
  return parseGist(await readJsonResponse(response));
}

export async function findGistByFileName(
  fetchImpl: FetchLike,
  token: string,
  fileName: string,
): Promise<Gist | null> {
  for (let page = 1; page <= MAX_GIST_PAGES; page += 1) {
    const response = await fetchResponse(
      fetchImpl,
      `${GITHUB_API_URL}/gists?per_page=${GIST_PAGE_SIZE}&page=${page}`,
      {
        method: 'GET',
        headers: authHeaders(token),
        cache: 'no-store',
      },
    );
    assertResponseOk(response);
    const body = await readJsonResponse(response);
    if (!Array.isArray(body)) {
      throw new GistError('invalid-response', 'GitHub returned an invalid response.');
    }
    if (body.length === 0) {
      return null;
    }
    for (const item of body) {
      const gist = parseGist(item);
      if (gist.files[fileName]) {
        return gist;
      }
    }
    if (body.length < GIST_PAGE_SIZE) {
      return null;
    }
  }
  return null;
}

export function gistFile(
  gist: Gist,
  fileName: string,
): GistFile | null {
  const file = gist.files[fileName];
  if (!isRecord(file)) {
    return null;
  }
  return file as GistFile;
}

export async function readGistFile(
  fetchImpl: FetchLike,
  token: string,
  gist: Gist,
  fileName: string,
): Promise<{ readonly found: false } | { readonly found: true; readonly value: unknown }> {
  const file = gistFile(gist, fileName);
  if (!file) {
    return { found: false };
  }
  const inlineContent =
    file.truncated === true ? undefined : file.content;
  if (typeof inlineContent === 'string' && inlineContent.length > 0) {
    return { found: true, value: parseContent(inlineContent) };
  }
  if (typeof file.raw_url !== 'string' || file.raw_url.length === 0) {
    throw new GistError('invalid-response', 'GitHub returned an invalid response.');
  }
  const response = await fetchResponse(fetchImpl, file.raw_url, {
    method: 'GET',
    headers: authHeaders(token),
    cache: 'no-store',
  });
  assertResponseOk(response);
  let text: string;
  try {
    text = await response.text();
  } catch (cause) {
    throw new GistError('invalid-response', 'GitHub returned an invalid response.', {
      cause,
    });
  }
  return { found: true, value: parseContent(text) };
}

function parseContent(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch (cause) {
    throw new GistError('invalid-json', 'The Gist snapshot is not valid JSON.', {
      cause,
    });
  }
}

export async function createRemoteGist(
  fetchImpl: FetchLike,
  token: string,
  description: string,
  fileName: string,
  content: string,
): Promise<Gist> {
  const response = await fetchResponse(fetchImpl, `${GITHUB_API_URL}/gists`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      description,
      public: false,
      files: { [fileName]: { content } },
    }),
  });
  assertResponseOk(response);
  return parseGist(await readJsonResponse(response));
}

export async function updateRemoteGist(
  fetchImpl: FetchLike,
  token: string,
  gistId: string,
  fileName: string,
  content: string,
): Promise<Gist | null> {
  const response = await fetchResponse(
    fetchImpl,
    `${GITHUB_API_URL}/gists/${encodeURIComponent(gistId)}`,
    {
      method: 'PATCH',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        files: { [fileName]: { content } },
      }),
    },
  );
  if (response.status === 404) {
    return null;
  }
  assertResponseOk(response);
  return parseGist(await readJsonResponse(response));
}
