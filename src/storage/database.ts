import { createClock, type Clock, type ClockOptions } from './clock.js';

export type StoreRecordMap = Record<string, unknown>;

export interface IndexSchema {
  readonly name: string;
  readonly keyPath: string | readonly string[];
  readonly unique?: boolean;
  readonly multiEntry?: boolean;
}

export interface StoreSchema<T = unknown> {
  readonly keyPath: string | readonly string[];
  readonly autoIncrement?: boolean;
  readonly indexes?: readonly IndexSchema[];
  readonly parse?: (value: unknown) => T;
}

export interface DatabaseDefinition<Stores extends StoreRecordMap> {
  readonly name: string;
  readonly version: number;
  readonly stores: {
    readonly [K in keyof Stores]: StoreSchema<Stores[K]>;
  };
  readonly upgrade?: (context: UpgradeContext<Stores>) => void;
}

export interface UpgradeContext<Stores extends StoreRecordMap> {
  readonly database: IDBDatabase;
  readonly transaction: IDBTransaction;
  readonly oldVersion: number;
  readonly newVersion: number;
  readonly stores: StoreHandles<Stores, keyof Stores>;
}

export interface IndexedDbDatabaseOptions extends ClockOptions {
  readonly onWrite?: () => void;
}

export interface ObjectStoreHandle<T> {
  get(key: IDBValidKey): Promise<T | null>;
  getAll(query?: IDBValidKey | IDBKeyRange | null): Promise<T[]>;
  getByIndex(
    indexName: string,
    query: IDBValidKey | IDBKeyRange,
  ): Promise<T | null>;
  getAllByIndex(
    indexName: string,
    query?: IDBValidKey | IDBKeyRange | null,
  ): Promise<T[]>;
  add(value: T): Promise<IDBValidKey>;
  put(value: T): Promise<IDBValidKey>;
  delete(key: IDBValidKey): Promise<void>;
  clear(): Promise<void>;
  count(query?: IDBValidKey | IDBKeyRange | null): Promise<number>;
}

export type StoreHandles<
  Stores extends StoreRecordMap,
  K extends keyof Stores,
> = {
  readonly [P in K]: ObjectStoreHandle<Stores[P]>;
};

export type StoreContents<
  Stores extends StoreRecordMap,
  K extends keyof Stores,
> = {
  readonly [P in K]: readonly Stores[P][];
};

export function defineDatabase<Stores extends StoreRecordMap>(
  definition: DatabaseDefinition<Stores>,
): DatabaseDefinition<Stores> {
  return definition;
}

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB request failed'));
    };
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
    };
  });
}

function toKeyPath(keyPath: string | readonly string[]): string | string[] {
  return typeof keyPath === 'string' ? keyPath : [...keyPath];
}

function parseRecord<T>(schema: StoreSchema<T>, value: unknown): T {
  return schema.parse ? schema.parse(value) : (value as T);
}

function createObjectStoreHandle<T>(
  store: IDBObjectStore,
  schema: StoreSchema<T>,
): ObjectStoreHandle<T> {
  return {
    async get(key) {
      const record = await requestToPromise<unknown>(store.get(key));
      return record === undefined ? null : parseRecord(schema, record);
    },

    async getAll(query) {
      const records = await requestToPromise<unknown[]>(
        query === undefined ? store.getAll() : store.getAll(query),
      );
      return records.map((record) => parseRecord(schema, record));
    },

    async getByIndex(indexName, query) {
      const record = await requestToPromise<unknown>(
        store.index(indexName).get(query),
      );
      return record === undefined ? null : parseRecord(schema, record);
    },

    async getAllByIndex(indexName, query) {
      const index = store.index(indexName);
      const records = await requestToPromise<unknown[]>(
        query === undefined || query === null
          ? index.getAll()
          : index.getAll(query),
      );
      return records.map((record) => parseRecord(schema, record));
    },

    add(value) {
      return requestToPromise(store.add(value));
    },

    put(value) {
      return requestToPromise(store.put(value));
    },

    async delete(key) {
      await requestToPromise(store.delete(key));
    },

    async clear() {
      await requestToPromise(store.clear());
    },

    count(query) {
      return requestToPromise(
        query === undefined || query === null
          ? store.count()
          : store.count(query),
      );
    },
  };
}

function storeNamesOf(stores: readonly PropertyKey[]): string[] {
  return [...new Set(stores.map(String))];
}

function createStoreHandles<
  Stores extends StoreRecordMap,
  K extends keyof Stores,
>(
  transaction: IDBTransaction,
  storeNames: readonly K[],
  definition: DatabaseDefinition<Stores>,
): StoreHandles<Stores, K> {
  const handles: Partial<Record<K, ObjectStoreHandle<Stores[K]>>> = {};

  for (const name of new Set(storeNames)) {
    handles[name] = createObjectStoreHandle(
      transaction.objectStore(String(name)),
      definition.stores[name],
    );
  }

  return handles as StoreHandles<Stores, K>;
}

function keyPathEquals(
  left: string | string[] | null,
  right: string | readonly string[],
): boolean {
  const expected = toKeyPath(right);
  if (Array.isArray(expected)) {
    return (
      Array.isArray(left) &&
      left.length === expected.length &&
      left.every((part, index) => part === expected[index])
    );
  }
  return left === expected;
}

function ensureSchema<Stores extends StoreRecordMap>(
  database: IDBDatabase,
  transaction: IDBTransaction,
  definition: DatabaseDefinition<Stores>,
): void {
  for (const [name, schema] of Object.entries(definition.stores) as [
    Extract<keyof Stores, string>,
    StoreSchema<Stores[Extract<keyof Stores, string>]>,
  ][]) {
    let store: IDBObjectStore;

    if (database.objectStoreNames.contains(name)) {
      store = transaction.objectStore(name);
    } else {
      store = database.createObjectStore(name, {
        keyPath: toKeyPath(schema.keyPath),
        autoIncrement: schema.autoIncrement ?? false,
      });
    }

    for (const index of schema.indexes ?? []) {
      if (store.indexNames.contains(index.name)) {
        continue;
      }
      store.createIndex(index.name, toKeyPath(index.keyPath), {
        unique: index.unique ?? false,
        multiEntry: index.multiEntry ?? false,
      });
    }
  }
}

function validateSchema<Stores extends StoreRecordMap>(
  database: IDBDatabase,
  transaction: IDBTransaction,
  definition: DatabaseDefinition<Stores>,
): void {
  for (const [name, schema] of Object.entries(definition.stores) as [
    Extract<keyof Stores, string>,
    StoreSchema<Stores[Extract<keyof Stores, string>]>,
  ][]) {
    if (!database.objectStoreNames.contains(name)) {
      throw new Error(
        `Database store "${name}" is missing after upgrade. Bump the database version and migrate it in upgrade().`,
      );
    }

    const store = transaction.objectStore(name);
    if (
      !keyPathEquals(store.keyPath, schema.keyPath) ||
      store.autoIncrement !== (schema.autoIncrement ?? false)
    ) {
      throw new Error(
        `Database store "${name}" does not match its definition. Bump the database version and migrate it in upgrade().`,
      );
    }

    for (const index of schema.indexes ?? []) {
      if (!store.indexNames.contains(index.name)) {
        throw new Error(
          `Index "${index.name}" on store "${name}" is missing after upgrade. Bump the database version and migrate it in upgrade().`,
        );
      }

      const existing = store.index(index.name);
      if (
        !keyPathEquals(existing.keyPath, index.keyPath) ||
        existing.unique !== (index.unique ?? false) ||
        existing.multiEntry !== (index.multiEntry ?? false)
      ) {
        throw new Error(
          `Index "${index.name}" on store "${name}" does not match its definition. Bump the database version and migrate it in upgrade().`,
        );
      }
    }
  }
}

export class IndexedDbDatabase<Stores extends StoreRecordMap> {
  readonly definition: DatabaseDefinition<Stores>;
  readonly clock: Clock;

  private readonly onWrite?: () => void;
  private databasePromise: Promise<IDBDatabase> | null = null;

  constructor(
    definition: DatabaseDefinition<Stores>,
    options: IndexedDbDatabaseOptions = {},
  ) {
    this.definition = definition;
    this.clock = createClock(options);
    this.onWrite = options.onWrite;
  }

  read<K extends keyof Stores, R>(
    stores: readonly K[],
    work: (stores: StoreHandles<Stores, K>) => R | Promise<R>,
  ): Promise<R> {
    return this.run(stores, 'readonly', work);
  }

  async write<K extends keyof Stores, R>(
    stores: readonly K[],
    work: (stores: StoreHandles<Stores, K>) => R | Promise<R>,
  ): Promise<R> {
    const result = await this.run(stores, 'readwrite', work);
    this.onWrite?.();
    return result;
  }

  readStores<K extends keyof Stores>(
    stores: readonly K[],
  ): Promise<StoreContents<Stores, K>> {
    return this.read(stores, async (handles) => {
      const entries = await Promise.all(
        [...new Set(stores)].map(async (name) => [
          name,
          await (
            handles[name] as ObjectStoreHandle<Stores[typeof name]>
          ).getAll(),
        ]),
      );
      return Object.fromEntries(entries) as StoreContents<Stores, K>;
    });
  }

  replaceStores<K extends keyof Stores>(
    stores: readonly K[],
    contents: StoreContents<Stores, K>,
  ): Promise<void> {
    return this.write(stores, async (handles) => {
      await Promise.all(
        [...new Set(stores)].map((name) =>
          (handles[name] as ObjectStoreHandle<Stores[typeof name]>).clear(),
        ),
      );
      await Promise.all(
        stores.flatMap((name) => {
          const handle = handles[name] as ObjectStoreHandle<
            Stores[typeof name]
          >;
          return contents[name].map((record) => handle.put(record));
        }),
      );
    });
  }

  async close(): Promise<void> {
    const current = this.databasePromise;
    this.databasePromise = null;
    if (!current) {
      return;
    }
    try {
      const database = await current;
      database.close();
    } catch {
      // Opening failed; there is no database handle to close.
    }
  }

  private async run<K extends keyof Stores, R>(
    stores: readonly K[],
    mode: IDBTransactionMode,
    work: (stores: StoreHandles<Stores, K>) => R | Promise<R>,
  ): Promise<R> {
    const database = await this.getDatabase();
    const transaction = database.transaction(storeNamesOf(stores), mode);
    const done = transactionDone(transaction);
    done.catch(() => undefined);

    try {
      const handles = createStoreHandles(transaction, stores, this.definition);
      const result = await work(handles);
      await done;
      return result;
    } catch (error) {
      this.abort(transaction);
      throw error;
    }
  }

  private abort(transaction: IDBTransaction): void {
    try {
      transaction.abort();
    } catch {
      return;
    }
  }

  private getDatabase(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      const opening = this.open();
      this.databasePromise = opening;
      opening.catch(() => {
        if (this.databasePromise === opening) {
          this.databasePromise = null;
        }
      });
    }
    return this.databasePromise;
  }

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(
        new Error('IndexedDB is not available in this environment.'),
      );
    }

    const definition = this.definition;
    let opening: Promise<IDBDatabase>;

    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(definition.name, definition.version);
      let upgradeError: unknown;

      request.onupgradeneeded = (event) => {
        const database = request.result;
        const transaction = request.transaction;
        if (!transaction) {
          return;
        }

        try {
          ensureSchema(database, transaction, definition);
          definition.upgrade?.({
            database,
            transaction,
            oldVersion: event.oldVersion,
            newVersion: event.newVersion ?? definition.version,
            stores: createStoreHandles(
              transaction,
              Object.keys(definition.stores) as (keyof Stores)[],
              definition,
            ),
          });
          validateSchema(database, transaction, definition);
        } catch (error) {
          upgradeError = error;
          throw error;
        }
      };

      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          if (this.databasePromise === opening) {
            this.databasePromise = null;
          }
        };
        resolve(database);
      };

      request.onerror = () => {
        reject(
          upgradeError ??
            request.error ??
            new Error('Failed to open IndexedDB'),
        );
      };
    });

    return opening;
  }
}

export function createDatabase<Stores extends StoreRecordMap>(
  definition: DatabaseDefinition<Stores>,
  options?: IndexedDbDatabaseOptions,
): IndexedDbDatabase<Stores> {
  return new IndexedDbDatabase(definition, options);
}
