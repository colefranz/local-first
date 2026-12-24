import { describe, expect, it, vi } from 'vitest';
import {
  createClipboardTransport,
  createFileSnapshotReader,
  createFileSnapshotWriter,
  createSnapshotEvents,
  createTransferCodec,
  downloadTextFile,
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
    await expect(codec.decode('nothing to see here')).rejects.toThrow(
      'Invalid test code.',
    );
    await expect(codec.decode('test1.AAAA')).rejects.toThrow(
      'Invalid test code.',
    );
  });
});

describe('file transport', () => {
  const snapshot = { version: 1, items: [] };

  it('parses JSON files and reports invalid JSON', async () => {
    const valid = createFileSnapshotReader(
      { text: async () => JSON.stringify(snapshot) },
      { carriesSecrets: true },
    );
    expect(valid.carriesSecrets).toBe(true);
    await expect(valid.readRaw()).resolves.toEqual(snapshot);

    const invalid = createFileSnapshotReader(
      { text: async () => '{' },
      { invalidJsonMessage: 'Bad file.', carriesSecrets: false },
    );
    expect(invalid.carriesSecrets).toBe(false);
    await expect(invalid.readRaw()).rejects.toThrow('Bad file.');
  });

  it('writes pretty JSON through the supplied save function', async () => {
    const save = vi.fn();
    const writer = createFileSnapshotWriter({
      filename: 'backup.json',
      save,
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
  const codec = createTransferCodec({ prefix: 'test1.' });

  it('reads and writes transfer codes through the clipboard', async () => {
    let text = '';
    const transport = createClipboardTransport({
      codec,
      carriesSecrets: true,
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

  it('reports clipboard read and empty errors', async () => {
    const failing = createClipboardTransport({
      codec,
      carriesSecrets: false,
      readError: 'Read blocked.',
      clipboard: {
        readText: async () => {
          throw new Error('denied');
        },
        writeText: async () => undefined,
      },
    });
    expect(failing.carriesSecrets).toBe(false);
    await expect(failing.readRaw()).rejects.toThrow('Read blocked.');

    const empty = createClipboardTransport({
      codec,
      carriesSecrets: true,
      emptyError: 'Nothing copied.',
      clipboard: {
        readText: async () => '   ',
        writeText: async () => undefined,
      },
    });
    await expect(empty.readRaw()).rejects.toThrow('Nothing copied.');
  });

  it('preserves the unavailable error when clipboard access is missing', async () => {
    vi.stubGlobal('navigator', {});
    try {
      const transport = createClipboardTransport({
        codec,
        carriesSecrets: true,
        unavailableError: 'No clipboard here.',
      });

      await expect(transport.readRaw()).rejects.toThrow('No clipboard here.');
      await expect(transport.writeRaw({})).rejects.toThrow(
        'No clipboard here.',
      );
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
