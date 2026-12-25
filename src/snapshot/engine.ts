import {
  createSnapshotEvents,
  type SnapshotAppliedListener,
  type SnapshotEvents,
} from './events.js';
import type {
  SnapshotClock,
  SnapshotKeyPolicy,
  SnapshotStorageWriteOptions,
  SnapshotTransportCapability,
  SnapshotValidationContext,
} from './types.js';

export type SnapshotApplyArgs<TOptions> = [TOptions] extends [void]
  ? []
  : [options: TOptions];

export interface SnapshotEngine<TSnapshot, TStage, TOutcome, TEvent, TOptions> {
  exportLocal(): Promise<TSnapshot>;
  validate(value: unknown): TSnapshot;
  normalize(snapshot: TSnapshot): TSnapshot;
  equal(left: TSnapshot, right: TSnapshot): boolean;
  reconcile(local: TSnapshot, incoming: TSnapshot): TSnapshot;
  readonly keyPolicy: SnapshotKeyPolicy<TSnapshot>;
  stage(value: unknown): Promise<TStage>;
  apply(
    value: unknown,
    ...args: SnapshotApplyArgs<TOptions>
  ): Promise<TOutcome>;
  subscribe(listener: SnapshotAppliedListener<TEvent>): () => void;
}

export interface SnapshotEngineOptions<
  TSnapshot,
  TStage,
  TOptions,
  TOutcome,
  TEvent,
> {
  readonly clock: SnapshotClock;
  readonly validationCeiling?: () => Date;
  readonly parse: (
    value: unknown,
    context: SnapshotValidationContext,
  ) => TSnapshot;
  readonly normalize: (
    snapshot: TSnapshot,
    context: SnapshotValidationContext,
  ) => TSnapshot;
  readonly exportLocal: (exportedAt: string) => Promise<TSnapshot>;
  readonly equal: (left: TSnapshot, right: TSnapshot) => boolean;
  readonly reconcile: (local: TSnapshot, incoming: TSnapshot) => TSnapshot;
  readonly forTransport: (
    snapshot: TSnapshot,
    capability: SnapshotTransportCapability,
  ) => TSnapshot;
  readonly writeOrigin?: (options: TOptions) => SnapshotStorageWriteOptions['origin'];
  readonly replaceLocal: (
    snapshot: TSnapshot,
    options: SnapshotStorageWriteOptions,
  ) => Promise<void>;
  readonly stage: (snapshot: TSnapshot) => TStage | Promise<TStage>;
  readonly outcome: (
    snapshot: TSnapshot,
    options: TOptions,
  ) => TOutcome | Promise<TOutcome>;
  readonly event: (
    snapshot: TSnapshot,
    outcome: TOutcome,
    options: TOptions,
  ) => TEvent;
  readonly events?: SnapshotEvents<TEvent>;
}

export function createSnapshotEngine<
  TSnapshot,
  TStage,
  TOptions = void,
  TOutcome = void,
  TEvent = void,
>(
  options: SnapshotEngineOptions<TSnapshot, TStage, TOptions, TOutcome, TEvent>,
): SnapshotEngine<TSnapshot, TStage, TOutcome, TEvent, TOptions> {
  const events = options.events ?? createSnapshotEvents<TEvent>();

  function validationContext(): SnapshotValidationContext {
    return options.validationCeiling
      ? { now: options.validationCeiling() }
      : {};
  }

  function parseSnapshot(value: unknown): TSnapshot {
    const context = validationContext();
    return options.normalize(options.parse(value, context), context);
  }

  async function apply(
    value: unknown,
    ...args: SnapshotApplyArgs<TOptions>
  ): Promise<TOutcome> {
    const applyOptions = args[0] as TOptions;
    const snapshot = parseSnapshot(value);
    const origin = options.writeOrigin
      ? options.writeOrigin(applyOptions)
      : 'remote';

    await options.replaceLocal(snapshot, { origin });
    const outcome = await options.outcome(snapshot, applyOptions);
    try {
      await events.emit(options.event(snapshot, outcome, applyOptions));
    } catch {
      return outcome;
    }
    return outcome;
  }

  return {
    exportLocal() {
      return options.exportLocal(options.clock.nextTimestamp());
    },

    validate(value) {
      return options.parse(value, validationContext());
    },

    normalize(snapshot) {
      return options.normalize(snapshot, validationContext());
    },

    equal: options.equal,
    reconcile: options.reconcile,
    keyPolicy: {
      forTransport: (snapshot, capability) =>
        options.forTransport(snapshot, capability),
    },

    async stage(value) {
      return options.stage(parseSnapshot(value));
    },

    apply,
    subscribe: (listener) => events.subscribe(listener),
  };
}
