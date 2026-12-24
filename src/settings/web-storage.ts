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

function resolveBrowserStorage(): WebStorageLike | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createWebStorageKeyValue(
  storage: WebStorageLike,
): SubscribableKeyValueStore {
  return {
    get(key) {
      return storage.getItem(key);
    },

    set(key, value) {
      storage.setItem(key, value);
      notify(storage);
    },

    remove(key) {
      storage.removeItem(key);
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
  function resolve(): SubscribableKeyValueStore | null {
    const storage = options.storage ?? resolveBrowserStorage();
    return storage ? createWebStorageKeyValue(storage) : null;
  }

  return {
    get(key) {
      return resolve()?.get(key) ?? null;
    },

    set(key, value) {
      resolve()?.set(key, value);
    },

    remove(key) {
      resolve()?.remove(key);
    },

    subscribe(listener) {
      return resolve()?.subscribe(listener) ?? (() => undefined);
    },
  };
}
