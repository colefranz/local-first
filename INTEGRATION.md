# Integrating `@branz/local-first`

Minimal copy-paste setup for a local-first browser app. The app owns domain schemas, records, keys, messages, merge rules, secret policy, credential storage, and auth/UI flows. The package owns storage, settings, snapshot lifecycle, restore state, backup transport mechanisms, sync orchestration, and an optional Gist transport.

Reference implementations: [boilerplate](https://github.com/colefranz/boilerplate) and [twig.log](https://github.com/colefranz/twig.log).

## 1. Install and build order

Consume the tarball attached to the package's GitHub release tag:

```json
"@branz/local-first": "https://github.com/colefranz/local-first/releases/download/0.3.0/branz-local-first-0.3.0.tgz"
```

Use the matching release version in the URL when upgrading. The tarball already contains the built `dist/`.

In an app workspace, build any app contracts package before the app. Reference: `boilerplate` root `package.json`, `apps/web/package.json`, and `.github/workflows/deploy-pages.yml`.

Keep the package free of React, Next, Zod, app names, store names, storage keys, credential persistence, user-facing messages, and merge/secret policies.

## 2. Minimal setup

### 2.1 Define the database and storage

```ts
// storage.ts
import { createDatabase, defineDatabase } from "@branz/local-first/storage";

export interface Note {
  readonly id: string;
  readonly text: string;
  readonly updatedAt: string;
}

export const database = createDatabase(
  defineDatabase({
    name: "my-app",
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
);

await database.write(["notes"], (stores) =>
  stores.notes.put({
    id: crypto.randomUUID(),
    text: "Hello",
    updatedAt: new Date().toISOString(),
  }),
);
```

- Replace the `as Note` parsers with the app's schema parser (for example Zod `schema.parse`).
- `parse` validates reads; `validate` validates/normalizes writes for `add`, `put`, and `replaceStores`.
- `read(stores, work)` / `write(stores, work, options?)` run one IndexedDB transaction. `write` accepts `origin: 'local' | 'remote'` (default `'local'`) and `notify: false`.
- `onWrite` fires once after a committed write with `{ stores, origin }`; subscribe via `createDatabase(definition, { onWrite })` or `database.onWrite(listener)`.
- Do not await timers or network work inside transaction callbacks; IndexedDB auto-commits when requests finish.
- `database.clock` provides `now`, monotonic `nextTimestamp`, and `createId`.
- `database.readStores(names)` / `database.replaceStores(names, contents, options?)` export/replace declared stores atomically.

### 2.2 Define the app snapshot engine

```ts
// snapshot.ts
import { createSnapshotEngine } from "@branz/local-first/snapshot";
import { database, type Note } from "./storage";

export interface NoteSnapshot {
  readonly version: 1;
  readonly exportedAt: string;
  readonly notes: readonly Note[];
}

function parseSnapshot(value: unknown): NoteSnapshot {
  const candidate = value as Partial<NoteSnapshot> | null;
  if (
    !candidate ||
    candidate.version !== 1 ||
    typeof candidate.exportedAt !== "string" ||
    !Array.isArray(candidate.notes)
  ) {
    throw new Error("Invalid backup");
  }
  return candidate as NoteSnapshot;
}

export const snapshots = createSnapshotEngine({
  clock: database.clock,
  parse: parseSnapshot,
  normalize: (snapshot) => snapshot,
  exportLocal: async (exportedAt) => ({
    version: 1 as const,
    exportedAt,
    notes: (await database.readStores(["notes"])).notes,
  }),
  equal: (left, right) =>
    JSON.stringify(left.notes) === JSON.stringify(right.notes),
  reconcile: (_local, incoming) => incoming,
  forTransport: (snapshot) => snapshot,
  replaceLocal: (snapshot, { origin }) =>
    database.replaceStores(["notes"], { notes: snapshot.notes }, { origin }),
  stage: (snapshot) => ({ snapshot }),
  outcome: (snapshot) => ({ count: snapshot.notes.length }),
  event: (snapshot, outcome) => ({ snapshot, outcome }),
});
```

- The engine timestamps exports, parses/normalizes validation and staging, orders apply writes/outcomes/events, isolates applied-event listener failures, and exposes `subscribe`.
- `parse` and `normalize` replace the example check with the app's schema and migration/repair policy.
- `reconcile`, `forTransport` (secret projection), `stage` payload/counts/diff/warnings, `outcome`, and `event` are app-owned callbacks.
- `replaceLocal` receives `{ origin }`; map app apply options with `writeOrigin` when needed; it defaults to `'remote'`.
- `createSnapshotEvents` is available from `@branz/local-first/snapshot` and re-exported from `@branz/local-first/backup`.

### 2.3 Add the framework-agnostic restore controller

```ts
// restore-messages.ts
import type { RestoreMessages } from "@branz/local-first/snapshot";

export const RESTORE_MESSAGES: RestoreMessages = {
  stage: "This backup could not be read.",
  apply: "This backup could not be restored.",
  generic: "Something went wrong.",
  success: "Backup restored.",
};

export function restoreErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : fallback;
}
```

```ts
// restore.ts
import { createRestoreController } from "@branz/local-first/snapshot";
import { RESTORE_MESSAGES, restoreErrorMessage } from "./restore-messages";
import { snapshots } from "./snapshot";

export const restore = createRestoreController({
  snapshot: {
    stage: (value) => snapshots.stage(value),
    apply: (staged) => snapshots.apply(staged.snapshot),
  },
  messages: RESTORE_MESSAGES,
  errorMessage: restoreErrorMessage,
});
```

- `runStage(readRaw, options?)` reads and stages a payload, setting `busy: 'staging'`, error/notice/source transitions, and stale-request protection.
- `apply()` resolves `true` only after a successful commit; failures retain the staged snapshot and error for retry.
- `fail(error, fallback?)` surfaces non-restore errors while idle; `reset()` cancels/clears; `dispose()` invalidates pending work on unmount.
- The package exports no default user-facing messages. Replace `restoreErrorMessage` with mapping over the app's typed error codes so internal errors never leak.
- Keep React integration in the app: subscribe with `useSyncExternalStore`, create the controller per runtime with `useMemo`, and call `dispose()` on unmount.

### 2.4 Wire transports and UI

```ts
import { createFileSnapshotReader } from "@branz/local-first/backup";
import { restore } from "./restore";

export async function importFile(file: File): Promise<void> {
  const reader = createFileSnapshotReader(file, {
    invalidJsonMessage: "This file is not valid JSON.",
    readErrorMessage: "The backup file could not be read.",
    carriesSecrets: true,
  });

  await restore.runStage(() => reader.readRaw(), {
    fallback: "This backup could not be read.",
    source: "Backup file",
  });
}
```

- `createFileSnapshotReader` / `createFileSnapshotWriter` read and download JSON; `createTransferCodec({ prefix, invalidMessage })` and `createClipboardTransport({ codec, ...messages, carriesSecrets })` move transfer codes.
- `carriesSecrets` is required; declare capability per transport and strip secrets in the snapshot `forTransport` callback when `capability.carriesSecrets` is `false`.
- Transport failures throw `BackupError` with a typed `reason`, app-supplied message, and optional `cause`; map reasons to app error codes instead of parsing strings.
- Reuse package `downloadTextFile` for browser downloads.

### 2.5 Add device-local settings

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
```

- Keep non-backup configuration in `localStorage`; keep backupable records in IndexedDB.
- `createLocalStorageKeyValue` throws `SettingsError('storage-unavailable')` when storage is missing or blocked; catch `SettingsError` and map its `reason` to app messages.
- `createJsonSettings` returns fallback for missing/malformed values and propagates storage failures; subscribable stores expose `settings.subscribe(listener)`.

### 2.6 Add snapshot sync and an optional Gist remote

```ts
import type { StorageSnapshot } from "../contracts";
import {
  createSnapshotSyncSession,
  type SnapshotSyncPort,
} from "@branz/local-first/sync";
import {
  createGistRemote,
  verifyGistToken,
  type GistRemoteOptions,
} from "@branz/local-first/gist";
import { snapshots } from "./snapshot";

const port: SnapshotSyncPort<StorageSnapshot> = {
  exportLocal: () => snapshots.exportLocal(),
  validate: (value) => snapshots.validate(value),
  normalize: (value) => snapshots.normalize(value),
  equal: (left, right) => snapshots.equal(left, right),
  reconcile: (local, remote) => snapshots.reconcile(local, remote),
  projectForTransport: (value, capability) =>
    snapshots.keyPolicy.forTransport(value, capability),
  applyRemote: async (value) => {
    await snapshots.apply(value);
  },
};

const remoteOptions: GistRemoteOptions = {
  token: appOwnedConnection.token,
  fileName: "my-app-snapshot.json",
  description: "My app snapshot",
  gistId: appOwnedConnection.gistId,
  onGistId: (gistId) => appOwnedConnectionStore.saveGistId(gistId),
};

const sync = createSnapshotSyncSession({
  snapshot: port,
  remote: createGistRemote(remoteOptions),
});
sync.subscribe(renderSyncState);
sync.start();
```

- The app supplies the snapshot port: validation, normalization, equality, `reconcile(local, remote)`, transport projection, and remote-origin apply. The package session never inspects record shapes.
- `start()` performs one catch-up: read the remote, validate/normalize it, orient it through `carriesSecrets`, merge with local data, write only transport-visible differences, then apply merged data with `applyRemote`. After catch-up, only local-origin writes trigger debounced pushes.
- Failed catch-up never pushes. Failed pushes retain pending state and `retry()` retries only that push. `dispose()` invalidates late async results.
- `verifyGistToken` and `createGistRemote` take the token as a caller-supplied argument. The app owns token storage, connect/disconnect UI, online/retry wiring, and all user-facing messages; the package never reads browser storage or environment credentials.
- Store fresh installs of the package at the matching release version. Apps own React bindings, connection controllers, and any custom remote adapters.

## 3. App wiring checklist

1. Build one database, storage module, and snapshot engine per app runtime.
2. Expose them through one provider; create the restore controller per mounted flow with `useMemo` and dispose on unmount.
3. Subscribe once to snapshot applied events for cache invalidation and secret refresh.
4. Refresh caches on storage `onWrite` only when `event.origin === 'local'`.
5. Keep merge, normalization, secret projection, credential storage, sync controller wiring, and all user-facing messages in the app.
6. Keep app tests around schema fixtures, transaction atomicity, key preservation, `onWrite`, and restore/apply behavior; keep package mechanism tests in the package.

## 4. Optional cloud sync

`@branz/local-first/sync` owns catch-up-once, debounced push, retry, and pending-state mechanics. `@branz/local-first/gist` is an optional token-injected remote for GitHub Gists. Apps still own snapshot schemas, merge rules, secret policy, credential persistence, credential UI, messages, and the browser lifecycle that creates a session on startup and disposes it on unmount.

Remote-origin applies use the snapshot engine's remote write origin, so storage write listeners only forward `origin === 'local'` changes to the sync session and remote applies do not trigger upload loops.

## 5. Verification

Package repository:

```bash
npm test
npm run build
npm pack --dry-run
```

App repository (replace names with app workspace scripts):

```bash
npm test
npm run lint -w web
npx tsc --noEmit -p apps/web/tsconfig.json
npm run format:check
npm run build
```

Run the app's E2E suite when it has one (boilerplate: `npm run test:e2e`).
