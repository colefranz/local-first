import { describe, expect, it, vi } from 'vitest';
import {
  createClipboardTransport,
  createFileSnapshotReader,
  createFileSnapshotWriter,
  createSnapshotEvents,
  createTransferCodec,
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
    const valid = createFileSnapshotReader({
      text: async () => JSON.stringify(snapshot),
    });
    expect(valid.carriesSecrets).toBe(true);
    await expect(valid.readRaw()).resolves.toEqual(snapshot);

    const invalid = createFileSnapshotReader(
      { text: async () => '{' },
      { invalidJsonMessage: 'Bad file.' },
    );
    await expect(invalid.readRaw()).rejects.toThrow('Bad file.');
  });

  it('writes pretty JSON through the supplied save function', async () => {
    const save = vi.fn();
    const writer = createFileSnapshotWriter({
      filename: 'backup.json',
      save,
    });

    expect(writer.carriesSecrets).toBe(true);
    await writer.writeRaw(snapshot);

    expect(save).toHaveBeenCalledWith(
      'backup.json',
      'application/json',
      JSON.stringify(snapshot, null, 2),
    );
  });
});

describe('clipboard transport', () => {
  const codec = createTransferCodec({ prefix: 'test1.' });

  it('reads and writes transfer codes through the clipboard', async () => {
    let text = '';
    const transport = createClipboardTransport({
      codec,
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
      readError: 'Read blocked.',
      clipboard: {
        readText: async () => {
          throw new Error('denied');
        },
        writeText: async () => undefined,
      },
    });
    await expect(failing.readRaw()).rejects.toThrow('Read blocked.');

    const empty = createClipboardTransport({
      codec,
      emptyError: 'Nothing copied.',
      clipboard: {
        readText: async () => '   ',
        writeText: async () => undefined,
      },
    });
    await expect(empty.readRaw()).rejects.toThrow('Nothing copied.');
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
