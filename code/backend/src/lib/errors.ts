import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * Error with an HTTP status. Thrown from services; turned into a
 * `{ message }` JSON response by the global error handler in app.ts.
 */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    /** Machine-readable reason the frontend can react to (for example `email_not_verified`). */
    readonly code?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const DUPLICATE_KEY_ERROR = 11000;

/** MongoDB rejected a write because a unique index already has that value. */
export const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === DUPLICATE_KEY_ERROR;
