export type BackupErrorReason =
  | 'invalid-transfer-code'
  | 'clipboard-unavailable'
  | 'clipboard-read'
  | 'clipboard-empty'
  | 'clipboard-write'
  | 'file-read'
  | 'invalid-json'
  | 'file-write';

export class BackupError extends Error {
  readonly reason: BackupErrorReason;

  constructor(
    reason: BackupErrorReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BackupError';
    this.reason = reason;
  }
}

export function isBackupError(error: unknown): error is BackupError {
  return error instanceof BackupError;
}
