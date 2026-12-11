import { createRoute, z } from "@hono/zod-openapi";
import { lineSchema, textSchema } from "../../lib/text";
import { createRouter, currentUserId, errorResponse, json, jsonBody, rateLimit } from "../../lib";
import { MediaIdSchema, MediaKindSchema } from "../media/media.schema";
import { ObjectIdSchema } from "../social/social.schema";
import { MAX_ITEMS, MAX_TIERS, TIER_LIST_STATUSES, TIER_LIST_VISIBILITIES } from "./tierlists.models";
import { tierListsService } from "./tierlists.service";

const tags = ["Tier lists"];
const security = [{ BearerAuth: [] }];
const errors = { 401: errorResponse("Требуется вход"), 404: errorResponse("Не найдено") };

const TitleSchema = lineSchema(1, 80, { min: "Введите название", max: "Не длиннее 80 символов" });
const DescriptionSchema = textSchema(0, 300, { max: "Не длиннее 300 символов" });
const VisibilitySchema = z.enum(TIER_LIST_VISIBILITIES);

const TierSchema = z.object({
  id: z.string().min(1).max(64),
  name: lineSchema(1, 30, { min: "Назовите уровень", max: "Название уровня не длиннее 30 символов" }),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Цвет в формате #RRGGBB"),
});

const ItemSchema = z.object({
  kind: MediaKindSchema,
  id: z.string(),
  name: z.string(),
  poster: z.string().nullable(),
  year: z.number().int().nullable(),
  tier_id: z.string().nullable(),
});

const TierListSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    visibility: VisibilitySchema,
    status: z.enum(TIER_LIST_STATUSES),
    version: z.number().int(),
    items_count: z.number().int(),
    ranked_count: z.number().int(),
    tiers: z.array(TierSchema),
    items: z.array(ItemSchema).openapi({ description: "In lists: a preview with only ranked titles, at most 8 per row; all of them when a single tier list is opened" }),
    owner: z.object({ id: z.string(), name: z.string() }),
    is_mine: z.boolean(),
    published_at: z.iso.datetime().nullable(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
  })
  .openapi("TierList");

const idParams = z.object({ id: ObjectIdSchema });

export const tierListsController = createRouter().basePath("/tier-lists");

tierListsController.openapi(
  createRoute({
    method: "get",
    path: "/",
    tags,
    security,
    summary: "Your tier lists, drafts included",
    responses: { 200: json(z.object({ items: z.array(TierListSchema) }), "Tier lists"), 401: errors[401] },
  }),
  async (c) => c.json(await tierListsService.listMine(currentUserId(c)), 200),
);

tierListsController.openapi(
  createRoute({
    method: "post",
    path: "/",
    tags,
    security,
    summary: "Start a tier list",
    middleware: [rateLimit({ name: "tierlist-create", limit: 60, windowMs: 60 * 60_000 })],
    request: jsonBody(
      z.object({
        title: TitleSchema,
        description: DescriptionSchema.default(""),
        visibility: VisibilitySchema.default("public"),
        preset: z.enum(["classic", "empty"]).default("classic").openapi({ description: "classic: S A B C D. empty: one row" }),
      }),
    ),
    responses: { 201: json(TierListSchema, "Created as a draft"), 400: errorResponse("Invalid input"), 409: errorResponse("Limit reached"), 401: errors[401] },
  }),
  async (c) => c.json(await tierListsService.create(currentUserId(c), c.req.valid("json")), 201),
);

tierListsController.openapi(
  createRoute({
    method: "get",
    path: "/{id}",
    tags,
    security,
    summary: "A tier list with its titles",
    description: "Its owner always sees it. Others see it only when it is published and public; otherwise it does not exist for them.",
    request: { params: idParams },
    responses: { 200: json(TierListSchema, "Tier list"), ...errors },
  }),
  async (c) => c.json(await tierListsService.get(currentUserId(c), c.req.valid("param").id), 200),
);

tierListsController.openapi(
  createRoute({
    method: "put",
    path: "/{id}",
    tags,
    security,
    summary: "Save the editor's state",
    description: "Send the version you started from. If the list was changed elsewhere meanwhile, the answer is 409.",
    middleware: [rateLimit({ name: "tierlist-save", limit: 240, windowMs: 60 * 60_000 })],
    request: {
      params: idParams,
      ...jsonBody(
        z.object({
          title: TitleSchema,
          description: DescriptionSchema.default(""),
          visibility: VisibilitySchema,
          tiers: z.array(TierSchema).min(1, "Нужен хотя бы один уровень").max(MAX_TIERS),
          items: z.array(z.object({ kind: MediaKindSchema, id: MediaIdSchema, tier_id: z.string().max(64).nullable() })).max(MAX_ITEMS),
          version: z.number().int().min(1),
        }),
      ),
    },
    responses: {
      200: json(TierListSchema, "Saved"),
      400: errorResponse("Invalid input"),
      403: errorResponse("Not your tier list"),
      409: errorResponse("Changed elsewhere"),
      ...errors,
    },
  }),
  async (c) => {
    const body = c.req.valid("json");
    return c.json(
      await tierListsService.save(currentUserId(c), c.req.valid("param").id, {
        title: body.title,
        description: body.description,
        visibility: body.visibility,
        tiers: body.tiers,
        items: body.items.map((item) => ({ kind: item.kind, id: item.id, tierId: item.tier_id })),
        version: body.version,
      }),
      200,
    );
  },
);

for (const [path, published, summary] of [
  ["publish", true, "Publish a tier list"],
  ["unpublish", false, "Take a tier list back to drafts"],
] as const) {
  tierListsController.openapi(
    createRoute({
      method: "post",
      path: `/{id}/${path}`,
      tags,
      security,
      summary,
      request: { params: idParams },
      responses: { 200: json(TierListSchema, "Updated"), 400: errorResponse("Nothing to publish"), 403: errorResponse("Not your tier list"), ...errors },
    }),
    async (c) => c.json(await tierListsService.setPublished(currentUserId(c), c.req.valid("param").id, published), 200),
  );
}

tierListsController.openapi(
  createRoute({
    method: "delete",
    path: "/{id}",
    tags,
    security,
    summary: "Delete a tier list",
    request: { params: idParams },
    responses: { 204: { description: "Deleted" }, 403: errorResponse("Not your tier list"), ...errors },
  }),
  async (c) => {
    await tierListsService.remove(currentUserId(c), c.req.valid("param").id);
    return c.body(null, 204);
  },
);

export const userTierListsController = createRouter();

userTierListsController.openapi(
  createRoute({
    method: "get",
    path: "/users/{id}/tier-lists",
    tags,
    security,
    summary: "A user's tier lists that you may see",
    description: "Drafts and private lists are left out for everyone but their owner.",
    request: { params: idParams },
    responses: { 200: json(z.object({ items: z.array(TierListSchema) }), "Tier lists"), ...errors },
  }),
  async (c) => c.json(await tierListsService.listOf(currentUserId(c), c.req.valid("param").id), 200),
);
