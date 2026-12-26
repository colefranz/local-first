> [!WARNING]
> Slop warning - playing with agents.

# @branz/local-first

Framework-agnostic primitives for local-first browser apps: typed IndexedDB storage, key-value settings, snapshot lifecycle, and backup transports.

The package contains mechanisms only. It has no app schemas, domain records, field names, merge rules, or secret policy. Apps supply schemas, codecs, reconciliation, and redaction through callbacks.

## Install

Consume the tarball attached to the matching GitHub release; the tarball already contains the built `dist/`:

```json
"@branz/local-first": "https://github.com/colefranz/local-first/releases/download/v0.2.0/branz-local-first-0.2.0.tgz"
```

## Entry points

```ts
import { ... } from '@branz/local-first/storage';
import { ... } from '@branz/local-first/settings';
import { ... } from '@branz/local-first/snapshot';
import { ... } from '@branz/local-first/backup';
```

## Storage

Define store shapes and optional record parsers, then read or write inside typed transactions.

```ts
import { createDatabase, defineDatabase } from "@branz/local-first/storage";

interface Note {
  id: string;
  text: string;
  updatedAt: string;
}

const database = createDatabase(
  defineDatabase({
    name: "notes",
    version: 1,
    stores: {
      notes: {
        keyPath: "id",
        indexes: [{ name: "by_updated", keyPath: "updatedAt" }],
        parse: (value) => value as Note,
        validate: (value) => value as Note,
      },
    },
  }),
  {
    onWrite: ({ stores, origin }) => {
      console.log(stores, origin);
    },
  },
);

await database.write(["notes"], (stores) =>
  stores.notes.put({
    id: "1",
    text: "Hello",
    updatedAt: new Date().toISOString(),
  }),
);

const recent = await database.read(["notes"], (stores) =>
  stores.notes.getAllByIndex("by_updated"),
);
```

- `defineDatabase` infers store record types and index names from the definition; `getByIndex`/`getAllByIndex` reject unknown index names at compile time.
- `read(stores, work)` and `write(stores, work, options?)` run one IndexedDB transaction. `write` accepts `origin: 'local' | 'remote'` (default `'local'`) and `notify: false` to suppress write notifications.
- `onWrite` fires once after a committed write with `{ stores, origin }`, never for reads or rollbacks. Subscribe with the constructor option or `database.onWrite(listener)`; listener failures are isolated.
- Store handles support `get`, `getAll`, `getAllKeys`, `getByIndex`, `getAllByIndex`, `add`, `put`, `delete`, `clear`, and `count`; `delete` accepts `IDBValidKey | IDBKeyRange`.
- A store's `parse` codec validates records on read; `validate` validates/normalizes records before `add`, `put`, and `replaceStores`.
- `readStores` and `replaceStores` export and replace declared stores transactionally; `replaceStores` accepts the same write options.
- `database.clock` supplies `now`, monotonic `nextTimestamp`, and `createId`.
- Missing stores and indexes are created during upgrades; `upgrade` receives the raw upgrade context for custom migrations.
- Keep transaction callbacks free of unrelated async work. IndexedDB auto-commits when its requests finish, so awaiting timers or network work inside a callback can close the transaction; the package rejects with a clear error when a request runs on an inactive transaction.

## Settings

```ts
import {
  createJsonSettings,
  createLocalStorageKeyValue,
} from "@branz/local-first/settings";

const settings = createJsonSettings({
  store: createLocalStorageKeyValue(),
  key: "my-settings",
  fallback: { enabled: false },
  parse: (value) => value as { enabled: boolean },
});

settings.write({ enabled: true });
settings.read();
settings.clear();
```

- `KeyValueStore` is the minimal `get`/`set`/`remove` port.
- `createWebStorageKeyValue(storage)` adapts any `Storage`-like object, wraps read/write failures as `SettingsError` (`storage-read`/`storage-write` with `cause`), and notifies subscribers on successful changes, including cross-tab `storage` events when available.
- `createLocalStorageKeyValue(options?)` resolves `window.localStorage` lazily, reuses one adapter, and throws `SettingsError('storage-unavailable')` when storage is missing or blocked instead of silently no-oping. Pass `storage` to use an explicit `Storage`-like object.
- `createJsonSettings` parses stored JSON with a supplied parser and returns the fallback for missing or malformed values; storage failures propagate. When the store is subscribable, the returned settings expose `subscribe(listener)`.
- `SettingsError` carries a typed `reason` (`storage-unavailable`, `storage-read`, `storage-write`) and optional `cause`; use `isSettingsError` to narrow it. Apps supply user-facing messages.

## Snapshot

```ts
import { createSnapshotEngine } from "@branz/local-first/snapshot";

const snapshots = createSnapshotEngine({
  clock: storage.clock,
  parse: (value) => schema.parse(value),
  normalize: (snapshot) => snapshot,
  exportLocal: async (exportedAt) => ({ ...contents, version: 1, exportedAt }),
  equal: (left, right) => left.version === right.version,
  reconcile: (local, incoming) => local,
  forTransport: (snapshot, capability) => snapshot,
  replaceLocal: (snapshot, options) => saveLocalSnapshot(snapshot, options),
  stage: (snapshot) => ({ snapshot }),
  outcome: (snapshot) => ({ count: snapshot.items.length }),
  event: (snapshot, outcome) => ({ snapshot, outcome }),
});

const staged = await snapshots.stage(raw);
await snapshots.apply(raw);
```

- `createSnapshotEngine` owns export timestamping, validate/normalize orchestration, optional validation-ceiling context, staged parsing, apply write/outcome/event ordering, isolated applied-event notifications, and subscriptions.
- Apps supply schema parsing, wire shape and export/replace, equality, merge/reconcile, secret projection (`forTransport`), stage payload/counts/diff/warnings, apply outcome/event shape, and optional `writeOrigin` mapping (`'remote'` by default).
- `createSnapshotEvents` is exported from `@branz/local-first/snapshot` and re-exported from `@branz/local-first/backup`; listener failures are isolated and later listeners still run.

### Restore controller

```ts
import { createRestoreController } from "@branz/local-first/snapshot";

const restore = createRestoreController({
  snapshot: {
    stage: (value) => snapshots.stage(value),
    apply: (staged) => snapshots.apply(staged.snapshot),
  },
  messages: {
    stage: "This backup could not be read.",
    apply: "This backup could not be restored.",
    generic: "Something went wrong.",
    success: "Backup restored.",
  },
  errorMessage: (error, fallback) =>
    error instanceof AppError && error.message.trim().length > 0
      ? error.message
      : fallback,
});

restore.subscribe(render);
await restore.runStage(() => reader.readRaw(), {
  fallback: "This backup could not be read.",
  source: "Backup file",
});
const applied = await restore.apply();
```

- `createRestoreController` is a framework-agnostic restore state machine with `idle`/`staging`/`applying` states, staged payload, error/notice/source, stale-request protection, and subscriptions.
- `runStage(readRaw, options)` reads and stages the payload; `apply()` commits the staged restore and resolves `true` only on success, retaining the staged payload on failure for retry. `fail`, `reset`, and `dispose` cover export errors, cancellation, and unmount cleanup.
- Apps supply all messages and the error-to-message mapper (`errorMessage`); the package exports no default user-facing strings. React adapters stay in apps (boilerplate `hooks/useSnapshotRestore.ts`, twig.log `hooks/useSnapshotRestore.ts`).

## Backup

```ts
import {
  createClipboardTransport,
  createFileSnapshotReader,
  createFileSnapshotWriter,
  createSnapshotEvents,
  createTransferCodec,
} from "@branz/local-first/backup";

const codec = createTransferCodec({
  prefix: "myapp1.",
  invalidMessage: "This is not a valid transfer code.",
});

const reader = createFileSnapshotReader(file, {
  invalidJsonMessage: "This file is not valid JSON.",
  readErrorMessage: "The file could not be read.",
  carriesSecrets: true,
});
const writer = createFileSnapshotWriter({
  filename: "backup.json",
  writeErrorMessage: "The backup could not be saved.",
  carriesSecrets: true,
});
const transport = createClipboardTransport({
  codec,
  carriesSecrets: true,
  readError: "Couldn’t read the clipboard.",
  emptyError: "The clipboard is empty.",
  unavailableError: "Clipboard is not available.",
  writeError: "Couldn’t write to the clipboard.",
});
```

- `SnapshotReader` and `SnapshotWriter` move raw JSON; `carriesSecrets` is required so an app applies its own transport redaction policy explicitly.
- `createFileSnapshotReader`/`createFileSnapshotWriter` read and download JSON files.
- `createTransferCodec` encodes JSON as gzip + base64url with a configurable prefix and app-supplied invalid-input message.
- `createClipboardTransport` composes a transfer-code codec with the clipboard.
- `createSnapshotEvents` provides awaited applied-event subscriptions.
- Transport failures throw `BackupError` with a typed `reason` (`invalid-transfer-code`, `clipboard-*`, `file-read`, `invalid-json`, `file-write`), the app-supplied message, and the underlying `cause` when available. Apps supply all user-facing messages; the package exports no default message strings.

Backup schema validation, normalization, merge/reconciliation, redaction, sync, and transport auth stay in the app.

See [INTEGRATION.md](./INTEGRATION.md) for the full app-wiring recipe and twig.log reference paths.
