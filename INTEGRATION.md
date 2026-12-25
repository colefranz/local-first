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

const definition = defineDatabase({
  name: 'my-app',
  version: 1,
  stores: {
    items: {
      keyPath: 'id',
      indexes: [{ name: 'by_updated', keyPath: 'updatedAt' }],
      parse: (value) => itemSchema.parse(value),
      validate: (value) => itemSchema.parse(value),
    },
  },
});
```

Reference: `apps/web/src/core/storage/indexed-db/database.ts`.

- Store names, key paths, indexes, and versions are the app's physical data contract.
- `defineDatabase` infers record types from `parse`/`validate` return types and index names from the `indexes` arrays. `getByIndex`/`getAllByIndex` reject unknown index names at compile time.
- `parse` is optional; supply a Zod `schema.parse` (or any parser) to validate records on read. `validate` is optional; supply a parser to validate/normalize records before `add`, `put`, and `replaceStores`. Parse failures reject the transaction.
- Wrap `createDatabase(definition, options)` in an app factory (twig.log: `createAppDatabase`) so tests can override `databaseName`, `now`, `createId`, and `onWrite`.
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

- `read(stores, work)` and `write(stores, work, options?)` each run one IndexedDB transaction. Request only the stores you use.
- `write` options: `origin: 'local' | 'remote'` (default `'local'`) and `notify: false` to suppress write notifications. `replaceStores` accepts the same options.
- Store handles: `get`, `getAll`, `getAllKeys`, `getByIndex`, `getAllByIndex`, `add`, `put`, `delete`, `clear`, `count`.
- Index range queries and `delete` accept `IDBKeyRange` (twig.log uses `IDBKeyRange.bound` for person/date ranges).
- Keep callbacks free of unrelated async work; IndexedDB transactions end when their requests complete. Awaiting timers/network work can auto-commit the transaction; the package rejects with a clear error if a request runs on an inactive transaction.
- `onWrite` fires once after a committed write with `{ stores, origin }`, never for reads or rolled-back writes. Subscribe with the constructor option or `database.onWrite(listener)`; listener failures are isolated.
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

Pass `onWrite` into the database/runtime when local writes must notify another subsystem (twig.log: `SyncProvider` wires it to `syncEngine.markDirty()` only when `event.origin === 'local'`).

`StorageProvider` (twig.log: `lib/storage/storage-context.tsx`):

- Creates the runtime once with `useState(() => createIndexedDbRuntime())`.
- Exposes adapter and snapshot contexts/hooks.
- Subscribes once to snapshot applied events to refresh cached secrets and call `queryClient.invalidateQueries()`.
- Hydrates any IndexedDB-backed secrets/settings once on mount.

Provider order in twig.log (`app/providers.tsx`): `QueryClientProvider` -> `SyncProvider` -> `ThemeProvider` -> `CssBaseline` + `ServiceWorkerRegistrar` + children. `SyncProvider` wraps `StorageProvider` and optional offline-queue provider.

## 4. Settings (`@branz/local-first/settings`)

Use device-local settings for non-backup configuration; keep backupable records in IndexedDB.

- `createLocalStorageKeyValue(options?)` resolves `window.localStorage` lazily, reuses one adapter, and throws `SettingsError('storage-unavailable')` when storage is missing or blocked. Pass `storage` to use an explicit `Storage`-like object; do not wrap the adapter in app-specific guarded storage.
- `createWebStorageKeyValue(storage)` adapts any `Storage`-like object, wraps read/write failures as `SettingsError` (`storage-read`/`storage-write` with `cause`), and notifies same-storage subscribers plus cross-tab `storage` events on successful changes.
- `createJsonSettings({ store, key, fallback, parse, serialize? })` reads/writes JSON with a parser; missing/malformed values return `fallback`, while storage failures propagate. When `store` is a `SubscribableKeyValueStore`, the returned settings expose `subscribe(listener)`; plain stores return `JsonSettings` without `subscribe`. Keys and parsers belong to the app.
- `SettingsError` carries a typed `reason` (`storage-unavailable`, `storage-read`, `storage-write`) and optional `cause`; use `isSettingsError` to narrow it and map to app messages. The package supplies no default user-facing messages.
- Twig.log identity markers use `createLocalStorageKeyValue` directly (`core/identity/browser.ts`) and treat `SettingsError` as unavailable; identity keys/events are app-owned.
- Twig.log cloud connection metadata uses `createJsonSettings` + Zod schema + frozen default (`lib/sync/cloud-backup-settings.ts`); reads fall back when storage is unavailable, and the UI maps write failures to an app message.
- Twig.log GitHub token uses `createJsonSettings<StoredToken | null>` (`lib/sync/gist-auth.ts`) and catches `SettingsError` around optional token storage.
- Boilerplate settings use `createLocalStorageKeyValue({ storage })` directly and catch `SettingsError` in its settings store instead of maintaining a guarded storage wrapper.
- Legacy app-specific migrations (twig.log's `branz_gemini_api_key` move) stay in the app.

## 5. Backup and restore (`@branz/local-first/backup`)

### App-owned snapshot policy with package lifecycle

Build the Snapshot module with `createSnapshotEngine` from `@branz/local-first/snapshot` (boilerplate and twig.log: `core/snapshot/snapshot.ts`). The app owns the wire shape and policy callbacks; the engine owns lifecycle scaffolding:

- Engine: `exportLocal` timestamping via `clock.nextTimestamp()`, `validate`/`normalize` orchestration, optional `validationCeiling` context (`{ now }`), `stage` parsing, `apply` write → outcome → event → notification ordering, isolated applied-event listeners, and subscriptions.
- App callbacks: `parse` (schema parse + app error), `normalize`, `exportLocal(exportedAt)` wire shape, `replaceLocal(snapshot, { origin })`, `equal`, `reconcile`, `forTransport` secret projection, `stage` payload/counts/diff/warnings, `outcome`, `event`, and optional `writeOrigin` mapping (defaults to `'remote'`).
- Boilerplate uses `validationCeiling` with `storage.clock.nextTimestamp()`, remote-origin writes, item counts/changes/warnings, and `apply` for restore.
- Twig.log uses `writeOrigin` to map `{ dirty }` to `'local' | 'remote'`, extends `keyPolicy` with `hasKey`, and keeps its person/log/catalog merge and normalization policy in the app.
- `createSnapshotEvents` now lives in `@branz/local-first/snapshot` and is re-exported from `@branz/local-first/backup`; `emit` awaits listeners in order and isolates listener failures.

Session decision: the package intentionally has no merge helper. Reconciliation and secret policy are app logic.

### Transports are thin app wrappers

Keep app prefix/messages/capability in the app and delegate mechanics:

- `core/transports/transfer-code.ts`: `createTransferCodec({ prefix, invalidMessage })`.
- `core/transports/clipboard.ts`: `createClipboardTransport({ codec, clipboard, readError, emptyError, unavailableError, writeError, carriesSecrets: true })`.
- `core/transports/file.ts`: `createFileSnapshotReader(file, { invalidJsonMessage, readErrorMessage, carriesSecrets: true })` and `createFileSnapshotWriter({ filename, save, writeErrorMessage, carriesSecrets: true })`; `carriesSecrets` is required.
- `core/transports/types.ts`: app-specific typing, e.g. `SnapshotWriter = RawSnapshotWriter<StorageSnapshot>`.
- `GistRawTransport`/fetch/auth remain app-owned and declare `carriesSecrets: false` (`core/transports/gist.ts`).
- Package `downloadTextFile` is reused by backup export and twig.log's Trends CSV export.
- Transport failures throw `BackupError` with a typed `reason` and the app-supplied message. Map `reason` to app error codes/messages instead of matching message strings; use `isBackupError` or `instanceof BackupError`. The package supplies no default user-facing messages.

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
- `onWrite` -> `markDirty()` only for `origin === 'local'`; remote applies write with `origin: 'remote'`, so no `applyingRemote` guard is needed.
- User restores use `dirty: true` (local write); remote applies use `dirty: false` (remote write) to avoid upload loops.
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
