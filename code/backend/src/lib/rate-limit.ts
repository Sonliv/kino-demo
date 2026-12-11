import type { Context, Next } from "hono";
import { getConnInfo } from "hono/bun";
import { ENV } from "./env";
import { HttpError } from "./errors";

interface Bucket {
  count: number;
  resetAt: number;
}

/** Fixed-window counters kept in memory. One server process is enough for now; swap the store for Mongo to scale out. */
const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 50_000;

export const resetRateLimits = () => buckets.clear();

/**
 * The caller's address. X-Forwarded-For is only believed behind a proxy we trust, and then only its last entry:
 * that is the one our proxy added. Earlier entries come from the client, which could otherwise send a new
 * made-up address with every request and never hit a limit.
 */
export function clientIp(c: Context): string {
  if (ENV.TRUST_PROXY) {
    const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (forwarded) return forwarded;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

function hit(key: string, limit: number, windowMs: number, now = Date.now()): number | null {
  if (buckets.size > MAX_BUCKETS) {
    for (const [name, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(name);
    if (buckets.size > MAX_BUCKETS) buckets.clear();
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  return bucket.count > limit ? Math.ceil((bucket.resetAt - now) / 1000) : null;
}

export interface RateLimitOptions {
  /** Separates counters of different routes. */
  name: string;
  limit: number;
  windowMs: number;
  /** Extra part of the key besides the address, e.g. the email being attacked. */
  keyFrom?: (c: Context) => string | Promise<string | undefined> | undefined;
  /**
   * false: count by `keyFrom` alone, whatever the address. Guards one target (an account) against
   * attempts spread over many addresses. Without a `keyFrom` value the request is not counted.
   */
  perAddress?: boolean;
}

/** `keyFrom` for auth routes: the email in the JSON body, normalised. */
export const emailFromBody = async (c: Context): Promise<string | undefined> => {
  const body = await c.req.json().catch(() => null);
  return typeof body?.email === "string" ? body.email.trim().toLowerCase() : undefined;
};

/** Answers 429 with Retry-After once the caller has used up the allowance for the window. */
export const rateLimit = (options: RateLimitOptions) => async (c: Context, next: Next) => {
  if (!ENV.RATE_LIMIT_ENABLED) return next();
  const extra = options.keyFrom ? await options.keyFrom(c) : undefined;
  if (options.perAddress === false && !extra) return next();
  const key = options.perAddress === false
    ? `${options.name}:any:${extra}`
    : `${options.name}:${clientIp(c)}${extra ? `:${extra}` : ""}`;
  const retryAfter = hit(key, options.limit, options.windowMs);
  if (retryAfter !== null) {
    c.header("Retry-After", String(retryAfter));
    throw new HttpError(429, "Слишком много попыток. Попробуйте позже.");
  }
  return next();
};

const userOf = (c: Context): string | undefined => {
  const payload: unknown = c.get("jwtPayload");
  const id = payload && typeof payload === "object" && "_id" in payload ? payload._id : undefined;
  return typeof id === "string" ? id : undefined;
};

/**
 * A limit per signed-in account rather than per address: spam from one account is cut off,
 * while people behind one NAT (a dormitory, an office) do not use up each other's allowance.
 */
export const userRateLimit = (name: string, limit: number, windowMs: number) => async (c: Context, next: Next) => {
  if (!ENV.RATE_LIMIT_ENABLED) return next();
  const key = `${name}:user:${userOf(c) ?? clientIp(c)}`;
  const retryAfter = hit(key, limit, windowMs);
  if (retryAfter !== null) {
    c.header("Retry-After", String(retryAfter));
    throw new HttpError(429, "Слишком много действий. Попробуйте позже.");
  }
  return next();
};

/** For tests: the counting itself, with a clock we can move. */
export const __hitForTest = hit;
