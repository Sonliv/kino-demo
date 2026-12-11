import type { Ref } from "vue";

export type ListStatus = "idle" | "loading" | "error";

interface Page<T> {
  items: T[];
  total: number;
}

/**
 * "Show more" pagination over an offset API. Only the newest request may
 * change the list: calling `reload()` while an older page is still loading
 * discards that page instead of mixing the two.
 *
 * Pass `keyOf` when items have an identity: a list that shifted between two
 * requests (someone followed, a review was added) then never shows an entry twice.
 */
export function usePagedList<T>(
  load: (limit: number, offset: number) => Promise<Page<T>>,
  pageSize = 20,
  keyOf?: (item: T) => string,
) {
  const items = ref<T[]>([]) as Ref<T[]>;
  const total = ref(0);
  const status = ref<ListStatus>("idle");
  /** True once the first page has arrived, so the UI can tell "empty" from "not loaded yet". */
  const loaded = ref(false);
  let generation = 0;
  /** What `retry()` repeats: the operation that failed last, not a guess from the current state. */
  let lastOperation: "reload" | "more" = "reload";

  const hasMore = computed(() => items.value.length < total.value);

  const append = (current: T[], incoming: T[]): T[] => {
    if (!keyOf) return [...current, ...incoming];
    const known = new Set(current.map(keyOf));
    return [...current, ...incoming.filter((item) => !known.has(keyOf(item)))];
  };

  async function fetchPage(offset: number, replace: boolean) {
    const current = ++generation;
    lastOperation = replace ? "reload" : "more";
    status.value = "loading";
    try {
      const page = await load(pageSize, offset);
      if (current !== generation) return;
      items.value = replace ? page.items : append(items.value, page.items);
      total.value = page.total;
      loaded.value = true;
      status.value = "idle";
    } catch {
      if (current !== generation) return;
      status.value = "error";
    }
  }

  const reload = () => fetchPage(0, true);

  const loadMore = () =>
    status.value === "loading" || !hasMore.value
      ? Promise.resolve()
      : fetchPage(items.value.length, false);

  /** After an error: repeat exactly what failed (the first page, or the next one). */
  const retry = () => (lastOperation === "more" ? fetchPage(items.value.length, false) : reload());

  return { items, total, status, loaded, hasMore, reload, loadMore, retry };
}
