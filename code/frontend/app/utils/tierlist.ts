import type { Tier, TierList, TierListItem } from "~/types/api";

export interface TierRow {
  tier: Tier;
  items: TierListItem[];
}

export interface Board {
  rows: TierRow[];
  pool: TierListItem[];
}

/** Splits the flat list from the server into rows (in tier order) and the pool of unranked titles. */
export function toBoard(list: Pick<TierList, "tiers" | "items">): Board {
  const rows = list.tiers.map((tier) => ({ tier: { ...tier }, items: list.items.filter((item) => item.tier_id === tier.id) }));
  const ranked = new Set(rows.flatMap((row) => row.items.map((item) => `${item.kind}:${item.id}`)));
  // A title pointing at a missing tier is not lost: it goes back to the pool.
  const pool = list.items.filter((item) => !ranked.has(`${item.kind}:${item.id}`)).map((item) => ({ ...item, tier_id: null }));
  return { rows, pool };
}

/** The flat list the server expects, row by row and the pool last. */
export function fromBoard(board: Board): { id: string; kind: TierListItem["kind"]; tier_id: string | null }[] {
  return [
    ...board.rows.flatMap((row) => row.items.map((item) => ({ kind: item.kind, id: item.id, tier_id: row.tier.id }))),
    ...board.pool.map((item) => ({ kind: item.kind, id: item.id, tier_id: null })),
  ];
}

/** What the editor would save, as text: two equal boards give the same string, so "unsaved changes" is a comparison. */
export function boardSignature(meta: { title: string; description: string; visibility: string }, board: Board): string {
  return JSON.stringify([meta, board.rows.map((row) => [row.tier.id, row.tier.name, row.tier.color, row.items.map((item) => `${item.kind}:${item.id}`)]), board.pool.map((item) => `${item.kind}:${item.id}`)]);
}

export const hasTitle = (board: Board, kind: string, id: string) =>
  [...board.rows.flatMap((row) => row.items), ...board.pool].some((item) => item.kind === kind && item.id === id);

/** Moves a title to another row (or the pool when `tierId` is null), putting it last. Returns a new board. */
export function moveItem(board: Board, item: Pick<TierListItem, "kind" | "id">, tierId: string | null): Board {
  const found = [...board.rows.flatMap((row) => row.items), ...board.pool].find((candidate) => candidate.kind === item.kind && candidate.id === item.id);
  if (!found) return board;
  const same = (candidate: TierListItem) => candidate.kind === item.kind && candidate.id === item.id;
  const rows = board.rows.map((row) => ({ tier: row.tier, items: row.items.filter((candidate) => !same(candidate)) }));
  const pool = board.pool.filter((candidate) => !same(candidate));
  const moved = { ...found, tier_id: tierId };
  if (tierId === null) return { rows, pool: [...pool, moved] };
  return { rows: rows.map((row) => (row.tier.id === tierId ? { ...row, items: [...row.items, moved] } : row)), pool };
}

export function removeItem(board: Board, item: Pick<TierListItem, "kind" | "id">): Board {
  const keep = (candidate: TierListItem) => !(candidate.kind === item.kind && candidate.id === item.id);
  return { rows: board.rows.map((row) => ({ tier: row.tier, items: row.items.filter(keep) })), pool: board.pool.filter(keep) };
}

/** Deleting a row sends its titles back to the pool instead of throwing them away. */
export function removeTier(board: Board, tierId: string): Board {
  const row = board.rows.find((candidate) => candidate.tier.id === tierId);
  if (!row) return board;
  return {
    rows: board.rows.filter((candidate) => candidate.tier.id !== tierId),
    pool: [...board.pool, ...row.items.map((item) => ({ ...item, tier_id: null }))],
  };
}

export function moveTier(board: Board, tierId: string, delta: -1 | 1): Board {
  const index = board.rows.findIndex((row) => row.tier.id === tierId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= board.rows.length) return board;
  const rows = [...board.rows];
  [rows[index], rows[target]] = [rows[target]!, rows[index]!];
  return { rows, pool: board.pool };
}

/** Black or white text, whichever reads better on a row's colour. */
export function textOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(color.slice(index, index + 2), 16));
  return (r! * 299 + g! * 587 + b! * 114) / 1000 > 150 ? "#111111" : "#ffffff";
}
