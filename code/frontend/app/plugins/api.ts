import { AUTH_TOKEN_COOKIE, AUTH_TOKEN_MAX_AGE, AUTH_USER_STATE } from "~/constants/auth";
import { OPEN_ROUTES, PUBLIC_ROUTES, ROUTES, isGuestPage } from "~/constants/routes";
import type { User } from "~/types/api";

const API_TIMEOUT_MS = 15_000;

/**
 * `$api` — $fetch bound to the backend that attaches the session token.
 * A 401 means the session is gone (expired, revoked by a password change,
 * or the user was deleted): token and user are cleared and, in the browser,
 * the user is sent to /login and brought back after signing in.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const config = useRuntimeConfig();
  const user = useState<User | null>(AUTH_USER_STATE, () => null);
  const authToken = useCookie<string | null>(AUTH_TOKEN_COOKIE, {
    sameSite: "lax",
    // Disable via NUXT_PUBLIC_AUTH_COOKIE_SECURE=false when serving over plain http.
    secure: !import.meta.dev && config.public.authCookieSecure,
    maxAge: AUTH_TOKEN_MAX_AGE,
  });

  function endSession(requestUrl: string) {
    const hadSession = Boolean(authToken.value);
    authToken.value = null;
    user.value = null;
    // /user/me is only fetched by the auth middleware, which redirects itself.
    if (!import.meta.client || !hadSession || requestUrl.endsWith("/user/me")) return;

    const route = nuxtApp.$router.currentRoute.value;
    if (PUBLIC_ROUTES.includes(route.path) || OPEN_ROUTES.includes(route.path)) return;
    // A guest may stay on this page: the visitor keeps reading and is asked to sign in when they act.
    if (isGuestPage(route.path)) {
      nuxtApp.runWithContext(() => useToast().show("Сессия истекла. Войдите снова, чтобы оценивать и сохранять."));
      return;
    }
    nuxtApp.runWithContext(() => {
      useToast().show("Сессия истекла. Войдите снова.");
      return navigateTo({ path: ROUTES.login, query: { redirect: route.fullPath } });
    });
  }

  // While rendering on the server, production calls the backend over the internal network and says who the
  // visitor is: the backend limits requests per address, and without this all visitors would share one.
  // Only the last X-Forwarded-For entry is the visitor: our proxy wrote it, anything before came from outside.
  const internalBase = import.meta.server ? String(config.apiBaseInternal || "") : "";
  const visitor = internalBase
    ? (useRequestHeaders(["x-forwarded-for"])["x-forwarded-for"]?.split(",").at(-1)?.trim() ||
      useRequestEvent()?.node.req.socket.remoteAddress)
    : undefined;

  const api = $fetch.create({
    baseURL: internalBase || config.public.apiBase,
    // A hung request must not block later list mutations (they run in order).
    timeout: API_TIMEOUT_MS,
    onRequest({ options }) {
      if (visitor) options.headers.set("X-Forwarded-For", visitor);
      if (authToken.value) {
        options.headers.set("Authorization", `Bearer ${authToken.value}`);
      }
    },
    onResponseError({ request, response }) {
      // A banned account is signed out like an expired session; the message explains why.
      const isBanned = response.status === 403 && response._data?.code === "banned";
      if (isBanned && import.meta.client) nuxtApp.runWithContext(() => useToast().error(String(response._data?.message ?? "Аккаунт заблокирован")));
      if (response.status === 401 || isBanned) {
        endSession(typeof request === "string" ? request : request.url);
      }
    },
  });

  return {
    provide: { api, authToken },
  };
});
