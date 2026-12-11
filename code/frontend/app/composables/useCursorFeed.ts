import type { ActivityEvent, Feed } from "~/types/api";
import type { ListStatus } from "./usePagedList";

/**
 * Newest-first feed paged by a cursor. Appending skips events already shown,
 * so a feed that shifted between two requests never repeats an entry.
 */
export function useCursorFeed(
  load: (cursor: string | undefined, limit: number) => Promise<Feed>,
  pageSize = 20,
) {
  const items = ref<ActivityEvent[]>([]);
  const nextCursor = ref<string | null>(null);
  const status = ref<ListStatus>("idle");
  const loaded = ref(false);
  let generation = 0;
  let lastCursor: string | undefined;

  const hasMore = computed(() => nextCursor.value !== null);

  async function fetchPage(cursor: string | undefined) {
    const current = ++generation;
    lastCursor = cursor;
    status.value = "loading";
    try {
      const page = await load(cursor, pageSize);
      if (current !== generation) return;
      if (cursor === undefined) {
        items.value = page.items;
      } else {
        const known = new Set(items.value.map((event) => event.id));
        items.value = [...items.value, ...page.items.filter((event) => !known.has(event.id))];
      }
      nextCursor.value = page.next_cursor;
      loaded.value = true;
      status.value = "idle";
    } catch {
      if (current !== generation) return;
      status.value = "error";
    }
  }

  const reload = () => fetchPage(undefined);

  const loadMore = () =>
    status.value === "loading" || nextCursor.value === null
      ? Promise.resolve()
      : fetchPage(nextCursor.value);

  /** After an error: repeat the request that failed, whether it was the first page or a later one. */
  const retry = () => fetchPage(lastCursor);

  /** Puts back pages loaded earlier, so a person returning to the feed finds it as they left it. */
  function restore(saved: { items: ActivityEvent[]; nextCursor: string | null }) {
    generation += 1;
    items.value = saved.items;
    nextCursor.value = saved.nextCursor;
    loaded.value = true;
    status.value = "idle";
  }

  return { items, nextCursor, status, loaded, hasMore, reload, loadMore, retry, restore };
}
