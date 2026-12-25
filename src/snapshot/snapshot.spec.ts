import { describe, expect, it, vi } from 'vitest';
import {
  createSnapshotEngine,
  createSnapshotEvents,
  type SnapshotTransportCapability,
} from './index.js';

interface TestRecord {
  id: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface TestSnapshot {
  version: number;
  exportedAt: string;
  records: TestRecord[];
}

interface StagedSnapshot {
  snapshot: TestSnapshot;
  count: number;
}

interface ApplyOutcome {
  count: number;
  dirty: boolean;
}

interface AppliedEvent {
  snapshot: TestSnapshot;
  outcome: ApplyOutcome;
}

function record(id: string, updatedAt = '2026-12-01T09:00:00.000Z'): TestRecord {
  return { id, updatedAt, deletedAt: null };
}

function snapshot(records: TestRecord[]): TestSnapshot {
  return {
    version: 1,
    exportedAt: '2026-12-01T09:30:00.000Z',
    records,
  };
}

describe('snapshot engine', () => {
  it('runs export, validation, normalization, staging, and apply lifecycle', async () => {
    let stored: TestSnapshot = snapshot([record('a')]);
    const replaced: Array<{ snapshot: TestSnapshot; origin: string }> = [];
    const clock = { nextTimestamp: () => '2026-12-01T10:00:00.000Z' };
    const parse = vi.fn((value: unknown) => {
      const candidate = value as TestSnapshot;
      if (candidate.version !== 1) {
        throw new Error('Invalid snapshot');
      }
      return candidate;
    });
    const normalize = vi.fn((value: TestSnapshot) => ({
      ...value,
      records: [...value.records].sort((left, right) =>
        left.id.localeCompare(right.id),
      ),
    }));
    const engine = createSnapshotEngine<
      TestSnapshot,
      StagedSnapshot,
      { dirty: boolean },
      ApplyOutcome,
      AppliedEvent
    >({
      clock,
      parse,
      normalize,
      exportLocal: async (exportedAt) => ({
        version: 1,
        exportedAt,
        records: stored.records,
      }),
      equal: (left, right) =>
        JSON.stringify(left.records) === JSON.stringify(right.records),
      reconcile: (local, incoming) => ({
        version: 1,
        exportedAt: incoming.exportedAt,
        records: [...local.records, ...incoming.records],
      }),
      forTransport: (value, capability: SnapshotTransportCapability) =>
        capability.carriesSecrets
          ? value
          : { ...value, records: value.records.map(({ id }) => ({ id, updatedAt: '', deletedAt: null })) },
      writeOrigin: (options) => (options.dirty ? 'local' : 'remote'),
      replaceLocal: async (value, options) => {
        replaced.push({ snapshot: value, origin: options.origin });
        stored = value;
      },
      stage: (value) => ({
        snapshot: value,
        count: value.records.length,
      }),
      outcome: (value, options) => ({
        count: value.records.length,
        dirty: options.dirty,
      }),
      event: (value, outcome) => ({ snapshot: value, outcome }),
    });

    await expect(engine.exportLocal()).resolves.toEqual({
      version: 1,
      exportedAt: '2026-12-01T10:00:00.000Z',
      records: [record('a')],
    });
    expect(engine.validate(snapshot([record('b')]))).toEqual(
      snapshot([record('b')]),
    );
    expect(engine.normalize(snapshot([record('b'), record('a')]))).toEqual(
      snapshot([record('a'), record('b')]),
    );
    expect(parse).toHaveBeenCalled();
    expect(normalize).toHaveBeenCalled();

    const staged = await engine.stage(snapshot([record('b'), record('a')]));
    expect(staged).toEqual({
      snapshot: snapshot([record('a'), record('b')]),
      count: 2,
    });

    const events: AppliedEvent[] = [];
    engine.subscribe(async (event) => {
      await Promise.resolve();
      events.push(event);
    });

    const outcome = await engine.apply(snapshot([record('b')]), {
      dirty: true,
    });

    expect(outcome).toEqual({ count: 1, dirty: true });
    expect(replaced).toEqual([
      { snapshot: snapshot([record('b')]), origin: 'local' },
    ]);
    expect(stored).toEqual(snapshot([record('b')]));
    expect(events).toEqual([
      { snapshot: snapshot([record('b')]), outcome: { count: 1, dirty: true } },
    ]);
    expect(
      engine.equal(snapshot([record('a')]), snapshot([record('a')])),
    ).toBe(true);
    expect(engine.reconcile(snapshot([record('a')]), snapshot([record('b')])))
      .toMatchObject({ records: [record('a'), record('b')] });
    expect(
      engine.keyPolicy.forTransport(snapshot([record('a')]), {
        carriesSecrets: false,
      }),
    ).not.toEqual(snapshot([record('a')]));
  });

  it('uses the validation ceiling and defaults apply origin to remote', async () => {
    const contexts: Array<Date | undefined> = [];
    const origins: string[] = [];
    const engine = createSnapshotEngine<TestSnapshot, TestSnapshot>({
      clock: { nextTimestamp: () => '2026-12-01T10:00:00.000Z' },
      validationCeiling: () => new Date('2026-12-01T09:00:00.000Z'),
      parse: (value, context) => {
        contexts.push(context.now);
        return value as TestSnapshot;
      },
      normalize: (value, context) => {
        contexts.push(context.now);
        return value;
      },
      exportLocal: async () => snapshot([]),
      equal: () => true,
      reconcile: (_local, incoming) => incoming,
      forTransport: (value) => value,
      replaceLocal: async (_value, options) => {
        origins.push(options.origin);
      },
      stage: (value) => value,
      outcome: () => undefined,
      event: () => undefined,
    });

    engine.validate(snapshot([]));
    engine.normalize(snapshot([]));
    await engine.stage(snapshot([]));
    await engine.apply(snapshot([]));

    expect(contexts).toEqual([
      new Date('2026-12-01T09:00:00.000Z'),
      new Date('2026-12-01T09:00:00.000Z'),
      new Date('2026-12-01T09:00:00.000Z'),
      new Date('2026-12-01T09:00:00.000Z'),
      new Date('2026-12-01T09:00:00.000Z'),
      new Date('2026-12-01T09:00:00.000Z'),
    ]);
    expect(origins).toEqual(['remote']);
  });

  it('isolates listener failures and stops notifying after unsubscribe', async () => {
    const events = createSnapshotEvents<number>();
    const received: number[] = [];
    events.subscribe(() => {
      throw new Error('listener failed');
    });
    const unsubscribe = events.subscribe((value) => {
      received.push(value);
    });

    await events.emit(1);
    await events.emit(2);
    unsubscribe();
    await events.emit(3);

    expect(received).toEqual([1, 2]);
  });
});
