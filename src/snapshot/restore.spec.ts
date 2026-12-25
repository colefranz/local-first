import { describe, expect, it, vi } from 'vitest';
import {
  createRestoreController,
  INITIAL_RESTORE_STATE,
  type RestoreMessages,
} from './index.js';

interface StagedTestSnapshot {
  readonly snapshot: string;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FriendlyError extends Error {}

const messages: RestoreMessages = {
  stage: 'Stage fallback.',
  apply: 'Apply fallback.',
  generic: 'Generic fallback.',
  success: 'Restored.',
};

function createController(
  stageResult: StagedTestSnapshot = { snapshot: 'a' },
  applyResult: unknown = 'applied',
) {
  const stage = vi.fn<(value: unknown) => Promise<StagedTestSnapshot>>(
    async () => stageResult,
  );
  const apply = vi.fn<(staged: StagedTestSnapshot) => Promise<unknown>>(
    async () => applyResult,
  );
  const controller = createRestoreController<StagedTestSnapshot>({
    snapshot: { stage, apply },
    messages,
    errorMessage: (error, fallback) =>
      error instanceof FriendlyError && error.message.trim().length > 0
        ? error.message
        : fallback,
  });
  return { controller, stage, apply };
}

describe('restore controller', () => {
  it('stages, applies, and reports the staged source and success notice', async () => {
    const stageResult = { snapshot: 'a' };
    const { controller, stage, apply } = createController(stageResult);

    const run = controller.runStage(async () => 'raw', {
      source: 'Transfer code',
      successNotice: 'Transfer restored.',
    });
    expect(controller.getState()).toEqual({
      staged: null,
      busy: 'staging',
      error: null,
      notice: null,
      source: 'Transfer code',
    });

    await run;
    expect(stage).toHaveBeenCalledWith('raw');
    expect(controller.getState()).toEqual({
      staged: stageResult,
      busy: 'idle',
      error: null,
      notice: null,
      source: 'Transfer code',
    });

    await expect(controller.apply()).resolves.toBe(true);
    expect(apply).toHaveBeenCalledWith(stageResult);
    expect(controller.getState()).toEqual({
      staged: null,
      busy: 'idle',
      error: null,
      notice: 'Transfer restored.',
      source: null,
    });
  });

  it('ignores concurrent stage, apply, and reset while an operation is active', async () => {
    const applyDeferred = deferred<unknown>();
    const stageResult = { snapshot: 'a' };
    const stage = vi.fn(async (): Promise<StagedTestSnapshot> => stageResult);
    const apply = vi.fn(async () => applyDeferred.promise);
    const controller = createRestoreController<StagedTestSnapshot>({
      snapshot: { stage, apply },
      messages,
      errorMessage: (_error, fallback) => fallback,
    });

    const read = deferred<unknown>();
    const firstStage = controller.runStage(() => read.promise);
    const secondRead = vi.fn(async () => 'other');
    await controller.runStage(secondRead);
    expect(secondRead).not.toHaveBeenCalled();
    expect(controller.getState().busy).toBe('staging');

    read.resolve('raw');
    await firstStage;

    const firstApply = controller.apply();
    expect(controller.getState().busy).toBe('applying');
    await expect(controller.apply()).resolves.toBe(false);
    controller.reset();
    const stageDuringApply = controller.runStage(secondRead);
    await stageDuringApply;
    expect(stage).toHaveBeenCalledTimes(1);
    expect(secondRead).not.toHaveBeenCalled();

    applyDeferred.resolve('applied');
    await expect(firstApply).resolves.toBe(true);
    expect(controller.getState()).toEqual({
      staged: null,
      busy: 'idle',
      error: null,
      notice: 'Restored.',
      source: null,
    });
  });

  it('maps read and stage failures through the error mapper', async () => {
    const { controller, stage } = createController();

    await controller.runStage(
      async () => {
        throw new FriendlyError('Friendly read error');
      },
      { fallback: 'Could not read.' },
    );
    expect(stage).not.toHaveBeenCalled();
    expect(controller.getState().error).toBe('Friendly read error');
    expect(controller.getState().source).toBeNull();

    await controller.runStage(
      async () => {
        throw new Error('Internal detail');
      },
      { fallback: 'Could not read.' },
    );
    expect(controller.getState().error).toBe('Could not read.');

    stage.mockRejectedValueOnce(new FriendlyError('Friendly stage error'));
    await controller.runStage(async () => 'raw');
    expect(controller.getState()).toEqual({
      staged: null,
      busy: 'idle',
      error: 'Friendly stage error',
      notice: null,
      source: null,
    });
  });

  it('retains the staged snapshot on apply failure and allows retry', async () => {
    const stageResult = { snapshot: 'a' };
    const { controller, apply } = createController(stageResult);
    await controller.runStage(async () => 'raw', {
      source: 'Backup file',
      successNotice: 'Backup restored.',
    });

    apply.mockRejectedValueOnce(new FriendlyError('Retryable failure'));
    await expect(controller.apply()).resolves.toBe(false);
    expect(controller.getState()).toEqual({
      staged: stageResult,
      busy: 'idle',
      error: 'Retryable failure',
      notice: null,
      source: 'Backup file',
    });

    apply.mockRejectedValueOnce(new Error('Internal detail'));
    await expect(controller.apply()).resolves.toBe(false);
    expect(controller.getState()).toEqual({
      staged: stageResult,
      busy: 'idle',
      error: 'Apply fallback.',
      notice: null,
      source: 'Backup file',
    });

    apply.mockResolvedValueOnce('applied');
    await expect(controller.apply()).resolves.toBe(true);
    expect(controller.getState()).toEqual({
      staged: null,
      busy: 'idle',
      error: null,
      notice: 'Backup restored.',
      source: null,
    });
  });

  it('discards pending stages after reset and dispose', async () => {
    const { controller, stage } = createController();

    const resetRead = deferred<unknown>();
    const resetRun = controller.runStage(() => resetRead.promise);
    controller.reset();
    resetRead.resolve('raw');
    await resetRun;

    const disposeRead = deferred<unknown>();
    const disposeRun = controller.runStage(() => disposeRead.promise);
    controller.dispose();
    disposeRead.resolve('raw');
    await disposeRun;

    expect(stage).not.toHaveBeenCalled();
    expect(controller.getState()).toEqual(INITIAL_RESTORE_STATE);
  });

  it('fails only when idle without a staged snapshot and clears errors on next action', async () => {
    const stageResult = { snapshot: 'a' };
    const { controller } = createController(stageResult);

    controller.fail(new FriendlyError('Friendly failure'));
    expect(controller.getState().error).toBe('Friendly failure');

    await controller.runStage(async () => 'raw');
    expect(controller.getState().error).toBeNull();
    const stagedState = controller.getState();
    controller.fail(new FriendlyError('Late failure'));
    expect(controller.getState()).toBe(stagedState);
  });
});
