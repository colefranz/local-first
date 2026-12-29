import {
  GITHUB_API_URL,
  assertResponseOk,
  authHeaders,
  createRemoteGist,
  fetchResponse,
  findGistByFileName,
  readGistFile,
  requestGist,
  resolveFetch,
  updateRemoteGist,
  type FetchLike,
  type Gist,
} from './client.js';
import { GistError } from './errors.js';

export interface VerifyGistTokenOptions {
  readonly fetch?: FetchLike;
}

export async function verifyGistToken(
  token: string,
  options: VerifyGistTokenOptions = {},
): Promise<void> {
  const fetchImpl = resolveFetch(options.fetch);
  const response = await fetchResponse(fetchImpl, `${GITHUB_API_URL}/user`, {
    method: 'GET',
    headers: authHeaders(token),
    cache: 'no-store',
  });
  assertResponseOk(response);
}

export interface GistRemoteOptions {
  readonly token: string;
  readonly fileName: string;
  readonly description: string;
  readonly gistId?: string | null;
  readonly onGistId?: (gistId: string) => void | Promise<void>;
  readonly fetch?: FetchLike;
}

export interface GistRemote {
  readonly carriesSecrets: false;
  read(): Promise<unknown | null>;
  write(snapshot: unknown): Promise<void>;
}

function initialGistId(gistId: string | null | undefined): string | null {
  return typeof gistId === 'string' && gistId.length > 0 ? gistId : null;
}

function unwrapContent(result: {
  readonly found: false;
} | {
  readonly found: true;
  readonly value: unknown;
}): { readonly found: false } | { readonly found: true; readonly value: unknown } {
  if (result.found && result.value === null) {
    throw new GistError(
      'invalid-response',
      'GitHub returned an invalid response.',
    );
  }
  return result;
}

export function createGistRemote(options: GistRemoteOptions): GistRemote {
  const { token, fileName, description, onGistId } = options;
  let knownGistId = initialGistId(options.gistId);

  async function rememberGistId(gistId: string): Promise<void> {
    knownGistId = gistId;
    if (onGistId) {
      await onGistId(gistId);
    }
  }

  async function readFromGist(
    fetchImpl: FetchLike,
    gist: Gist,
  ): Promise<{ readonly found: false } | { readonly found: true; readonly value: unknown }> {
    return unwrapContent(await readGistFile(fetchImpl, token, gist, fileName));
  }

  return {
    carriesSecrets: false,

    async read() {
      const fetchImpl = resolveFetch(options.fetch);
      if (knownGistId) {
        const existing = await requestGist(fetchImpl, token, knownGistId);
        if (existing) {
          const result = await readFromGist(fetchImpl, existing);
          if (result.found) {
            return result.value;
          }
        } else {
          knownGistId = null;
        }
      }

      const discovered = await findGistByFileName(fetchImpl, token, fileName);
      if (!discovered) {
        return null;
      }
      await rememberGistId(discovered.id);
      const result = await readFromGist(fetchImpl, discovered);
      if (!result.found) {
        throw new GistError(
          'invalid-response',
          'GitHub returned an invalid response.',
        );
      }
      return result.value;
    },

    async write(snapshot) {
      const fetchImpl = resolveFetch(options.fetch);
      const content = JSON.stringify(snapshot);
      if (knownGistId) {
        const updated = await updateRemoteGist(
          fetchImpl,
          token,
          knownGistId,
          fileName,
          content,
        );
        if (updated) {
          return;
        }
        knownGistId = null;
      }
      const created = await createRemoteGist(
        fetchImpl,
        token,
        description,
        fileName,
        content,
      );
      await rememberGistId(created.id);
    },
  };
}
