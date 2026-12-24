import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  createDatabase,
  defineDatabase,
  type DatabaseDefinition,
  type IndexesOf,
  type StoresOf,
  type WriteEvent,
} from './index.js';

interface PersonRecord {
  id: string;
  name: string;
  group: string;
}

interface NoteRecord {
  id: string;
  text: string;
}

function databaseName(): string {
  return `local-first-storage-test-${crypto.randomUUID()}`;
}

function parseNote(value: unknown): NoteRecord {
  const record = value as NoteRecord;
  if (typeof record.text !== 'string') {
    throw new Error('Invalid note record');
  }
  return record;
}

function defineTestDatabase(name: string) {
  return defineDatabase({
    name,
    version: 1,
    stores: {
      people: {
        keyPath: 'id',
        indexes: [{ name: 'by_group', keyPath: 'group' }],
        parse: (value) => value as PersonRecord,
        validate: (value) => value as PersonRecord,
      },
      notes: {
        keyPath: 'id',
        parse: parseNote,
        validate: parseNote,
      },
    },
  });
}

type TestSchemas = ReturnType<typeof defineTestDatabase> extends DatabaseDefinition<
  infer Schemas
>
  ? Schemas
  : never;
type TestStores = StoresOf<TestSchemas>;
type TestIndexes = IndexesOf<TestSchemas>;

const validIndex: TestIndexes['people'] = 'by_group';
// @ts-expect-error unknown index name
const invalidIndex: TestIndexes['people'] = 'missing';
const personRecord: TestStores['people'] = {
  id: 'p1',
  name: 'Cole',
  group: 'a',
};
void validIndex;
void invalidIndex;
void personRecord;

describe('IndexedDbDatabase', () => {
  it('stores records, queries indexes, and parses reads with store codecs', async () => {
    const name = databaseName();
    const database = createDatabase(defineTestDatabase(name));

    await database.write(['people', 'notes'], async ({ people, notes }) => {
      await people.put({ id: 'p1', name: 'Cole', group: 'a' });
      await people.put({ id: 'p2', name: 'Sam', group: 'b' });
      await notes.put({ id: 'n1', text: 'hello' });
    });

    const reopened = createDatabase(defineTestDatabase(name));
    const result = await reopened.read(['people', 'notes'], async (stores) => ({
      person: await stores.people.get('p1'),
      missing: await stores.people.get('missing'),
      byIndex: await stores.people.getByIndex('by_group', 'b'),
      inGroup: await stores.people.getAllByIndex('by_group', 'a'),
      note: await stores.notes.get('n1'),
    }));

    expect(result.person).toEqual({ id: 'p1', name: 'Cole', group: 'a' });
    expect(result.missing).toBeNull();
    expect(result.byIndex).toEqual({ id: 'p2', name: 'Sam', group: 'b' });
    expect(result.inGroup).toEqual([{ id: 'p1', name: 'Cole', group: 'a' }]);
    expect(result.note).toEqual({ id: 'n1', text: 'hello' });
  });

  it('rolls back failed writes and notifies once per committed write', async () => {
    const onWrite = vi.fn();
    const database = createDatabase(defineTestDatabase(databaseName()), {
      onWrite,
    });

    await expect(
      database.write(['people', 'notes'], async ({ people, notes }) => {
        await people.put({ id: 'p1', name: 'Cole', group: 'a' });
        await notes.put({ id: 'n1', text: 'hello' });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    expect(
      await database.read(['people'], (stores) => stores.people.getAll()),
    ).toEqual([]);
    expect(onWrite).not.toHaveBeenCalled();

    await database.write(['people'], (stores) =>
      stores.people.put({ id: 'p2', name: 'Sam', group: 'b' }),
    );
    await database.read(['people'], (stores) => stores.people.getAll());

    expect(onWrite).toHaveBeenCalledOnce();
    expect(onWrite).toHaveBeenCalledWith({
      stores: ['people'],
      origin: 'local',
    });
  });

  it('emits write events with stores and origin and supports suppression', async () => {
    const events: WriteEvent[] = [];
    const database = createDatabase(defineTestDatabase(databaseName()));
    const unsubscribe = database.onWrite((event) => events.push(event));

    await database.write(['people'], (stores) =>
      stores.people.put({ id: 'p1', name: 'Cole', group: 'a' }),
    );
    await database.write(
      ['people', 'notes'],
      async ({ people, notes }) => {
        await people.put({ id: 'p2', name: 'Sam', group: 'b' });
        await notes.put({ id: 'n1', text: 'hello' });
      },
      { origin: 'remote' },
    );
    await database.write(
      ['people'],
      (stores) => stores.people.put({ id: 'p3', name: 'Ada', group: 'b' }),
      { notify: false },
    );
    await database.replaceStores(
      ['notes'],
      { notes: [] },
      { origin: 'remote' },
    );

    expect(events).toEqual([
      { stores: ['people'], origin: 'local' },
      { stores: ['people', 'notes'], origin: 'remote' },
      { stores: ['notes'], origin: 'remote' },
    ]);

    unsubscribe();
    await database.write(['people'], (stores) =>
      stores.people.put({ id: 'p4', name: 'Lin', group: 'c' }),
    );
    expect(events).toHaveLength(3);
  });

  it('isolates write listener failures', async () => {
    const database = createDatabase(defineTestDatabase(databaseName()), {
      onWrite: () => {
        throw new Error('listener failure');
      },
    });
    const sibling = vi.fn();
    database.onWrite(sibling);

    await expect(
      database.write(['people'], (stores) =>
        stores.people.put({ id: 'p1', name: 'Cole', group: 'a' }),
      ),
    ).resolves.toBeDefined();
    expect(sibling).toHaveBeenCalledOnce();
  });

  it('validates writes through the write codec', async () => {
    const database = createDatabase(defineTestDatabase(databaseName()));
    const onWrite = vi.fn();
    database.onWrite(onWrite);

    await expect(
      database.write(['notes'], (stores) =>
        stores.notes.put({ id: 'n1', text: 123 } as unknown as NoteRecord),
      ),
    ).rejects.toThrow('Invalid note record');
    expect(
      await database.read(['notes'], (stores) => stores.notes.getAll()),
    ).toEqual([]);
    expect(onWrite).not.toHaveBeenCalled();

    await database.write(['notes'], (stores) =>
      stores.notes.add({ id: 'n2', text: 'hello' }),
    );
    expect(
      await database.read(['notes'], (stores) => stores.notes.getAll()),
    ).toEqual([{ id: 'n2', text: 'hello' }]);
  });

  it('deletes by key range and lists keys', async () => {
    const database = createDatabase(defineTestDatabase(databaseName()));

    await database.write(['people'], async ({ people }) => {
      await people.put({ id: 'p1', name: 'Cole', group: 'a' });
      await people.put({ id: 'p2', name: 'Sam', group: 'b' });
      await people.put({ id: 'p3', name: 'Ada', group: 'b' });
    });

    expect(
      await database.read(['people'], (stores) => stores.people.getAllKeys()),
    ).toEqual(['p1', 'p2', 'p3']);
    expect(
      await database.read(['people'], (stores) =>
        stores.people.getAllKeys(IDBKeyRange.only('p2')),
      ),
    ).toEqual(['p2']);

    await database.write(['people'], (stores) =>
      stores.people.delete(IDBKeyRange.bound('p1', 'p2')),
    );
    expect(
      await database.read(['people'], (stores) => stores.people.getAllKeys()),
    ).toEqual(['p3']);
  });

  it('rejects work that awaits unrelated async work after the transaction ends', async () => {
    const database = createDatabase(defineTestDatabase(databaseName()));

    await expect(
      database.write(['people'], async (stores) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await stores.people.put({ id: 'p1', name: 'Cole', group: 'a' });
      }),
    ).rejects.toThrow('transaction is no longer active');
  });

  it('provides a monotonic clock and uuids', () => {
    const now = new Date('2026-12-24T12:00:00.000Z');
    const database = createDatabase(defineTestDatabase(databaseName()), {
      now: () => now,
    });

    const first = database.clock.nextTimestamp();
    const second = database.clock.nextTimestamp();
    const id = database.clock.createId();

    expect(database.clock.now()).toEqual(now);
    expect(first).toBe('2026-12-24T12:00:00.000Z');
    expect(second).toBe('2026-12-24T12:00:00.001Z');
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('reads and replaces declared stores in one transaction', async () => {
    const database = createDatabase(defineTestDatabase(databaseName()));
    const contents = {
      people: [{ id: 'p1', name: 'Cole', group: 'a' }],
      notes: [{ id: 'n1', text: 'hello' }],
    };

    await database.replaceStores(['people', 'notes'], contents);
    const first = await database.readStores(['people', 'notes']);
    expect(first).toEqual(contents);

    await database.replaceStores(['people', 'notes'], {
      people: [],
      notes: contents.notes,
    });
    const second = await database.readStores(['people', 'notes']);
    expect(second).toEqual({ people: [], notes: contents.notes });
  });

  it('creates missing stores and indexes when upgrading', async () => {
    const name = databaseName();

    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('people', { keyPath: 'id' });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });

    let upgradeOldVersion: number | null = null;
    let upgradeNewVersion: number | null = null;
    const definition = defineDatabase({
      name,
      version: 2,
      stores: {
        people: {
          keyPath: 'id',
          indexes: [{ name: 'by_group', keyPath: 'group' }],
          parse: (value) => value as PersonRecord,
        },
        notes: {
          keyPath: 'id',
          parse: parseNote,
        },
      },
      upgrade({ oldVersion, newVersion }) {
        upgradeOldVersion = oldVersion;
        upgradeNewVersion = newVersion;
      },
    });
    const database = createDatabase(definition);

    await database.write(['people', 'notes'], async ({ people, notes }) => {
      await people.put({ id: 'p1', name: 'Cole', group: 'a' });
      await notes.put({ id: 'n1', text: 'hello' });
    });
    const found = await database.read(['people'], (stores) =>
      stores.people.getByIndex('by_group', 'a'),
    );

    expect(upgradeOldVersion).toBe(1);
    expect(upgradeNewVersion).toBe(2);
    expect(found).toEqual({ id: 'p1', name: 'Cole', group: 'a' });
  });

  it('closes deterministically before deleting the database', async () => {
    const name = databaseName();
    const database = createDatabase(defineTestDatabase(name));

    await database.write(['people'], (stores) =>
      stores.people.put({ id: 'p1', name: 'Cole', group: 'a' }),
    );
    await database.close();

    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('delete was blocked'));
    });
  });

  it('rejects conflicting index definitions until upgrade migrates them', async () => {
    const name = databaseName();

    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('people', {
          keyPath: 'id',
        });
        store.createIndex('by_group', 'name');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });

    const conflicting = createDatabase(
      defineDatabase({
        name,
        version: 2,
        stores: {
          people: {
            keyPath: 'id',
            indexes: [{ name: 'by_group', keyPath: 'group' }],
            parse: (value) => value as PersonRecord,
          },
          notes: { keyPath: 'id', parse: parseNote },
        },
      }),
    );

    await expect(
      conflicting.read(['people'], (stores) => stores.people.getAll()),
    ).rejects.toThrow('does not match its definition');

    const migrated = createDatabase(
      defineDatabase({
        name,
        version: 3,
        stores: {
          people: {
            keyPath: 'id',
            indexes: [{ name: 'by_group', keyPath: 'group' }],
            parse: (value) => value as PersonRecord,
          },
          notes: { keyPath: 'id', parse: parseNote },
        },
        upgrade({ transaction }) {
          transaction.objectStore('people').deleteIndex('by_group');
          transaction
            .objectStore('people')
            .createIndex('by_group', 'group');
        },
      }),
    );

    await migrated.write(['people'], (stores) =>
      stores.people.put({ id: 'p1', name: 'Cole', group: 'a' }),
    );
    const found = await migrated.read(['people'], (stores) =>
      stores.people.getByIndex('by_group', 'a'),
    );
    expect(found).toEqual({ id: 'p1', name: 'Cole', group: 'a' });
    await migrated.close();
  });

  it('rejects with a clear error when IndexedDB is unavailable', async () => {
    const original = globalThis.indexedDB;
    vi.stubGlobal('indexedDB', undefined);

    try {
      const database = createDatabase(defineTestDatabase(databaseName()));
      await expect(database.read(['people'], () => undefined)).rejects.toThrow(
        'IndexedDB is not available',
      );
    } finally {
      vi.stubGlobal('indexedDB', original);
    }
  });
});
