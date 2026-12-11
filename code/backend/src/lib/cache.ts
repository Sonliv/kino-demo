import { model, Schema } from "mongoose";

const cacheSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    value: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
    /** For entries that may be served stale: after this they are refreshed in the background. */
    freshUntil: { type: Date },
  },
  { versionKey: false },
);
// MongoDB removes expired documents on its own (checked about once a minute).
cacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const CacheModel = model("CacheEntry", cacheSchema);

/** Loads on their way, so that simultaneous misses of one key ask the source once. */
const loading = new Map<string, Promise<unknown>>();

function loadAndStore<T>(key: string, ttlSeconds: number, staleSeconds: number, load: () => Promise<T>): Promise<T> {
  const pending = loading.get(key);
  if (pending) return pending as Promise<T>;
  const work = (async () => {
    const value = await load();
    const freshUntil = Date.now() + ttlSeconds * 1000;
    await CacheModel.updateOne(
      { key },
      {
        $set: {
          value,
          expiresAt: new Date(freshUntil + staleSeconds * 1000),
          ...(staleSeconds ? { freshUntil: new Date(freshUntil) } : {}),
        },
      },
      { upsert: true },
    );
    return value;
  })().finally(() => loading.delete(key));
  loading.set(key, work);
  return work;
}

/**
 * Return the cached value for `key`, or run `load` and store its result.
 * Protects quota-limited APIs (RAWG) and stores translations.
 * With `staleSeconds`, a value past its TTL is still returned for that long while a fresh one is loaded
 * in the background; the entry's `expiresAt` covers both, so the TTL index works as before.
 */
export async function cached<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  { staleSeconds = 0 }: { staleSeconds?: number } = {},
): Promise<T> {
  const hit = await CacheModel.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
  if (!hit) return loadAndStore(key, ttlSeconds, staleSeconds, load);

  if (hit.freshUntil && hit.freshUntil.getTime() <= Date.now()) {
    void loadAndStore(key, ttlSeconds, staleSeconds, load).catch((error: unknown) =>
      console.error("Background cache refresh failed, serving the old value", error),
    );
  }
  return hit.value as T;
}

/** The cached values among `keys`, without loading anything for the rest. */
export async function peekCached<T>(keys: string[]): Promise<Map<string, T>> {
  const hits = keys.length ? await CacheModel.find({ key: { $in: keys }, expiresAt: { $gt: new Date() } }).lean() : [];
  return new Map(hits.map((hit) => [hit.key, hit.value as T]));
}

/** `cached` for many keys at once: one `load` call asks for every missing key together. */
export async function cachedMany<T>(
  keys: string[],
  ttlSeconds: number,
  load: (missing: string[]) => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  const values = await peekCached<T>(keys);
  const missing = keys.filter((key) => !values.has(key));
  if (missing.length === 0) return values;

  const loaded = await load(missing);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await CacheModel.bulkWrite(
    [...loaded].map(([key, value]) => ({
      updateOne: { filter: { key }, update: { $set: { value, expiresAt } }, upsert: true },
    })),
  );
  return new Map([...values, ...loaded]);
}
