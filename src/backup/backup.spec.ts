import { describe, expect, it, vi } from 'vitest';
import {
  BackupError,
  createClipboardTransport,
  createFileSnapshotReader,
  createFileSnapshotWriter,
  createSnapshotEvents,
  createTransferCodec,
  downloadTextFile,
  isBackupError,
} from './index.js';

describe('transfer codec', () => {
  const codec = createTransferCodec({
    prefix: 'test1.',
    invalidMessage: 'Invalid test code.',
  });

  it('round-trips values through a compressed transfer code', async () => {
    const value = {
      version: 1,
      records: [{ id: '1', name: 'Banana', secret: 'hidden' }],
    };

    const encoded = await codec.encode(value);

    expect(encoded.startsWith('test1.')).toBe(true);
    expect(encoded).not.toContain('Banana');
    await expect(codec.decode(encoded)).resolves.toEqual(value);
  });

  it('rejects text that is not a valid transfer code', async () => {
    const wrongPrefix = await codec.decode('nothing to see here').catch(
      (error: unknown) => error,
    );
    expect(wrongPrefix).toBeInstanceOf(BackupError);
    expect(wrongPrefix).toMatchObject({
      reason: 'invalid-transfer-code',
      message: 'Invalid test code.',
    });

    const malformed = await codec.decode('test1.AAAA').catch(
      (error: unknown) => error,
    );
    expect(malformed).toBeInstanceOf(BackupError);
    expect(malformed).toMatchObject({
      reason: 'invalid-transfer-code',
      message: 'Invalid test code.',
    });
    expect(isBackupError(malformed)).toBe(true);
    expect((malformed as BackupError).cause).toBeDefined();
  });
});

describe('file transport', () => {
  const snapshot = { version: 1, items: [] };

  it('parses JSON files and reports invalid JSON', async () => {
    const valid = createFileSnapshotReader(
      { text: async () => JSON.stringify(snapshot) },
      {
        invalidJsonMessage: 'Bad JSON.',
        readErrorMessage: 'Bad read.',
        carriesSecrets: true,
      },
    );
    expect(valid.carriesSecrets).toBe(true);
    await expect(valid.readRaw()).resolves.toEqual(snapshot);

    const invalid = createFileSnapshotReader(
      { text: async () => '{' },
      {
        invalidJsonMessage: 'Bad file.',
        readErrorMessage: 'Bad read.',
        carriesSecrets: false,
      },
    );
    expect(invalid.carriesSecrets).toBe(false);
    await expect(invalid.readRaw()).rejects.toMatchObject({
      reason: 'invalid-json',
      message: 'Bad file.',
    });
  });

  it('wraps file read failures with a cause', async () => {
    const cause = new Error('blocked');
    const reader = createFileSnapshotReader(
      {
        text: async () => {
          throw cause;
        },
      },
      {
        invalidJsonMessage: 'Bad JSON.',
        readErrorMessage: 'Could not read.',
        carriesSecrets: true,
      },
    );

    await expect(reader.readRaw()).rejects.toMatchObject({
      reason: 'file-read',
      message: 'Could not read.',
      cause,
    });
  });

  it('writes pretty JSON through the supplied save function', async () => {
    const save = vi.fn();
    const writer = createFileSnapshotWriter({
      filename: 'backup.json',
      save,
      writeErrorMessage: 'Could not save.',
      carriesSecrets: true,
    });

    expect(writer.carriesSecrets).toBe(true);
    await writer.writeRaw(snapshot);

    expect(save).toHaveBeenCalledWith(
      'backup.json',
      'application/json',
      JSON.stringify(snapshot, null, 2),
    );
  });

  it('wraps save failures with a cause', async () => {
    const cause = new Error('disk full');
    const writer = createFileSnapshotWriter({
      filename: 'backup.json',
      save: () => {
        throw cause;
      },
      writeErrorMessage: 'Could not save.',
      carriesSecrets: true,
    });

    await expect(writer.writeRaw(snapshot)).rejects.toMatchObject({
      reason: 'file-write',
      message: 'Could not save.',
      cause,
    });
  });

  it('defers object URL revocation when downloading text', () => {
    vi.useFakeTimers();
    const link = {
      href: '',
      download: '',
      click: vi.fn(),
      remove: vi.fn(),
    };
    const appendChild = vi.fn();
    const createElement = vi.fn(() => link);
    vi.stubGlobal('document', { createElement, body: { appendChild } });
    const createObjectURL = vi.fn(() => 'blob:backup');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });

    try {
      downloadTextFile('backup.json', 'application/json', '{}');

      expect(createElement).toHaveBeenCalledWith('a');
      expect(link.href).toBe('blob:backup');
      expect(link.download).toBe('backup.json');
      expect(appendChild).toHaveBeenCalledWith(link);
      expect(link.click).toHaveBeenCalledOnce();
      expect(link.remove).toHaveBeenCalledOnce();
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.runAllTimers();

      expect(revokeObjectURL).toHaveBeenCalledWith('blob:backup');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('clipboard transport', () => {
  const codec = createTransferCodec({
    prefix: 'test1.',
    invalidMessage: 'Invalid test code.',
  });
  const messages = {
    readError: 'Read blocked.',
    emptyError: 'Nothing copied.',
    unavailableError: 'No clipboard here.',
    writeError: 'Write blocked.',
  };

  it('reads and writes transfer codes through the clipboard', async () => {
    let text = '';
    const transport = createClipboardTransport({
      codec,
      carriesSecrets: true,
      ...messages,
      clipboard: {
        readText: async () => text,
        writeText: async (value) => {
          text = value;
        },
      },
    });
    const snapshot = { version: 1, items: ['a'] };

    expect(transport.carriesSecrets).toBe(true);
    await transport.writeRaw(snapshot);
    expect(text.startsWith('test1.')).toBe(true);
    await expect(transport.readRaw()).resolves.toEqual(snapshot);
  });

  it('reports clipboard read, empty, and write errors with reasons', async () => {
    const readCause = new Error('denied');
    const failing = createClipboardTransport({
      codec,
      carriesSecrets: false,
      ...messages,
      clipboard: {
        readText: async () => {
          throw readCause;
        },
        writeText: async () => undefined,
      },
    });
    expect(failing.carriesSecrets).toBe(false);
    await expect(failing.readRaw()).rejects.toMatchObject({
      reason: 'clipboard-read',
      message: 'Read blocked.',
      cause: readCause,
    });

    const empty = createClipboardTransport({
      codec,
      carriesSecrets: true,
      ...messages,
      clipboard: {
        readText: async () => '   ',
        writeText: async () => undefined,
      },
    });
    await expect(empty.readRaw()).rejects.toMatchObject({
      reason: 'clipboard-empty',
      message: 'Nothing copied.',
    });

    const writeCause = new Error('denied');
    const writeFailing = createClipboardTransport({
      codec,
      carriesSecrets: true,
      ...messages,
      clipboard: {
        readText: async () => '',
        writeText: async () => {
          throw writeCause;
        },
      },
    });
    await expect(writeFailing.writeRaw({})).rejects.toMatchObject({
      reason: 'clipboard-write',
      message: 'Write blocked.',
      cause: writeCause,
    });
  });

  it('preserves the unavailable error when clipboard access is missing', async () => {
    vi.stubGlobal('navigator', {});
    try {
      const transport = createClipboardTransport({
        codec,
        carriesSecrets: true,
        ...messages,
      });

      await expect(transport.readRaw()).rejects.toMatchObject({
        reason: 'clipboard-unavailable',
        message: 'No clipboard here.',
      });
      await expect(transport.writeRaw({})).rejects.toMatchObject({
        reason: 'clipboard-unavailable',
        message: 'No clipboard here.',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('snapshot events', () => {
  it('awaits subscribers and stops notifying after unsubscribe', async () => {
    const events = createSnapshotEvents<{ count: number }>();
    const received: number[] = [];
    const unsubscribe = events.subscribe(async (event) => {
      await Promise.resolve();
      received.push(event.count);
    });

    await events.emit({ count: 1 });
    expect(received).toEqual([1]);

    unsubscribe();
    await events.emit({ count: 2 });
    expect(received).toEqual([1]);
  });
});
