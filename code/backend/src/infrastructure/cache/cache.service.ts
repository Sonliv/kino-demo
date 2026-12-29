import { Injectable, Logger } from "@nestjs/common";
import { PostgresCacheStore } from "./postgres-cache.store.js";

/** The cache in PostgreSQL: protects quota-limited APIs (RAWG) and stores translations. */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  /** Loads on their way, so that simultaneous misses of one key ask the source once. */
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    private readonly postgres: PostgresCacheStore,
  ) {}

  /**
   * Return the cached value for `key`, or run `load` and store its result.
   * With `staleSeconds`, a value past its TTL is still returned for that long while a fresh one is loaded
   * in the background; the entry's `expiresAt` covers both, so the TTL index works as before.
   */
  async remember<T>(key: string, ttlSeconds: number, load: () => Promise<T>, { staleSeconds = 0 } = {}): Promise<T> {
    const hit = await this.postgres.find(key);
    if (!hit) return this.loadAndStore(key, ttlSeconds, staleSeconds, load);

    if (hit.freshUntil && hit.freshUntil.getTime() <= Date.now()) {
      void this.loadAndStore(key, ttlSeconds, staleSeconds, load).catch((error: unknown) =>
        this.logger.error("Background cache refresh failed, serving the old value", error),
      );
    }
    return hit.value as T;
  }

  /** The cached values among `keys`, without loading anything for the rest. */
  async peek<T>(keys: string[]): Promise<Map<string, T>> {
    const hits = keys.length
      ? await this.postgres.findMany(keys)
      : [];
    return new Map(hits.map((hit) => [hit.key, hit.value as T]));
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.postgres.put(key, value, expiresAt);
  }

  /** `remember` for many keys at once: one `load` call asks for every missing key together. */
  async rememberMany<T>(keys: string[], ttlSeconds: number, load: (missing: string[]) => Promise<Map<string, T>>): Promise<Map<string, T>> {
    const values = await this.peek<T>(keys);
    const missing = keys.filter((key) => !values.has(key));
    if (missing.length === 0) return values;

    const loaded = await load(missing);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.postgres.putMany(loaded, expiresAt);
    return new Map([...values, ...loaded]);
  }

  private loadAndStore<T>(key: string, ttlSeconds: number, staleSeconds: number, load: () => Promise<T>): Promise<T> {
    const pending = this.loading.get(key);
    if (pending) return pending as Promise<T>;
    const work = (async () => {
      const value = await load();
      const freshUntil = Date.now() + ttlSeconds * 1000;
      await this.postgres.put(key, value, new Date(freshUntil + staleSeconds * 1000), staleSeconds ? new Date(freshUntil) : undefined);
      return value;
    })().finally(() => this.loading.delete(key));
    this.loading.set(key, work);
    return work;
  }
}
