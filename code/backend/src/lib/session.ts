import type { Context } from "hono";
import { HttpError } from "./errors";
import type { AppEnv } from "./router";

/** Id of the signed-in device, when the token carries one. */
export const currentSessionId = (c: Context<AppEnv>): string | undefined => {
  const payload: unknown = c.get("jwtPayload");
  const sid = payload && typeof payload === "object" && "sid" in payload ? payload.sid : undefined;
  return typeof sid === "string" ? sid : undefined;
};

/**
 * Stands in for the viewer on routes guests may read (see GUEST_READABLE in app.ts). No account has this id,
 * so "my like", "my review" and "is mine" lookups simply find nothing.
 */
export const GUEST_VIEWER_ID = "000000000000000000000000";

/** The signed-in user's id, or GUEST_VIEWER_ID for a guest on a guest-readable route. */
export const viewerId = (c: Context<AppEnv>): string => {
  const payload: unknown = c.get("jwtPayload");
  const userId = payload && typeof payload === "object" && "_id" in payload ? payload._id : null;
  return typeof userId === "string" ? userId : GUEST_VIEWER_ID;
};

/** User id from the JWT verified by the auth middleware in app.ts. */
export const currentUserId = (c: Context<AppEnv>): string => {
  const payload: unknown = c.get("jwtPayload");
  const userId = payload && typeof payload === "object" && "_id" in payload ? payload._id : null;
  if (typeof userId !== "string") throw new HttpError(401, "Недействительная сессия. Войдите снова.");
  return userId;
};
