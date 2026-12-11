import type { MediaItem } from "../media/media.schema";
import type { Recommended, TitleProfile } from "../media/showcase";

/**
 * Orders TMDB's "if you liked this" list for one person. TMDB matches loosely (a superhero parody brings
 * serious superhero films), so genres are checked here and the rest of the viewer's ratings are weighed in.
 */

/**
 * Genres that set the tone: a liked comedy asks for comedies, a liked horror film for horror. Only when it is
 * one of the title's two main genres (TMDB lists them first): "Pulp Fiction" is funny but is not a comedy.
 */
const TONE_GENRES = [35 /* comedy */, 27 /* horror */, 99 /* documentary */];
const ANIMATION = 16;
/** A score above this counts in a genre's favour, below it against. */
const NEUTRAL_RATE = 6;
/** Candidates whose genres the viewer rates this low on average are not offered. */
const DISLIKED = -0.4;

export type RatedProfile = TitleProfile & { key: string; rate: number };

/** From -1 (rates it low) to 1 (loves it) for each genre of the titles the viewer has rated. */
export function genreTaste(profiles: RatedProfile[]): Map<number, number> {
  const sums = new Map<number, { total: number; count: number }>();
  for (const { genres, rate } of profiles) {
    for (const genre of genres) {
      const sum = sums.get(genre) ?? { total: 0, count: 0 };
      sums.set(genre, { total: sum.total + rate - NEUTRAL_RATE, count: sum.count + 1 });
    }
  }
  // The extra one in the divisor: a single rating says less than several.
  return new Map([...sums].map(([genre, { total, count }]) => [genre, Math.max(-1, Math.min(1, total / ((count + 1) * 4)))]));
}

const tasteFor = (genres: number[], taste: Map<number, number>) =>
  genres.length === 0 ? 0 : genres.reduce((sum, genre) => sum + (taste.get(genre) ?? 0), 0) / genres.length;

/** A candidate with unknown genres gets the benefit of the doubt. */
function fits(seed: number[], candidate: number[]): boolean {
  if (seed.length === 0 || candidate.length === 0) return true;
  const main = seed.slice(0, 2);
  if (TONE_GENRES.some((genre) => main.includes(genre) && !candidate.includes(genre))) return false;
  if (seed.includes(ANIMATION) !== candidate.includes(ANIMATION)) return false;
  return candidate.some((genre) => seed.includes(genre));
}

/** Shared genres as a part of all genres of the two. */
function likeness(a: number[], b: number[]): number {
  const all = new Set([...a, ...b]);
  return all.size === 0 ? 0 : a.filter((genre) => b.includes(genre)).length / all.size;
}

const keyOf = (item: MediaItem) => `${item.kind}:${item.id}`;

/** Votes above this make a film a blockbuster: offered because everyone saw it, more than for its likeness. */
const WELL_KNOWN_VOTES = 5000;

/** How much an AI score (0 to 3) moves a candidate: an excellent pick outweighs a shared theme. */
const AI_WEIGHT = 2;
const AI_NEUTRAL = 1.5;

/**
 * Whether a candidate may be offered at all. Where the AI has judged it, its view replaces the genre rule,
 * which exists only to catch TMDB's loose matches: a good pick across genres stays, a wrong one goes.
 */
function allowed(seed: RatedProfile, candidate: Recommended, ai: number | undefined): boolean {
  if (ai === undefined) return fits(seed.genres, candidate.genre_ids);
  return ai >= 2 || (ai === 1 && fits(seed.genres, candidate.genre_ids));
}

/**
 * What to offer "because you liked `seed`", best first.
 * `avoid`: titles like the ones the viewer said they are not interested in.
 * `fit`: an AI's 0–3 score for the candidates (see ai-fit.ts), when there is one.
 */
export function rankFor(
  seed: RatedProfile,
  liked: RatedProfile[],
  taste: Map<number, number>,
  avoid: Set<string> = new Set(),
  fit: Map<string, number> | null = null,
): MediaItem[] {
  /** A director's own film is only held back, never dropped: the model does not always recognise it by a Russian title. */
  const aiScore = (candidate: Recommended) => {
    const score = fit?.get(keyOf(candidate));
    return score === 0 && candidate.sameDirector ? 1 : score;
  };
  const others = liked.filter((profile) => profile.key !== seed.key);
  const alsoFrom = (key: string) => others.filter((profile) => profile.recommended.some((found) => keyOf(found) === key)).length;
  /** Held back less when something besides fame speaks for it. */
  const fame = ({ votes = 0, theme, sameDirector }: Recommended) =>
    Math.max(0, Math.log10(votes / WELL_KNOWN_VOTES || 1)) * (sameDirector ? 0.3 : theme ? 1 : 1.5);
  const score = (candidate: Recommended, index: number) =>
    // TMDB's own order.
    (1 - index / seed.recommended.length) +
    1.5 * likeness(seed.genres, candidate.genre_ids) +
    // About the same thing: the strongest sign there is.
    Math.min(3, 3 * (candidate.theme ?? 0)) +
    // Recommended for other titles the viewer liked too.
    alsoFrom(keyOf(candidate)) +
    tasteFor(candidate.genre_ids, taste) +
    (candidate.rating - 6.5) / 2 +
    // The AI already rates a director's films high where they suit; a full bonus on top fills the row with them.
    (candidate.sameDirector ? (aiScore(candidate) === undefined ? 2.5 : 0.5) : 0) -
    (avoid.has(keyOf(candidate)) ? 2 : 0) -
    fame(candidate) +
    AI_WEIGHT * ((aiScore(candidate) ?? AI_NEUTRAL) - AI_NEUTRAL);

  const ranked = seed.recommended
    .map((candidate, index) => ({ candidate, score: score(candidate, index) }))
    .filter(({ candidate }) => allowed(seed, candidate, aiScore(candidate)) && tasteFor(candidate.genre_ids, taste) > DISLIKED)
    .sort((a, b) => b.score - a.score)
    .map(({ candidate }) => candidate);
  return varied(ranked).map(({ genre_ids: _, theme: __, votes: ___, sameDirector: ____, ...item }) => item);
}

/** The first screen of a row holds at most this many films of the liked film's director. */
const SAME_DIRECTOR_AHEAD = 4;
/** Posters visible at once on a wide screen. */
const FIRST_SCREEN = 8;

/** Keeps a row from being a director's filmography: the extra films of the director move past the first screen. */
function varied(ranked: Recommended[]): Recommended[] {
  const head: Recommended[] = [];
  const later: Recommended[] = [];
  let directed = 0;
  for (const candidate of ranked) {
    if (candidate.sameDirector && ++directed > SAME_DIRECTOR_AHEAD) later.push(candidate);
    else head.push(candidate);
  }
  return [...head.slice(0, FIRST_SCREEN), ...later, ...head.slice(FIRST_SCREEN)];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Which favourites the rows grow from today: they take turns, `perDay` of them a day, so the page does not
 * stand still between ratings. One rated within the last day goes first: that is what the viewer waits to see.
 * `ratings` come best first.
 */
export function seedsForToday<T extends { rate: number; updatedAt: string }>(
  ratings: T[],
  perDay: number,
  lovedRate: number,
  now = Date.now(),
): T[] {
  const loved = ratings.filter((rating) => rating.rate >= lovedRate);
  const rest = ratings.filter((rating) => rating.rate < lovedRate);
  const [latest] = [...loved].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const fresh = latest && now - Date.parse(latest.updatedAt) < DAY_MS ? latest : undefined;
  const queue = loved.filter((rating) => rating !== fresh);
  const start = queue.length === 0 ? 0 : (Math.floor(now / DAY_MS) * perDay) % queue.length;
  return [...(fresh ? [fresh] : []), ...queue.slice(start), ...queue.slice(0, start), ...rest];
}
