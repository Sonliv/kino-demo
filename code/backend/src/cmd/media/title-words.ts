/**
 * Comparing titles word by word. TMDB's search wants every word, only the last one may be unfinished,
 * forgives no typo and tells "ё" from "е": "Кровь потом" does not find "Кровью и потом". Here Russian
 * endings, "ё" and small typos are forgiven.
 */

const ROMAN: Record<string, string> = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
  vii: "7",
  viii: "8",
  ix: "9",
  x: "10",
  xi: "11",
  xii: "12",
};

/**
 * Lower case, letters and digits only, a space between a word and a number ("gta6" → "gta 6"),
 * roman numerals as digits ("VI" → "6"), "ё" as "е".
 */
export function normalizeTitle(text: string): string {
  const words = text
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/(\p{L})(\p{N})/gu, "$1 $2")
    .replace(/(\p{N})(\p{L})/gu, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // A lone "v" or "x" can be a word in other languages, but in a title after a name it is a number.
  const numbered = words.map((word, index) => (index > 0 && ROMAN[word] ? ROMAN[word] : word));
  // Dotted acronyms come apart letter by letter: "S.T.A.L.K.E.R." → "s t a l k e r" → "stalker".
  return numbered.join(" ").replace(/\b\p{L}(?: \p{L}\b)+/gu, (letters) => letters.replaceAll(" ", ""));
}

const STOP_WORDS = new Set("и в во на с со о об по к у а из за от до the a of and".split(" "));
/** Words of a query or title that are compared at all; longer input is noise. */
const MAX_WORDS = 8;
const MAX_WORD_LENGTH = 30;

export const hasCyrillic = (text: string): boolean => /\p{Script=Cyrillic}/u.test(text);

const withoutStopWords = (words: string[]): string[] => {
  const content = words.filter((word) => !STOP_WORDS.has(word.replaceAll("ё", "е")));
  return (content.length ? content : words).slice(0, MAX_WORDS).map((word) => word.slice(0, MAX_WORD_LENGTH));
};

/** The words that carry the meaning, normalized. */
export const contentWords = (text: string): string[] => withoutStopWords(normalizeTitle(text).split(" ").filter(Boolean));

/** "Уолл-стрит" is also typed as one word. */
export const compoundWords = (title: string): string[] =>
  (title.match(/\p{L}+(?:-\p{L}+)+/gu) ?? []).map((word) => normalizeTitle(word).replaceAll(" ", ""));

// Longest first: the first ending that leaves a stem of three letters is cut off.
const ENDINGS = (
  "иями ями ами иях ого его ому ему ыми ими ией ов ев ей ой ий ый ая яя ое ее ые ие ым им ом ем ам ям ах ях " +
  "ую юю ою ею ью ия ья ию а я о е у ю ы и ь й"
).split(" ");

/** A rough Russian stem: "кровь", "кровью" → "кров"; "потом", "пота" → "пот". */
export function stem(word: string): string {
  if (!hasCyrillic(word)) return word;
  const ending = ENDINGS.find((candidate) => word.endsWith(candidate) && word.length - candidate.length >= 3);
  return ending ? word.slice(0, -ending.length) : word;
}

/** Damerau–Levenshtein distance (a swap of neighbours is one edit), or `max + 1` once it is larger. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let smallest = i;
    for (let j = 1; j <= b.length; j++) {
      let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, beforePrevious[j - 2]! + 1);
      current[j] = value;
      smallest = Math.min(smallest, value);
    }
    if (smallest > max) return max + 1;
    beforePrevious = previous;
    previous = current;
  }
  return Math.min(previous[b.length]!, max + 1);
}

export interface Match {
  /** 0–1, 0 = no match. */
  score: number;
  /** Whether a misspelling had to be forgiven, not only an ending. */
  typo: boolean;
}

const NO_MATCH: Match = { score: 0, typo: false };

export interface WordContext {
  /** The last word of a query may be unfinished. */
  last: boolean;
  /** Other words of the query narrow the search, so a shorter word may carry a typo ("гари поттер"). */
  anchored: boolean;
}

/** How many typos a word may carry: none in short ones, where a single letter makes another word. */
export const allowedTypos = (word: string, anchored: boolean): number => {
  if (!hasCyrillic(word)) return 0;
  if (word.length >= 9) return 2;
  return word.length >= (anchored ? 4 : 5) ? 1 : 0;
};

export function wordMatch(query: string, title: string, { last, anchored }: WordContext): Match {
  if (query === title) return { score: 1, typo: false };
  const queryStem = stem(query);
  const titleStem = stem(title);
  if (queryStem === titleStem && queryStem.length >= 3) return { score: 0.9, typo: false };
  if (last && query.length >= 3 && title.startsWith(query)) return { score: 0.8, typo: false };
  const max = allowedTypos(query, anchored);
  if (max === 0) return NO_MATCH;
  const distance = editDistance(query, title, max);
  if (distance <= max) return { score: 0.75 - 0.1 * (distance - 1), typo: true };
  // A wrong ending and a typo at once: "кравью" is "кров" with one letter off.
  if (queryStem.length >= 4 && editDistance(queryStem, titleStem, 1) <= 1) return { score: 0.55, typo: true };
  return NO_MATCH;
}

/**
 * How well a title answers a Russian query: every meaningful word of the query must find its own word
 * in the title, in any order. A title with fewer words left over scores a little higher. Latin queries
 * are left to the catalogs, which would otherwise turn "dota" into "data".
 */
export function fuzzyMatch(query: string, title: string): Match {
  if (!hasCyrillic(query)) return NO_MATCH;
  const wanted = contentWords(query);
  const titleWords = contentWords(title);
  if (wanted.length === 0 || titleWords.length === 0) return NO_MATCH;
  const words = [...titleWords, ...compoundWords(title)];
  const used = new Set<number>();
  let sum = 0;
  let typo = false;
  for (const [position, word] of wanted.entries()) {
    const context = { last: position === wanted.length - 1, anchored: wanted.length > 1 };
    let best = NO_MATCH;
    let bestIndex = -1;
    words.forEach((candidate, index) => {
      if (used.has(index)) return;
      const found = wordMatch(word, candidate, context);
      if (found.score > best.score) [best, bestIndex] = [found, index];
    });
    if (bestIndex < 0) return NO_MATCH;
    used.add(bestIndex);
    sum += best.score;
    typo ||= best.typo;
  }
  const covered = Math.min(1, used.size / titleWords.length);
  return { score: (sum / wanted.length) * (0.85 + 0.15 * covered), typo };
}

/**
 * Other ways to ask TMDB when a Russian query found nothing good. TMDB wants whole words except the last,
 * so first each of the two longest words is moved to the end and cut to its stem ("кровь потом" →
 * "потом кров"), then those stems are asked alone, for when both endings are wrong. "ё" is kept as typed.
 */
export function fallbackQueries(query: string): string[] {
  if (!hasCyrillic(query)) return [];
  const typed = query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = withoutStopWords(typed.split(" ").filter(Boolean));
  const longest = words
    .filter((word) => hasCyrillic(word) && word.length >= 3)
    .sort((a, b) => b.length - a.length)
    .slice(0, 2);
  const moved = words.length > 1 ? longest.map((word) => [...words.filter((other) => other !== word), stem(word)].join(" ")) : [];
  return [...new Set([...moved, ...longest.map(stem)])].filter((text) => text !== typed);
}
