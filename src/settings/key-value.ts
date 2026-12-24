export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface SubscribableKeyValueStore extends KeyValueStore {
  subscribe(listener: () => void): () => void;
}
