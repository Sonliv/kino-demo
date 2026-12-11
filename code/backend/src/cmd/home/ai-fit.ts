import { createHash } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { cached, ENV, peekCached, viaProxy } from "../../lib";
import type { MediaKind } from "../media/media.schema";
import type { Recommended } from "../media/showcase";

/**
 * An AI's view of TMDB's "if you liked this" list: how well each candidate suits someone who liked the seed.
 * TMDB and the keyword search match on genres and themes; the model knows the films themselves, so it catches
 * what rules cannot: a serious superhero film offered for a parody, a family cartoon for an adult anime,
 * a blockbuster that is only there because everyone has seen it.
 *
 * Only titles are sent, nothing about the viewer: the answer depends on the seed alone, so it is cached per
 * seed and shared by everyone who liked it.
 *
 * Nobody waits for Groq. A page takes the answer from the cache or goes without it (rules rank alone), and the
 * missing seed joins a queue. One worker asks Groq in the queue's order, at the pace the free plan allows,
 * switching to the next model in APP_GROQ_MODELS when one has spent its limit. A rating of a liked title
 * queues its seed at once, so the answer is usually ready by the time the viewer opens the home page.
 */

/** 0: wrong pick, 1: weak, 2: good, 3: excellent. */
export type Fit = Map<string, number>;

/** Candidates judged at once: the head of the list, where the row is taken from. */
export const JUDGED = 50;
const FIT_FRESH_SECONDS = 30 * 24 * 60 * 60;
/** Seeds waiting at most: a burst beyond it is asked for again on the next visit. */
const QUEUE_LIMIT = 500;
/** A question is about 1500 tokens: below this many left in the minute, the model is let rest. */
const TOKENS_PER_QUESTION = 2000;
/** No connection, a timeout, a broken key: every model is left alone this long. */
const COOLDOWN_MS = 5 * 60 * 1000;
/** A spent limit with no word on when it comes back. */
const LIMIT_REST_MS = 60 * 1000;
/** A list the model answered badly is not asked again for this long. */
const GIVE_UP_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export type Seed = { kind: MediaKind; id: string; title: string; year?: number | null };

const keyOf = ({ kind, id }: { kind: MediaKind; id: string }) => `${kind}:${id}`;

const PROMPT = `You are a film and TV recommendation expert with deep knowledge of world cinema, series and anime.
A viewer rated a title highly. For each candidate, judge how likely this viewer is to enjoy it BECAUSE they liked that title.
Judge by the actual film: tone, mood, audience, style, subject, era, not just shared genre labels.
Scores:
3 - excellent: a natural "if you liked X, watch this" (same feel, same director's vision, close in spirit)
2 - good: clearly related and likely enjoyable
1 - weak: only superficially related (shares a genre or a keyword), or famous but a different kind of film
0 - wrong: different tone or audience (parody vs serious, kids vs adult, horror vs comedy), or unrelated
Sequels, prequels and spin-offs of the liked title get 3 unless the franchise is known to change tone.
Be strict: most lists contain several 0s and 1s.
Reply with JSON only: {"scores": {"<candidate number>": <score>, ...}} covering every candidate.`;

const AnswerSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const ScoresSchema = z.object({ scores: z.record(z.string(), z.coerce.number()) });

const describe = (title: { title: string; original_title?: string; year?: number | null }) => {
  const original = title.original_title && title.original_title !== title.title ? ` / ${title.original_title}` : "";
  return `${title.title}${original}${title.year ? ` (${title.year})` : ""}`;
};

/** Groq's durations: "547ms", "48.5s", "1h10m33.6s". */
export function parseDuration(text: string | null): number | null {
  if (!text) return null;
  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let total = 0;
  let found = false;
  for (const [, value, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    total += Number(value) * units[unit!]!;
    found = true;
  }
  return found ? Math.ceil(total) : null;
}

/** A failure that says how long to leave the model alone; 0: only this list failed. */
class GroqError extends Error {
  constructor(
    message: string,
    readonly restMs: number,
  ) {
    super(message);
  }
}

/** How long to let the model rest after an answer, from Groq's account of what is left. */
function restAfter(headers: Headers): number {
  if (Number(headers.get("x-ratelimit-remaining-requests") ?? 1) <= 0) {
    return parseDuration(headers.get("x-ratelimit-reset-requests")) ?? LIMIT_REST_MS;
  }
  const tokens = Number(headers.get("x-ratelimit-remaining-tokens") ?? Infinity);
  if (tokens < TOKENS_PER_QUESTION) return parseDuration(headers.get("x-ratelimit-reset-tokens")) ?? LIMIT_REST_MS;
  return 0;
}

async function ask(model: string, seed: Seed, candidates: Recommended[]) {
  const list = candidates.map((candidate, index) => `${index + 1}. ${describe(candidate)}`).join("\n");
  const kind = seed.kind === "tv" ? "series" : "film";
  const response = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${ENV.GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      // gpt-oss thinks before answering; a little is enough to recall the films and keeps the answer quick.
      ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: PROMPT },
        { role: "user", content: `Liked ${kind}: ${describe(seed)}\n\nCandidates:\n${list}` },
      ],
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...viaProxy,
  });
  if (!response.ok) {
    const retryAfter = Number(response.headers.get("retry-after"));
    const restMs =
      response.status === 429 ? (retryAfter > 0 ? retryAfter * 1000 : restAfter(response.headers) || LIMIT_REST_MS) : COOLDOWN_MS;
    throw new GroqError(`Groq (${model}) answered ${response.status}: ${(await response.text()).slice(0, 200)}`, restMs);
  }
  const rest = restAfter(response.headers);
  // A garbled answer is the model's slip on this one list: other seeds are still asked.
  let scores: Record<string, number>;
  try {
    const answer = AnswerSchema.parse(await response.json());
    scores = ScoresSchema.parse(JSON.parse(answer.choices[0]!.message.content)).scores;
  } catch (error) {
    throw new GroqError(`Groq's (${model}) answer is not the JSON asked for: ${String(error).slice(0, 200)}`, 0);
  }
  const fit: Record<string, number> = {};
  candidates.forEach((candidate, index) => {
    const score = scores[String(index + 1)];
    if (score !== undefined && Number.isFinite(score)) fit[keyOf(candidate)] = Math.max(0, Math.min(3, Math.round(score)));
  });
  // A model that skipped most of the list did not do the job; better no opinion than a half one.
  if (Object.keys(fit).length < candidates.length / 2) throw new GroqError(`Groq (${model}) judged too few candidates`, 0);
  return { fit, rest };
}

type Job = { key: string; seed: Seed; candidates: Recommended[] };

/** Waiting seeds by cache key, oldest first: a Map keeps the order and drops repeats. */
const queue = new Map<string, Job>();
/** When each model may be asked again. */
const restingUntil = new Map<string, number>();
/** Lists the models answered badly, and when they may be asked again. */
const givenUp = new Map<string, number>();
let worker: Promise<void> | null = null;

const models = () => ENV.GROQ_MODELS;

function jobFor(seed: Seed, recommended: Recommended[]): Job | null {
  const candidates = recommended.slice(0, JUDGED);
  if (candidates.length === 0) return null;
  // The list changes when TMDB's answer is refreshed; a new list is a new question. Any model's answer serves.
  const hash = createHash("sha1").update(candidates.map(keyOf).join(",")).digest("hex").slice(0, 12);
  return { key: `ai-fit:v2:${keyOf(seed)}:${hash}`, seed, candidates };
}

function enqueue(job: Job) {
  if (queue.has(job.key) || queue.size >= QUEUE_LIMIT) return;
  if ((givenUp.get(job.key) ?? 0) > Date.now()) return;
  queue.set(job.key, job);
  worker ??= work()
    // The database gone mid-way: what is left in the queue waits for the next request.
    .catch((error: unknown) => console.error("AI check queue stopped", error))
    .finally(() => {
      worker = null;
    });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks Groq about the queued seeds one by one, until the queue is empty. */
async function work() {
  while (queue.size > 0) {
    const [key, job] = queue.entries().next().value!;
    if ((await peekCached([key])).has(key)) {
      queue.delete(key);
      continue;
    }
    const now = Date.now();
    const model = models().find((name) => (restingUntil.get(name) ?? 0) <= now);
    if (!model) {
      // Every model has spent its limit: wait for the first to come back.
      await sleep(Math.max(0, Math.min(...models().map((name) => restingUntil.get(name) ?? 0)) - now) + 50);
      continue;
    }
    try {
      const { fit, rest } = await ask(model, job.seed, job.candidates);
      if (rest > 0) restingUntil.set(model, Date.now() + rest);
      await cached(key, FIT_FRESH_SECONDS, async () => fit);
      queue.delete(key);
    } catch (error) {
      console.error("AI check of recommendations put off", keyOf(job.seed), String(error));
      if (error instanceof GroqError && error.restMs === 0) {
        givenUp.set(key, Date.now() + GIVE_UP_MS);
        queue.delete(key);
      } else {
        const until = Date.now() + (error instanceof GroqError ? error.restMs : COOLDOWN_MS);
        // A spent limit is one model's; a lost connection is everyone's.
        for (const name of error instanceof GroqError ? [model] : models()) restingUntil.set(name, until);
      }
    }
  }
}

/** The AI's answer if it is ready; otherwise `null`, and the seed is queued. Never waits for Groq. */
export async function cachedFit(seed: Seed, recommended: Recommended[]): Promise<Fit | null> {
  if (!ENV.GROQ_API_KEY || models().length === 0) return null;
  const job = jobFor(seed, recommended);
  if (!job) return null;
  const hit = (await peekCached<Record<string, number>>([job.key])).get(job.key);
  if (hit) return new Map(Object.entries(hit));
  enqueue(job);
  return null;
}

/** Queues the AI check of a seed ahead of the first visit that needs it. */
export function requestFit(seed: Seed, recommended: Recommended[]): void {
  if (!ENV.GROQ_API_KEY || models().length === 0) return;
  const job = jobFor(seed, recommended);
  if (job) enqueue(job);
}

/** For tests: resolves once the queue is empty. */
export const aiQueueIdle = () => worker ?? Promise.resolve();

/** For tests: forgets rests, refusals and the queue. */
export function resetAiQueue() {
  queue.clear();
  restingUntil.clear();
  givenUp.clear();
}
