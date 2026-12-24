import type {
  KeyValueStore,
  SubscribableKeyValueStore,
} from './key-value.js';

export interface JsonSettingsOptions<T> {
  readonly store: KeyValueStore;
  readonly key: string;
  readonly parse: (value: unknown) => T;
  readonly fallback: T;
  readonly serialize?: (value: T) => string;
}

export interface SubscribableJsonSettingsOptions<T>
  extends JsonSettingsOptions<T> {
  readonly store: SubscribableKeyValueStore;
}

export interface JsonSettings<T> {
  read(): T;
  write(value: T): void;
  clear(): void;
}

export interface SubscribableJsonSettings<T> extends JsonSettings<T> {
  subscribe(listener: () => void): () => void;
}

function isSubscribableStore(
  store: KeyValueStore,
): store is SubscribableKeyValueStore {
  return (
    'subscribe' in store &&
    typeof (store as SubscribableKeyValueStore).subscribe === 'function'
  );
}

export function createJsonSettings<T>(
  options: SubscribableJsonSettingsOptions<T>,
): SubscribableJsonSettings<T>;
export function createJsonSettings<T>(
  options: JsonSettingsOptions<T>,
): JsonSettings<T>;
export function createJsonSettings<T>(
  options: JsonSettingsOptions<T>,
): JsonSettings<T> | SubscribableJsonSettings<T> {
  const { store, key, fallback } = options;
  const serialize = options.serialize ?? ((value: T) => JSON.stringify(value));

  const settings: JsonSettings<T> = {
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

  if (!isSubscribableStore(store)) {
    return settings;
  }

  return {
    ...settings,
    subscribe(listener) {
      return store.subscribe(listener);
    },
  };
}
