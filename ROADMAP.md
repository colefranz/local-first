# Hardening plan

Status: hardening complete and released as `0.2.0`. Consumed by twig.log and the boilerplate app. Boilerplate integration exposed API and boundary gaps; this plan closes them before calling the package stable.

## Goals

- Make `@branz/local-first` easy to install and adopt without app-specific workarounds.
- Keep the package schema-agnostic and domain-free.
- Validate changes against both twig.log and the boilerplate app.
- Remove glue that both apps had to reinvent.

## Non-goals

- Moving app domain schemas, merge rules, secret policy, credential persistence, UI, or auth flows into the package. (Sync orchestration and the optional Gist transport are package mechanisms as of `0.3.0`.)
- Adding React, Next.js, or Zod dependencies to the core package.

## 1. Distribution and repository hygiene

- [x] Add package CI (build, tests, typecheck) in this repository (`.github/workflows/ci.yml`).
- [x] Create release tag matching `package.json` version. Release `0.2.0` and asset `branz-local-first-0.2.0.tgz` are published.
- [x] Choose release channel: tagged GitHub release tarball (`branz-local-first-0.2.0.tgz`), not npm publish.
- [x] If staying on git dependencies temporarily, document the npm SSH→HTTPS rewriting workaround and commit-pin policy. Not applicable: consumers use the release tarball URL and CI git rewriting is removed.
- [x] Update boilerplate and twig.log from commit pins to the release version and remove `git config insteadOf` CI workarounds.
- [x] Add a minimal runnable example or verify the boilerplate's setup instructions against a clean clone. Clean-clone `npm ci` from the published `0.2.0` release tarball verified for boilerplate and twig.log.

## 2. Fix known defects

- [x] `createClipboardTransport.readRaw()` masks `unavailableError` because `resolveClipboard()` throws inside the `readRaw` try/catch. Preserve and test the unavailable error.
- [x] `downloadTextFile()` revokes the object URL synchronously after click; delay revocation for browser reliability. Reuse the package helper in boilerplate instead of its copy.
- [x] Make `IndexedDbDatabase.close()` deterministic (return a promise or close synchronously once open) so test teardown cannot race `deleteDatabase`.
- [x] Review `ensureSchema()` upgrade behavior when an existing index changes; detect/document conflicts or require explicit migration.
- [x] Add tests for these cases and for SSR/localStorage failures.
- [x] Make `carriesSecrets` required, or default to `false`, so redaction policy is explicit and safe by default.

## 3. Typed errors

- [x] Replace generic string-only errors with typed errors/reasons for transfer codes, clipboard, and file operations.
- [x] Let apps supply all user-facing messages rather than matching package message strings.
- [x] Add causes/reasons so apps can render their own errors without parsing strings.
- [x] Audit package defaults: `INTEGRATION.md` says error messages belong to apps, but the package currently exports generic English messages.

## 4. Storage API hardening

- [x] Type index names from the database definition so `getByIndex`/`getAllByIndex` reject unknown indexes at compile time.
- [x] Support `IDBKeyRange` in `delete` and consider `getAllKeys`/cursor or raw transaction escape hatches.
- [x] Add write validation support or a clear write codec path; today `parse` only validates reads and apps duplicate validation before `put`/`add`.
- [x] Redesign write notifications:
  - [x] Include store names and/or allow transaction origin (`local`/`remote`).
  - [x] Allow writes to suppress `onWrite` explicitly.
  - [x] Remove need for twig.log's `applyingRemote` guard and boilerplate's parallel `write-notifier.ts`.
- [x] Review handle/type ergonomics (`ObjectStoreHandle`, `StoreHandles`, `defineDatabase` vs `createDatabase`) to reduce casts in consumers.
- [x] Keep transaction callbacks free of unrelated async work; document/guard the IndexedDB auto-commit constraint.

## 5. Settings

- [x] Make localStorage availability/errors observable: `createLocalStorageKeyValue()` currently silently no-ops when storage is unavailable or throws.
- [x] Allow apps to surface storage-unavailable/write failures without bypassing the adapter with guarded storage wrappers.
- [x] Decide whether `JsonSettings` should expose change subscription/error handling. `JsonSettings` exposes `subscribe` when the store is subscribable; storage errors propagate, while malformed stored values return `fallback`.
- [x] Revisit localStorage adapter implementation: `createLocalStorageKeyValue` creates a new wrapper on each call and catches storage access errors by returning no-op.

## 6. Headless snapshot lifecycle

The largest remaining duplication: boilerplate `core/snapshot/snapshot.ts` (~385 lines) and twig.log `core/snapshot/snapshot.ts` (~408 lines) repeat export, validate, normalize, stage/diff, counts, apply, subscriptions, and validation ceiling.

- [x] Design an optional schema-agnostic snapshot engine (likely `@branz/local-first/snapshot`) parameterized by app callbacks for schema parse/normalize, storage read/replace, merge/reconcile, equality, and secret projection.
- [x] Keep merge/redaction policy and wire shape app-owned via callbacks; do not add twig.log-specific merge logic to the package.
- [x] Remove duplicated stage/diff/counts/apply/events scaffolding from both apps.
- [x] Keep `createSnapshotEvents` or absorb it into the new module; isolate listener failures consistently. `createSnapshotEvents` now lives in `@branz/local-first/snapshot`, is re-exported from `@branz/local-first/backup`, and isolates listener failures in `emit`.

## 7. App integration template

- [x] Decide whether headless restore state machine belongs in the package or stays in boilerplate. Moved to `@branz/local-first/snapshot` as `createRestoreController`; boilerplate and twig.log both use it. Apps supply messages and error mapping.
- [x] Keep React runtime/provider/query-invalidation patterns in boilerplate (or a separate optional package), not the core package. React hooks (`useSnapshotRestore`), providers, and Query invalidation remain app adapters.
- [x] Document the minimal setup path with working code; `INTEGRATION.md` now leads with a copy-paste storage/snapshot/restore/transports/settings recipe.
- [x] Ensure boilerplate does not duplicate package helpers (`downloadTextFile`, write notification, error mapping). `downloadTextFile` and write notifications reuse the package; app error mapping stays app-owned by design.

## 8. Downstream adoption and verification

- [x] Publish/tag new package version. Release `0.2.0` and asset `branz-local-first-0.2.0.tgz` are published.
- [x] Migrate twig.log and remove local workarounds; run full test, typecheck, lint, and production build.
- [x] Migrate boilerplate and remove workarounds; run full unit, e2e, lint, format, typecheck, and build checks.
- [x] Update both `ARCHITECTURE.md` files and package `README.md`/`INTEGRATION.md`.
- [x] Update `ROADMAP.md` checkboxes and record open decisions.

## Verification

Package repository:

```bash
npm test
npm run build
npm pack --dry-run
```

twig.log:

```bash
npm test
npx tsc --noEmit -p apps/web/tsconfig.json
npm run lint -w web
npm run build
```

boilerplate:

```bash
npm test
npm run lint -w web
npx tsc --noEmit -p apps/web/tsconfig.json
npm run format:check
npm run build
npm run test:e2e
```

## Open decisions

- Distribution: tagged GitHub release tarball at `0.2.0` (no npm publish); consumers pin the release URL and lockfile integrity.
- Snapshot boundary: `createSnapshotEngine` and `createRestoreController` live in `@branz/local-first/snapshot`; schemas, merge/secret policy, messages, and React wiring stay app-owned.
- Write notifications: `write` accepts `{ origin, notify }`; `onWrite` emits `{ stores, origin }`.
- Typed errors: `BackupError` and `SettingsError` use reason unions with `isBackupError`/`isSettingsError`; apps supply messages.
- Release timing: the `0.2.0` release tarball is published; both consumers passed clean-clone `npm ci` and full local verification before push.
