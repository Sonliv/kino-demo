import sharp from "sharp";
import { ENV, viaProxy } from "../../lib";

/**
 * An avatar is seen by everyone, on every page where its owner is: porn, gore or hate symbols on it are not
 * allowed. A model that sees pictures (Groq) looks at it before it is saved. Only the picture goes there: no
 * name, address or anything else about the person.
 */

export type AvatarVerdict = "ok" | "blocked" | "unknown";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const REQUEST_TIMEOUT_MS = 20_000;
/** Enough to tell what is on it, and few tokens: the model is billed per picture tile. */
const CHECK_SIZE = 256;

const PROMPT = `You moderate profile pictures (avatars) of a public film-rating website.
Block the picture if it shows any of:
- nudity: exposed genitals, female nipples or bare buttocks, including drawings, anime and AI art;
- sexual activity or a clearly sexual pose, sex toys;
- graphic gore: mutilation, real dead bodies, heavy blood on wounds;
- hate symbols: swastika, SS runes, other extremist emblems;
- an obscene gesture (middle finger) or obscene words, including Russian swearing (мат).
Allow everything else: ordinary photos of people (swimwear and shirtless men are fine), film posters and stills,
horror and action scenes without graphic gore, weapons, anime and game characters, memes, animals, landscapes, logos.
When unsure, allow.
Answer only with JSON: {"block": true or false, "reason": "a few words in English"}.`;

async function smallJpeg(image: Uint8Array): Promise<string> {
  const jpeg = await sharp(image).resize(CHECK_SIZE, CHECK_SIZE, { fit: "inside" }).flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

export const canCheckAvatars = () => Boolean(ENV.GROQ_API_KEY && ENV.GROQ_VISION_MODEL);

/** "unknown" when there is no key or the model could not be asked: the caller decides what that means. */
export async function checkAvatar(image: Uint8Array): Promise<AvatarVerdict> {
  if (!canCheckAvatars()) return "unknown";
  try {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${ENV.GROQ_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ENV.GROQ_VISION_MODEL,
        temperature: 0,
        max_completion_tokens: 200,
        // Qwen thinks aloud unless told not to; the verdict alone is wanted.
        ...(ENV.GROQ_VISION_MODEL.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: PROMPT },
          { role: "user", content: [{ type: "image_url", image_url: { url: await smallJpeg(image) } }] },
        ],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...viaProxy,
    });
    if (!response.ok) {
      console.error("Avatar check failed", response.status, (await response.text()).slice(0, 300));
      return "unknown";
    }
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const answer = JSON.parse(body.choices?.[0]?.message?.content ?? "{}") as { block?: unknown; reason?: unknown };
    if (typeof answer.block !== "boolean") return "unknown";
    if (answer.block) console.info("Avatar blocked:", String(answer.reason ?? "").slice(0, 100));
    return answer.block ? "blocked" : "ok";
  } catch (error) {
    console.error("Avatar check failed", error);
    return "unknown";
  }
}
