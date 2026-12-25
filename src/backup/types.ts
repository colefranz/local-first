import type { SnapshotTransportCapability } from '../snapshot/types.js';

export type { SnapshotTransportCapability } from '../snapshot/types.js';

export interface SnapshotReader extends SnapshotTransportCapability {
  readRaw(): Promise<unknown>;
}

export interface SnapshotWriter<
  T = unknown,
> extends SnapshotTransportCapability {
  writeRaw(snapshot: T): Promise<void>;
}

export interface SnapshotTransport<T = unknown>
  extends SnapshotReader, SnapshotWriter<T> {}
