export type GistErrorReason =
  | 'auth'
  | 'network'
  | 'request'
  | 'invalid-response'
  | 'invalid-json';

export interface GistErrorOptions {
  readonly status?: number | null;
  readonly cause?: unknown;
}

export class GistError extends Error {
  readonly reason: GistErrorReason;
  readonly status: number | null;
  readonly cause?: unknown;

  constructor(
    reason: GistErrorReason,
    message: string,
    options: GistErrorOptions = {},
  ) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'GistError';
    this.reason = reason;
    this.status = options.status ?? null;
    this.cause = options.cause;
  }
}

export function isGistError(error: unknown): error is GistError {
  return error instanceof GistError;
}
