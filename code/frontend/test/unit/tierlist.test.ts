import { describe, expect, it } from "vitest";
import type { TierListItem } from "~/types/api";
import { type Board, boardSignature, fromBoard, hasTitle, moveItem, moveTier, removeItem, removeTier, toBoard } from "~/utils/tierlist";

const item = (id: string, tier_id: string | null, kind: TierListItem["kind"] = "movie"): TierListItem => ({ kind, id, name: `Тайтл ${id}`, poster: null, year: 2024, tier_id });
const tiers = [
  { id: "s", name: "S", color: "#ff0000" },
  { id: "a", name: "A", color: "#00ff00" },
];
const board = (): Board => toBoard({ tiers, items: [item("1", "s"), item("2", "a"), item("3", "s"), item("4", null)] });
const ids = (items: TierListItem[]) => items.map((entry) => entry.id);

describe("board", () => {
  it("splits the flat list into rows in tier order and a pool", () => {
    const result = board();
    expect(result.rows.map((row) => [row.tier.id, ids(row.items)])).toEqual([["s", ["1", "3"]], ["a", ["2"]]]);
    expect(ids(result.pool)).toEqual(["4"]);
  });

  it("a title pointing at a missing tier goes to the pool instead of vanishing", () => {
    const result = toBoard({ tiers, items: [item("9", "gone")] });
    expect(ids(result.pool)).toEqual(["9"]);
    expect(result.pool[0]!.tier_id).toBeNull();
  });

  it("goes back to the flat list row by row with the pool last, and round-trips", () => {
    const flat = fromBoard(board());
    expect(flat).toEqual([
      { kind: "movie", id: "1", tier_id: "s" },
      { kind: "movie", id: "3", tier_id: "s" },
      { kind: "movie", id: "2", tier_id: "a" },
      { kind: "movie", id: "4", tier_id: null },
    ]);
    expect(fromBoard(toBoard({ tiers, items: flat.map((entry) => item(entry.id, entry.tier_id)) }))).toEqual(flat);
  });

  it("moving a title puts it last in the new row, or in the pool, and does not touch the old board", () => {
    const original = board();
    const moved = moveItem(original, { kind: "movie", id: "1" }, "a");

    expect(ids(moved.rows[1]!.items)).toEqual(["2", "1"]);
    expect(ids(moved.rows[0]!.items)).toEqual(["3"]);
    expect(ids(original.rows[0]!.items)).toEqual(["1", "3"]);
    expect(ids(moveItem(original, { kind: "movie", id: "1" }, null).pool)).toEqual(["4", "1"]);
    expect(moveItem(original, { kind: "movie", id: "404" }, "a")).toBe(original);
  });

  it("the same id of another kind is a different title", () => {
    const mixed = toBoard({ tiers, items: [item("1", "s", "movie"), item("1", "s", "game")] });
    expect(hasTitle(mixed, "game", "1")).toBe(true);
    expect(hasTitle(mixed, "tv", "1")).toBe(false);
    expect(removeItem(mixed, { kind: "game", id: "1" }).rows[0]!.items.map((entry) => entry.kind)).toEqual(["movie"]);
  });

  it("deleting a row returns its titles to the pool", () => {
    const result = removeTier(board(), "s");
    expect(result.rows.map((row) => row.tier.id)).toEqual(["a"]);
    expect(ids(result.pool)).toEqual(["4", "1", "3"]);
    expect(removeTier(board(), "nope").rows).toHaveLength(2);
  });

  it("rows move up and down but not past the ends", () => {
    expect(moveTier(board(), "s", 1).rows.map((row) => row.tier.id)).toEqual(["a", "s"]);
    expect(moveTier(board(), "a", -1).rows.map((row) => row.tier.id)).toEqual(["a", "s"]);
    expect(moveTier(board(), "s", -1).rows.map((row) => row.tier.id)).toEqual(["s", "a"]);
    expect(moveTier(board(), "a", 1).rows.map((row) => row.tier.id)).toEqual(["s", "a"]);
  });

  it("the signature changes when anything the server stores changes, and only then", () => {
    const meta = { title: "T", description: "", visibility: "public" };
    const base = boardSignature(meta, board());

    expect(boardSignature({ ...meta }, board())).toBe(base);
    expect(boardSignature({ ...meta, title: "Другое" }, board())).not.toBe(base);
    expect(boardSignature({ ...meta, visibility: "private" }, board())).not.toBe(base);
    expect(boardSignature(meta, moveItem(board(), { kind: "movie", id: "1" }, "a"))).not.toBe(base);
    const renamed = board();
    renamed.rows[0]!.tier.name = "Шедевры";
    expect(boardSignature(meta, renamed)).not.toBe(base);
    const recoloured = board();
    recoloured.rows[0]!.tier.color = "#123456";
    expect(boardSignature(meta, recoloured)).not.toBe(base);
  });
});
