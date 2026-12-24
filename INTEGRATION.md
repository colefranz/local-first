# Integrating `@branz/local-first`

Reference implementation: [twig.log](https://github.com/colefranz/twig.log) (`apps/web`). The app owns domain schemas, records, keys, merge rules, secret policy, and sync. The package owns storage/settings/backup mechanisms only.

## 1. Install and build order

Install from git at a tag or commit:

```json
"@branz/local-first": "git+https://github.com/colefranz/local-first.git#v0.1.0"
```

- Git installs run the package's `prepare` script (`npm run build`), so `dist` does not need to be committed.
- `npm ci` builds the git dependency automatically.
- In an app workspace, build any app contracts before the app and run app tests after install.
- Reference: twig.log's root `package.json`, `.github/workflows/deploy-pages.yml`, and `apps/web/playwright.config.ts`.

Keep the package free of React, Next, Zod, app names, store names, storage keys, error messages, and merge/secret policies.

## 2. Storage layer

### App-owned database definition

Define app records and their codecs in the app, then describe the physical schema with `defineDatabase`:

```ts
import { defineDatabase } from '@branz/local-first/storage';

type AppStores = { items: ItemRecord };

const definition = defineDatabase<AppStores>({
  name: 'my-app',
  version: 1,
  stores: {
    items: {
      keyPath: 'id',
      indexes: [{ name: 'by_updated', keyPath: 'updatedAt' }],
      parse: (value) => itemSchema.parse(value),
    },
  },
});
```

Reference: `apps/web/src/core/storage/indexed-db/database.ts`.

- Store names, key paths, indexes, and versions are the app's physical data contract.
- `parse` is optional; supply a Zod `schema.parse` (or any parser) to validate records on read. Parse failures reject the transaction.
- Wrap `new IndexedDbDatabase(definition, options)` in an app factory (twig.log: `createAppDatabase`) so tests can override `databaseName`, `now`, `createId`, and `onWrite`.
- `upgrade` runs after missing stores/indexes are auto-created and receives `{ database, transaction, oldVersion, newVersion, stores }` for custom migrations. After `upgrade`, the declared schema is validated; changing an existing store's key path, auto-increment flag, or index definition requires explicit delete/recreate migration logic in `upgrade`, otherwise the upgrade aborts with a schema conflict error.

### App-owned ports and store wrappers

Keep domain-shaped ports in the app (twig.log: `core/storage/ports.ts`) and wrap package store handles in small functions (twig.log: `core/storage/indexed-db/transactions.ts`):

```ts
const result = await database.read(['items'], async (stores) => {
  const item = await stores.items.get(id);
  const recent = await stores.items.getAllByIndex('by_updated');
  return { item, recent };
});

await database.write(['items'], async (stores) => {
  await stores.items.put(item);
});
```

- `read(stores, work)` and `write(stores, work)` each run one IndexedDB transaction. Request only the stores you use.
- Store handles: `get`, `getAll`, `getByIndex`, `getAllByIndex`, `add`, `put`, `delete`, `clear`, `count`.
- Index range queries accept `IDBKeyRange` (twig.log uses `IDBKeyRange.bound` for person/date ranges).
- Keep callbacks free of unrelated async work; IndexedDB transactions end when their requests complete.
- `onWrite` fires once after a committed write, never for reads or rolled-back writes.
- `database.clock` gives `now`, monotonic `nextTimestamp`, and `createId`; inject `now`/`createId` for deterministic tests.
- Compose stores in `createStorageFromDatabase` and expose `createIndexedDbStorage` for tests/adapters (twig.log: `core/storage/indexed-db/storage.ts`).

### Snapshot storage

Twig.log stores ledger records plus settings in one database and exposes `SnapshotStore.readAll`/`writeAll` (twig.log: `core/storage/indexed-db/snapshot-store.ts`). Use `database.read`/`write` with all relevant store handles when one atomic read/replace spans stores. For plain store sets without special settings coupling, `database.readStores(names)` and `database.replaceStores(names, contents)` are the generic helpers.

Twig.log's `writeAll` intentionally preserves the local Gemini key when an incoming snapshot omits it. That is app policy, not package behavior.

### Tests

- Import `fake-indexeddb/auto` in Vitest specs.
- Pin the physical schema against a fixture and verify transaction atomicity, indexes, ranges, key preservation, and `onWrite` behavior.
- Reference: `apps/web/src/core/storage/indexed-db/storage.spec.ts`, `v2-fixture.ts`, `lib/storage/indexed-db/indexed-db-storage-adapter.spec.ts`.

## 3. React/app runtime wiring

Create one runtime per app (twig.log: `lib/storage/indexed-db/indexed-db-storage-adapter.ts`):

1. Build one database via the app factory.
2. Build the app `Storage` over it.
3. Build the app `Snapshot` module over `{ storage }`.
4. Assemble the app-facing adapter/facade.

Pass `onWrite` into the database/runtime when local writes must notify another subsystem (twig.log: `SyncProvider` wires it to `syncEngine.markDirty()`).

`StorageProvider` (twig.log: `lib/storage/storage-context.tsx`):

- Creates the runtime once with `useState(() => createIndexedDbRuntime())`.
- Exposes adapter and snapshot contexts/hooks.
- Subscribes once to snapshot applied events to refresh cached secrets and call `queryClient.invalidateQueries()`.
- Hydrates any IndexedDB-backed secrets/settings once on mount.

Provider order in twig.log (`app/providers.tsx`): `QueryClientProvider` -> `SyncProvider` -> `ThemeProvider` -> `CssBaseline` + `ServiceWorkerRegistrar` + children. `SyncProvider` wraps `StorageProvider` and optional offline-queue provider.

## 4. Settings (`@branz/local-first/settings`)

Use device-local settings for non-backup configuration; keep backupable records in IndexedDB.

- `createLocalStorageKeyValue()` is the browser localStorage adapter (SSR-safe no-op). `createWebStorageKeyValue(storage)` adapts any `Storage`-like object and notifies same-storage subscribers plus cross-tab `storage` events.
- `createJsonSettings({ store, key, fallback, parse, serialize? })` reads/writes JSON with a parser; missing/malformed values return `fallback`. Keys and parsers belong to the app.
- Twig.log identity markers use `createLocalStorageKeyValue` directly (`core/identity/browser.ts`); identity keys/events are app-owned.
- Twig.log cloud connection metadata uses `createJsonSettings` + Zod schema + frozen default (`lib/sync/cloud-backup-settings.ts`).
- Twig.log GitHub token uses `createJsonSettings<StoredToken | null>` (`lib/sync/gist-auth.ts`).
- Legacy app-specific migrations (twig.log's `branz_gemini_api_key` move) stay in the app.

## 5. Backup and restore (`@branz/local-first/backup`)

### App-owned snapshot module

Define the app's snapshot wire shape/version and a Snapshot module (twig.log: `core/snapshot/snapshot.ts`) exposing:

- `exportLocal()`: read full local data and stamp `exportedAt` from the clock.
- `validate(raw)`: parse with the app snapshot schema; throw an app error on failure.
- `normalize(snapshot)`: repair/migrate old backups.
- `equal(a, b)`: compare only record versions, ignoring export timestamps/secrets.
- `keyPolicy.forTransport(snapshot, transport)`: strip app secret fields only when `transport.carriesSecrets === false`, without mutating the input.
- `stage(raw)`: validate + normalize and return data needed for confirmation UI.
- `replace(snapshot)`: user restore (`dirty: true`).
- `reconcile(local, remote)`: app merge policy (e.g., union by id/newest `updatedAt`, remap duplicate keys, tombstones win).
- `apply(snapshot, { dirty })`: normalize, transactional write, report outcome, emit awaited applied event.
- `subscribe(listener)`: use `createSnapshotEvents<AppliedEvent>()` from the package.

Session decision: the package intentionally has no merge helper. Reconciliation and secret policy are app logic.

### Transports are thin app wrappers

Keep app prefix/messages/capability in the app and delegate mechanics:

- `core/transports/transfer-code.ts`: `createTransferCodec({ prefix, invalidMessage })`.
- `core/transports/clipboard.ts`: `createClipboardTransport({ codec, clipboard, readError, emptyError, carriesSecrets: true })`.
- `core/transports/file.ts`: `createFileSnapshotReader(file, { invalidJsonMessage, carriesSecrets: true })` and `createFileSnapshotWriter({ filename, save, carriesSecrets: true })`; `carriesSecrets` is required.
- `core/transports/types.ts`: app-specific typing, e.g. `SnapshotWriter = RawSnapshotWriter<StorageSnapshot>`.
- `GistRawTransport`/fetch/auth remain app-owned and declare `carriesSecrets: false` (`core/transports/gist.ts`).
- Package `downloadTextFile` is reused by backup export and twig.log's Trends CSV export.

### Restore UI flow

Twig.log's reference flow:

1. Read raw payload from file/clipboard transport.
2. `snapshot.stage(raw)`; on failure show app message.
3. One confirm dialog (`RestoreSnapshotDialog`) showing staged counts.
4. `snapshot.replace(staged.snapshot)` via mutation.
5. Applied event refreshes secrets and invalidates React Query caches.
6. Files: `hooks/useSnapshotRestore.ts`, `components/DataBackupSection.tsx`, `components/TransferImportSection.tsx`, `components/RestoreSnapshotDialog.tsx`.

## 6. Optional cloud sync (app-owned)

Twig.log sync is orchestration only and lives outside the package:

- `core/sync/sync-engine.ts`: schedule/debounce/online retry, dirty generation, connection metadata, remote newer check.
- It calls the app Snapshot module for export/validate/reconcile/equal/key policy/apply and a raw transport for bytes.
- `onWrite` -> `markDirty()`; remote apply sets an `applyingRemote` guard so the resulting internal write does not mark dirty.
- User restores use `dirty: true`; remote applies use `dirty: false` to avoid upload loops.
- Connection settings/token use package settings adapters; GitHub API/auth stay app-owned.
- Reference: `core/sync/*`, `lib/sync/*`, `SyncProvider`.

A future boilerplate should leave sync out unless desired; the package has no sync/auth/Gist code.

## 7. Invariants and verification

- One snapshot contract and one merge rule per app; transports move bytes only.
- Transport capability (`carriesSecrets`) drives app redaction policy.
- Dirty semantics live at the Snapshot/Sync seam.
- Snapshot applied side effects happen once, through the applied-event subscription.
- Storage stays physical; record/domain semantics live in app core modules.
- Package stays domain-free.

Verification commands in twig.log:

```bash
npm test
npx tsc --noEmit -p apps/web/tsconfig.json
npm run lint -w web
npm run build
```
