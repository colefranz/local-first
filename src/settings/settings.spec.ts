import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJsonSettings,
  createLocalStorageKeyValue,
  createWebStorageKeyValue,
  isSettingsError,
  SettingsError,
  type KeyValueStore,
  type WebStorageLike,
} from './index.js';

class MemoryStorage implements WebStorageLike {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

function captureError(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('Expected operation to throw');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('key-value stores', () => {
  it('reads, writes, removes, and notifies subscribers sharing storage', () => {
    const storage = new MemoryStorage();
    const first = createWebStorageKeyValue(storage);
    const second = createWebStorageKeyValue(storage);
    const listener = vi.fn();
    const unsubscribe = second.subscribe(listener);

    expect(first.get('theme')).toBeNull();
    first.set('theme', 'dark');
    expect(first.get('theme')).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(1);

    first.remove('theme');
    expect(first.get('theme')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    first.set('theme', 'light');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('wraps storage read and write failures with typed reasons', () => {
    const storage = new MemoryStorage();
    const store = createWebStorageKeyValue(storage);
    const readCause = new Error('read blocked');
    const writeCause = new Error('quota exceeded');
    storage.getItem = () => {
      throw readCause;
    };
    storage.setItem = () => {
      throw writeCause;
    };
    storage.removeItem = () => {
      throw writeCause;
    };

    const readError = captureError(() => store.get('key'));
    expect(readError).toBeInstanceOf(SettingsError);
    expect(isSettingsError(readError)).toBe(true);
    expect(readError).toMatchObject({
      reason: 'storage-read',
      cause: readCause,
    });

    const setError = captureError(() => store.set('key', 'value'));
    expect(setError).toMatchObject({
      reason: 'storage-write',
      cause: writeCause,
    });

    const removeError = captureError(() => store.remove('key'));
    expect(removeError).toMatchObject({
      reason: 'storage-write',
      cause: writeCause,
    });
  });

  it('reports unavailable browser storage instead of no-oping', () => {
    const store = createLocalStorageKeyValue();

    for (const operation of [
      () => store.get('key'),
      () => store.set('key', 'value'),
      () => store.remove('key'),
      () => store.subscribe(() => undefined),
    ]) {
      const error = captureError(operation);
      expect(error).toBeInstanceOf(SettingsError);
      expect(error).toMatchObject({ reason: 'storage-unavailable' });
    }
  });

  it('reports blocked browser storage access with its cause', () => {
    const cause = new Error('storage blocked');
    vi.stubGlobal('window', {
      get localStorage() {
        throw cause;
      },
    });

    const store = createLocalStorageKeyValue();
    const error = captureError(() => store.get('key'));

    expect(error).toMatchObject({
      reason: 'storage-unavailable',
      cause,
    });
  });

  it('resolves browser storage lazily and reuses one adapter', () => {
    const storage = new MemoryStorage();
    let reads = 0;
    vi.stubGlobal('window', {
      get localStorage() {
        reads += 1;
        return storage;
      },
    });

    const store = createLocalStorageKeyValue();
    store.set('theme', 'dark');
    expect(store.get('theme')).toBe('dark');
    store.remove('theme');

    expect(reads).toBe(1);
  });

  it('uses explicit storage without touching window', () => {
    const storage = new MemoryStorage();
    const store = createLocalStorageKeyValue({ storage });

    store.set('theme', 'dark');

    expect(store.get('theme')).toBe('dark');
  });
});

describe('createJsonSettings', () => {
  interface Settings {
    enabled: boolean;
    count: number;
  }

  const fallback: Settings = { enabled: false, count: 0 };
  const parse = (value: unknown): Settings => {
    if (
      typeof value !== 'object' ||
      value === null ||
      typeof (value as Settings).enabled !== 'boolean' ||
      typeof (value as Settings).count !== 'number'
    ) {
      throw new Error('Invalid settings');
    }
    return value as Settings;
  };

  it('parses stored values and falls back for missing or malformed data', () => {
    const store = createWebStorageKeyValue(new MemoryStorage());
    const settings = createJsonSettings<Settings>({
      store,
      key: 'settings',
      fallback,
      parse,
    });

    expect(settings.read()).toEqual(fallback);
    settings.write({ enabled: true, count: 3 });
    expect(settings.read()).toEqual({ enabled: true, count: 3 });

    store.set('settings', '{');
    expect(settings.read()).toEqual(fallback);
    store.set('settings', '{"enabled":true}');
    expect(settings.read()).toEqual(fallback);

    settings.clear();
    expect(settings.read()).toEqual(fallback);
  });

  it('supports a custom serializer', () => {
    const store = createWebStorageKeyValue(new MemoryStorage());
    const settings = createJsonSettings<number>({
      store,
      key: 'count',
      fallback: 0,
      parse: (value) => Number(value),
      serialize: (value) => String(value),
    });

    settings.write(42);
    expect(store.get('count')).toBe('42');
    expect(settings.read()).toBe(42);
  });

  it('propagates storage failures', () => {
    const storage = new MemoryStorage();
    const store = createWebStorageKeyValue(storage);
    const settings = createJsonSettings<Settings>({
      store,
      key: 'settings',
      fallback,
      parse,
    });
    storage.setItem = () => {
      throw new Error('quota exceeded');
    };

    const error = captureError(() => settings.write(fallback));

    expect(error).toMatchObject({ reason: 'storage-write' });
  });

  it('exposes subscription when the store is subscribable', () => {
    const storage = new MemoryStorage();
    const store = createWebStorageKeyValue(storage);
    const settings = createJsonSettings<Settings>({
      store,
      key: 'settings',
      fallback,
      parse,
    });
    const listener = vi.fn();
    const unsubscribe = settings.subscribe(listener);

    settings.write({ enabled: true, count: 1 });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    settings.write({ enabled: false, count: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('omits subscription for plain key-value stores', () => {
    const values = new Map<string, string>();
    const store: KeyValueStore = {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => void values.set(key, value),
      remove: (key) => void values.delete(key),
    };
    const settings = createJsonSettings<Settings>({
      store,
      key: 'settings',
      fallback,
      parse,
    });

    expect('subscribe' in settings).toBe(false);
  });
});
