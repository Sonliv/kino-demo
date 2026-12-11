import { describe, expect, test } from "bun:test";
import { genreTaste, rankFor, seedsForToday, type RatedProfile } from "../src/cmd/home/recommend";
import type { Recommended } from "../src/cmd/media/showcase";

/** Is what we offer relevant? Each case is a way TMDB's raw list went wrong. TMDB genre ids. */
const ACTION = 28;
const ANIMATION = 16;
const COMEDY = 35;
const DRAMA = 18;
const HORROR = 27;
const SCIFI = 878;
const THRILLER = 53;

const film = (title: string, genre_ids: number[], rating = 7): Recommended => ({
  kind: "movie",
  id: title,
  title,
  original_title: title,
  poster: "https://x/p.jpg",
  year: 2000,
  rating,
  is_anime: false,
  genre_ids,
});

const liked = (title: string, genres: number[], recommended: Recommended[], rate = 10): RatedProfile => ({
  key: `movie:${title}`,
  rate,
  genres,
  recommended,
});

const offered = (seed: RatedProfile, all: RatedProfile[] = [seed]) =>
  rankFor(seed, all, genreTaste(all)).map((item) => item.title);

describe("relevance of recommendations", () => {
  test("a superhero parody brings comedies, not serious superhero films", () => {
    const parody = liked("Супергеройское кино", [ACTION, COMEDY, SCIFI], [
      film("Лига справедливости", [ACTION, SCIFI]),
      film("Чёрный Адам", [ACTION, SCIFI]),
      film("Бэтмен против Двуликого", [ANIMATION, ACTION, COMEDY]),
      film("Очень страшное кино", [COMEDY]),
      film("Горячие головы", [ACTION, COMEDY]),
    ]);
    expect(offered(parody).sort()).toEqual(["Горячие головы", "Очень страшное кино"]);
  });

  test("a film with a little humour is not held to comedies", () => {
    const pulp = liked("Криминальное чтиво", [THRILLER, DRAMA, COMEDY], [film("Бешеные псы", [THRILLER, DRAMA])]);
    expect(offered(pulp)).toEqual(["Бешеные псы"]);
  });

  test("a horror film brings horror, a cartoon brings cartoons", () => {
    const horror = liked("Ужас", [HORROR, THRILLER], [film("Триллер", [THRILLER]), film("Хоррор", [HORROR])]);
    expect(offered(horror)).toEqual(["Хоррор"]);
    const cartoon = liked("Мультфильм", [ANIMATION, DRAMA], [film("Драма", [DRAMA]), film("Аниме", [ANIMATION, DRAMA])]);
    expect(offered(cartoon)).toEqual(["Аниме"]);
  });

  test("closer genres outrank TMDB's order", () => {
    const matrix = liked("Матрица", [ACTION, SCIFI], [
      film("Боевик с шуткой", [ACTION, COMEDY, DRAMA]),
      film("Тёмный город", [ACTION, SCIFI]),
    ]);
    expect(offered(matrix)).toEqual(["Тёмный город", "Боевик с шуткой"]);
  });

  test("a film on the same themes beats one that only shares the genre", () => {
    const matrix = liked("Матрица", [ACTION, SCIFI], [
      film("Мстители", [ACTION, SCIFI], 7.5),
      { ...film("Тёмный город", [ACTION, SCIFI]), theme: 0.9 },
    ]);
    expect(offered(matrix)).toEqual(["Тёмный город", "Мстители"]);
  });

  test("a film that fits several favourites goes first", () => {
    const shared = film("Начало", [ACTION, SCIFI]);
    const matrix = liked("Матрица", [ACTION, SCIFI], [film("Геошторм", [ACTION, SCIFI]), film("Вечные", [ACTION, SCIFI]), shared]);
    const other = liked("Престиж", [DRAMA, SCIFI], [shared]);
    const another = liked("Остров проклятых", [THRILLER, SCIFI], [shared]);
    expect(offered(matrix, [matrix, other, another])[0]).toBe("Начало");
  });

  test("genres the viewer rates low are not offered", () => {
    const seed = liked("Триллер", [THRILLER, DRAMA, ACTION], [film("Боевик", [ACTION]), film("Драма", [DRAMA, THRILLER])]);
    const bad = [liked("Плохой боевик 1", [ACTION], [], 2), liked("Плохой боевик 2", [ACTION], [], 1), liked("Плохой боевик 3", [ACTION], [], 2)];
    const weak = liked("Триллер", seed.genres, seed.recommended, 7);
    expect(offered(weak, [weak, ...bad])).toEqual(["Драма"]);
  });

  test("the director's other film beats a stranger of the same genre", () => {
    const inception = liked("Начало", [ACTION, SCIFI], [
      film("Боевик", [ACTION, SCIFI]),
      { ...film("Довод", [ACTION, THRILLER]), sameDirector: true },
    ]);
    expect(offered(inception)).toEqual(["Довод", "Боевик"]);
  });

  test("a blockbuster that only shares the genre goes after a lesser known film", () => {
    const matrix = liked("Матрица", [ACTION, SCIFI], [
      { ...film("Мстители", [ACTION, SCIFI], 7.3), votes: 25000 },
      { ...film("Эквилибриум", [ACTION, SCIFI]), votes: 5000 },
    ]);
    expect(offered(matrix)).toEqual(["Эквилибриум", "Мстители"]);
  });

  test("a look-alike of a dismissed title moves down", () => {
    const seed = liked("Фильм", [DRAMA], [film("Похожий на скучный", [DRAMA]), film("Другой", [DRAMA])]);
    const items = rankFor(seed, [seed], genreTaste([seed]), new Set(["movie:Похожий на скучный"]));
    expect(items.map((item) => item.title)).toEqual(["Другой", "Похожий на скучный"]);
  });

  test("of two alike films the better rated goes first", () => {
    const seed = liked("Фильм", [DRAMA], [film("Средний", [DRAMA], 6.5), film("Отличный", [DRAMA], 8.5)]);
    expect(offered(seed)).toEqual(["Отличный", "Средний"]);
  });

  test("no more than half of the first screen is the director's films", () => {
    const directed = Array.from({ length: 6 }, (_, n) => ({ ...film(`Нолан ${n + 1}`, [ACTION, SCIFI]), sameDirector: true }));
    const strangers = Array.from({ length: 5 }, (_, n) => film(`Другой ${n + 1}`, [ACTION, SCIFI]));
    const firstScreen = offered(liked("Начало", [ACTION, SCIFI], [...directed, ...strangers])).slice(0, 8);
    expect(firstScreen.filter((title) => title.startsWith("Нолан"))).toHaveLength(4);
  });
});

describe("the AI check", () => {
  const judged = (seed: RatedProfile, scores: Record<string, number>) =>
    rankFor(seed, [seed], genreTaste([seed]), new Set(), new Map(Object.entries(scores).map(([title, score]) => [`movie:${title}`, score])))
      .map((item) => item.title);

  test("a wrong pick goes even when its genres fit", () => {
    const matrix = liked("Матрица", [ACTION, SCIFI], [film("Мстители", [ACTION, SCIFI], 7.7), film("Бегущий по лезвию", [SCIFI, DRAMA])]);
    expect(judged(matrix, { Мстители: 0, "Бегущий по лезвию": 3 })).toEqual(["Бегущий по лезвию"]);
  });

  test("an excellent pick goes first, ahead of TMDB's order", () => {
    const inception = liked("Начало", [ACTION, SCIFI], [film("Слабый", [ACTION, SCIFI]), film("Мементо", [THRILLER, SCIFI])]);
    expect(judged(inception, { Слабый: 1, Мементо: 3 })).toEqual(["Мементо", "Слабый"]);
  });

  test("a good pick across genres stays, which the genre rule alone would drop", () => {
    const parody = liked("Пародия", [COMEDY, ACTION], [film("Серьёзный боевик", [ACTION]), film("Дэдпул", [ACTION, SCIFI])]);
    expect(offered(parody)).toEqual([]);
    expect(judged(parody, { "Серьёзный боевик": 0, Дэдпул: 2 })).toEqual(["Дэдпул"]);
  });

  test("a weak pick still has to pass the genre rule", () => {
    const parody = liked("Пародия", [COMEDY, ACTION], [film("Серьёзный боевик", [ACTION])]);
    expect(judged(parody, { "Серьёзный боевик": 1 })).toEqual([]);
  });

  test("the director's own film is held back, never dropped", () => {
    const spirited = liked("Унесённые призраками", [ANIMATION, DRAMA], [
      { ...film("Мальчик и птица", [ANIMATION, DRAMA]), sameDirector: true },
      film("Тоторо", [ANIMATION, DRAMA]),
    ]);
    expect(judged(spirited, { "Мальчик и птица": 0, Тоторо: 3 })).toEqual(["Тоторо", "Мальчик и птица"]);
  });

  test("candidates the AI did not judge are ranked by the rules", () => {
    const seed = liked("Фильм", [DRAMA], [film("Средний", [DRAMA], 6.5), film("Отличный", [DRAMA], 8.5)]);
    expect(judged(seed, {})).toEqual(["Отличный", "Средний"]);
  });
});

describe("favourites take turns", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const day = 24 * 60 * 60 * 1000;
  const rated = (name: string, rate: number, daysAgo: number) => ({ name, rate, updatedAt: new Date(now - daysAgo * day).toISOString() });
  const names = (ratings: ReturnType<typeof rated>[], at: number) => seedsForToday(ratings, 2, 8, at).slice(0, 2).map((rating) => rating.name);

  test("another pair each day, loved ones before merely liked", () => {
    const ratings = [rated("А", 10, 5), rated("Б", 9, 6), rated("В", 9, 7), rated("Г", 8, 8), rated("Д", 7, 5)];
    expect(names(ratings, now)).not.toEqual(names(ratings, now + day));
    expect([...names(ratings, now), ...names(ratings, now + day)].sort()).toEqual(["А", "Б", "В", "Г"]);
  });

  test("one rated today goes first whatever the day's turn", () => {
    const ratings = [rated("Новый", 9, 0), rated("А", 10, 5), rated("Б", 9, 6), rated("В", 9, 7)];
    expect(names(ratings, now)[0]).toBe("Новый");
  });
});
