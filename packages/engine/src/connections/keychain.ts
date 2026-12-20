/** A connection id names one entry in the engine machine's keychain, outside the record. */
export interface ConnectionKeychain<T> {
  get(connectionId: string): Promise<T | undefined>;
  set(connectionId: string, value: T): Promise<void>;
  delete(connectionId: string): Promise<void>;
}

/** For tests only. Each instance stands in for a separate keychain. */
export function memoryKeychain<T>(): ConnectionKeychain<T> {
  const entries = new Map<string, T>();
  return {
    async get(id) {
      return entries.get(id);
    },
    async set(id, value) {
      entries.set(id, value);
    },
    async delete(id) {
      entries.delete(id);
    },
  };
}
