import type { Ref } from "vue";
import type { MediaItem, MediaSearchResponse, SearchType } from "~/types/api";

export type SearchStatus = "idle" | "loading" | "success" | "error";

export const SEARCH_MIN_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 300;
// Short on purpose: the server may answer without games or outside ratings while a slow source is still loading.
export const SEARCH_CACHE_TTL_MS = 60_000;
export const SEARCH_CACHE_LIMIT = 50;

/**
 * Answers by type and term, shared by every search box. Only the browser writes here (a search
 * starts from typing), so server requests never see each other's entries. The items carry no
 * personal data: the user's own score is drawn over them from the auth state.
 */
const cache = new Map<string, { results: MediaItem[]; expiresAt: number }>();
/** Session the entries were fetched in. Signing out or in as anyone else drops them all. */
let cacheOwner: string | null | undefined;

export function clearSearchCache() {
  cache.clear();
}

function cacheFor(token: string | null | undefined) {
  if (token !== cacheOwner) {
    cache.clear();
    cacheOwner = token;
  }
  return cache;
}

function remember(token: string | null | undefined, key: string, results: MediaItem[]) {
  const entries = cacheFor(token);
  entries.delete(key);
  entries.set(key, { results, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
  // A Map keeps insertion order, so the first key is the least recently used one.
  if (entries.size > SEARCH_CACHE_LIMIT) entries.delete(entries.keys().next().value!);
}

function recall(token: string | null | undefined, key: string): MediaItem[] | undefined {
  const entries = cacheFor(token);
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  if (entry.expiresAt <= Date.now()) return;
  entries.set(key, entry);
  return entry.results;
}

/**
 * Debounced search across films, series, anime and games. A newer query or
 * tab aborts the request in flight, so a slow response cannot overwrite a
 * newer one. Answers seen recently come back at once, without a request.
 *
 * While `status` is "loading", `results` may still hold the answer to the
 * previous query of the same tab: show it as outdated.
 */
export function useMediaSearch(query: Ref<string>, type: Ref<SearchType>, debounceMs = SEARCH_DEBOUNCE_MS) {
  const $api = useApi();
  const { $authToken } = useNuxtApp();
  const results = shallowRef<MediaItem[]>([]);
  const status = ref<SearchStatus>("idle");

  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  const keyOf = (term: string, searchType: SearchType) => `${searchType}:${term}`;

  function cancel() {
    clearTimeout(timer);
    controller?.abort();
  }

  async function run(term: string, searchType: SearchType) {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    status.value = "loading";
    const token = $authToken.value;

    try {
      const response = await $api<MediaSearchResponse>("/media/search", {
        query: { query: term, type: searchType },
        signal: current.signal,
      });
      if (current.signal.aborted) return;
      // The session may have changed while waiting: such an answer is not kept.
      if (token === $authToken.value) remember(token, keyOf(term, searchType), response.results);
      results.value = response.results;
      status.value = "success";
    } catch {
      if (current.signal.aborted) return;
      results.value = [];
      status.value = "error";
    }
  }

  watch([query, type], ([value, searchType], [, previousType]) => {
    cancel();
    // Another tab's titles must not pass for this tab's, even dimmed.
    if (searchType !== previousType) results.value = [];

    const term = value.trim();
    if (term.length < SEARCH_MIN_LENGTH) {
      results.value = [];
      status.value = "idle";
      return;
    }
    const known = recall($authToken.value, keyOf(term, searchType));
    if (known) {
      results.value = known;
      status.value = "success";
      return;
    }
    status.value = "loading";
    timer = setTimeout(() => run(term, searchType), debounceMs);
  });

  onScopeDispose(cancel);

  return {
    results,
    status,
    retry: () => run(query.value.trim(), type.value),
  };
}
