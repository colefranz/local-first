import type { TransferCode } from './transfer-code.js';
import type { SnapshotTransport } from './types.js';

export interface ClipboardText {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}

export const DEFAULT_CLIPBOARD_READ_ERROR =
  'Couldn’t read the clipboard. Allow clipboard access and try again.';

export const DEFAULT_CLIPBOARD_EMPTY_ERROR = 'The clipboard is empty.';

export const CLIPBOARD_UNAVAILABLE_ERROR = 'Clipboard is not available.';

export interface ClipboardTransportOptions<T = unknown> {
  readonly codec: TransferCode;
  readonly clipboard?: ClipboardText;
  readonly carriesSecrets?: boolean;
  readonly readError?: string;
  readonly emptyError?: string;
  readonly unavailableError?: string;
}

function resolveClipboard(
  clipboard: ClipboardText | undefined,
  unavailableError: string,
): ClipboardText {
  if (clipboard) {
    return clipboard;
  }
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    throw new Error(unavailableError);
  }
  return navigator.clipboard;
}

export function createClipboardTransport<T = unknown>(
  options: ClipboardTransportOptions<T>,
): SnapshotTransport<T> {
  const readError = options.readError ?? DEFAULT_CLIPBOARD_READ_ERROR;
  const emptyError = options.emptyError ?? DEFAULT_CLIPBOARD_EMPTY_ERROR;
  const unavailableError =
    options.unavailableError ?? CLIPBOARD_UNAVAILABLE_ERROR;

  return {
    carriesSecrets: options.carriesSecrets ?? true,

    async readRaw() {
      let source: string;
      try {
        source = await resolveClipboard(
          options.clipboard,
          unavailableError,
        ).readText();
      } catch {
        throw new Error(readError);
      }
      if (!source.trim()) {
        throw new Error(emptyError);
      }
      return options.codec.decode(source);
    },

    async writeRaw(snapshot) {
      const code = await options.codec.encode(snapshot);
      await resolveClipboard(options.clipboard, unavailableError).writeText(
        code,
      );
    },
  };
}
