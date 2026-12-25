export type RestoreBusyState = 'idle' | 'staging' | 'applying';

export interface RestoreStageOptions {
  readonly fallback?: string;
  readonly successNotice?: string;
  readonly source?: string;
}

export interface RestoreState<TStage> {
  readonly staged: TStage | null;
  readonly busy: RestoreBusyState;
  readonly error: string | null;
  readonly notice: string | null;
  readonly source: string | null;
}

export const INITIAL_RESTORE_STATE: RestoreState<never> = {
  staged: null,
  busy: 'idle',
  error: null,
  notice: null,
  source: null,
};

export interface RestoreSnapshotPort<TStage> {
  stage(value: unknown): Promise<TStage>;
  apply(staged: TStage): Promise<unknown>;
}

export interface RestoreMessages {
  readonly stage: string;
  readonly apply: string;
  readonly generic: string;
  readonly success: string;
}

export interface RestoreControllerOptions<TStage> {
  readonly snapshot: RestoreSnapshotPort<TStage>;
  readonly messages: RestoreMessages;
  readonly errorMessage: (error: unknown, fallback: string) => string;
}

export interface RestoreController<TStage> {
  getState(): RestoreState<TStage>;
  subscribe(listener: () => void): () => void;
  runStage(
    readRaw: () => Promise<unknown>,
    options?: RestoreStageOptions,
  ): Promise<void>;
  apply(): Promise<boolean>;
  fail(error: unknown, fallback?: string): void;
  reset(): void;
  dispose(): void;
}

export function createRestoreController<TStage>(
  options: RestoreControllerOptions<TStage>,
): RestoreController<TStage> {
  const { snapshot, messages, errorMessage } = options;
  let state: RestoreState<TStage> = INITIAL_RESTORE_STATE;
  const listeners = new Set<() => void>();
  let requestId = 0;
  let pendingSuccessNotice = messages.success;

  function publish(next: RestoreState<TStage>): void {
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  async function runStage(
    readRaw: () => Promise<unknown>,
    stageOptions: RestoreStageOptions = {},
  ): Promise<void> {
    if (state.busy !== 'idle') {
      return;
    }
    const {
      fallback = messages.stage,
      successNotice = messages.success,
      source = null,
    } = stageOptions;
    const id = ++requestId;
    pendingSuccessNotice = successNotice;
    publish({
      staged: null,
      busy: 'staging',
      error: null,
      notice: null,
      source,
    });
    try {
      const raw = await readRaw();
      if (id !== requestId) {
        return;
      }
      const next = await snapshot.stage(raw);
      if (id !== requestId) {
        return;
      }
      publish({
        staged: next,
        busy: 'idle',
        error: null,
        notice: null,
        source,
      });
    } catch (caught) {
      if (id !== requestId) {
        return;
      }
      publish({
        staged: null,
        busy: 'idle',
        error: errorMessage(caught, fallback),
        notice: null,
        source: null,
      });
    }
  }

  async function apply(): Promise<boolean> {
    if (state.busy !== 'idle' || state.staged === null) {
      return false;
    }
    const id = ++requestId;
    const value = state.staged;
    publish({
      ...state,
      busy: 'applying',
      error: null,
      notice: null,
    });
    try {
      await snapshot.apply(value);
      if (id !== requestId) {
        return false;
      }
      publish({
        staged: null,
        busy: 'idle',
        error: null,
        notice: pendingSuccessNotice,
        source: null,
      });
      return true;
    } catch (caught) {
      if (id !== requestId) {
        return false;
      }
      publish({
        staged: state.staged,
        busy: 'idle',
        error: errorMessage(caught, messages.apply),
        notice: null,
        source: state.source,
      });
      return false;
    }
  }

  function fail(error: unknown, fallback: string = messages.generic): void {
    if (state.busy !== 'idle' || state.staged !== null) {
      return;
    }
    publish({
      ...state,
      busy: 'idle',
      error: errorMessage(error, fallback),
      notice: null,
    });
  }

  function reset(): void {
    if (state.busy === 'applying') {
      return;
    }
    requestId += 1;
    pendingSuccessNotice = messages.success;
    publish(INITIAL_RESTORE_STATE);
  }

  function dispose(): void {
    requestId += 1;
    pendingSuccessNotice = messages.success;
    state = INITIAL_RESTORE_STATE;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    runStage,
    apply,
    fail,
    reset,
    dispose,
  };
}
