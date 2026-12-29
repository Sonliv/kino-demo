import { HttpError } from "../../common/errors/http-error.js";
import type { Visibility } from "./schemas/folder.schema.js";

/**
 * The one place that decides who may see something. Every read of private-able data goes through here,
 * so a new setting or a new level ("followers") is a change in this file, not a hunt through the code.
 */
export function canView(viewerId: string, ownerId: string, visibility: Visibility): boolean {
  if (viewerId === ownerId) return true;
  return visibility === "public";
}

/**
 * Throws 404, not 403, when the viewer may not look: a private folder must not even be
 * confirmed to exist.
 */
export function assertCanView(viewerId: string, ownerId: string, visibility: Visibility, what = "Папка не найдена"): void {
  if (!canView(viewerId, ownerId, visibility)) throw new HttpError(404, what);
}

/** Visibilities of someone else's things that the viewer may see. */
export const visibleTo = (viewerId: string, ownerId: string): Visibility[] =>
  viewerId === ownerId ? ["public", "private"] : ["public"];
