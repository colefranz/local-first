import { BackupError } from './errors.js';
import type { SnapshotReader, SnapshotWriter } from './types.js';

export type SaveTextFile = (
  filename: string,
  mimeType: string,
  contents: string,
) => void;

export function downloadTextFile(
  filename: string,
  mimeType: string,
  contents: string,
): void {
  const blob = new Blob([contents], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

export interface FileReaderOptions {
  readonly invalidJsonMessage: string;
  readonly readErrorMessage: string;
  readonly carriesSecrets: boolean;
}

export function createFileSnapshotReader(
  file: { text(): Promise<string> },
  options: FileReaderOptions,
): SnapshotReader {
  return {
    carriesSecrets: options.carriesSecrets,

    async readRaw() {
      let text: string;
      try {
        text = await file.text();
      } catch (cause) {
        throw new BackupError('file-read', options.readErrorMessage, { cause });
      }
      try {
        return JSON.parse(text) as unknown;
      } catch (cause) {
        throw new BackupError('invalid-json', options.invalidJsonMessage, {
          cause,
        });
      }
    },
  };
}

export interface FileWriterOptions<T = unknown> {
  readonly filename: string;
  readonly mimeType?: string;
  readonly save?: SaveTextFile;
  readonly stringify?: (snapshot: T) => string;
  readonly writeErrorMessage: string;
  readonly carriesSecrets: boolean;
}

export function createFileSnapshotWriter<T = unknown>(
  options: FileWriterOptions<T>,
): SnapshotWriter<T> {
  const {
    filename,
    mimeType = 'application/json',
    save = downloadTextFile,
    stringify = (snapshot: T) => JSON.stringify(snapshot, null, 2),
    writeErrorMessage,
    carriesSecrets,
  } = options;

  return {
    carriesSecrets,

    async writeRaw(snapshot) {
      try {
        save(filename, mimeType, stringify(snapshot));
      } catch (cause) {
        throw new BackupError('file-write', writeErrorMessage, { cause });
      }
    },
  };
}
