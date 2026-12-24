import { SettingsError } from './errors.js';
import type { SubscribableKeyValueStore } from './key-value.js';

export interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalStorageKeyValueOptions {
  readonly storage?: WebStorageLike;
}

const listenersByStorage = new WeakMap<WebStorageLike, Set<() => void>>();

function listenersFor(storage: WebStorageLike): Set<() => void> {
  let listeners = listenersByStorage.get(storage);
  if (!listeners) {
    listeners = new Set();
    listenersByStorage.set(storage, listeners);
  }
  return listeners;
}

function notify(storage: WebStorageLike): void {
  const listeners = listenersByStorage.get(storage);
  if (!listeners) {
    return;
  }
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      continue;
    }
  }
}

function resolveBrowserStorage(): WebStorageLike {
  if (typeof window === 'undefined') {
    throw new SettingsError('storage-unavailable');
  }
  let storage: WebStorageLike | null;
  try {
    storage = window.localStorage;
  } catch (cause) {
    throw new SettingsError('storage-unavailable', { cause });
  }
  if (!storage) {
    throw new SettingsError('storage-unavailable');
  }
  return storage;
}

export function createWebStorageKeyValue(
  storage: WebStorageLike,
): SubscribableKeyValueStore {
  return {
    get(key) {
      try {
        return storage.getItem(key);
      } catch (cause) {
        throw new SettingsError('storage-read', { cause });
      }
    },

    set(key, value) {
      try {
        storage.setItem(key, value);
      } catch (cause) {
        throw new SettingsError('storage-write', { cause });
      }
      notify(storage);
    },

    remove(key) {
      try {
        storage.removeItem(key);
      } catch (cause) {
        throw new SettingsError('storage-write', { cause });
      }
      notify(storage);
    },

    subscribe(listener) {
      const listeners = listenersFor(storage);
      listeners.add(listener);

      const windowTarget =
        typeof window !== 'undefined' &&
        typeof window.addEventListener === 'function'
          ? window
          : null;
      const onStorage = (event: StorageEvent): void => {
        if (event.storageArea !== storage) {
          return;
        }
        try {
          listener();
        } catch {
          return;
        }
      };
      windowTarget?.addEventListener('storage', onStorage);

      return () => {
        listeners.delete(listener);
        windowTarget?.removeEventListener('storage', onStorage);
      };
    },
  };
}

export function createLocalStorageKeyValue(
  options: LocalStorageKeyValueOptions = {},
): SubscribableKeyValueStore {
  let resolved: SubscribableKeyValueStore | null = null;

  function resolve(): SubscribableKeyValueStore {
    if (!resolved) {
      resolved = createWebStorageKeyValue(
        options.storage ?? resolveBrowserStorage(),
      );
    }
    return resolved;
  }

  return {
    get(key) {
      return resolve().get(key);
    },

    set(key, value) {
      resolve().set(key, value);
    },

    remove(key) {
      resolve().remove(key);
    },

    subscribe(listener) {
      return resolve().subscribe(listener);
    },
  };
}
