import type { SnapshotReader, SnapshotWriter } from './types.js';

export const DEFAULT_INVALID_JSON_MESSAGE = 'This file is not valid JSON.';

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
  readonly invalidJsonMessage?: string;
  readonly carriesSecrets: boolean;
}

export function createFileSnapshotReader(
  file: { text(): Promise<string> },
  options: FileReaderOptions,
): SnapshotReader {
  const invalidJsonMessage =
    options.invalidJsonMessage ?? DEFAULT_INVALID_JSON_MESSAGE;

  return {
    carriesSecrets: options.carriesSecrets,

    async readRaw() {
      const text = await file.text();
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(invalidJsonMessage);
      }
    },
  };
}

export interface FileWriterOptions<T = unknown> {
  readonly filename: string;
  readonly mimeType?: string;
  readonly save?: SaveTextFile;
  readonly stringify?: (snapshot: T) => string;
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
    carriesSecrets,
  } = options;

  return {
    carriesSecrets,

    async writeRaw(snapshot) {
      save(filename, mimeType, stringify(snapshot));
    },
  };
}
