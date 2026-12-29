import type { SnapshotTransportCapability } from '../snapshot/types.js';
import {
  DEFAULT_SYNC_DEBOUNCE_MS,
  type SnapshotSyncPort,
  type SnapshotSyncRemote,
  type SnapshotSyncSession,
  type SnapshotSyncSessionOptions,
  type SnapshotSyncState,
} from './types.js';

const INITIAL_STATE: SnapshotSyncState = Object.freeze({
  status: 'idle',
  hasPendingChanges: false,
  error: null,
});

export function createSnapshotSyncSession<TSnapshot>(
  options: SnapshotSyncSessionOptions<TSnapshot>,
): SnapshotSyncSession {
  const { snapshot, remote } = options;
  const debounceMs = Math.max(
    0,
    options.debounceMs ?? DEFAULT_SYNC_DEBOUNCE_MS,
  );
  const capability: SnapshotTransportCapability = {
    carriesSecrets: remote.carriesSecrets,
  };
  const listeners = new Set<() => void>();

  let state: SnapshotSyncState = INITIAL_STATE;
  let started = false;
  let live = false;
  let disposed = false;
  let running = false;
  let operationId = 0;
  let localVersion = 0;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;

  function publish(next: SnapshotSyncState): void {
    if (
      next.status === state.status &&
      next.hasPendingChanges === state.hasPendingChanges &&
      next.error === state.error
    ) {
      return;
    }
    state = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        continue;
      }
    }
  }

  function isCurrent(operation: number): boolean {
    return !disposed && operation === operationId;
  }

  function clearPushTimer(): void {
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
  }

  function project(value: TSnapshot): TSnapshot {
    return snapshot.projectForTransport(value, capability);
  }

  function schedulePush(delay = debounceMs): void {
    if (
      disposed ||
      !live ||
      running ||
      !state.hasPendingChanges ||
      pushTimer !== null
    ) {
      return;
    }
    pushTimer = setTimeout(() => {
      pushTimer = null;
      void runPush();
    }, delay);
  }

  async function runCatchUp(): Promise<void> {
    if (disposed || running) {
      return;
    }
    const operation = ++operationId;
    running = true;
    clearPushTimer();
    publish({ ...state, status: 'catching-up', error: null });

    try {
      const remoteRaw = await remote.read();
      if (!isCurrent(operation)) {
        return;
      }

      if (remoteRaw === null) {
        const local = await snapshot.exportLocal();
        if (!isCurrent(operation)) {
          return;
        }
        const payload = snapshot.validate(project(local));
        if (!isCurrent(operation)) {
          return;
        }
        await remote.write(payload);
        if (!isCurrent(operation)) {
          return;
        }
        live = true;
        publish({ ...state, status: 'synced', error: null });
        return;
      }

      const validatedRemote = snapshot.validate(remoteRaw);
      if (!isCurrent(operation)) {
        return;
      }
      const normalizedRemote = snapshot.normalize(validatedRemote);
      if (!isCurrent(operation)) {
        return;
      }
      const projectedRemote = project(normalizedRemote);
      if (!isCurrent(operation)) {
        return;
      }

      const local = await snapshot.exportLocal();
      if (!isCurrent(operation)) {
        return;
      }
      const merged = snapshot.reconcile(local, projectedRemote);
      if (!isCurrent(operation)) {
        return;
      }
      const normalizedMerged = snapshot.normalize(merged);
      if (!isCurrent(operation)) {
        return;
      }
      const projectedMerged = project(normalizedMerged);
      if (!isCurrent(operation)) {
        return;
      }
      const payload = snapshot.validate(projectedMerged);
      if (!isCurrent(operation)) {
        return;
      }
      if (!snapshot.equal(payload, projectedRemote)) {
        await remote.write(payload);
        if (!isCurrent(operation)) {
          return;
        }
      }

      const latestLocal = await snapshot.exportLocal();
      if (!isCurrent(operation)) {
        return;
      }
      const remerged = snapshot.reconcile(latestLocal, normalizedMerged);
      if (!isCurrent(operation)) {
        return;
      }
      const normalizedForApply = snapshot.normalize(remerged);
      if (!isCurrent(operation)) {
        return;
      }
      if (!snapshot.equal(latestLocal, normalizedForApply)) {
        await snapshot.applyRemote(normalizedForApply);
        if (!isCurrent(operation)) {
          return;
        }
      }

      live = true;
      publish({ ...state, status: 'synced', error: null });
    } catch (error) {
      if (!isCurrent(operation)) {
        return;
      }
      publish({ ...state, status: 'error', error });
    } finally {
      if (isCurrent(operation)) {
        running = false;
        if (live && state.hasPendingChanges) {
          schedulePush();
        }
      }
    }
  }

  async function runPush(): Promise<void> {
    if (disposed || running || !live) {
      return;
    }
    const operation = ++operationId;
    const versionAtStart = localVersion;
    running = true;
    clearPushTimer();
    publish({ ...state, status: 'syncing', error: null });

    try {
      const local = await snapshot.exportLocal();
      if (!isCurrent(operation)) {
        return;
      }
      const payload = snapshot.validate(project(local));
      if (!isCurrent(operation)) {
        return;
      }
      await remote.write(payload);
      if (!isCurrent(operation)) {
        return;
      }
      publish({
        ...state,
        status: 'synced',
        hasPendingChanges:
          localVersion === versionAtStart ? false : state.hasPendingChanges,
        error: null,
      });
    } catch (error) {
      if (!isCurrent(operation)) {
        return;
      }
      publish({ ...state, status: 'error', error });
    } finally {
      if (isCurrent(operation)) {
        running = false;
        if (state.error === null && live && state.hasPendingChanges) {
          schedulePush();
        }
      }
    }
  }

  function start(): void {
    if (started || disposed) {
      return;
    }
    started = true;
    void runCatchUp();
  }

  function markLocalChange(): void {
    if (disposed) {
      return;
    }
    localVersion += 1;
    if (!state.hasPendingChanges) {
      publish({ ...state, hasPendingChanges: true });
    }
    if (live && !running) {
      schedulePush();
    }
  }

  function retry(): void {
    if (disposed || running || state.status !== 'error') {
      return;
    }
    if (!live) {
      void runCatchUp();
      return;
    }
    void runPush();
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    operationId += 1;
    clearPushTimer();
    listeners.clear();
  }

  return {
    start,
    markLocalChange,
    retry,
    dispose,
    getState: () => state,
    subscribe(listener) {
      if (disposed) {
        return () => undefined;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
