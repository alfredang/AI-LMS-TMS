/**
 * A small in-process cache for read results that are costly to build and safe to show a few
 * seconds old (2026-12-17: the calendars).
 *
 * Three things it does, and why:
 *   - TIME LIMIT. An entry is served for `ttlMs` and then loaded again. Nothing invalidates an
 *     entry when the data changes, so keep the limit SHORT (seconds, not minutes): it is the
 *     longest a change can stay unseen. A caller that has just changed something asks for a
 *     fresh load with `{ fresh: true }`.
 *   - ONE LOAD AT A TIME PER KEY. Callers that ask for the same key while it is loading share
 *     that one load. A page that fires the same request from two places, or ten users opening
 *     the same view after a deploy, cost one query, not ten.
 *   - A SIZE LIMIT. Past `maxEntries` the oldest entry is dropped, so memory stays bounded
 *     however many keys are asked for.
 *
 * A failed load is never stored: the next caller tries again.
 *
 * In-process on purpose: the app runs as one Node process per tenant (Coolify, node-cron in
 * process), so there is no second instance to disagree with, and a tenant never shares an
 * entry with another. A value that differs per user MUST carry the user in its key.
 *
 * Pure module (no DB import), so it can be unit-tested with a fake clock.
 */

export interface TtlCacheOptions {
  /** How long an entry is served before it is loaded again, in milliseconds. */
  ttlMs: number;
  /** The most entries kept; the oldest is dropped first. */
  maxEntries: number;
  /** Clock, for tests. */
  now?: () => number;
}

export interface TtlCacheResult<V> {
  value: V;
  /** True when the value came from the cache or from a load another caller had started. */
  hit: boolean;
}

export interface TtlCache<V> {
  /** The cached value for `key`, else the result of `load()`, which is then cached. */
  get(key: string, load: () => Promise<V>, options?: { fresh?: boolean }): Promise<TtlCacheResult<V>>;
  /** Forget one key. */
  delete(key: string): void;
  /** Forget every key that `match` accepts; returns how many were dropped. */
  deleteWhere(match: (key: string) => boolean): number;
  /** Forget everything. */
  clear(): void;
  /** Entries currently held (expired ones included until they are next asked for). */
  size(): number;
}

interface Entry<V> {
  value: V;
  expiresAt: number;
}

export function createTtlCache<V>(options: TtlCacheOptions): TtlCache<V> {
  const { ttlMs, maxEntries } = options;
  const now = options.now || Date.now;
  if (!(ttlMs > 0)) throw new Error('ttlCache: ttlMs must be above 0');
  if (!(maxEntries > 0)) throw new Error('ttlCache: maxEntries must be above 0');

  const entries = new Map<string, Entry<V>>();
  const loading = new Map<string, Promise<V>>();
  // Bumped by delete/clear, so a load that started BEFORE the entry was dropped does not put
  // its (older) value back afterwards.
  let generation = 0;

  const store = (key: string, value: V): void => {
    entries.delete(key); // re-insert, so Map order stays oldest-first
    entries.set(key, { value, expiresAt: now() + ttlMs });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    async get(key, load, opts) {
      if (!opts?.fresh) {
        const entry = entries.get(key);
        if (entry) {
          if (entry.expiresAt > now()) return { value: entry.value, hit: true };
          entries.delete(key);
        }
        const running = loading.get(key);
        if (running) return { value: await running, hit: true };
      }

      const startedIn = generation;
      const request = load();
      loading.set(key, request);
      try {
        const value = await request;
        if (startedIn === generation) store(key, value);
        return { value, hit: false };
      } finally {
        if (loading.get(key) === request) loading.delete(key);
      }
    },
    delete(key) {
      generation++;
      entries.delete(key);
      loading.delete(key);
    },
    deleteWhere(match) {
      let dropped = 0;
      let wasLoading = false;
      for (const key of Array.from(entries.keys())) {
        if (match(key)) { entries.delete(key); dropped++; }
      }
      for (const key of Array.from(loading.keys())) {
        if (match(key)) { loading.delete(key); wasLoading = true; }
      }
      if (dropped > 0 || wasLoading) generation++;
      return dropped;
    },
    clear() {
      generation++;
      entries.clear();
      loading.clear();
    },
    size() {
      return entries.size;
    },
  };
}
