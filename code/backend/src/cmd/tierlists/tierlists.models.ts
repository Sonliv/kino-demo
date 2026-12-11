import { model, Schema } from "mongoose";
import { MEDIA_KINDS } from "../media/media.schema";

const ObjectId = Schema.Types.ObjectId;

export const MAX_TIER_LISTS_PER_USER = 30;
export const MAX_TIERS = 10;
export const MAX_ITEMS = 200;
/** New titles per save are looked up in TMDB or RAWG; the limit keeps one request from fanning out. */
export const MAX_NEW_ITEMS_PER_SAVE = 25;

export const TIER_LIST_STATUSES = ["draft", "published"] as const;
export type TierListStatus = (typeof TIER_LIST_STATUSES)[number];
export const TIER_LIST_VISIBILITIES = ["public", "private"] as const;
export type TierListVisibility = (typeof TIER_LIST_VISIBILITIES)[number];

const tierSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    color: { type: String, required: true },
  },
  { _id: false },
);

const placementSchema = new Schema(
  {
    kind: { type: String, enum: MEDIA_KINDS, required: true },
    mediaId: { type: String, required: true },
    name: { type: String, required: true },
    poster: { type: String, default: null },
    year: { type: Number, default: null },
    // null: still in the pool of titles that have not been ranked yet.
    tierId: { type: String, default: null },
  },
  { _id: false },
);

/**
 * A ranking of titles into rows (S, A, B...). The order of `placements` is the order on screen,
 * row by row. Someone else sees it only when it is published and public.
 */
const tierListSchema = new Schema(
  {
    user: { type: ObjectId, required: true },
    title: { type: String, required: true },
    description: { type: String, default: "" },
    tiers: { type: [tierSchema], default: [] },
    placements: { type: [placementSchema], default: [] },
    visibility: { type: String, enum: TIER_LIST_VISIBILITIES, default: "public" },
    status: { type: String, enum: TIER_LIST_STATUSES, default: "draft" },
    publishedAt: { type: Date, default: null },
    // Raised on every save: a save made from an out-of-date copy is refused instead of overwriting.
    version: { type: Number, default: 1 },
  },
  { versionKey: false, timestamps: true },
);
tierListSchema.index({ user: 1, updatedAt: -1 });
tierListSchema.index({ user: 1, status: 1, visibility: 1, publishedAt: -1 });

export const TierListModel = model("TierList", tierListSchema);

export const DEFAULT_TIERS = [
  { name: "S", color: "#ff7f7f" },
  { name: "A", color: "#ffbf7f" },
  { name: "B", color: "#ffdf7f" },
  { name: "C", color: "#bfff7f" },
  { name: "D", color: "#7fbfff" },
];
