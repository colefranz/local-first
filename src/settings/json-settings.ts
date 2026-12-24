import type { KeyValueStore } from './key-value.js';

export interface JsonSettingsOptions<T> {
  readonly store: KeyValueStore;
  readonly key: string;
  readonly parse: (value: unknown) => T;
  readonly fallback: T;
  readonly serialize?: (value: T) => string;
}

export interface JsonSettings<T> {
  read(): T;
  write(value: T): void;
  clear(): void;
}

export function createJsonSettings<T>(
  options: JsonSettingsOptions<T>,
): JsonSettings<T> {
  const { store, key, fallback } = options;
  const serialize = options.serialize ?? ((value: T) => JSON.stringify(value));

  return {
    read() {
      const raw = store.get(key);
      if (raw === null) {
        return fallback;
      }
      try {
        return options.parse(JSON.parse(raw));
      } catch {
        return fallback;
      }
    },

    write(value) {
      store.set(key, serialize(value));
    },

    clear() {
      store.remove(key);
    },
  };
}
