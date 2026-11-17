import { openDB, type IDBPDatabase } from 'idb';

/**
 * Small key/value store for device-local state: the schedule cache, check-in engine state and the
 * offline outbox (REQUIREMENTS.md §8). IndexedDB is shared by every extension page and the worker.
 * Never holds AI keys or calendar tokens (those live in chrome.storage.local only).
 */
export interface KV {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const DB_NAME = 'focuspilot';
const STORE = 'kv';

let dbPromise: Promise<IDBPDatabase> | null = null;
function db(): Promise<IDBPDatabase> {
  dbPromise ??= openDB(DB_NAME, 1, {
    upgrade(d) {
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
    },
  });
  return dbPromise;
}

export const idbKV: KV = {
  async get<T>(key: string) {
    return (await (await db()).get(STORE, key)) as T | undefined;
  },
  async set(key, value) {
    await (await db()).put(STORE, value, key);
  },
  async delete(key) {
    await (await db()).delete(STORE, key);
  },
};

/** FR9.4: wipe all device-local state (the DB stays open in other pages/the worker, so clear, don't drop). */
export async function clearLocalKV(): Promise<void> {
  await (await db()).clear(STORE);
}

export function memoryKV(): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get<T>(key: string) {
      return structuredClone(data.get(key)) as T | undefined;
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
    async delete(key) {
      data.delete(key);
    },
  };
}

/** Wipe all device-local FocusPilot state (sign-out / delete my data). */
export async function clearLocalState(kv: KV, keys: string[]): Promise<void> {
  for (const k of keys) await kv.delete(k);
}
