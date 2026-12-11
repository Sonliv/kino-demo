import { OpenAPIHono, z } from "@hono/zod-openapi";
import { validationMessage } from "./validation-messages";
import type { JwtVariables } from "hono/jwt";
import type { Role } from "./roles";

export type AppEnv = { Variables: JwtVariables & { role: Role } };

export const ErrorSchema = z
  .object({ message: z.string() })
  .openapi("Error");

/** OpenAPI response entry for an error status. */
export const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorSchema } },
});

/**
 * OpenAPIHono instance whose request validation failures are answered with
 * `400 { message }` — the same shape every other API error uses.
 */
export const createRouter = () =>
  new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        // Shown to people as is, so it is Russian and names the field in their words.
        return c.json({ message: validationMessage(result.error.issues) }, 400);
      }
    },
  });

/** OpenAPI response entry with a JSON body. */
export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

/** OpenAPI request entry with a required JSON body. */
export const jsonBody = <T extends z.ZodType>(schema: T) => ({
  body: { content: { "application/json": { schema } }, required: true },
});
