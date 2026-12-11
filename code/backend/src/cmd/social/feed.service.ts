import { Types } from "mongoose";
import { HttpError } from "../../lib";
import type { MediaKind } from "../media/media.schema";
import { UserModel } from "../user/user.model";
import { commentPreviews, engagementFor } from "./engagement.service";
import { ActivityModel } from "./social.models";
import type { ActivityEventDto } from "./social.schema";
import { loadAuthors, usersService } from "./users.service";

type Filter = Record<string, unknown>;

type ActivityRow = Awaited<ReturnType<typeof loadRows>>[number];

/** Cursor = `<createdAt ms>_<event id>`; the id breaks ties between events in the same millisecond. */
function parseCursor(cursor: string | undefined): Filter | null {
  if (!cursor) return null;
  const [ms, id] = cursor.split("_");
  if (!ms || !id || !/^\d{1,13}$/.test(ms) || !/^[0-9a-f]{24}$/i.test(id)) {
    throw new HttpError(400, "Некорректный параметр страницы");
  }
  const createdAt = new Date(Number(ms));  return { $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: new Types.ObjectId(id) } }] };
}

async function loadRows(filter: Filter, limit: number) {
  return ActivityModel.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit).lean();
}

const toEvent = (
  row: ActivityRow,
  authors: Map<string, ActivityEventDto["user"]>,
  engagement: Awaited<ReturnType<typeof engagementFor>>,
  previews: Awaited<ReturnType<typeof commentPreviews>>,
): ActivityEventDto => {
  const userId = String(row.user);
  // The review author's current name wins over the one stored when the event was written.
  const reviewAuthor = row.reviewAuthorId ? authors.get(String(row.reviewAuthorId)) : undefined;
  return {
    id: String(row._id),
    type: row.type,
    user: authors.get(userId) ?? { id: userId, name: "Удалённый пользователь", avatar_url: null },
    kind: row.kind as MediaKind,
    media_id: row.mediaId,
    name: row.name,
    poster: row.poster ?? null,
    year: row.year ?? null,
    rate: row.rate ?? null,
    status: row.status ?? null,
    review_id: row.reviewId ? String(row.reviewId) : null,
    review_author: row.reviewAuthorId
      ? {
          id: String(row.reviewAuthorId),
          name: reviewAuthor?.name ?? row.reviewAuthorName ?? "Удалённый пользователь",
        }
      : null,
    excerpt: row.excerpt ?? null,
    reactions: engagement.reactions.get(String(row._id)) ?? { counts: {}, mine: null },
    comments_count: engagement.comments.get(String(row._id)) ?? 0,
    comments_preview: previews.get(String(row._id)) ?? [],
    created_at: row.createdAt.toISOString(),
  };
};

/** Newest first. Asks for one extra row to know whether another page exists. */
async function page(viewerId: string, baseFilter: Filter, cursor: string | undefined, limit: number) {
  const cursorFilter = parseCursor(cursor);
  const rows = await loadRows(cursorFilter ? { $and: [baseFilter, cursorFilter] } : baseFilter, limit + 1);
  const shown = rows.slice(0, limit);
  const authorIds = shown.flatMap((row) =>
    row.reviewAuthorId ? [String(row.user), String(row.reviewAuthorId)] : [String(row.user)],
  );
  const [authors, engagement, previews] = await Promise.all([
    loadAuthors(authorIds),
    engagementFor(viewerId, shown.map((row) => String(row._id))),
    commentPreviews(viewerId, new Map(shown.map((row) => [String(row._id), String(row.user)]))),
  ]);
  const last = shown[shown.length - 1];

  return {
    items: shown.map((row) => toEvent(row, authors, engagement, previews)),
    next_cursor: rows.length > limit && last ? `${last.createdAt.getTime()}_${String(last._id)}` : null,
  };
}

export const feedService = {
  /** Events of the people the viewer follows. Own events are not included. */
  async forViewer(viewerId: string, cursor: string | undefined, limit: number) {
    parseCursor(cursor); // reject a malformed cursor even when the feed is empty
    const followees = await usersService.followeeIds(viewerId);
    if (followees.length === 0) return { items: [], next_cursor: null };
    return page(viewerId, { user: { $in: followees.map((id) => new Types.ObjectId(id)) } }, cursor, limit);
  },

  async forUser(viewerId: string, userId: string, cursor: string | undefined, limit: number) {
    if (!(await UserModel.exists({ _id: userId }))) throw new HttpError(404, "Пользователь не найден");
    return page(viewerId, { user: new Types.ObjectId(userId) }, cursor, limit);
  },
};
