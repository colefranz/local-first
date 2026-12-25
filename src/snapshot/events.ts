export type SnapshotAppliedListener<T> = (event: T) => void | Promise<void>;

export interface SnapshotEvents<T> {
  subscribe(listener: SnapshotAppliedListener<T>): () => void;
  emit(event: T): Promise<void>;
}

export function createSnapshotEvents<T>(): SnapshotEvents<T> {
  const listeners = new Set<SnapshotAppliedListener<T>>();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async emit(event) {
      for (const listener of [...listeners]) {
        try {
          await listener(event);
        } catch {
          continue;
        }
      }
    },
  };
}
