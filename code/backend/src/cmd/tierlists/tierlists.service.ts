import { randomUUID } from "node:crypto";
import { HttpError } from "../../lib";
import type { MediaKind } from "../media/media.schema";
import { mediaService } from "../media/media.service";
import { UserModel } from "../user/user.model";
import {
  DEFAULT_TIERS,
  MAX_NEW_ITEMS_PER_SAVE,
  MAX_TIER_LISTS_PER_USER,
  TierListModel,
  type TierListStatus,
  type TierListVisibility,
} from "./tierlists.models";

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const REF_CONCURRENCY = 5;

type TierListDoc = InstanceType<typeof TierListModel>;

export interface SaveInput {
  title: string;
  description: string;
  visibility: TierListVisibility;
  tiers: { id: string; name: string; color: string }[];
  items: { kind: MediaKind; id: string; tierId: string | null }[];
  /** The version the editor started from. */
  version: number;
}

/** Owner always; everyone else only when it is published and public. */
const canView = (viewerId: string, list: TierListDoc) =>
  String(list.user) === viewerId || (list.status === "published" && list.visibility === "public");

const toDto = (viewerId: string, list: TierListDoc, owner: { id: string; name: string }) => ({
  id: String(list._id),
  title: list.title,
  description: list.description ?? "",
  visibility: list.visibility as TierListVisibility,
  status: list.status as TierListStatus,
  version: list.version,
  items_count: list.placements.length,
  ranked_count: list.placements.filter((item) => item.tierId).length,
  tiers: list.tiers.map((tier) => ({ id: tier.id, name: tier.name, color: tier.color })),
  items: list.placements.map((item) => ({
    kind: item.kind as MediaKind,
    id: item.mediaId,
    name: item.name,
    poster: item.poster ?? null,
    year: item.year ?? null,
    tier_id: item.tierId ?? null,
  })),
  owner,
  is_mine: String(list.user) === viewerId,
  published_at: list.publishedAt ? list.publishedAt.toISOString() : null,
  created_at: list.createdAt.toISOString(),
  updated_at: list.updatedAt.toISOString(),
});

/** Titles shown per row on a list's card in an overview. */
export const PREVIEW_PER_TIER = 8;

/** An overview card: only ranked titles, at most a few per row, so a page of lists stays light. */
const toPreviewDto = (viewerId: string, list: TierListDoc, owner: { id: string; name: string }) => {
  const dto = toDto(viewerId, list, owner);
  const shown = new Map<string, number>();
  const items = dto.items.filter((item) => {
    if (!item.tier_id) return false;
    const count = shown.get(item.tier_id) ?? 0;
    shown.set(item.tier_id, count + 1);
    return count < PREVIEW_PER_TIER;
  });
  return { ...dto, items };
};

async function ownerOf(list: TierListDoc) {
  const user = await UserModel.findById(list.user).select("name").lean();
  return { id: String(list.user), name: user?.name ?? "Удалённый пользователь" };
}

/** The list if the viewer may see it; for anyone else it does not exist. */
async function loadVisible(viewerId: string, id: string): Promise<TierListDoc> {
  if (!OBJECT_ID.test(id)) throw new HttpError(404, "Тир-лист не найден");
  const list = await TierListModel.findById(id);
  if (!list || !canView(viewerId, list)) throw new HttpError(404, "Тир-лист не найден");
  return list;
}

async function loadOwned(userId: string, id: string): Promise<TierListDoc> {
  const list = await loadVisible(userId, id);
  if (String(list.user) !== userId) throw new HttpError(403, "Это не ваш тир-лист");
  return list;
}

export const tierListsService = {
  async create(userId: string, input: { title: string; description: string; visibility: TierListVisibility; preset: "classic" | "empty" }) {
    if ((await TierListModel.countDocuments({ user: userId })) >= MAX_TIER_LISTS_PER_USER) {
      throw new HttpError(409, `Можно создать не больше ${MAX_TIER_LISTS_PER_USER} тир-листов`);
    }
    const list = await TierListModel.create({
      user: userId,
      title: input.title,
      description: input.description,
      visibility: input.visibility,
      tiers: (input.preset === "classic" ? DEFAULT_TIERS : [{ name: "Лучшее", color: "#ff7f7f" }]).map((tier) => ({ id: randomUUID(), ...tier })),
    });
    return toDto(userId, list, await ownerOf(list));
  },

  async listMine(userId: string) {
    const lists = await TierListModel.find({ user: userId }).sort({ updatedAt: -1, _id: -1 });
    const owner = { id: userId, name: (await UserModel.findById(userId).select("name").lean())?.name ?? "" };
    return { items: lists.map((list) => toPreviewDto(userId, list, owner)) };
  },

  /** Someone's lists as the viewer may see them: only published and public ones, unless it is their own page. */
  async listOf(viewerId: string, ownerId: string) {
    const owner = OBJECT_ID.test(ownerId) ? await UserModel.findOne({ _id: ownerId, bannedAt: null }).select("name").lean() : null;
    if (!owner) throw new HttpError(404, "Пользователь не найден");
    const filter: Record<string, unknown> = viewerId === ownerId ? { user: ownerId } : { user: ownerId, status: "published", visibility: "public" };
    const lists = await TierListModel.find(filter).sort({ updatedAt: -1, _id: -1 });
    return { items: lists.map((list) => toPreviewDto(viewerId, list, { id: ownerId, name: owner.name })) };
  },

  async get(viewerId: string, id: string) {
    const list = await loadVisible(viewerId, id);
    return toDto(viewerId, list, await ownerOf(list));
  },

  /**
   * Saves the editor's whole state. The titles keep the name and poster they already have;
   * only titles new to this list are looked up. A save from an out-of-date copy is a 409.
   */
  async save(userId: string, id: string, input: SaveInput) {
    const list = await loadOwned(userId, id);
    if (list.version !== input.version) throw new HttpError(409, "Тир-лист изменён в другом окне. Обновите страницу.");

    const tierIds = new Set(input.tiers.map((tier) => tier.id));
    if (tierIds.size !== input.tiers.length) throw new HttpError(400, "Уровни повторяются");
    const seen = new Set<string>();
    for (const item of input.items) {
      const key = `${item.kind}:${item.id}`;
      if (seen.has(key)) throw new HttpError(400, "Тайтл добавлен дважды");
      seen.add(key);
      if (item.tierId !== null && !tierIds.has(item.tierId)) throw new HttpError(400, "Тайтл указывает на несуществующий уровень");
    }

    const known = new Map(list.placements.map((item) => [`${item.kind}:${item.mediaId}`, item]));
    const fresh = input.items.filter((item) => !known.has(`${item.kind}:${item.id}`));
    if (fresh.length > MAX_NEW_ITEMS_PER_SAVE) throw new HttpError(400, `За одно сохранение можно добавить не больше ${MAX_NEW_ITEMS_PER_SAVE} новых тайтлов`);
    const refs = new Map<string, Awaited<ReturnType<typeof mediaService.getRef>>>();
    // A few lookups at a time: 25 one after another took 25 round trips to TMDB/RAWG.
    for (let start = 0; start < fresh.length; start += REF_CONCURRENCY) {
      const batch = fresh.slice(start, start + REF_CONCURRENCY);
      const found = await Promise.all(batch.map((item) => mediaService.getRef(item.kind, item.id)));
      batch.forEach((item, index) => refs.set(`${item.kind}:${item.id}`, found[index]!));
    }

    const placements = input.items.map((item) => {
      const key = `${item.kind}:${item.id}`;
      const existing = known.get(key);
      const ref = refs.get(key);
      return {
        kind: item.kind,
        mediaId: item.id,
        name: existing?.name ?? ref!.name,
        poster: existing ? (existing.poster ?? null) : ref!.poster,
        year: existing ? (existing.year ?? null) : ref!.year,
        tierId: item.tierId,
      };
    });

    // The version is part of the filter: of two simultaneous saves from the same copy, one wins.
    const updated = await TierListModel.findOneAndUpdate(
      { _id: list._id, user: userId, version: input.version },
      {
        $set: { title: input.title, description: input.description, visibility: input.visibility, tiers: input.tiers, placements },
        $inc: { version: 1 },
      },
      { returnDocument: "after" },
    );
    if (!updated) throw new HttpError(409, "Тир-лист изменён в другом окне. Обновите страницу.");
    return toDto(userId, updated as TierListDoc, await ownerOf(updated as TierListDoc));
  },

  async setPublished(userId: string, id: string, published: boolean) {
    const list = await loadOwned(userId, id);
    if (published && list.placements.length === 0) throw new HttpError(400, "Добавьте хотя бы один тайтл, чтобы опубликовать");
    const updated = await TierListModel.findByIdAndUpdate(
      list._id,
      {
        $set: published
          ? { status: "published", publishedAt: list.publishedAt ?? new Date() }
          : { status: "draft" },
        $inc: { version: 1 },
      },
      { returnDocument: "after" },
    );
    return toDto(userId, updated as TierListDoc, await ownerOf(updated as TierListDoc));
  },

  async remove(userId: string, id: string) {
    const list = await loadOwned(userId, id);
    await TierListModel.deleteOne({ _id: list._id });
  },
};
