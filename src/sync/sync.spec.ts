import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SnapshotTransportCapability } from '../snapshot/types.js';
import {
  createSnapshotSyncSession,
  type SnapshotSyncPort,
  type SnapshotSyncRemote,
} from './index.js';

interface FakeSnapshot {
  version: number;
  exportedAt: string;
  notes: string[];
  secret?: string;
}

function snapshot(
  notes: string[],
  secret?: string,
  exportedAt = '2026-01-01T00:00:00.000Z',
): FakeSnapshot {
  return {
    version: 1,
    exportedAt,
    notes,
    ...(secret !== undefined ? { secret } : {}),
  };
}

function parseSnapshot(value: unknown): FakeSnapshot {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid snapshot');
  }
  const candidate = value as Partial<FakeSnapshot>;
  if (
    candidate.version !== 1 ||
    typeof candidate.exportedAt !== 'string' ||
    !Array.isArray(candidate.notes) ||
    !candidate.notes.every((note) => typeof note === 'string')
  ) {
    throw new Error('Invalid snapshot');
  }
  if (candidate.secret !== undefined && typeof candidate.secret !== 'string') {
    throw new Error('Invalid snapshot');
  }
  return {
    version: 1,
    exportedAt: candidate.exportedAt,
    notes: [...candidate.notes],
    ...(candidate.secret !== undefined ? { secret: candidate.secret } : {}),
  };
}

function normalizeSnapshot(value: FakeSnapshot): FakeSnapshot {
  return { ...value, notes: [...value.notes].sort() };
}

function snapshotsEqual(left: FakeSnapshot, right: FakeSnapshot): boolean {
  return (
    left.version === right.version &&
    JSON.stringify(normalizeSnapshot(left).notes) ===
      JSON.stringify(normalizeSnapshot(right).notes) &&
    left.secret === right.secret
  );
}

function reconcileSnapshots(
  local: FakeSnapshot,
  remote: FakeSnapshot,
): FakeSnapshot {
  const secret = local.secret ?? remote.secret;
  return {
    version: 1,
    exportedAt:
      Date.parse(local.exportedAt) >= Date.parse(remote.exportedAt)
        ? local.exportedAt
        : remote.exportedAt,
    notes: [...new Set([...local.notes, ...remote.notes])].sort(),
    ...(secret !== undefined ? { secret } : {}),
  };
}

function projectForTransport(
  value: FakeSnapshot,
  capability: SnapshotTransportCapability,
): FakeSnapshot {
  if (capability.carriesSecrets) {
    return value;
  }
  const { secret: _secret, ...rest } = value;
  return rest;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
}

function createHarness(
  options: {
    readonly local?: FakeSnapshot;
    readonly remote?: FakeSnapshot | null;
    readonly carriesSecrets?: boolean;
    readonly debounceMs?: number;
  } = {},
) {
  let local = normalizeSnapshot(options.local ?? snapshot(['local']));
  let remoteValue: FakeSnapshot | null = options.remote ?? null;
  const writes: FakeSnapshot[] = [];
  const applied: FakeSnapshot[] = [];
  const read = vi.fn(async () => remoteValue);
  const write = vi.fn(async (value: FakeSnapshot) => {
    writes.push(value);
    remoteValue = value;
  });
  const port: SnapshotSyncPort<FakeSnapshot> = {
    exportLocal: async () => local,
    validate: (value) => parseSnapshot(value),
    normalize: (value) => normalizeSnapshot(value),
    equal: (left, right) => snapshotsEqual(left, right),
    reconcile: (left, right) => reconcileSnapshots(left, right),
    projectForTransport: (value, capability) =>
      projectForTransport(value, capability),
    applyRemote: async (value) => {
      applied.push(value);
      local = normalizeSnapshot(value);
    },
  };
  const remote: SnapshotSyncRemote<FakeSnapshot> = {
    carriesSecrets: options.carriesSecrets ?? false,
    read,
    write,
  };
  const session = createSnapshotSyncSession({
    snapshot: port,
    remote,
    debounceMs: options.debounceMs ?? 10,
  });

  return {
    session,
    read,
    write,
    writes,
    applied,
    getLocal: () => local,
    setLocal: (value: FakeSnapshot) => {
      local = normalizeSnapshot(value);
    },
    getRemote: () => remoteValue,
    setRemote: (value: FakeSnapshot | null) => {
      remoteValue = value;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('snapshot sync session', () => {
  it('writes local data when no remote exists', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['local'], 'local-secret'),
    });

    harness.session.start();
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.writes[0]).toEqual(snapshot(['local']));
    expect(harness.writes[0]).not.toHaveProperty('secret');
    expect(harness.applied).toHaveLength(0);
    expect(harness.session.getState()).toEqual({
      status: 'synced',
      hasPendingChanges: false,
      error: null,
    });
  });

  it('merges remote and local data, writes when needed, and applies remote data', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['local'], 'local-secret'),
      remote: snapshot(['remote'], 'remote-secret'),
    });

    harness.session.start();
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.writes[0]?.notes).toEqual(['local', 'remote']);
    expect(harness.writes[0]).not.toHaveProperty('secret');
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]?.notes).toEqual(['local', 'remote']);
    expect(harness.applied[0]?.secret).toBe('local-secret');
    expect(harness.getLocal().notes).toEqual(['local', 'remote']);
    expect(harness.session.getState().status).toBe('synced');
  });

  it('only pushes local changes after catch-up and never reads again', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['a']),
      remote: snapshot(['a']),
    });

    harness.session.start();
    await flush();
    expect(harness.read).toHaveBeenCalledTimes(1);
    expect(harness.write).not.toHaveBeenCalled();

    harness.setLocal(snapshot(['a', 'b']));
    harness.session.markLocalChange();
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.writes[0]?.notes).toEqual(['a', 'b']);
    expect(harness.read).toHaveBeenCalledTimes(1);
  });

  it('includes local writes made during catch-up and pushes them afterwards', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['local']),
      remote: snapshot(['remote']),
    });
    const writeGate = deferred<void>();
    harness.write.mockImplementationOnce(async (value) => {
      harness.writes.push(value);
      await writeGate.promise;
    });

    harness.session.start();
    await flush();
    expect(harness.write).toHaveBeenCalledTimes(1);

    harness.setLocal(snapshot(['local', 'late']));
    harness.session.markLocalChange();
    writeGate.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(harness.read).toHaveBeenCalledTimes(1);
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]?.notes).toEqual(['late', 'local', 'remote']);
    expect(harness.write).toHaveBeenCalledTimes(2);
    expect(harness.writes[1]?.notes).toEqual(['late', 'local', 'remote']);
    expect(harness.session.getState().hasPendingChanges).toBe(false);
  });

  it('coalesces local writes during a push into one follow-up push', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['a']),
      remote: snapshot(['a']),
    });

    harness.session.start();
    await flush();

    const writeGate = deferred<void>();
    harness.write.mockImplementationOnce(async () => {
      await writeGate.promise;
    });
    harness.setLocal(snapshot(['a', 'b']));
    harness.session.markLocalChange();
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(harness.write).toHaveBeenCalledTimes(1);

    harness.setLocal(snapshot(['a', 'b', 'c']));
    harness.session.markLocalChange();
    harness.setLocal(snapshot(['a', 'b', 'c', 'd']));
    harness.session.markLocalChange();
    writeGate.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(2);
    expect(harness.writes).toHaveLength(1);
    expect(harness.writes[0]?.notes).toEqual(['a', 'b', 'c', 'd']);
    expect(harness.session.getState()).toEqual({
      status: 'synced',
      hasPendingChanges: false,
      error: null,
    });
  });

  it('never writes after a read failure and retries catch-up', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['local']),
      remote: snapshot(['remote']),
    });
    harness.read.mockRejectedValueOnce(new Error('offline'));

    harness.session.start();
    await flush();

    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.applied).toHaveLength(0);
    expect(harness.session.getState().status).toBe('error');

    harness.session.retry();
    await flush();

    expect(harness.read).toHaveBeenCalledTimes(2);
    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.session.getState().status).toBe('synced');
  });

  it('rejects an invalid remote without writing or applying it', async () => {
    vi.useFakeTimers();
    const invalid = { bad: true } as unknown as FakeSnapshot;
    const harness = createHarness({
      local: snapshot(['local']),
      remote: invalid,
    });
    const localBefore = harness.getLocal();

    harness.session.start();
    await flush();

    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.applied).toHaveLength(0);
    expect(harness.getLocal()).toEqual(localBefore);
    expect(harness.session.getState().status).toBe('error');
    expect(harness.session.getState().error).toBeInstanceOf(Error);
  });

  it('retries a failed push without reading the remote again', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['a']),
      remote: snapshot(['a']),
    });

    harness.session.start();
    await flush();
    expect(harness.read).toHaveBeenCalledTimes(1);

    harness.write.mockRejectedValueOnce(new Error('offline'));
    harness.setLocal(snapshot(['a', 'b']));
    harness.session.markLocalChange();
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.session.getState()).toMatchObject({
      status: 'error',
      hasPendingChanges: true,
    });
    expect(harness.read).toHaveBeenCalledTimes(1);

    harness.session.retry();
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(2);
    expect(harness.read).toHaveBeenCalledTimes(1);
    expect(harness.session.getState()).toMatchObject({
      status: 'synced',
      hasPendingChanges: false,
      error: null,
    });
  });

  it('ignores transport-only differences and writes transport-projected data', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['a'], 'local-secret'),
      remote: snapshot(['a']),
      carriesSecrets: false,
    });

    harness.session.start();
    await flush();

    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.applied).toHaveLength(0);
    expect(harness.session.getState().status).toBe('synced');

    harness.setLocal(snapshot(['a', 'b'], 'local-secret'));
    harness.session.markLocalChange();
    await vi.advanceTimersByTimeAsync(10);
    await flush();

    expect(harness.write).toHaveBeenCalledTimes(1);
    expect(harness.writes[0]).toEqual(snapshot(['a', 'b']));
    expect(harness.writes[0]).not.toHaveProperty('secret');
  });

  it('treats retry as a no-op when healthy and ignores late results after dispose', async () => {
    vi.useFakeTimers();
    const healthy = createHarness({
      local: snapshot(['a']),
      remote: snapshot(['a']),
    });
    healthy.session.start();
    await flush();

    healthy.session.retry();
    await flush();
    expect(healthy.read).toHaveBeenCalledTimes(1);
    expect(healthy.write).not.toHaveBeenCalled();

    const readGate = deferred<FakeSnapshot | null>();
    const disposed = createHarness({
      local: snapshot(['local']),
      remote: snapshot(['remote']),
    });
    disposed.read.mockImplementationOnce(() => readGate.promise);
    disposed.session.start();
    expect(disposed.session.getState().status).toBe('catching-up');
    disposed.session.dispose();
    readGate.resolve(snapshot(['remote']));
    await flush();

    expect(disposed.write).not.toHaveBeenCalled();
    expect(disposed.applied).toHaveLength(0);
    expect(disposed.session.getState().status).toBe('catching-up');
  });

  it('suppresses a late push result after dispose', async () => {
    vi.useFakeTimers();
    const harness = createHarness({
      local: snapshot(['a']),
      remote: snapshot(['a']),
    });
    harness.session.start();
    await flush();

    const writeGate = deferred<void>();
    harness.write.mockImplementationOnce(async () => {
      await writeGate.promise;
    });
    harness.setLocal(snapshot(['a', 'b']));
    harness.session.markLocalChange();
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(harness.session.getState().status).toBe('syncing');

    harness.session.dispose();
    writeGate.resolve();
    await flush();

    expect(harness.session.getState().status).toBe('syncing');
    expect(harness.writes).toHaveLength(0);
    expect(harness.applied).toHaveLength(0);
  });
});
