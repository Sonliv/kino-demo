import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { OAuthLinkModel, OAuthStateModel } from "../src/cmd/auth/oauth.models";
import { UserModel } from "../src/cmd/user/user.model";
import { ENV } from "../src/lib";
import { api, mockExternal, registerUser, useTestApp } from "./helpers";

useTestApp();

const CLIENT_ID = "test-client.apps.googleusercontent.com";
const saved = { id: ENV.GOOGLE_CLIENT_ID, secret: ENV.GOOGLE_CLIENT_SECRET, admin: ENV.SUPERADMIN_EMAIL };
beforeAll(() => {
  ENV.GOOGLE_CLIENT_ID = CLIENT_ID;
  ENV.GOOGLE_CLIENT_SECRET = "test-secret";
});
afterAll(() => {
  ENV.GOOGLE_CLIENT_ID = saved.id;
  ENV.GOOGLE_CLIENT_SECRET = saved.secret;
  ENV.SUPERADMIN_EMAIL = saved.admin;
});

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const idToken = (claims: Record<string, unknown>) => `${b64({ alg: "RS256" })}.${b64(claims)}.signature`;

type GoogleUser = { sub?: string; email?: string; email_verified?: boolean; name?: string };
let googleUser: GoogleUser = {};
let tokenStatus = 200;
let claimOverrides: Record<string, unknown> = {};
/** The nonce from the last authorize link: Google puts it into the id_token. */
let lastNonce = "";

beforeEach(() => {
  googleUser = { sub: "g-100", email: "alex@gmail.com", email_verified: true, name: "Алекс Смирнов" };
  tokenStatus = 200;
  claimOverrides = {};
  mockExternal((url) => {
    if (url.hostname !== "oauth2.googleapis.com" || url.pathname !== "/token") return undefined;
    if (tokenStatus !== 200) return { status: tokenStatus, body: { error: "invalid_grant" } };
    return {
      body: {
        access_token: "at",
        id_token: idToken({
          iss: "https://accounts.google.com",
          aud: CLIENT_ID,
          nonce: lastNonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
          ...googleUser,
          ...claimOverrides,
        }),
      },
    };
  });
});

const start = async (body: Record<string, unknown> = {}) => {
  const response = await api("/auth/oauth/google/start", { body });
  expect(response.status).toBe(200);
  const url = new URL(response.body.url);
  lastNonce = url.searchParams.get("nonce")!;
  return url;
};
const finish = (params: Record<string, string>) => api("/auth/oauth/google/finish", { body: { params } });
/** The whole round trip: our start, Google's page, the callback page. */
const signIn = async (body: Record<string, unknown> = {}) => {
  const url = await start(body);
  return finish({ state: url.searchParams.get("state")!, code: "code-1" });
};

describe("providers", () => {
  test("only configured providers are listed, and the list is public", async () => {
    // Other providers may be configured by the local .env; only Google is under test here.
    expect((await api("/auth/providers")).body.items).toContainEqual({ id: "google", title: "Google" });
    ENV.GOOGLE_CLIENT_ID = "";
    try {
      expect((await api("/auth/providers")).body.items).not.toContainEqual({ id: "google", title: "Google" });
      expect((await api("/auth/oauth/google/start", { body: {} })).status).toBe(404);
    } finally {
      ENV.GOOGLE_CLIENT_ID = CLIENT_ID;
    }
    expect((await api("/auth/oauth/nope/start", { body: {} })).status).toBe(404);
  });

  test("the Google link carries PKCE, state, nonce and the callback page", async () => {
    const url = await start();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/auth/callback/google");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    // Only a hash of the state is stored.
    const state = url.searchParams.get("state")!;
    expect(await OAuthStateModel.countDocuments({ stateHash: state })).toBe(0);
    expect(await OAuthStateModel.countDocuments()).toBe(1);
  });
});

describe("signing in with Google", () => {
  test("a new person gets an account with the confirmed address, the Google name and no password", async () => {
    const response = await signIn({ redirect: "/movie/603" });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ mode: "signed_in", created: true, redirect: "/movie/603" });
    expect(response.body.user).toMatchObject({
      name: "Алекс Смирнов",
      email: "alex@gmail.com",
      email_verified: true,
      verification_required: false,
      has_password: false,
      linked_providers: ["google"],
    });
    const me = await api("/user/me", { token: response.body.token });
    expect(me.status).toBe(200);

    // The second time it is the same account.
    const again = await signIn();
    expect(again.body).toMatchObject({ mode: "signed_in", created: false });
    expect(again.body.user.id).toBe(response.body.user.id);
    expect(await UserModel.countDocuments()).toBe(1);
  });

  test("an unconfirmed Google address is not taken; several accounts can be without one", async () => {
    googleUser = { sub: "g-1", email: "x@gmail.com", email_verified: false, name: "[]" };
    const first = await signIn();
    expect(first.body.user).toMatchObject({ email: null, name: "Пользователь", verification_required: false });

    googleUser = { sub: "g-2", name: "Второй" };
    const second = await signIn();
    expect(second.status).toBe(200);
    expect(second.body.user.email).toBeNull();
    expect(await UserModel.countDocuments({ email: { $exists: false } })).toBe(2);
  });

  test("a password login to an account without a password fails like a wrong password", async () => {
    await signIn();
    const response = await api("/user/login", { body: { email: "alex@gmail.com", password: "whatever" } });
    expect(response.status).toBe(401);
    expect(response.body.message).toBe("Неверная почта или пароль");
  });

  test("the same confirmed address joins the existing account and keeps its password", async () => {
    const { user } = await registerUser("alex@gmail.com", "secret1");
    const response = await signIn();
    expect(response.body).toMatchObject({ mode: "signed_in", created: false });
    expect(response.body.user).toMatchObject({ id: user.id, has_password: true, linked_providers: ["google"] });
    expect((await api("/user/login", { body: { email: "alex@gmail.com", password: "secret1" } })).status).toBe(200);
  });

  test("an account that never confirmed the address loses the password its maker chose", async () => {
    const { token, user } = await registerUser("alex@gmail.com", "secret1", { verified: false });
    const response = await signIn();
    expect(response.body.user).toMatchObject({ id: user.id, has_password: false, email_verified: true });
    // The stranger's session and password no longer work.
    expect((await api("/user/me", { token })).status).toBe(401);
    expect((await api("/user/login", { body: { email: "alex@gmail.com", password: "secret1" } })).status).toBe(401);
  });

  test("the state works once, expires, and must match", async () => {
    const url = await start();
    const state = url.searchParams.get("state")!;
    expect((await finish({ state: "forged", code: "c" })).status).toBe(400);
    expect((await finish({ state, code: "c" })).status).toBe(200);
    expect((await finish({ state, code: "c" })).status).toBe(400);

    const late = await start();
    await OAuthStateModel.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await finish({ state: late.searchParams.get("state")!, code: "c" })).status).toBe(400);
  });

  test("a cancelled sign-in, a stale code and a token for someone else are refused", async () => {
    let url = await start();
    const cancelled = await finish({ state: url.searchParams.get("state")!, error: "access_denied" });
    expect(cancelled.status).toBe(400);
    expect(cancelled.body.message).toBe("Вход через Google отменён");

    tokenStatus = 400;
    url = await start();
    expect((await finish({ state: url.searchParams.get("state")!, code: "old" })).status).toBe(400);
    tokenStatus = 500;
    url = await start();
    expect((await finish({ state: url.searchParams.get("state")!, code: "c" })).status).toBe(502);
    tokenStatus = 200;

    for (const bad of [{ aud: "another-app" }, { iss: "https://evil.example" }, { nonce: "replayed" }, { exp: 1 }]) {
      claimOverrides = bad;
      url = await start();
      expect((await finish({ state: url.searchParams.get("state")!, code: "c" })).status).toBe(400);
    }
    expect(await UserModel.countDocuments()).toBe(0);
  });

  test("only a path on this site is kept as the place to return to", async () => {
    for (const redirect of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
      expect((await signIn({ redirect })).body.redirect).toBeNull();
    }
  });

  test("a banned account cannot sign in through Google", async () => {
    const first = await signIn();
    await UserModel.updateOne({ _id: first.body.user.id }, { $set: { bannedAt: new Date(), banReason: "спам" } });
    const response = await signIn();
    expect(response.status).toBe(403);
    expect(response.body.code).toBe("banned");
  });

  test("the configured Super Admin address becomes Super Admin when Google confirms it", async () => {
    ENV.SUPERADMIN_EMAIL = "alex@gmail.com";
    const response = await signIn();
    const me = await api("/user/me", { token: response.body.token });
    expect(me.body.role).toBe("superadmin");
  });
});

describe("linking in settings", () => {
  const startLink = async (token: string) => {
    const response = await api("/auth/links/google", { token, body: { redirect: "/settings" } });
    expect(response.status).toBe(200);
    const url = new URL(response.body.url);
    lastNonce = url.searchParams.get("nonce")!;
    return url.searchParams.get("state")!;
  };

  test("needs a session; ties Google to the account even with another address", async () => {
    expect((await api("/auth/links/google", { body: {} })).status).toBe(401);
    const { token, user } = await registerUser("me@example.com", "secret1");
    const response = await finish({ state: await startLink(token), code: "c" });
    expect(response.body).toEqual({ mode: "linked", provider: "google", redirect: "/settings", moved_from: null });

    const links = await api("/auth/links", { token });
    expect(links.body.items).toEqual([{ provider: "google", label: "alex@gmail.com", linked_at: expect.any(String) }]);
    // Signing in with Google now opens this account.
    expect((await signIn()).body.user.id).toBe(user.id);
  });

  describe("a Google account that already signs in to another profile", () => {
    test("an empty profile made by mistake gives it up and is removed", async () => {
      // The person signed in with Google once and got a separate, empty profile.
      const stray = await signIn();
      const { token, user } = await registerUser("me@example.com", "secret1");
      const response = await finish({ state: await startLink(token), code: "c" });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ mode: "linked", moved_from: { name: "Алекс Смирнов", removed: true } });

      expect(await UserModel.exists({ _id: stray.body.user.id })).toBeNull();
      expect((await api("/user/me", { token: stray.body.token })).status).toBe(401);
      expect((await signIn()).body.user.id).toBe(user.id);
      expect(await OAuthLinkModel.countDocuments()).toBe(1);
    });

    test("a profile with another way in keeps it and only loses Google", async () => {
      const stray = await signIn();
      await api("/user/me", { token: stray.body.token, method: "PATCH", body: { newPassword: "strayPass1" } });
      const { token, user } = await registerUser("me@example.com", "secret1");

      const response = await finish({ state: await startLink(token), code: "c" });
      expect(response.body).toMatchObject({ mode: "linked", moved_from: { name: "Алекс Смирнов", removed: false } });
      expect((await signIn()).body.user.id).toBe(user.id);
      // The other profile still opens with its own password, without Google.
      const other = await api("/user/login", { body: { email: "alex@gmail.com", password: "strayPass1" } });
      expect(other.status).toBe(200);
      expect(other.body.user.linked_providers).toEqual([]);
    });

    test("a profile with ratings and no other way in is not stranded: refused with the way out", async () => {
      const stray = await signIn();
      await UserModel.updateOne(
        { _id: stray.body.user.id },
        { $push: { reviews: { kind: "movie", id: "603", name: "Матрица", rate: 9 } } },
      );
      const { token } = await registerUser("me@example.com", "secret1");
      const response = await finish({ state: await startLink(token), code: "c" });
      expect(response.status).toBe(409);
      expect(response.body.message).toContain("единственный способ входа в другой профиль «Алекс Смирнов»");
      expect(response.body.message).toContain("задайте там почту и пароль и отвяжите Google");
      expect((await signIn()).body.user.id).toBe(stray.body.user.id);
    });

    test("is refused when this profile already has another Google account, or the other one is blocked", async () => {
      const stray = await signIn();
      const { token, user } = await registerUser("me@example.com", "secret1");
      await OAuthLinkModel.create({ provider: "google", subject: "g-other", user: user.id });
      let response = await finish({ state: await startLink(token), code: "c" });
      expect(response.status).toBe(409);
      expect(response.body.message).toBe("К профилю уже привязан другой аккаунт Google. Сначала отвяжите его.");

      await OAuthLinkModel.deleteOne({ subject: "g-other" });
      await UserModel.updateOne({ _id: stray.body.user.id }, { $set: { bannedAt: new Date() } });
      response = await finish({ state: await startLink(token), code: "c" });
      expect(response.status).toBe(409);
      expect(await UserModel.exists({ _id: stray.body.user.id })).not.toBeNull();
    });
  });

  test("the last way to sign in cannot be untied; a password makes it possible", async () => {
    const { body } = await signIn();
    const token = body.token as string;
    const refused = await api("/auth/links/google", { token, method: "DELETE" });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe("Это единственный способ входа. Сначала задайте пароль.");

    // The first password needs no current one.
    const updated = await api("/user/me", { token, method: "PATCH", body: { newPassword: "newpass1" } });
    expect(updated.status).toBe(200);
    expect(updated.body.user.has_password).toBe(true);
    const fresh = updated.body.token as string;
    // The second one does.
    expect((await api("/user/me", { token: fresh, method: "PATCH", body: { newPassword: "other12" } })).status).toBe(400);

    expect((await api("/auth/links/google", { token: fresh, method: "DELETE" })).status).toBe(204);
    expect((await api("/auth/links/google", { token: fresh, method: "DELETE" })).status).toBe(404);
    expect(await OAuthLinkModel.countDocuments()).toBe(0);
    expect((await api("/user/me", { token: fresh })).body.linked_providers).toEqual([]);
    expect((await api("/user/login", { body: { email: "alex@gmail.com", password: "newpass1" } })).status).toBe(200);
  });

  test("an account without an address adds one with no password asked", async () => {
    googleUser = { sub: "g-9", name: "Без почты" };
    const { body } = await signIn();
    const token = body.token as string;
    const refused = await api("/auth/links/google", { token, method: "DELETE" });
    expect(refused.body.message).toBe("Это единственный способ входа. Сначала добавьте почту и задайте пароль.");

    const changed = await api("/auth/change-email", { token, body: { email: "new@example.com" } });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ email: "new@example.com", email_verified: false, verification_required: false });
  });

  test("an account with a password still has to give it to change the address", async () => {
    const { token } = await registerUser("me@example.com", "secret1");
    expect((await api("/auth/change-email", { token, body: { email: "new@example.com" } })).status).toBe(400);
  });
});

describe("the email index", () => {
  test("the old plain unique index is replaced, so many accounts can be without an address", async () => {
    const { migrateEmailIndex } = await import("../src/cmd/user/user.migrations");
    await UserModel.collection.dropIndex("email_1");
    await UserModel.collection.createIndex({ email: 1 }, { unique: true, name: "email_1" });
    await migrateEmailIndex();
    await UserModel.createIndexes();
    const index = (await UserModel.collection.indexes()).find((item) => item.name === "email_1");
    expect(index?.partialFilterExpression).toEqual({ email: { $type: "string" } });
    await UserModel.create([{ name: "A" }, { name: "B" }]);
    expect(await UserModel.countDocuments()).toBe(2);
  });
});
