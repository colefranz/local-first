import { createClock, type Clock, type ClockOptions } from './clock.js';

export type StoreRecordMap = Record<string, unknown>;

export interface IndexSchema<Name extends string = string> {
  readonly name: Name;
  readonly keyPath: string | readonly string[];
  readonly unique?: boolean;
  readonly multiEntry?: boolean;
}

export interface StoreSchema<T = unknown, IndexName extends string = string> {
  readonly keyPath: string | readonly string[];
  readonly autoIncrement?: boolean;
  readonly indexes?: readonly IndexSchema<IndexName>[];
  readonly parse?: (value: unknown) => T;
  readonly validate?: (value: unknown) => T;
}

export type StoreSchemas = Record<string, StoreSchema<unknown, string>>;

export type StoreRecordOf<Schema> =
  Schema extends StoreSchema<infer T, string> ? T : never;

export type StoreIndexNames<Schema> =
  Schema extends { readonly indexes?: readonly { readonly name: infer Name }[] }
    ? Extract<Name, string>
    : never;

export type StoresOf<Schemas extends StoreSchemas> = {
  readonly [K in keyof Schemas]: StoreRecordOf<Schemas[K]>;
};

export type IndexesOf<Schemas extends StoreSchemas> = {
  readonly [K in keyof Schemas]: StoreIndexNames<Schemas[K]>;
};

export type StoreNames<Schemas extends StoreSchemas> = keyof Schemas & string;

export type SchemasOf<Definition> =
  Definition extends DatabaseDefinition<infer Schemas> ? Schemas : never;

export interface DatabaseDefinition<Schemas extends StoreSchemas> {
  readonly name: string;
  readonly version: number;
  readonly stores: Schemas;
  readonly upgrade?: (context: UpgradeContext<Schemas>) => void;
}

export interface UpgradeContext<Schemas extends StoreSchemas> {
  readonly database: IDBDatabase;
  readonly transaction: IDBTransaction;
  readonly oldVersion: number;
  readonly newVersion: number;
  readonly stores: StoreHandles<Schemas, StoreNames<Schemas>>;
}

export type WriteOrigin = 'local' | 'remote';

export interface WriteEvent<StoreName extends string = string> {
  readonly stores: readonly StoreName[];
  readonly origin: WriteOrigin;
}

export interface WriteOptions {
  readonly origin?: WriteOrigin;
  readonly notify?: boolean;
}

export interface IndexedDbDatabaseOptions<StoreName extends string = string>
  extends ClockOptions {
  readonly onWrite?: (event: WriteEvent<StoreName>) => void;
}

export interface ObjectStoreHandle<T, IndexName extends string = string> {
  get(key: IDBValidKey): Promise<T | null>;
  getAll(query?: IDBValidKey | IDBKeyRange | null): Promise<T[]>;
  getAllKeys(query?: IDBValidKey | IDBKeyRange | null): Promise<IDBValidKey[]>;
  getByIndex(
    indexName: IndexName,
    query: IDBValidKey | IDBKeyRange,
  ): Promise<T | null>;
  getAllByIndex(
    indexName: IndexName,
    query?: IDBValidKey | IDBKeyRange | null,
  ): Promise<T[]>;
  add(value: T): Promise<IDBValidKey>;
  put(value: T): Promise<IDBValidKey>;
  delete(key: IDBValidKey | IDBKeyRange): Promise<void>;
  clear(): Promise<void>;
  count(query?: IDBValidKey | IDBKeyRange | null): Promise<number>;
}

export type StoreHandles<
  Schemas extends StoreSchemas,
  K extends keyof Schemas,
> = {
  readonly [P in K]: ObjectStoreHandle<
    StoreRecordOf<Schemas[P]>,
    StoreIndexNames<Schemas[P]>
  >;
};

export type StoreContents<
  Schemas extends StoreSchemas,
  K extends keyof Schemas,
> = {
  readonly [P in K]: readonly StoreRecordOf<Schemas[P]>[];
};

export function defineDatabase<const Schemas extends StoreSchemas>(
  definition: DatabaseDefinition<Schemas>,
): DatabaseDefinition<Schemas> {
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

function validateRecord<T>(schema: StoreSchema<T>, value: T): T {
  return schema.validate ? schema.validate(value) : value;
}

function isTransactionInactiveError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { readonly name?: unknown }).name === 'TransactionInactiveError'
  );
}

function createObjectStoreHandle<T, IndexName extends string>(
  store: IDBObjectStore,
  schema: StoreSchema<T, IndexName>,
): ObjectStoreHandle<T, IndexName> {
  return {
    async get(key) {
      const record = await requestToPromise<unknown>(store.get(key));
      return record === undefined ? null : parseRecord(schema, record);
    },

    async getAll(query) {
      const records = await requestToPromise<unknown[]>(
        query === undefined || query === null
          ? store.getAll()
          : store.getAll(query),
      );
      return records.map((record) => parseRecord(schema, record));
    },

    getAllKeys(query) {
      return requestToPromise<IDBValidKey[]>(
        query === undefined || query === null
          ? store.getAllKeys()
          : store.getAllKeys(query),
      );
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
      return requestToPromise(store.add(validateRecord(schema, value)));
    },

    put(value) {
      return requestToPromise(store.put(validateRecord(schema, value)));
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
  Schemas extends StoreSchemas,
  K extends keyof Schemas,
>(
  transaction: IDBTransaction,
  storeNames: readonly K[],
  definition: DatabaseDefinition<Schemas>,
): StoreHandles<Schemas, K> {
  const handles: Partial<Record<K, ObjectStoreHandle<unknown, string>>> = {};

  for (const name of new Set(storeNames)) {
    handles[name] = createObjectStoreHandle(
      transaction.objectStore(String(name)),
      definition.stores[name] as StoreSchema<unknown, string>,
    );
  }

  return handles as StoreHandles<Schemas, K>;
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

function ensureSchema<Schemas extends StoreSchemas>(
  database: IDBDatabase,
  transaction: IDBTransaction,
  definition: DatabaseDefinition<Schemas>,
): void {
  for (const [name, schema] of Object.entries(definition.stores)) {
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

function validateSchema<Schemas extends StoreSchemas>(
  database: IDBDatabase,
  transaction: IDBTransaction,
  definition: DatabaseDefinition<Schemas>,
): void {
  for (const [name, schema] of Object.entries(definition.stores)) {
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

export class IndexedDbDatabase<Schemas extends StoreSchemas> {
  readonly definition: DatabaseDefinition<Schemas>;
  readonly clock: Clock;

  private readonly listeners = new Set<
    (event: WriteEvent<StoreNames<Schemas>>) => void
  >();
  private databasePromise: Promise<IDBDatabase> | null = null;

  constructor(
    definition: DatabaseDefinition<Schemas>,
    options: IndexedDbDatabaseOptions<StoreNames<Schemas>> = {},
  ) {
    this.definition = definition;
    this.clock = createClock(options);
    if (options.onWrite) {
      this.listeners.add(options.onWrite);
    }
  }

  onWrite(
    listener: (event: WriteEvent<StoreNames<Schemas>>) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  read<K extends keyof Schemas, R>(
    stores: readonly K[],
    work: (stores: StoreHandles<Schemas, K>) => R | Promise<R>,
  ): Promise<R> {
    return this.run(stores, 'readonly', work);
  }

  async write<K extends keyof Schemas, R>(
    stores: readonly K[],
    work: (stores: StoreHandles<Schemas, K>) => R | Promise<R>,
    options: WriteOptions = {},
  ): Promise<R> {
    const result = await this.run(stores, 'readwrite', work);
    if (options.notify !== false) {
      this.emitWrite({
        stores: storeNamesOf(stores),
        origin: options.origin ?? 'local',
      });
    }
    return result;
  }

  readStores<K extends keyof Schemas>(
    stores: readonly K[],
  ): Promise<StoreContents<Schemas, K>> {
    return this.read(stores, async (handles) => {
      const entries = await Promise.all(
        [...new Set(stores)].map(async (name) => [
          name,
          await handles[name].getAll(),
        ]),
      );
      return Object.fromEntries(entries) as StoreContents<Schemas, K>;
    });
  }

  replaceStores<K extends keyof Schemas>(
    stores: readonly K[],
    contents: StoreContents<Schemas, K>,
    options?: WriteOptions,
  ): Promise<void> {
    return this.write(
      stores,
      async (handles) => {
        await Promise.all(
          [...new Set(stores)].map((name) => handles[name].clear()),
        );
        await Promise.all(
          stores.flatMap((name) => {
            const handle = handles[name] as ObjectStoreHandle<
              StoreRecordOf<Schemas[K]>,
              StoreIndexNames<Schemas[K]>
            >;
            return contents[name].map((record) => handle.put(record));
          }),
        );
      },
      options,
    );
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

  private async run<K extends keyof Schemas, R>(
    stores: readonly K[],
    mode: IDBTransactionMode,
    work: (stores: StoreHandles<Schemas, K>) => R | Promise<R>,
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
      if (isTransactionInactiveError(error)) {
        throw new Error(
          'IndexedDB transaction is no longer active. Do not await unrelated async work inside read/write callbacks.',
          { cause: error },
        );
      }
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

  private emitWrite(event: WriteEvent<StoreNames<Schemas>>): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A failing listener must not prevent committed writes from resolving.
      }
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
              Object.keys(definition.stores) as StoreNames<Schemas>[],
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

export function createDatabase<const Schemas extends StoreSchemas>(
  definition: DatabaseDefinition<Schemas>,
  options?: IndexedDbDatabaseOptions<StoreNames<Schemas>>,
): IndexedDbDatabase<Schemas> {
  return new IndexedDbDatabase(definition, options);
}
