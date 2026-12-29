import type { SnapshotTransportCapability } from '../snapshot/types.js';

export interface SnapshotSyncPort<TSnapshot> {
  exportLocal(): Promise<TSnapshot>;
  validate(value: unknown): TSnapshot;
  normalize(snapshot: TSnapshot): TSnapshot;
  equal(left: TSnapshot, right: TSnapshot): boolean;
  reconcile(local: TSnapshot, remote: TSnapshot): TSnapshot;
  projectForTransport(
    snapshot: TSnapshot,
    capability: SnapshotTransportCapability,
  ): TSnapshot;
  applyRemote(snapshot: TSnapshot): Promise<void>;
}

export interface SnapshotSyncRemote<TSnapshot> {
  readonly carriesSecrets: boolean;
  read(): Promise<unknown | null>;
  write(snapshot: TSnapshot): Promise<void>;
}

export type SnapshotSyncStatus =
  | 'idle'
  | 'catching-up'
  | 'syncing'
  | 'synced'
  | 'error';

export interface SnapshotSyncState {
  readonly status: SnapshotSyncStatus;
  readonly hasPendingChanges: boolean;
  readonly error: unknown;
}

export interface SnapshotSyncSession {
  start(): void;
  markLocalChange(): void;
  retry(): void;
  dispose(): void;
  getState(): SnapshotSyncState;
  subscribe(listener: () => void): () => void;
}

export interface SnapshotSyncSessionOptions<TSnapshot> {
  readonly snapshot: SnapshotSyncPort<TSnapshot>;
  readonly remote: SnapshotSyncRemote<TSnapshot>;
  readonly debounceMs?: number;
}

export const DEFAULT_SYNC_DEBOUNCE_MS = 500;
