<script setup lang="ts">
import { Search, X } from "lucide-vue-next";
import { ROUTES } from "~/constants/routes";
import type { SearchType } from "~/types/api";

const props = withDefaults(defineProps<{ variant?: "hero" | "compact" }>(), {
  variant: "hero",
});

const query = ref("");
const type = ref<SearchType>("all");
const isFocused = ref(false);
/** Esc hides the results without blurring; typing or ArrowDown shows them again. */
const isDismissed = ref(false);
const activeIndex = ref(-1);
const rootRef = ref<HTMLElement>();
const inputRef = ref<HTMLInputElement>();

const { results, status, retry } = useMediaSearch(query, type);
const route = useRoute();
const listboxId = useId();

const isOpen = computed(() => isFocused.value && !isDismissed.value && status.value !== "idle");
/** The listbox element only exists while results are shown. */
const hasListbox = computed(() => isOpen.value && results.value.length > 0);
/** An outdated list stays on screen, but arrows and Enter must not act on it. */
const canPick = computed(() => status.value === "success");
const optionId = (index: number) => `${listboxId}-option-${index}`;

watch([results, status], () => (activeIndex.value = -1));
watch(query, () => (isDismissed.value = false));

function dismiss() {
  isDismissed.value = true;
  activeIndex.value = -1;
}

function close() {
  isFocused.value = false;
  activeIndex.value = -1;
}

function clear() {
  query.value = "";
  inputRef.value?.focus();
}

function move(step: number) {
  isDismissed.value = false;
  if (!isOpen.value || !canPick.value || !results.value.length) return;
  const count = results.value.length;
  activeIndex.value = (activeIndex.value + step + count) % count;
  document.getElementById(optionId(activeIndex.value))?.scrollIntoView({ block: "nearest" });
}

async function openActive() {
  const item = results.value[activeIndex.value];
  if (!item || !canPick.value) return;
  close();
  await navigateTo(ROUTES.media(item.kind, item.id));
}

function onFocusOut(event: FocusEvent) {
  if (!rootRef.value?.contains(event.relatedTarget as Node | null)) close();
}

// Leaving the page via a result: reset so the next page starts clean.
watch(
  () => route.fullPath,
  () => {
    close();
    query.value = "";
  },
);
</script>

<template>
  <div
    ref="rootRef"
    class="relative"
    :class="props.variant === 'hero' && 'w-full max-w-[40rem]'"
    @focusout="onFocusOut"
    @keydown.esc="dismiss"
  >
    <div class="relative">
      <Search
        class="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <input
        ref="inputRef"
        v-model="query"
        maxlength="100"
        type="text"
        role="combobox"
        autocomplete="off"
        aria-autocomplete="list"
        aria-label="Поиск фильмов, сериалов, аниме и игр"
        :aria-expanded="isOpen"
        :aria-controls="hasListbox ? listboxId : undefined"
        :aria-activedescendant="activeIndex >= 0 ? optionId(activeIndex) : undefined"
        :placeholder="props.variant === 'hero' ? 'Найти фильм, сериал или игру' : 'Поиск'"
        :class="[
          'w-full rounded-full border border-transparent bg-card-elevated pr-12 pl-13 text-sm text-white',
          'outline-none transition-[border-color,box-shadow,background-color] duration-300 placeholder:text-muted hover:border-line focus:border-primary-hover',
          props.variant === 'hero' && 'focus:shadow-[0_0_0_0.25rem_rgba(105,52,225,0.12),0_0_2.5rem_rgba(110,57,231,0.22)]',
          '[&::-webkit-search-cancel-button]:hidden',
          props.variant === 'hero' ? 'h-12' : 'h-11',
        ]"
        @focus="isFocused = true"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
        @keydown.enter.prevent="openActive"
      >
      <button
        v-if="query"
        type="button"
        class="absolute top-1/2 right-4 -translate-y-1/2 cursor-pointer rounded-full p-1 text-muted transition-colors hover:text-white"
        aria-label="Очистить поиск"
        @click="clear"
      >
        <X class="size-4" aria-hidden="true" />
      </button>
    </div>

    <Transition
      enter-active-class="origin-top transition duration-200 ease-soft"
      leave-active-class="transition duration-100"
      enter-from-class="-translate-y-1.5 scale-y-[0.96] opacity-0"
      leave-to-class="opacity-0"
    >
      <MovieSearchResults
        v-if="isOpen"
        :id="listboxId"
        v-model:type="type"
        :status="status"
        :films="results"
        :query="query.trim()"
        :active-index="activeIndex"
        :option-id="optionId"
        class="absolute top-full left-0 z-30 mt-2 w-full max-w-[47.5rem]"
        @retry="retry"
        @select="close"
      />
    </Transition>
  </div>
</template>
