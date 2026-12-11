import { describe, expect, test } from "bun:test";
import type { MediaItem } from "../src/cmd/media/media.schema";
import {
  type Candidate,
  gameSearchQueries,
  needsTranslation,
  pairWithSteam,
  normalizeTitle,
  queryVariants,
  rankResults,
  titleMatch,
  titleQueries,
  typoFixes,
} from "../src/cmd/media/search-rank";

const item = (kind: MediaItem["kind"], title: string, original = title): MediaItem => ({
  kind,
  id: `${kind}:${title}`,
  title,
  original_title: original,
  poster: null,
  year: null,
  rating: 0,
  is_anime: false,
});

/** Candidates in the order their source gave them. */
const source = (entries: [MediaItem, number][]): Candidate[] =>
  entries.map(([entry, popularity], index) => ({ item: entry, popularity, sourceRank: index, sourceSize: entries.length }));

const titles = (items: MediaItem[]) => items.map((entry) => `${entry.kind}:${entry.title}`);

describe("normalizing", () => {
  test("splits words from numbers, reads roman numerals, drops punctuation and case", () => {
    expect(normalizeTitle("Gta6")).toBe("gta 6");
    expect(normalizeTitle("Grand Theft Auto VI: An Extended Look")).toBe("grand theft auto 6 an extended look");
    expect(normalizeTitle("Baldur's Gate III")).toBe("baldurs gate 3");
    expect(normalizeTitle("Ёлки")).toBe("елки");
    // A first word is never read as a number: "V for Vendetta" stays a word.
    expect(normalizeTitle("V for Vendetta")).toBe("v for vendetta");
  });

  test("spells out known abbreviations and asks RAWG every form", () => {
    expect(queryVariants("GTA6")).toEqual({
      variants: [
        { text: "gta 6", weight: 1 },
        { text: "grand theft auto 6", weight: 1 },
      ],
      isGameAlias: true,
    });
    expect(queryVariants("Матрица")).toEqual({ variants: [{ text: "матрица", weight: 1 }], isGameAlias: false });
    expect(gameSearchQueries("Gta6")).toEqual(["Gta6", "gta 6", "grand theft auto 6"]);
  });

  test("Russian slang is spelled out; anything else Cyrillic goes to the translator", () => {
    expect(queryVariants("колда 4").variants.map((variant) => variant.text)).toEqual(["колда 4", "call of duty 4"]);
    expect(queryVariants("Одни из нас").variants[1]).toEqual({ text: "the last of us", weight: 1 });
    expect(needsTranslation("колда")).toBe(false);
    expect(needsTranslation("киберпанк")).toBe(true);
    expect(needsTranslation("Dota")).toBe(false);
    // A machine translation is trusted a little less than what the person typed.
    expect(queryVariants("киберпанк", "Cyberpunk").variants).toEqual([
      { text: "киберпанк", weight: 1 },
      { text: "cyberpunk", weight: 0.85 },
    ]);
    expect(gameSearchQueries("киберпанк", "cyberpunk")).toEqual(["киберпанк", "cyberpunk"]);
  });

  test("dotted acronyms are read as one word", () => {
    expect(normalizeTitle("S.T.A.L.K.E.R.: Shadow of Chernobyl")).toBe("stalker shadow of chernobyl");
  });
});

describe("matching a title", () => {
  test("exact beats a prefix, a prefix beats a word inside, a number alone matches nothing", () => {
    expect(titleMatch("dota 2", "dota 2")).toBe(1);
    expect(titleMatch("witcher 3", "the witcher 3 wild hunt")).toBe(0.85);
    expect(titleMatch("dot", "dota 2")).toBe(0.75);
    expect(titleMatch("auto", "grand theft auto 5")).toBe(0.7);
    expect(titleMatch("ведьмак 3", "doom 3")).toBe(0);
    expect(titleMatch("dota", "data hacker")).toBe(0);
  });
});

describe("ranking the mixed search", () => {
  test("a famous game outranks an obscure film of the same name", () => {
    const films = source([
      [item("tv", "DOTA: Кровь дракона", "DOTA: Dragon's Blood"), 495],
      [item("movie", "Dota"), 5],
    ]);
    const games = source([
      [item("game", "Dota"), 14],
      [item("game", "Dota 2"), 13218],
      [item("game", "Data Hacker: Corruption"), 737],
    ]);

    const ranked = titles(rankResults("Dota", [...films, ...games]));

    expect(ranked[0]).toBe("game:Dota 2");
    // RAWG's lookalike is noise for a Latin query.
    expect(ranked).not.toContain("game:Data Hacker: Corruption");
  });

  test("an abbreviation with a number finds the exact sequel first", () => {
    const films = source([[item("movie", "Grand Theft Auto VI: Расширенный показ", "Grand Theft Auto VI: An Extended Look"), 387]]);
    const games = source([
      [item("game", "Grand Theft Auto VI"), 1007],
      [item("game", "Grand Theft Auto V"), 22784],
      [item("game", "GTA6-Mobile"), 0],
    ]);

    expect(titles(rankResults("Gta6", [...films, ...games])).slice(0, 2)).toEqual([
      "game:Grand Theft Auto VI",
      "movie:Grand Theft Auto VI: Расширенный показ",
    ]);
  });

  test("a Russian title still wins for films; for games only RAWG's first guess is trusted", () => {
    const films = source([[item("movie", "Матрица", "The Matrix"), 29389]]);
    const games = source([
      [item("game", "The Witcher 3: Wild Hunt"), 22409],
      [item("game", "Arma 3"), 9000],
    ]);

    expect(titles(rankResults("Матрица", [...films, ...games]))).toEqual(["movie:Матрица", "game:The Witcher 3: Wild Hunt"]);
    expect(titles(rankResults("Ведьмак 3", games))).toEqual(["game:The Witcher 3: Wild Hunt"]);
  });

  test("Steam's answer lifts a new game RAWG barely knows above an older namesake", () => {
    const films = source([[item("movie", "Тупик", "Deadlock"), 120]]);
    const games = source([
      [item("game", "DEADLOCK"), 855],
      [{ ...item("game", "Deadlock (Valve)"), year: null }, 36],
      [{ ...item("game", "Deadlock: Planetary Conquest"), year: 1996 }, 90],
    ]);
    games[0]!.item.year = 2016;

    const withoutSteam = titles(rankResults("deadlock", [...films, ...games]));
    const withSteam = titles(rankResults("deadlock", [...films, ...games], { steamTop: ["Deadlock", "Deadlock Station"] }));

    expect(withoutSteam[0]).toBe("game:DEADLOCK");
    // Both are called "Deadlock" once the clarification is dropped; Steam means the current, unreleased one.
    expect(withSteam[0]).toBe("game:Deadlock (Valve)");
  });

  test("a clarification in brackets does not spoil an exact match", () => {
    expect(normalizeTitle("Deadlock (Valve)")).toBe("deadlock valve");
    const games = source([
      [item("game", "Deadlocked"), 300],
      [item("game", "Deadlock (Valve)"), 300],
    ]);
    expect(titles(rankResults("deadlock", games))[0]).toBe("game:Deadlock (Valve)");
  });

  test("a famous game found through the translation outranks lesser exact namesakes", () => {
    const films = source([
      [item("movie", "Киберпанк СССР"), 20],
      [item("tv", "Киберпанк: Бегущие по краю", "Cyberpunk: Edgerunners"), 1500],
    ]);
    const games = source([
      [item("game", "Cyberpunk 2077"), 21000],
      [item("game", "Киберпанк"), 0],
    ]);

    expect(titles(rankResults("киберпанк", [...films, ...games], { translated: "cyberpunk" }))[0]).toBe("game:Cyberpunk 2077");
  });
});

describe("ranking a query with a mistake", () => {
  test("a well-known film that was meant stays above games found by translating the mistake", () => {
    const films = source([[item("movie", "Мстители", "The Avengers"), 40000]]);
    const games = source([
      [item("game", "LEGO Marvel's Avengers"), 9000],
      [item("game", "Marvel's Avengers"), 3000],
      [item("game", "Sonic"), 9000],
    ]);

    const ranked = titles(rankResults("мстетели", [...films, ...games], { translated: "avengers", steamTop: ["LEGO Marvel's Avengers"] }));

    // The unrelated game is not shown at all.
    expect(ranked).toEqual(["movie:Мстители", "game:LEGO Marvel's Avengers", "game:Marvel's Avengers"]);
  });

  test("an obscure film that only looks alike does not push games down", () => {
    const films = source([[item("movie", "Темная ночь души"), 20]]);
    const games = source([[item("game", "Dark Souls"), 15000]]);

    expect(titles(rankResults("темные души", [...films, ...games], { translated: "dark souls" }))[0]).toBe("game:Dark Souls");
  });
});

describe("pairing search results with Steam", () => {
  test("a game is the Steam app of the same name; namesakes go to the newest, films are never paired", () => {
    const old = { ...item("game", "DEADLOCK"), year: 2016 };
    const valve = { ...item("game", "Deadlock (Valve)"), year: null };
    const film = item("movie", "Deadlock");
    const pairs = pairWithSteam([old, valve, film], [
      { appId: "1422450", name: "Deadlock" },
      { appId: "513790", name: "DeadLock" },
      { appId: "9", name: "Something Else" },
    ]);

    expect(pairs.get(valve.id)).toBe("1422450");
    expect(pairs.get(old.id)).toBe("513790");
    expect(pairs.has(film.id)).toBe(false);
    expect(pairs.size).toBe(2);
  });
});

describe("readings of a film or series query", () => {
  test("TMDB is asked as typed, with slang spelled out and in translation", () => {
    expect(titleQueries("одни из нас")).toEqual(["одни из нас", "the last of us"]);
    expect(titleQueries("ласт оф ас", "Last of Us")).toEqual(["ласт оф ас", "Last of Us"]);
    expect(titleQueries("Матрица")).toEqual(["Матрица"]);
  });

  test("a typo is guessed only from a doubled letter or a last letter too many", () => {
    // Both guesses agree here, so TMDB is asked once.
    expect(typoFixes("одни из насс")).toEqual(["одни из нас"]);
    expect(typoFixes("матрицаа")).toEqual(["матрица"]);
    expect(typoFixes("интерстеларр")).toEqual(["интерстелар"]);
    expect(typoFixes("дюна")).toEqual(["дюн"]);
    expect(typoFixes("ок")).toEqual([]);
  });
});
