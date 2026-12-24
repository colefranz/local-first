import { BackupError } from './errors.js';
import type { TransferCode } from './transfer-code.js';
import type { SnapshotTransport } from './types.js';

export interface ClipboardText {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}

export interface ClipboardTransportOptions<T = unknown> {
  readonly codec: TransferCode;
  readonly clipboard?: ClipboardText;
  readonly carriesSecrets: boolean;
  readonly readError: string;
  readonly emptyError: string;
  readonly unavailableError: string;
  readonly writeError: string;
}

function resolveClipboard(
  clipboard: ClipboardText | undefined,
  unavailableError: string,
): ClipboardText {
  const resolved =
    clipboard ??
    (typeof navigator === 'undefined' ? undefined : navigator.clipboard);
  if (
    !resolved ||
    typeof resolved.readText !== 'function' ||
    typeof resolved.writeText !== 'function'
  ) {
    throw new BackupError('clipboard-unavailable', unavailableError);
  }
  return resolved;
}

export function createClipboardTransport<T = unknown>(
  options: ClipboardTransportOptions<T>,
): SnapshotTransport<T> {
  return {
    carriesSecrets: options.carriesSecrets,

    async readRaw() {
      const clipboard = resolveClipboard(
        options.clipboard,
        options.unavailableError,
      );
      let source: string;
      try {
        source = await clipboard.readText();
      } catch (cause) {
        throw new BackupError('clipboard-read', options.readError, { cause });
      }
      if (!source.trim()) {
        throw new BackupError('clipboard-empty', options.emptyError);
      }
      return options.codec.decode(source);
    },

    async writeRaw(snapshot) {
      const clipboard = resolveClipboard(
        options.clipboard,
        options.unavailableError,
      );
      const code = await options.codec.encode(snapshot);
      try {
        await clipboard.writeText(code);
      } catch (cause) {
        throw new BackupError('clipboard-write', options.writeError, { cause });
      }
    },
  };
}
