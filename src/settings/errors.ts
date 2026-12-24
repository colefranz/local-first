export type SettingsErrorReason =
  | 'storage-unavailable'
  | 'storage-read'
  | 'storage-write';

export interface SettingsErrorOptions extends ErrorOptions {
  readonly message?: string;
}

export class SettingsError extends Error {
  readonly reason: SettingsErrorReason;

  constructor(reason: SettingsErrorReason, options: SettingsErrorOptions = {}) {
    super(
      options.message ?? reason,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'SettingsError';
    this.reason = reason;
  }
}

export function isSettingsError(error: unknown): error is SettingsError {
  return error instanceof SettingsError;
}
