import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Prisma, type TierList as TierListRow } from "@prisma/client";
import { Database, recordId } from "../../database.js";
import { HttpError } from "../../common/errors/http-error.js";
import type { MediaKind } from "../media/dto/media.dto.js";
import { MediaService } from "../media/media.service.js";
import {
  DEFAULT_TIERS,
  MAX_NEW_ITEMS_PER_SAVE,
  MAX_TIER_LISTS_PER_USER,
  type Placement,
  type Tier,
  type TierListStatus,
  type TierListVisibility,
} from "./schemas/tier-list.schema.js";

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const REF_CONCURRENCY = 5;

const tiersOf = (list: TierListRow) => (list.tiers as unknown as Tier[]) ?? [];
const placementsOf = (list: TierListRow) => (list.placements as unknown as Placement[]) ?? [];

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
const canView = (viewerId: string, list: TierListRow) =>
  list.userId === viewerId || (list.status === "published" && list.visibility === "public");

const toDto = (viewerId: string, list: TierListRow, owner: { id: string; name: string }) => {
  const tiers = tiersOf(list);
  const placements = placementsOf(list);
  return {
    id: list.id,
    title: list.title,
    description: list.description ?? "",
    visibility: list.visibility as TierListVisibility,
    status: list.status as TierListStatus,
    version: list.version,
    items_count: placements.length,
    ranked_count: placements.filter((item) => item.tierId).length,
    tiers: tiers.map((tier) => ({ id: tier.id, name: tier.name, color: tier.color })),
    items: placements.map((item) => ({
      kind: item.kind as MediaKind,
      id: item.mediaId,
      name: item.name,
      poster: item.poster ?? null,
      year: item.year ?? null,
      tier_id: item.tierId ?? null,
    })),
    owner,
    is_mine: list.userId === viewerId,
    published_at: list.publishedAt ? list.publishedAt.toISOString() : null,
    created_at: list.createdAt.toISOString(),
    updated_at: list.updatedAt.toISOString(),
  };
};

/** Titles shown per row on a list's card in an overview. */
export const PREVIEW_PER_TIER = 8;

/** An overview card: only ranked titles, at most a few per row, so a page of lists stays light. */
const toPreviewDto = (viewerId: string, list: TierListRow, owner: { id: string; name: string }) => {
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

@Injectable()
export class TierListsService {
  constructor(
    private readonly db: Database,
    private readonly media: MediaService,
  ) {}

  async create(userId: string, input: { title: string; description: string; visibility: TierListVisibility; preset: "classic" | "empty" }) {
    if ((await this.db.tierList.count({ where: { userId } })) >= MAX_TIER_LISTS_PER_USER) {
      throw new HttpError(409, `Можно создать не больше ${MAX_TIER_LISTS_PER_USER} тир-листов`);
    }
    const now = new Date();
    const tiers = (input.preset === "classic" ? DEFAULT_TIERS : [{ name: "Лучшее", color: "#ff7f7f" }]).map((tier) => ({
      id: randomUUID(),
      ...tier,
    }));
    const list = await this.db.tierList.create({
      data: {
        id: recordId(),
        userId,
        title: input.title,
        description: input.description,
        visibility: input.visibility,
        status: "draft",
        tiers: tiers as unknown as Prisma.InputJsonValue,
        placements: [] as unknown as Prisma.InputJsonValue,
        publishedAt: null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    });
    return toDto(userId, list, await this.ownerOf(list));
  }

  async listMine(userId: string) {
    const lists = await this.db.tierList.findMany({ where: { userId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] });
    const owner = { id: userId, name: (await this.db.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? "" };
    return { items: lists.map((list) => toPreviewDto(userId, list, owner)) };
  }

  /** Someone's lists as the viewer may see them: only published and public ones, unless it is their own page. */
  async listOf(viewerId: string, ownerId: string) {
    const owner = OBJECT_ID.test(ownerId)
      ? await this.db.user.findFirst({ where: { id: ownerId, bannedAt: null }, select: { name: true } })
      : null;
    if (!owner) throw new HttpError(404, "Пользователь не найден");
    const where: Prisma.TierListWhereInput =
      viewerId === ownerId ? { userId: ownerId } : { userId: ownerId, status: "published", visibility: "public" };
    const lists = await this.db.tierList.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] });
    return { items: lists.map((list) => toPreviewDto(viewerId, list, { id: ownerId, name: owner.name })) };
  }

  async get(viewerId: string, id: string) {
    const list = await this.loadVisible(viewerId, id);
    return toDto(viewerId, list, await this.ownerOf(list));
  }

  /**
   * Saves the editor's whole state. The titles keep the name and poster they already have;
   * only titles new to this list are looked up. A save from an out-of-date copy is a 409.
   */
  async save(userId: string, id: string, input: SaveInput) {
    const list = await this.loadOwned(userId, id);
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

    const known = new Map(placementsOf(list).map((item) => [`${item.kind}:${item.mediaId}`, item]));
    const fresh = input.items.filter((item) => !known.has(`${item.kind}:${item.id}`));
    if (fresh.length > MAX_NEW_ITEMS_PER_SAVE) throw new HttpError(400, `За одно сохранение можно добавить не больше ${MAX_NEW_ITEMS_PER_SAVE} новых тайтлов`);
    const refs = new Map<string, Awaited<ReturnType<MediaService["getRef"]>>>();
    // A few lookups at a time: 25 one after another took 25 round trips to TMDB/RAWG.
    for (let start = 0; start < fresh.length; start += REF_CONCURRENCY) {
      const batch = fresh.slice(start, start + REF_CONCURRENCY);
      const found = await Promise.all(batch.map((item) => this.media.getRef(item.kind, item.id)));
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
    const result = await this.db.tierList.updateMany({
      where: { id: list.id, userId, version: input.version },
      data: {
        title: input.title,
        description: input.description,
        visibility: input.visibility,
        tiers: input.tiers as unknown as Prisma.InputJsonValue,
        placements: placements as unknown as Prisma.InputJsonValue,
        version: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    if (result.count === 0) throw new HttpError(409, "Тир-лист изменён в другом окне. Обновите страницу.");
    const updated = (await this.db.tierList.findUnique({ where: { id: list.id } }))!;
    return toDto(userId, updated, await this.ownerOf(updated));
  }

  async setPublished(userId: string, id: string, published: boolean) {
    const list = await this.loadOwned(userId, id);
    if (published && placementsOf(list).length === 0) throw new HttpError(400, "Добавьте хотя бы один тайтл, чтобы опубликовать");
    const now = new Date();
    const updated = await this.db.tierList.update({
      where: { id: list.id },
      data: {
        ...(published ? { status: "published", publishedAt: list.publishedAt ?? now } : { status: "draft" }),
        version: { increment: 1 },
        updatedAt: now,
      },
    });
    return toDto(userId, updated, await this.ownerOf(updated));
  }

  async remove(userId: string, id: string) {
    const list = await this.loadOwned(userId, id);
    await this.db.tierList.delete({ where: { id: list.id } });
  }

  private async ownerOf(list: TierListRow) {
    const user = await this.db.user.findUnique({ where: { id: list.userId }, select: { name: true } });
    return { id: list.userId, name: user?.name ?? "Удалённый пользователь" };
  }

  /** The list if the viewer may see it; for anyone else it does not exist. */
  private async loadVisible(viewerId: string, id: string): Promise<TierListRow> {
    if (!OBJECT_ID.test(id)) throw new HttpError(404, "Тир-лист не найден");
    const list = await this.db.tierList.findUnique({ where: { id } });
    if (!list || !canView(viewerId, list)) throw new HttpError(404, "Тир-лист не найден");
    return list;
  }

  private async loadOwned(userId: string, id: string): Promise<TierListRow> {
    const list = await this.loadVisible(userId, id);
    if (list.userId !== userId) throw new HttpError(403, "Это не ваш тир-лист");
    return list;
  }
}
