import { createHash } from "node:crypto";
import { ENV, HttpError, viaProxy } from "../../lib";

export const PROVIDER_IDS = ["google", "discord", "steam", "telegram"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

/** What a provider tells us about the person after a successful sign-in. */
export interface ProviderProfile {
  /** The provider's stable id of the person. */
  subject: string;
  /** Display name on the provider's side; may be empty or unusable as a name here. */
  name: string;
  /** Only an address the provider has confirmed belongs to the person; otherwise null. */
  email: string | null;
  /** Shown in settings next to the provider: an address or a name. */
  label: string;
}

/** What was saved when the sign-in started and is needed to finish it. */
export interface PendingSignIn {
  state: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
}

export interface OAuthProvider {
  id: ProviderId;
  /** For people: "Google". */
  title: string;
  isConfigured(): boolean;
  /** The provider's page the browser is sent to. */
  authorizeUrl(pending: PendingSignIn): string;
  /** Turns the provider's answer (the query of the callback page) into a profile. Throws HttpError on failure. */
  finish(params: Record<string, string>, pending: PendingSignIn): Promise<ProviderProfile>;
}

export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** Reads the claims of a JWT without checking its signature: only for tokens received straight from the provider. */
export function decodeJwtClaims(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The person pressed "Cancel" on the provider's page, or the provider refused. */
function assertNotCancelled(params: Record<string, string>, title: string) {
  if (params.error === "access_denied") throw new HttpError(400, `Вход через ${title} отменён`);
  if (params.error) throw new HttpError(400, `${title} не разрешил вход. Попробуйте ещё раз.`);
}

const unreachable = (title: string) => new HttpError(502, `${title} не ответил. Попробуйте ещё раз чуть позже.`);

// --- Google: OpenID Connect with PKCE ---

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

const google: OAuthProvider = {
  id: "google",
  title: "Google",
  isConfigured: () => Boolean(ENV.GOOGLE_CLIENT_ID && ENV.GOOGLE_CLIENT_SECRET),

  authorizeUrl(pending) {
    const url = new URL(GOOGLE_AUTHORIZE);
    url.search = new URLSearchParams({
      client_id: ENV.GOOGLE_CLIENT_ID,
      redirect_uri: pending.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: pkceChallenge(pending.verifier),
      code_challenge_method: "S256",
      // Lets someone with several Google accounts pick the right one instead of being signed in silently.
      prompt: "select_account",
    }).toString();
    return url.toString();
  },

  async finish(params, pending) {
    assertNotCancelled(params, "Google");
    if (!params.code) throw new HttpError(400, "Google не вернул код входа. Попробуйте ещё раз.");

    let response: Response;
    try {
      response = await fetch(GOOGLE_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code: params.code,
          client_id: ENV.GOOGLE_CLIENT_ID,
          client_secret: ENV.GOOGLE_CLIENT_SECRET,
          redirect_uri: pending.redirectUri,
          grant_type: "authorization_code",
          code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw unreachable("Google");
    }
    const body = (await response.json().catch(() => null)) as { id_token?: unknown } | null;
    // A used or stale code: the person reloaded the callback page or took too long.
    if (response.status === 400) throw new HttpError(400, "Код входа Google устарел. Попробуйте войти ещё раз.");
    if (!response.ok || typeof body?.id_token !== "string") throw unreachable("Google");

    // The token came straight from Google over TLS in exchange for our secret, so its signature need not be
    // checked (OpenID Connect Core 3.1.3.7); the claims still are.
    const claims = decodeJwtClaims(body.id_token);
    const invalid = new HttpError(400, "Google вернул неподходящий ответ. Попробуйте ещё раз.");
    if (!claims || typeof claims.sub !== "string" || !claims.sub) throw invalid;
    if (!GOOGLE_ISSUERS.has(String(claims.iss))) throw invalid;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audience.includes(ENV.GOOGLE_CLIENT_ID)) throw invalid;
    if (claims.nonce !== pending.nonce) throw invalid;
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) throw invalid;

    const email =
      typeof claims.email === "string" && claims.email_verified === true ? claims.email.trim().toLowerCase() : null;
    const name = typeof claims.name === "string" ? claims.name : "";
    return { subject: claims.sub, name, email, label: email ?? name };
  },
};

// --- Discord: plain OAuth 2 (no OpenID), the profile comes from /users/@me. Blocked in Russia: server calls go
// through APP_OUTBOUND_PROXY; whether the person can open discord.com is up to them. ---

const DISCORD_AUTHORIZE = "https://discord.com/oauth2/authorize";
const DISCORD_API = "https://discord.com/api/v10";

const discord: OAuthProvider = {
  id: "discord",
  title: "Discord",
  isConfigured: () => Boolean(ENV.DISCORD_CLIENT_ID && ENV.DISCORD_CLIENT_SECRET),

  authorizeUrl(pending) {
    const url = new URL(DISCORD_AUTHORIZE);
    url.search = new URLSearchParams({
      client_id: ENV.DISCORD_CLIENT_ID,
      redirect_uri: pending.redirectUri,
      response_type: "code",
      scope: "identify email",
      state: pending.state,
      // Asks every time, so a person signed in to Discord as someone else sees whose account is being used.
      prompt: "consent",
    }).toString();
    return url.toString();
  },

  async finish(params, pending) {
    assertNotCancelled(params, "Discord");
    if (!params.code) throw new HttpError(400, "Discord не вернул код входа. Попробуйте ещё раз.");

    let token: Response;
    try {
      token = await fetch(`${DISCORD_API}/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: params.code,
          redirect_uri: pending.redirectUri,
          client_id: ENV.DISCORD_CLIENT_ID,
          client_secret: ENV.DISCORD_CLIENT_SECRET,
        }),
        signal: AbortSignal.timeout(10_000),
        ...viaProxy,
      });
    } catch {
      throw unreachable("Discord");
    }
    const tokenBody = (await token.json().catch(() => null)) as { access_token?: unknown } | null;
    if (token.status === 400) throw new HttpError(400, "Код входа Discord устарел. Попробуйте войти ещё раз.");
    if (!token.ok || typeof tokenBody?.access_token !== "string") throw unreachable("Discord");

    let me: Response;
    try {
      me = await fetch(`${DISCORD_API}/users/@me`, {
        headers: { Authorization: `Bearer ${tokenBody.access_token}` },
        signal: AbortSignal.timeout(10_000),
        ...viaProxy,
      });
    } catch {
      throw unreachable("Discord");
    }
    const user = (await me.json().catch(() => null)) as {
      id?: unknown;
      username?: unknown;
      global_name?: unknown;
      email?: unknown;
      verified?: unknown;
    } | null;
    if (!me.ok || typeof user?.id !== "string" || !user.id) throw unreachable("Discord");

    const email = typeof user.email === "string" && user.verified === true ? user.email.trim().toLowerCase() : null;
    const username = typeof user.username === "string" ? user.username : "";
    // global_name is the display name people chose; username is the unique handle.
    const name = typeof user.global_name === "string" && user.global_name ? user.global_name : username;
    return { subject: user.id, name, email, label: email ?? username };
  },
};

// --- Steam: OpenID 2.0. No client secret: Steam is asked whether its signed answer is genuine
// (check_authentication). It gives no address; the name comes from the Web API, hence the key. ---

const STEAM_OPENID = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const STEAM_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;

/** Our state travels inside return_to: OpenID 2.0 has no state of its own. */
const steamReturnTo = (pending: PendingSignIn) => `${pending.redirectUri}?state=${pending.state}`;

async function steamPersonaName(steamId: string): Promise<string> {
  const url = new URL("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/");
  url.search = new URLSearchParams({ key: ENV.STEAM_API_KEY, steamids: steamId }).toString();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const body = (await response.json().catch(() => null)) as { response?: { players?: { personaname?: unknown }[] } } | null;
    const name = body?.response?.players?.[0]?.personaname;
    return typeof name === "string" ? name : "";
  } catch {
    // The sign-in is proven already; without the name the account just gets the default one.
    return "";
  }
}

const steam: OAuthProvider = {
  id: "steam",
  title: "Steam",
  isConfigured: () => Boolean(ENV.STEAM_API_KEY),

  authorizeUrl(pending) {
    const url = new URL(STEAM_OPENID);
    url.search = new URLSearchParams({
      "openid.ns": OPENID_NS,
      "openid.mode": "checkid_setup",
      "openid.return_to": steamReturnTo(pending),
      "openid.realm": ENV.PUBLIC_URL,
      "openid.identity": `${OPENID_NS}/identifier_select`,
      "openid.claimed_id": `${OPENID_NS}/identifier_select`,
    }).toString();
    return url.toString();
  },

  async finish(params, pending) {
    if (params["openid.mode"] === "cancel") throw new HttpError(400, "Вход через Steam отменён");
    const invalid = new HttpError(400, "Steam вернул неподходящий ответ. Попробуйте ещё раз.");
    if (params["openid.mode"] !== "id_res") throw invalid;
    // The answer must be for this sign-in on this site and from Steam itself, not another OpenID server.
    if (params["openid.op_endpoint"] !== STEAM_OPENID) throw invalid;
    if (params["openid.return_to"] !== steamReturnTo(pending)) throw invalid;
    const claimed = params["openid.claimed_id"] ?? "";
    const steamId = STEAM_ID.exec(claimed)?.[1];
    if (!steamId || params["openid.identity"] !== claimed) throw invalid;
    // Every field Steam signed must be among the ones we send back for checking.
    const signed = (params["openid.signed"] ?? "").split(",");
    if (!["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce"].every((field) => signed.includes(field))) {
      throw invalid;
    }

    const check = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (key.startsWith("openid.")) check.set(key, value);
    check.set("openid.mode", "check_authentication");
    let text: string;
    try {
      const response = await fetch(STEAM_OPENID, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: check,
        signal: AbortSignal.timeout(10_000),
        ...viaProxy,
      });
      if (!response.ok) throw new Error(`Steam answered ${response.status}`);
      text = await response.text();
    } catch {
      throw unreachable("Steam");
    }
    if (!text.split("\n").some((line) => line.trim() === "is_valid:true")) throw invalid;

    const name = await steamPersonaName(steamId);
    return { subject: steamId, name, email: null, label: name || `Steam ${steamId}` };
  },
};

// --- Telegram: OpenID Connect with PKCE (core.telegram.org/bots/telegram-login). The client id and secret come from
// @BotFather → the bot → Login Widget, where the callback address must be listed under Allowed URLs.
// The server reaches oauth.telegram.org directly, without the outbound proxy. ---

const TELEGRAM_AUTHORIZE = "https://oauth.telegram.org/auth";
const TELEGRAM_TOKEN = "https://oauth.telegram.org/token";
const TELEGRAM_ISSUER = "https://oauth.telegram.org";

const telegram: OAuthProvider = {
  id: "telegram",
  title: "Telegram",
  isConfigured: () => Boolean(ENV.TELEGRAM_CLIENT_ID && ENV.TELEGRAM_CLIENT_SECRET),

  authorizeUrl(pending) {
    const url = new URL(TELEGRAM_AUTHORIZE);
    url.search = new URLSearchParams({
      client_id: ENV.TELEGRAM_CLIENT_ID,
      redirect_uri: pending.redirectUri,
      response_type: "code",
      scope: "openid profile",
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: pkceChallenge(pending.verifier),
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  },

  async finish(params, pending) {
    assertNotCancelled(params, "Telegram");
    // Telegram does not say how it reports a refusal: coming back without a code is one.
    if (!params.code) throw new HttpError(400, "Вход через Telegram отменён");

    let response: Response;
    try {
      response = await fetch(TELEGRAM_TOKEN, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${ENV.TELEGRAM_CLIENT_ID}:${ENV.TELEGRAM_CLIENT_SECRET}`).toString("base64")}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: params.code,
          redirect_uri: pending.redirectUri,
          client_id: ENV.TELEGRAM_CLIENT_ID,
          code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw unreachable("Telegram");
    }
    const body = (await response.json().catch(() => null)) as { id_token?: unknown } | null;
    if (response.status === 400) throw new HttpError(400, "Код входа Telegram устарел. Попробуйте войти ещё раз.");
    if (!response.ok || typeof body?.id_token !== "string") throw unreachable("Telegram");

    // As with Google, the token came straight from Telegram over TLS, so only the claims are checked.
    const claims = decodeJwtClaims(body.id_token);
    const invalid = new HttpError(400, "Telegram вернул неподходящий ответ. Попробуйте ещё раз.");
    if (!claims || claims.iss !== TELEGRAM_ISSUER) throw invalid;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audience.map(String).includes(ENV.TELEGRAM_CLIENT_ID)) throw invalid;
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) throw invalid;
    // Telegram documents nonce only for its JS library: check it when it is there.
    if (claims.nonce !== undefined && claims.nonce !== pending.nonce) throw invalid;
    // `id` is the person's Telegram id, which accounts are tied to; `sub` is a different number.
    const id = String(claims.id ?? "");
    if (!/^\d+$/.test(id)) throw invalid;

    const name = typeof claims.name === "string" ? claims.name : "";
    const username = typeof claims.preferred_username === "string" ? claims.preferred_username : "";
    return { subject: id, name, email: null, label: username ? `@${username}` : name || `Telegram ${id}` };
  },
};

const PROVIDERS: Record<ProviderId, OAuthProvider> = { google, discord, steam, telegram };

/** A configured provider, or 404 for an unknown or switched-off one. */
export function getProvider(id: string): OAuthProvider {
  const provider = (PROVIDERS as Record<string, OAuthProvider | undefined>)[id];
  if (!provider || !provider.isConfigured()) throw new HttpError(404, "Такой способ входа не настроен");
  return provider;
}

export const configuredProviders = () => PROVIDER_IDS.map((id) => PROVIDERS[id]).filter((provider) => provider.isConfigured());

/** Shown in messages: "Google". */
export const providerTitle = (id: string) => (PROVIDERS as Record<string, OAuthProvider | undefined>)[id]?.title ?? id;
