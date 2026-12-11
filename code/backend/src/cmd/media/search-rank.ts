import type { MediaItem } from "./media.schema";
import { fuzzyMatch, normalizeTitle } from "./title-words";

export { normalizeTitle };

/**
 * Relevance for the mixed search. TMDB and RAWG each sort their own results well, but put side by side
 * the films always came first and a famous game ("Dota" → Dota 2) sank under obscure namesakes.
 * Here every candidate gets one score from how well its title matches, how popular it is and where its
 * source put it.
 */

/** Short names people type for game series. The full name is what RAWG and the titles actually use. */
const ALIASES: Record<string, string> = {
  gta: "grand theft auto",
  cs: "counter strike",
  csgo: "counter strike global offensive",
  cs2: "counter strike 2",
  cod: "call of duty",
  lol: "league of legends",
  wow: "world of warcraft",
  rdr: "red dead redemption",
  tes: "the elder scrolls",
  pubg: "playerunknowns battlegrounds",
  hl: "half life",
  bg: "baldurs gate",
  ff: "final fantasy",
  mgs: "metal gear solid",
  re: "resident evil",
  hogwarts: "hogwarts legacy",
  nfs: "need for speed",
  ac: "assassins creed",
  dbd: "dead by daylight",
  tlou: "the last of us",
  gow: "god of war",
  botw: "the legend of zelda breath of the wild",
  totk: "the legend of zelda tears of the kingdom",
};

const LEADING_ARTICLE = /^the /;

/**
 * Russian names and slang for games that a translator gets wrong ("колда" → "cold", "одни из нас" → "some of us").
 * Plain Russian words ("киберпанк", "ведьмак") are left to the translator.
 */
const RUSSIAN_GAME_NAMES: Record<string, string> = {
  гта: "grand theft auto",
  кс: "counter strike",
  ксго: "counter strike global offensive",
  кска: "counter strike",
  контра: "counter strike",
  колда: "call of duty",
  калда: "call of duty",
  дота: "dota",
  доту: "dota",
  дьябло: "diablo",
  диабло: "diablo",
  лол: "league of legends",
  "лига легенд": "league of legends",
  вов: "world of warcraft",
  варкрафт: "warcraft",
  рдр: "red dead redemption",
  нфс: "need for speed",
  батла: "battlefield",
  батлфилд: "battlefield",
  пабг: "playerunknowns battlegrounds",
  пубг: "playerunknowns battlegrounds",
  "одни из нас": "the last of us",
  "бог войны": "god of war",
  сталкер: "stalker",
  скайрим: "the elder scrolls 5 skyrim",
  фоллаут: "fallout",
  "дарк соулс": "dark souls",
  "элден ринг": "elden ring",
  хартстоун: "hearthstone",
  овервотч: "overwatch",
  валорант: "valorant",
  майнкрафт: "minecraft",
  "халф лайф": "half life",
  халфлайф: "half life",
  ассасин: "assassins creed",
  "ассасин крид": "assassins creed",
  "резидент ивел": "resident evil",
  "масс эффект": "mass effect",
  "сайлент хилл": "silent hill",
  бордерлендс: "borderlands",
};

/** A way to read the query, and how far to trust it: a machine translation is a guess. */
export interface QueryVariant {
  text: string;
  weight: number;
}

/** Spells out a known short name at the start of a query: "gta 6" → "grand theft auto 6". */
function expandAlias(normal: string, names: Record<string, string>): string | null {
  for (const [short, full] of Object.entries(names)) {
    if (normal === short || normal.startsWith(`${short} `)) return full + normal.slice(short.length);
  }
  return null;
}

/**
 * Every reading of the query: as typed, with a known short name spelled out (Latin or Russian), and its
 * English translation when there is one. Titles are matched against all of them; the best match wins.
 */
export function queryVariants(query: string, translated?: string | null): { variants: QueryVariant[]; isGameAlias: boolean } {
  const normal = normalizeTitle(query);
  const variants: QueryVariant[] = [{ text: normal, weight: 1 }];
  const spelled = expandAlias(normal, RUSSIAN_GAME_NAMES) ?? expandAlias(normal, ALIASES);
  if (spelled) variants.push({ text: spelled, weight: 1 });
  const english = translated ? normalizeTitle(translated) : "";
  if (english && !variants.some((variant) => variant.text === english)) variants.push({ text: english, weight: TRANSLATION_WEIGHT });
  return { variants, isGameAlias: Boolean(spelled) };
}

/** A translated query matches a little less surely than one the person typed. */
const TRANSLATION_WEIGHT = 0.85;

/** Whether a query is worth translating for the game catalog, which only knows English names. */
export const needsTranslation = (query: string): boolean =>
  /\p{Script=Cyrillic}/u.test(query) && !expandAlias(normalizeTitle(query), RUSSIAN_GAME_NAMES);

/** What to send to RAWG: its search does not split "gta6" or read Russian, and finds series by their full name best. */
export function gameSearchQueries(query: string, translated?: string | null): string[] {
  const { variants } = queryVariants(query, translated);
  return [...new Set([query.trim(), ...variants.map((variant) => variant.text)])].filter(Boolean);
}

/** 0–1: how well one normalized title answers one normalized query. */
export function titleMatch(query: string, title: string): number {
  if (!query || !title) return 0;
  const bare = title.replace(LEADING_ARTICLE, "");
  if (title === query || bare === query) return 1;
  if (title.startsWith(`${query} `) || bare.startsWith(`${query} `)) return 0.85;
  // Still typing: "dot" → "dota 2".
  if (title.startsWith(query) || bare.startsWith(query)) return 0.75;
  if (` ${title} `.includes(` ${query} `)) return 0.7;

  const words = query.split(" ");
  const titleWords = title.split(" ");
  const last = words.length - 1;
  const hits = words.filter((word, index) =>
    index === last ? titleWords.some((titleWord) => titleWord.startsWith(word)) : titleWords.includes(word),
  );
  // A shared number alone ("Ведьмак 3" → "Doom 3") is no match.
  if (!hits.some((word) => /\p{L}/u.test(word))) return 0;
  return 0.6 * (hits.length / words.length);
}

/** Raw numbers behind the score that the API does not return. */
export interface Candidate {
  item: MediaItem;
  /** TMDB vote count or RAWG "added": how many people know it. */
  popularity: number;
  /** RAWG only: how many people rated the game or wrote about it (`added` only counts list additions). */
  ratings?: number;
  /** Position in its source's own list, 0 = that source's best guess. */
  sourceRank: number;
  sourceSize: number;
}

/** Popularity on a log scale: 30 000 votes or adds count as fully famous. */
const FAMOUS = Math.log10(30_001);
const popularityScore = (popularity: number) => Math.min(1, Math.log10(1 + Math.max(0, popularity)) / FAMOUS);

const LATIN = /^[\p{Script=Latin}\p{N}\s\p{P}]+$/u;

/**
 * For a non-Latin query, how many of RAWG's top games are trusted although their titles cannot match.
 * Its first guess is usually right ("Ведьмак 3" → The Witcher 3); the next ones only share a number.
 */
const TRUSTED_UNMATCHED_GAMES = 1;

/** Clarifications RAWG adds to tell namesakes apart: "Deadlock (Valve)", "Deadlock (itch)". */
const stripClarification = (title: string) => title.replace(/\s*\([^)]*\)/g, " ").trim() || title;
const matchable = (title: string) => normalizeTitle(stripClarification(title));

/** How surely a title still matches once its clarification in brackets is dropped. */
const CLARIFIED_WEIGHT = 0.9;

/** A title that only matches once endings or typos are forgiven counts for less than one typed right. */
const FUZZY_WEIGHT = 0.85;

/** A film or series with this many votes is one people do search for. */
const WELL_KNOWN_VOTES = 500;
/** Beside such a film, found despite a mistake, a game must at least half match to be shown. */
const MIN_GAME_BESIDE_INTENDED = 0.5;

/** How much a game gains for being Steam's first, second and third answer. */
const STEAM_BONUS = [0.25, 0.12, 0.06];

/**
 * Steam's answers, mapped to RAWG games by name. When several games share the name ("DEADLOCK" from 2016
 * and Valve's Deadlock), Steam means the current one: the newest, with an unreleased game newest of all.
 */
function steamBonuses(candidates: Candidate[], steamTop: string[]): Map<Candidate, number> {
  const bonuses = new Map<Candidate, number>();
  steamTop.forEach((name, index) => {
    const wanted = matchable(name);
    const same = candidates.filter((candidate) => candidate.item.kind === "game" && matchable(candidate.item.title) === wanted);
    const newest = same.sort((a, b) => (b.item.year ?? Infinity) - (a.item.year ?? Infinity))[0];
    if (newest && !bonuses.has(newest)) bonuses.set(newest, STEAM_BONUS[index] ?? 0);
  });
  return bonuses;
}

export interface RankHints {
  /** The query in English, for titles a Russian query cannot match by letters. */
  translated?: string | null;
  /** Steam's top game names for the query: what people most likely mean. */
  steamTop?: string[];
}

/**
 * Sorts candidates by relevance. A game that matches nothing in a Latin query is dropped: RAWG pads short
 * queries with lookalikes ("dota" → "Data Hacker"). For a Cyrillic query an English game title cannot match
 * by letters, so only RAWG's first few guesses stay ("Ведьмак" → The Witcher).
 */
export function rankResults(query: string, candidates: Candidate[], hints: RankHints = {}): MediaItem[] {
  const { variants, isGameAlias } = queryVariants(query, hints.translated);
  const latinQuery = LATIN.test(query);
  const steam = steamBonuses(candidates, hints.steamTop ?? []);
  // Steam saw only the translation of a Russian query, so its hint counts for less ("Дюна" is first a film).
  const steamWeight = hints.translated ? 0.75 : 1;

  const scored = candidates.map((candidate) => {
    // A name that needed its clarification dropped is a namesake more often than the thing itself:
    // "GTA 6 (CosmoBars1k)" is a fan project.
    const titles = [candidate.item.title, candidate.item.original_title].map((title) => ({
      text: matchable(title),
      weight: stripClarification(title) === title.trim() ? 1 : CLARIFIED_WEIGHT,
    }));
    const matchWith = (readings: QueryVariant[]) =>
      Math.max(
        0,
        ...readings.flatMap((variant) =>
          titles.map((title) => variant.weight * title.weight * titleMatch(variant.text, title.text)),
        ),
      );
    const fuzzy = Math.max(
      ...[candidate.item.title, candidate.item.original_title].map(
        (title) => fuzzyMatch(query, stripClarification(title)).score,
      ),
    );
    const match = Math.max(matchWith(variants), FUZZY_WEIGHT * fuzzy);
    // What the person typed, not its translation.
    const typed = matchWith(variants.filter((variant) => variant.weight === 1));
    const position = candidate.sourceSize > 1 ? 1 - candidate.sourceRank / candidate.sourceSize : 1;
    let score = 0.55 * match + 0.3 * popularityScore(candidate.popularity) + 0.15 * position;
    // "gta", "cs", "cod": the person is looking for a game.
    if (isGameAlias && candidate.item.kind === "game") score += 0.1;
    score += steamWeight * (steam.get(candidate) ?? 0);
    return { candidate, match, typed, fuzzy, score };
  });

  // Nothing is called what was typed, but a well-known film fits it once mistakes are forgiven: that is
  // what was meant. Games found through a translation of the mistake ("мстетели" → "avengers") go below.
  const intended = scored.some(({ typed }) => typed >= STRONG_MATCH)
    ? []
    : scored.filter(
        ({ candidate, fuzzy }) =>
          candidate.item.kind !== "game" && candidate.popularity >= WELL_KNOWN_VOTES && fuzzy >= STRONG_MATCH,
      );
  const ceiling = intended.length ? Math.max(...intended.map(({ score }) => score)) : Infinity;
  const placed = ({ candidate, score }: (typeof scored)[number]) =>
    // Games above the ceiling keep their order among themselves.
    candidate.item.kind === "game" && score >= ceiling ? ceiling - 0.001 + score * 0.0001 : score;

  return scored
    .filter(({ candidate, match }) => {
      if (candidate.item.kind === "game" && intended.length && match < MIN_GAME_BESIDE_INTENDED) return false;
      if (candidate.item.kind !== "game" || match > 0 || steam.has(candidate)) return true;
      return !latinQuery && candidate.sourceRank < TRUSTED_UNMATCHED_GAMES;
    })
    .sort((a, b) => placed(b) - placed(a))
    .map(({ candidate }) => candidate.item);
}

/**
 * Which search results are which Steam apps, by name: a game whose name (without a clarification in
 * brackets) is the name of a Steam answer is that app. Namesakes go to the newest game, as in the ranking.
 * Returns item id → Steam app id.
 */
export function pairWithSteam(items: MediaItem[], apps: { appId: string; name: string }[]): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const app of apps) {
    const wanted = matchable(app.name);
    const newest = items
      .filter((item) => item.kind === "game" && !pairs.has(item.id) && matchable(item.title) === wanted)
      .sort((a, b) => (b.year ?? Infinity) - (a.year ?? Infinity))[0];
    if (newest) pairs.set(newest.id, app.appId);
  }
  return pairs;
}

/**
 * What to ask TMDB: the query as typed, the full name behind known slang ("одни из нас" → "the last of us")
 * and the English translation ("ласт оф ас" → "Last of Us"). TMDB finds a Russian-dubbed title by its
 * original name too, so each reading can find what the others miss.
 */
export function titleQueries(query: string, translated?: string | null): string[] {
  const normal = normalizeTitle(query);
  const spelled = expandAlias(normal, RUSSIAN_GAME_NAMES) ?? expandAlias(normal, ALIASES);
  return [...new Set([query.trim(), spelled, translated?.trim()])].filter((text): text is string => Boolean(text));
}

/**
 * Guesses at a typo, for when nothing was found at all: TMDB has no "did you mean". A doubled letter
 * ("одни из насс" → "одни из нас"), then the last letter dropped ("интерстеларр" → "интерстелар").
 */
export function typoFixes(query: string): string[] {
  const trimmed = query.trim();
  const fixes: string[] = [];
  const collapsed = trimmed.replace(/(\p{L})\1+/gu, "$1");
  if (collapsed !== trimmed) fixes.push(collapsed);
  const words = trimmed.split(/\s+/);
  const last = words.at(-1) ?? "";
  if (last.length >= 4) fixes.push([...words.slice(0, -1), last.slice(0, -1)].join(" "));
  return [...new Set(fixes)];
}

/** A title that starts with the query or holds it as a phrase: the person found what they typed. */
export const STRONG_MATCH = 0.7;

/**
 * How well the best of these titles matches the query as typed (and spelled out), 0–1. Used to decide
 * whether a translation is needed at all: "Клинок" already finds "Клинок Бессмертного", and translating it
 * to "blade" would only bring Blade Runner.
 */
export function bestTypedMatch(query: string, items: MediaItem[]): number {
  const { variants } = queryVariants(query);
  let best = 0;
  for (const item of items) {
    for (const title of [item.title, item.original_title]) {
      for (const variant of variants) best = Math.max(best, titleMatch(variant.text, matchable(title)));
    }
  }
  return best;
}
