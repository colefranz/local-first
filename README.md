# @branz/local-first

Framework-agnostic primitives for local-first browser apps: typed IndexedDB storage, key-value settings, and backup transports.

The package contains mechanisms only. It has no app schemas, domain records, field names, merge rules, or secret policy. Apps supply schemas, codecs, reconciliation, and redaction through callbacks.

## Entry points

```ts
import { ... } from '@branz/local-first/storage';
import { ... } from '@branz/local-first/settings';
import { ... } from '@branz/local-first/backup';
```

## Storage

Define store shapes and optional record parsers, then read or write inside typed transactions.

```ts
import { createDatabase, defineDatabase } from '@branz/local-first/storage';

interface Note {
  id: string;
  text: string;
  updatedAt: string;
}

const database = createDatabase(
  defineDatabase<{ notes: Note }>({
    name: 'notes',
    version: 1,
    stores: {
      notes: {
        keyPath: 'id',
        indexes: [{ name: 'by_updated', keyPath: 'updatedAt' }],
      },
    },
  }),
  { onWrite: () => undefined },
);

await database.write(['notes'], (stores) =>
  stores.notes.put({
    id: '1',
    text: 'Hello',
    updatedAt: new Date().toISOString(),
  }),
);

const recent = await database.read(['notes'], (stores) =>
  stores.notes.getAllByIndex('by_updated'),
);
```

- `read(stores, work)` and `write(stores, work)` run one IndexedDB transaction; writes notify `onWrite` once after commit.
- Store handles support `get`, `getAll`, `getByIndex`, `getAllByIndex`, `add`, `put`, `delete`, `clear`, and `count`.
- A store's `parse` codec validates records on read.
- `readStores` and `replaceStores` export and replace declared stores transactionally.
- `database.clock` supplies `now`, monotonic `nextTimestamp`, and `createId`.
- Missing stores and indexes are created during upgrades; `upgrade` receives the raw upgrade context for custom migrations.

## Settings

```ts
import {
  createJsonSettings,
  createLocalStorageKeyValue,
} from '@branz/local-first/settings';

const settings = createJsonSettings({
  store: createLocalStorageKeyValue(),
  key: 'my-settings',
  fallback: { enabled: false },
  parse: (value) => value as { enabled: boolean },
});

settings.write({ enabled: true });
settings.read();
settings.clear();
```

- `KeyValueStore` is the minimal `get`/`set`/`remove` port.
- `createWebStorageKeyValue(storage)` adapts any `Storage`-like object and notifies subscribers on changes, including cross-tab `storage` events when available.
- `createLocalStorageKeyValue()` resolves `window.localStorage` lazily and is a no-op on the server.
- `createJsonSettings` parses stored JSON with a supplied parser and returns the fallback for missing or malformed values.

## Backup

```ts
import {
  createClipboardTransport,
  createFileSnapshotReader,
  createFileSnapshotWriter,
  createSnapshotEvents,
  createTransferCodec,
} from '@branz/local-first/backup';

const codec = createTransferCodec({ prefix: 'myapp1.' });

const reader = createFileSnapshotReader(file, { carriesSecrets: true });
const writer = createFileSnapshotWriter({
  filename: 'backup.json',
  carriesSecrets: true,
});
const transport = createClipboardTransport({ codec, carriesSecrets: true });
```

- `SnapshotReader` and `SnapshotWriter` move raw JSON; `carriesSecrets` is required so an app applies its own transport redaction policy explicitly.
- `createFileSnapshotReader`/`createFileSnapshotWriter` read and download JSON files.
- `createTransferCodec` encodes JSON as gzip + base64url with a configurable prefix and invalid-input message.
- `createClipboardTransport` composes a transfer-code codec with the clipboard.
- `createSnapshotEvents` provides awaited applied-event subscriptions.

Backup schema validation, normalization, merge/reconciliation, redaction, sync, and transport auth stay in the app.

See [INTEGRATION.md](./INTEGRATION.md) for the full app-wiring recipe and twig.log reference paths.
