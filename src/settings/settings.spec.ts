import { describe, expect, it, vi } from 'vitest';
import {
  createJsonSettings,
  createLocalStorageKeyValue,
  createWebStorageKeyValue,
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

  it('is a no-op without browser storage', () => {
    const store = createLocalStorageKeyValue();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    expect(store.get('key')).toBeNull();
    expect(() => store.set('key', 'value')).not.toThrow();
    expect(() => store.remove('key')).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('treats unreadable browser storage as unavailable', () => {
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('storage blocked');
      },
    });

    try {
      const store = createLocalStorageKeyValue();
      expect(store.get('key')).toBeNull();
      expect(() => store.set('key', 'value')).not.toThrow();
      expect(() => store.remove('key')).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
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
});
