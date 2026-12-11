import { describe, expect, test } from "bun:test";
import { AuditLogModel } from "../src/cmd/admin/audit";
import { NotificationModel } from "../src/cmd/notifications/notifications.models";
import { TierListModel } from "../src/cmd/tierlists/tierlists.models";
import { UserModel } from "../src/cmd/user/user.model";
import { api, externalCallCount, mockExternal, registerWithRole, tmdbMovie, useTestApp } from "./helpers";

useTestApp();

const people = async () => ({
  alice: await registerWithRole("alice@example.com", "user"),
  bob: await registerWithRole("bob@example.com", "user"),
  admin: await registerWithRole("admin@example.com", "admin"),
});

type Who = { token: string };
const create = (who: Who, body: Record<string, unknown> = {}) => api("/tier-lists", { token: who.token, body: { title: "Лучшие фильмы", ...body } });

/** The editor's state as the client would send it. */
const state = (list: any, overrides: Record<string, unknown> = {}) => ({
  title: list.title,
  description: list.description,
  visibility: list.visibility,
  tiers: list.tiers,
  items: list.items.map((item: any) => ({ kind: item.kind, id: item.id, tier_id: item.tier_id })),
  version: list.version,
  ...overrides,
});
const save = (who: Who, list: any, overrides: Record<string, unknown> = {}) =>
  api(`/tier-lists/${list.id}`, { token: who.token, method: "PUT", body: state(list, overrides) });

/** A draft with two titles: one ranked in the first tier, one waiting in the pool. */
async function filled(who: Who) {
  const list = (await create(who)).body;
  const result = await save(who, list, {
    items: [
      { kind: "movie", id: "603", tier_id: list.tiers[0].id },
      { kind: "movie", id: "604", tier_id: null },
    ],
  });
  return result.body;
}

describe("starting a tier list", () => {
  test("a classic list comes with S A B C D, an empty one with a single row; both start as private drafts to others", async () => {
    const { alice } = await people();

    const classic = await create(alice);
    expect(classic.status).toBe(201);
    expect(classic.body.tiers.map((tier: any) => tier.name)).toEqual(["S", "A", "B", "C", "D"]);
    expect(classic.body).toMatchObject({ status: "draft", visibility: "public", version: 1, items_count: 0, is_mine: true });
    expect(new Set(classic.body.tiers.map((tier: any) => tier.id)).size).toBe(5);

    expect((await create(alice, { preset: "empty", title: "Другой" })).body.tiers).toHaveLength(1);
  });

  test("the title is required and limited; a guest cannot create", async () => {
    const { alice } = await people();
    expect((await create(alice, { title: "  " })).status).toBe(400);
    expect((await create(alice, { title: "а".repeat(81) })).status).toBe(400);
    expect((await create(alice, { description: "а".repeat(301) })).status).toBe(400);
    expect((await create(alice, { preset: "huge" })).status).toBe(400);
    expect((await api("/tier-lists", { body: { title: "x" } })).status).toBe(401);
  });

  test("there is a limit on how many lists a person can have", async () => {
    const { alice } = await people();
    await TierListModel.insertMany(Array.from({ length: 30 }, (_, index) => ({ user: alice.id, title: `Список ${index}` })));
    expect((await create(alice)).status).toBe(409);
  });
});

describe("saving", () => {
  test("titles get a name and poster from the catalogue, keep their place and survive a reload", async () => {
    const { alice } = await people();
    const list = await filled(alice);

    expect(list.version).toBe(2);
    expect(list.items).toMatchObject([
      { kind: "movie", id: "603", name: "Фильм 603", tier_id: list.tiers[0].id, year: 2024 },
      { kind: "movie", id: "604", tier_id: null },
    ]);
    expect(list).toMatchObject({ items_count: 2, ranked_count: 1 });
    expect((await api(`/tier-lists/${list.id}`, { token: alice.token })).body.items).toHaveLength(2);
  });

  test("a title that is already in the list is not looked up again and keeps its snapshot", async () => {
    const { alice } = await people();
    const list = await filled(alice);
    const before = externalCallCount();
    mockExternal((url) => (url.pathname === "/3/movie/603" ? { body: tmdbMovie(603, { title: "Переименован" }) } : undefined));

    const moved = await save(alice, list, { items: [{ kind: "movie", id: "603", tier_id: list.tiers[1].id }] });

    expect(moved.body.items[0]).toMatchObject({ name: "Фильм 603", tier_id: list.tiers[1].id });
    expect(externalCallCount()).toBe(before);
  });

  test("tiers can be renamed, recoloured, added and removed; the title and visibility change too", async () => {
    const { alice } = await people();
    const list = await filled(alice);
    const tiers = [{ id: "own-id-1", name: "Шедевры", color: "#112233" }, ...list.tiers.slice(1, 3)];

    const result = await save(alice, list, {
      title: "Новое имя",
      description: "Описание",
      visibility: "private",
      tiers,
      items: [{ kind: "movie", id: "603", tier_id: "own-id-1" }],
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ title: "Новое имя", description: "Описание", visibility: "private" });
    expect(result.body.tiers[0]).toEqual({ id: "own-id-1", name: "Шедевры", color: "#112233" });
    expect(result.body.tiers).toHaveLength(3);
  });

  test("a broken state is refused and changes nothing", async () => {
    const { alice } = await people();
    const list = await filled(alice);
    const first = list.tiers[0];
    const refused = async (overrides: Record<string, unknown>) => (await save(alice, list, overrides)).status;

    expect(await refused({ tiers: [] })).toBe(400);
    expect(await refused({ tiers: Array.from({ length: 11 }, (_, index) => ({ id: `t${index}`, name: "T", color: "#ffffff" })), items: [] })).toBe(400);
    expect(await refused({ tiers: [first, { ...first }] })).toBe(400);
    expect(await refused({ tiers: [{ ...first, color: "red" }] })).toBe(400);
    expect(await refused({ tiers: [{ ...first, name: "" }] })).toBe(400);
    expect(await refused({ tiers: [{ ...first, name: "а".repeat(31) }] })).toBe(400);
    expect(await refused({ items: [{ kind: "movie", id: "603", tier_id: "no-such-tier" }] })).toBe(400);
    expect(await refused({ items: [{ kind: "movie", id: "603", tier_id: null }, { kind: "movie", id: "603", tier_id: null }] })).toBe(400);
    expect(await refused({ items: [{ kind: "book", id: "1", tier_id: null }] })).toBe(400);
    expect(await refused({ items: Array.from({ length: 201 }, (_, index) => ({ kind: "movie", id: String(index + 1), tier_id: null })) })).toBe(400);
    expect(await refused({ title: "" })).toBe(400);
    expect(await refused({ visibility: "friends" })).toBe(400);
    expect((await TierListModel.findById(list.id))!.version).toBe(2);
  });

  test("too many new titles at once and an unknown title are refused", async () => {
    const { alice } = await people();
    const list = (await create(alice)).body;
    const many = Array.from({ length: 26 }, (_, index) => ({ kind: "movie", id: String(1000 + index), tier_id: null }));
    expect((await save(alice, list, { items: many })).status).toBe(400);

    mockExternal((url) => (url.pathname.endsWith("/999") ? { status: 404, body: {} } : undefined));
    expect((await save(alice, list, { items: [{ kind: "movie", id: "999", tier_id: null }] })).status).toBe(404);
    expect((await TierListModel.findById(list.id))!.placements).toHaveLength(0);
  });

  test("a save from an out-of-date copy is refused, so nothing is overwritten silently", async () => {
    const { alice } = await people();
    const list = (await create(alice)).body;
    await save(alice, list, { title: "Из первой вкладки" });

    const stale = await save(alice, list, { title: "Из второй вкладки" });

    expect(stale.status).toBe(409);
    expect((await TierListModel.findById(list.id))!.title).toBe("Из первой вкладки");
  });

  test("two saves started from the same copy at the same time: one wins, one is refused", async () => {
    const { alice } = await people();
    const list = (await create(alice)).body;

    const results = await Promise.all([save(alice, list, { title: "Раз" }), save(alice, list, { title: "Два" })]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect((await TierListModel.findById(list.id))!.version).toBe(2);
  });

  test("somebody else's list cannot be saved; one that is not visible to them does not exist", async () => {
    const { alice, bob } = await people();
    const draft = (await create(alice)).body;
    const published = await filled(alice);
    await api(`/tier-lists/${published.id}/publish`, { token: alice.token, method: "POST" });

    expect((await save(bob, draft, { title: "Взлом" })).status).toBe(404);
    expect((await save(bob, { ...published, version: 3 }, { title: "Взлом" })).status).toBe(403);
    expect((await TierListModel.findById(published.id))!.title).toBe("Лучшие фильмы");
    expect((await api(`/tier-lists/${draft.id}`, { method: "PUT", body: state(draft) })).status).toBe(401);
  });
});

describe("who may see a tier list", () => {
  test("a draft or private list exists only for its owner, whoever asks", async () => {
    const { alice, bob, admin } = await people();
    const draft = await filled(alice);
    const secret = await filled(alice);
    await api(`/tier-lists/${secret.id}/publish`, { token: alice.token, method: "POST" });
    await save(alice, { ...secret, version: 3 }, { visibility: "private" });

    for (const stranger of [bob, admin]) {
      expect((await api(`/tier-lists/${draft.id}`, { token: stranger.token })).status).toBe(404);
      expect((await api(`/tier-lists/${secret.id}`, { token: stranger.token })).status).toBe(404);
      expect((await api(`/users/${alice.id}/tier-lists`, { token: stranger.token })).body.items).toEqual([]);
    }
    expect((await api(`/tier-lists/${draft.id}`, { token: alice.token })).status).toBe(200);
    expect((await api(`/users/${alice.id}/tier-lists`, { token: alice.token })).body.items).toHaveLength(2);
  });

  test("a published public list is open to everyone signed in, read-only, and also listed on its owner's page", async () => {
    const { alice, bob } = await people();
    const list = await filled(alice);
    await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" });

    const seen = await api(`/tier-lists/${list.id}`, { token: bob.token });
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ is_mine: false, owner: { name: "alice" }, status: "published" });
    expect(seen.body.items).toHaveLength(2);
    const listing = await api(`/users/${alice.id}/tier-lists`, { token: bob.token });
    expect(listing.body.items.map((item: any) => item.id)).toEqual([list.id]);
    expect(listing.body.items[0].items.map((item: any) => item.id)).toEqual(["603"]);
    expect((await api(`/tier-lists/${list.id}`, { method: "DELETE", token: bob.token })).status).toBe(403);
    expect((await api(`/tier-lists/${list.id}/unpublish`, { method: "POST", token: bob.token })).status).toBe(403);
  });

  test("unpublishing or making it private hides it again at once", async () => {
    const { alice, bob } = await people();
    const list = await filled(alice);
    const published = (await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" })).body;

    await api(`/tier-lists/${list.id}/unpublish`, { token: alice.token, method: "POST" });
    expect((await api(`/tier-lists/${list.id}`, { token: bob.token })).status).toBe(404);

    const again = (await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" })).body;
    expect((await api(`/tier-lists/${list.id}`, { token: bob.token })).status).toBe(200);
    await save(alice, again, { visibility: "private" });
    expect((await api(`/tier-lists/${list.id}`, { token: bob.token })).status).toBe(404);
    expect(published.published_at).toBeTruthy();
  });

  test("lists of a banned user are not shown; unknown ids are refused", async () => {
    const { alice, bob } = await people();
    const list = await filled(alice);
    await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" });
    await UserModel.updateOne({ _id: alice.id }, { $set: { bannedAt: new Date() } });

    expect((await api(`/users/${alice.id}/tier-lists`, { token: bob.token })).status).toBe(404);
    expect((await api("/tier-lists/nope", { token: bob.token })).status).toBe(400);
    expect((await api(`/tier-lists/${"0".repeat(24)}`, { token: bob.token })).status).toBe(404);
  });
});

describe("publishing and deleting", () => {
  test("an empty list cannot be published; a filled one can, and the first publication date is kept", async () => {
    const { alice } = await people();
    const empty = (await create(alice)).body;
    expect((await api(`/tier-lists/${empty.id}/publish`, { token: alice.token, method: "POST" })).status).toBe(400);

    const list = await filled(alice);
    const first = (await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" })).body;
    await api(`/tier-lists/${list.id}/unpublish`, { token: alice.token, method: "POST" });
    const second = (await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" })).body;
    expect(second.published_at).toBe(first.published_at);
    expect(second.version).toBeGreaterThan(first.version);
  });

  test("the owner deletes a list; afterwards it is gone", async () => {
    const { alice } = await people();
    const list = (await create(alice)).body;

    expect((await api(`/tier-lists/${list.id}`, { token: alice.token, method: "DELETE" })).status).toBe(204);

    expect(await TierListModel.countDocuments()).toBe(0);
    expect((await api(`/tier-lists/${list.id}`, { token: alice.token })).status).toBe(404);
    expect((await api("/tier-lists", { token: alice.token })).body.items).toEqual([]);
  });

  test("your own list overview contains drafts and previews only the ranked titles", async () => {
    const { alice } = await people();
    await filled(alice);
    const overview = await api("/tier-lists", { token: alice.token });
    expect(overview.body.items[0]).toMatchObject({ items_count: 2, ranked_count: 1, status: "draft" });
    expect(overview.body.items[0].items).toEqual([expect.objectContaining({ id: "603", tier_id: expect.any(String) })]);
  });

  test("an overview previews at most eight titles per row", async () => {
    const { alice } = await people();
    const list = (await create(alice)).body;
    const ids = Array.from({ length: 10 }, (_, index) => String(700 + index));
    const first = await save(alice, list, { items: ids.map((id) => ({ kind: "movie", id, tier_id: list.tiers[0].id })) });
    const toInput = (item: any) => ({ kind: item.kind, id: item.id, tier_id: item.tier_id });
    await save(alice, first.body, { items: [...first.body.items.map(toInput), { kind: "movie", id: "800", tier_id: list.tiers[1].id }] });

    const card = (await api("/tier-lists", { token: alice.token })).body.items[0];
    expect(card.items_count).toBe(11);
    expect(card.items.filter((item: any) => item.tier_id === list.tiers[0].id).map((item: any) => item.id)).toEqual(ids.slice(0, 8));
    expect(card.items.filter((item: any) => item.tier_id === list.tiers[1].id)).toHaveLength(1);
  });
});

describe("reports and moderation", () => {
  test("only a published public list can be reported, and not by its author", async () => {
    const { alice, bob } = await people();
    const draft = await filled(alice);
    const report = (who: Who, id: string) => api("/reports", { token: who.token, body: { target_type: "tier_list", target_id: id, reason: "spam" } });

    expect((await report(bob, draft.id)).status).toBe(404);
    await api(`/tier-lists/${draft.id}/publish`, { token: alice.token, method: "POST" });
    expect((await report(alice, draft.id)).status).toBe(400);
    const filed = await report(bob, draft.id);
    expect(filed.status).toBe(201);
    expect(filed.body).toMatchObject({ target_type: "tier_list", title: "Лучшие фильмы", target_user: { name: "alice" } });
  });

  test("a moderator can remove a reported list: the author is told, the journal records it, other reporters are answered", async () => {
    const { alice, bob, admin } = await people();
    const carol = await registerWithRole("carol@example.com", "user");
    const list = await filled(alice);
    await api(`/tier-lists/${list.id}/publish`, { token: alice.token, method: "POST" });
    const first = (await api("/reports", { token: bob.token, body: { target_type: "tier_list", target_id: list.id, reason: "inappropriate" } })).body;
    await api("/reports", { token: carol.token, body: { target_type: "tier_list", target_id: list.id, reason: "spam" } });

    const result = await api(`/admin/reports/${first.id}/resolve`, { token: admin.token, body: { resolution: "Нарушает правила", delete_content: true } });

    expect(result.status).toBe(200);
    expect(result.body.content_exists).toBe(false);
    expect(await TierListModel.countDocuments()).toBe(0);
    expect((await AuditLogModel.find().lean()).map((entry) => entry.action).sort()).toEqual(["report.resolve", "tier_list.delete"]);
    expect(await NotificationModel.countDocuments({ type: "content_removed", user: alice.id })).toBe(1);
    expect(await NotificationModel.countDocuments({ type: "report_update" })).toBe(2);
  });
});
