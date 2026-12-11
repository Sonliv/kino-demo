/**
 * A tab (section, filter) kept in the address: `?name=value`. Every switch is a step in the browser history, so Back
 * returns to the tab before, and a link or a reload opens the same tab. The first value is the default and leaves
 * the address clean. The page keeps its scroll: Nuxt does not scroll when only the query changes.
 */
export function useQueryTab<T extends string>(name: string, values: readonly T[], fallback: T = values[0]!) {
  const route = useRoute();
  const router = useRouter();
  return computed<T>({
    get: () => {
      const value = route.query[name];
      return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : fallback;
    },
    set: (value) => {
      if (value === route.query[name] || (value === fallback && route.query[name] === undefined)) return;
      void router.push({ query: { ...route.query, [name]: value === fallback ? undefined : value }, hash: route.hash });
    },
  });
}
