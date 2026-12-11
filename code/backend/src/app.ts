import { swaggerUI } from "@hono/swagger-ui";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { HTTPException } from "hono/http-exception";
import { jwt } from "hono/jwt";
import { collageController } from "./cmd/media/collage.controllers";
import { mediaController } from "./cmd/media/media.controllers";
import { peopleController } from "./cmd/media/people.controllers";
import { adminController } from "./cmd/admin/admin.controllers";
import { attachmentsController, moderationController, reportsController, supportController } from "./cmd/support/support.controllers";
import { foldersController, userFoldersController } from "./cmd/folders/folders.controllers";
import { homeController } from "./cmd/home/home.controllers";
import { notificationsController } from "./cmd/notifications/notifications.controllers";
import { tierListsController, userTierListsController } from "./cmd/tierlists/tierlists.controllers";
import { profileController } from "./cmd/profile/profile.controllers";
import { importsController } from "./cmd/imports/imports.controllers";
import { authController } from "./cmd/auth/auth.controllers";
import { devOutbox, isOutboxActive } from "./cmd/auth/mailer";
import { engagementController } from "./cmd/social/engagement.controllers";
import { feedController } from "./cmd/social/feed.controllers";
import { likesController } from "./cmd/social/likes.controllers";
import { reviewsController } from "./cmd/social/reviews.controllers";
import { usersController } from "./cmd/social/users.controllers";
import { userController } from "./cmd/user/user.controllers";
import { userService } from "./cmd/user/user.service";
import { shareController } from "./cmd/share/share.controllers";
import { AVATAR_MAX_BYTES } from "./cmd/user/avatar";
import { APP_VERSION, createRouter, ENV, HttpError } from "./lib";

const PUBLIC_API_ROUTES = new Set([
  "/api/user/register",
  "/api/user/login",
  "/api/auth-collage",
  "/api/version",
  "/api/auth/verify-email",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/providers",
  "/api/dev/outbox",
]);
// Avatars are shown in <img> tags, which cannot send the Authorization header.
const PUBLIC_AVATAR_PATH = /^\/api\/user\/[0-9a-f]{24}\/avatar$/i;
// Signing in through Google and the like: the person has no token yet.
const PUBLIC_OAUTH_PATH = /^\/api\/auth\/oauth\/[a-z]{2,20}\/(start|finish)$/;
// Link previews: bots and people without an account. The routes themselves decide what a stranger may see.
const PUBLIC_SHARE_PATH = /^\/api\/share\/[^/]+\/[^/]+(\/image)?$/;
const isPublicPath = (path: string) =>
  PUBLIC_API_ROUTES.has(path) || PUBLIC_AVATAR_PATH.test(path) || PUBLIC_OAUTH_PATH.test(path) || PUBLIC_SHARE_PATH.test(path);

/**
 * GET routes a guest may read without signing in: the home page rows, search and everything a title page shows. With a token they work
 * as before (and a bad token is still a 401); without one the handler sees the viewer as GUEST_VIEWER_ID.
 * Handlers here must read the viewer through `viewerId(c)`, never `currentUserId(c)`.
 */
const GUEST_READABLE = [
  /^\/api\/media\/search$/,
  /^\/api\/media\/showcases$/,
  /^\/api\/home\/starter(\/picks)?$/,
  /^\/api\/media\/[^/]+\/[^/]+$/,
  /^\/api\/people\/[^/]+$/,
  /^\/api\/reviews$/,
  /^\/api\/likes\/[^/]+\/[^/]+$/,
  /^\/api\/activity\/[0-9a-f]{24}\/comments$/i,
  /^\/api\/comments\/[0-9a-f]{24}\/replies$/i,
];
const isGuestRequest = (c: Context) =>
  c.req.method === "GET" &&
  !c.req.header("Authorization") &&
  GUEST_READABLE.some((pattern) => pattern.test(c.req.path));
const skipsAuth = (c: Context) => isPublicPath(c.req.path) || isGuestRequest(c);

export const app = createRouter();

// Avatars and share pictures are loaded by <img> from the web app's origin, which differs from the API's: the default
// `same-origin` resource policy would make the browser refuse them. This wraps secureHeaders, so it has the last word.
app.use("*", async (c, next) => {
  await next();
  if (PUBLIC_AVATAR_PATH.test(c.req.path) || PUBLIC_SHARE_PATH.test(c.req.path)) c.res.headers.set("Cross-Origin-Resource-Policy", "cross-origin");
});

// Browsers get safe defaults (no sniffing, no framing); requests larger than any legitimate one are refused early.
app.use("*", secureHeaders());
// JSON lists (search, feeds, profiles) shrink several times with gzip. Pictures are already compressed and
// small bodies are not worth it: compress() skips both.
app.use("/api/*", compress());

const tooLarge = (c: Context) => c.json({ message: "Слишком большой запрос" }, 413);
const defaultBodyLimit = bodyLimit({ maxSize: 6 * 1024 * 1024, onError: tooLarge });
// A phone photo may be larger than other requests; it is shrunk to a small WebP before it is stored.
const avatarBodyLimit = bodyLimit({ maxSize: AVATAR_MAX_BYTES, onError: tooLarge });
app.use("/api/*", (c, next) =>
  c.req.path === "/api/user/me/avatar" ? avatarBodyLimit(c, next) : defaultBodyLimit(c, next),
);

app.use(
  "*",
  cors({
    origin: ENV.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

const requireJwt = jwt({ secret: ENV.JWT_SECRET, alg: "HS256" });

app.use("/api/*", (c, next) =>
  skipsAuth(c) ? next() : requireJwt(c, next),
);

// A valid signature is not enough: the user must still exist and the token
// must not predate the last password change.
app.use("/api/*", async (c, next) => {
  if (!skipsAuth(c)) {
    const session = await userService.assertActiveSession(c.get("jwtPayload"));
    c.set("role", session.role ?? "user");
  }
  await next();
});

// Public on purpose: lets anyone check which release is running (compare with docs/CHANGELOG.md).
app.get("/api/version", (c) => c.json({ version: APP_VERSION }));
app.route("/api", userController);
app.route("/api", shareController);
app.route("/api", authController);
app.route("/api", adminController);
app.route("/api", moderationController);
app.route("/api", attachmentsController);
app.route("/api", supportController);
app.route("/api", reportsController);
app.route("/api", notificationsController);
app.route("/api", tierListsController);
app.route("/api", profileController);
app.route("/api", importsController);
app.route("/api", userTierListsController);
app.route("/api", foldersController);
app.route("/api", userFoldersController);

// Development only: with no SMTP server configured the letters can be read here instead of in a mailbox.
// The route always exists, but answers 404 unless development mode is switched on explicitly.
app.get("/api/dev/outbox", (c) => {
  if (!ENV.DEV_OUTBOX || ENV.IS_PRODUCTION || !isOutboxActive()) return c.json({ message: "Не найдено" }, 404);
  return c.json({ items: devOutbox(c.req.query("to")) });
});
app.route("/api", mediaController);
app.route("/api", peopleController);
app.route("/api", homeController);
app.route("/api", collageController);
app.route("/api", usersController);
app.route("/api", reviewsController);
app.route("/api", likesController);
app.route("/api", feedController);
app.route("/api", engagementController);

app.notFound((c) => c.json({ message: "Не найдено" }, 404));

app.onError((error, c) => {
  if (error instanceof HttpError) {
    return c.json({ message: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
  }
  if (error instanceof HTTPException) {
    // Raised by the JWT middleware (missing/invalid/expired token) and by the validator for a body that is not JSON.
    // Their own texts are English and technical, so people get a plain Russian one.
    const message =
      error.status === 401
        ? "Сессия истекла или недействительна. Войдите снова."
        : error.status === 400
          ? "Некорректный формат запроса"
          : "Запрос не может быть выполнен";
    return c.json({ message }, error.status);
  }
  console.error(error);
  return c.json({ message: "Ошибка на сервере. Попробуйте позже." }, 500);
});

app.openAPIRegistry.registerComponent("securitySchemes", "BearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
});

// The interactive API docs are for development; a production server does not publish its API map.
if (!ENV.IS_PRODUCTION) app.doc("/docs", {
  openapi: "3.1.0",
  info: {
    title: "Kino API",
    version: APP_VERSION,
    description: "User accounts, movie search, watchlists and ratings",
  },
  servers: [{ url: "/", description: "Current environment" }],
});

if (!ENV.IS_PRODUCTION) app.get("/ui", swaggerUI({ url: "/docs" }));
