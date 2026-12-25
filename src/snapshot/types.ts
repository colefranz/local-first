export interface SnapshotTransportCapability {
  readonly carriesSecrets: boolean;
}

export interface SnapshotValidationContext {
  readonly now?: Date;
}

export interface SnapshotClock {
  nextTimestamp(): string;
}

export type SnapshotWriteOrigin = 'local' | 'remote';

export interface SnapshotStorageWriteOptions {
  readonly origin: SnapshotWriteOrigin;
}

export interface SnapshotKeyPolicy<TSnapshot> {
  forTransport(
    snapshot: TSnapshot,
    capability: SnapshotTransportCapability,
  ): TSnapshot;
}
