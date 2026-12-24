export interface Clock {
  now(): Date;
  nextTimestamp(): string;
  createId(): string;
}

export interface ClockOptions {
  readonly now?: () => Date;
  readonly createId?: () => string;
}

export function createUuid(): string {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export function createClock(options: ClockOptions = {}): Clock {
  const readNow = options.now ?? (() => new Date());
  const createId = options.createId ?? createUuid;
  let lastTimestamp = 0;

  return {
    now: () => readNow(),
    nextTimestamp() {
      const next = Math.max(readNow().getTime(), lastTimestamp + 1);
      lastTimestamp = next;
      return new Date(next).toISOString();
    },
    createId: () => createId(),
  };
}
