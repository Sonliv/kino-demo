<script setup lang="ts">
import { Check, EyeOff, LoaderCircle, Meh, ThumbsDown, ThumbsUp, X } from "lucide-vue-next";
import { ROUTES } from "~/constants/routes";
import type { MediaItem, StarterPicks, StarterTitles } from "~/types/api";

/**
 * The first block for someone with an empty shelf. They mark titles they have surely seen, in one tap, and after
 * a few scores get a row picked for them, right here. A guest's scores are kept in the browser and saved to the
 * account they create (the guest-actions plugin).
 */
const GOAL = 5;
/** Picks come after this many scores: fewer say too little about a taste. */
const PICKS_FROM = 3;
const VISIBLE = 10;

type StarterKind = "movie" | "tv" | "anime";
const KINDS: { value: StarterKind; label: string }[] = [
  { value: "movie", label: "Фильмы" },
  { value: "tv", label: "Сериалы" },
  { value: "anime", label: "Аниме" },
];
const CHOICES = [
  { value: 4, label: "Не понравилось", icon: ThumbsDown },
  { value: 6, label: "Нормально", icon: Meh },
  { value: 8, label: "Понравилось", icon: ThumbsUp },
] as const;

const { user } = useAuth();
const { rateOf, statusOf } = useUserLists();
const { rateAndMark } = useTitleMarks();
const toast = useToast();
const $api = useApi();

const hidden = useCookie<boolean>("kino-starter-hidden", { default: () => false, maxAge: 60 * 60 * 24 * 365 });
/** Decided once, on entry: reaching the goal here shows the "done" line instead of removing the block. */
const isNeeded = (user.value?.reviews.length ?? 0) < GOAL;

/** A guest's scores live in the browser until they sign up; read after mount, the server has none. */
const guestScores = ref(new Map<string, number>());
const keyOf = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
function readGuest() {
  guestScores.value = new Map(
    guestActions().flatMap((action) => (action.type === "rate" ? [[keyOf(action), action.value] as const] : [])),
  );
}
onMounted(readGuest);

const scoreOf = (item: MediaItem) => (user.value ? rateOf(item.kind, item.id) : guestScores.value.get(keyOf(item)) ?? null);

const scores = computed(() =>
  user.value
    ? user.value.reviews.map((entry) => ({ kind: entry.kind, id: entry.id, rate: entry.rate, at: entry.updatedAt }))
    : [...guestScores.value].map(([key, rate]) => {
        const [kind, id] = key.split(":") as [MediaItem["kind"], string];
        return { kind, id, rate, at: "" };
      }),
);
const count = computed(() => scores.value.length);
const isDone = computed(() => Boolean(user.value) && count.value >= GOAL);

const kind = useQueryTab<StarterKind>("start", KINDS.map((item) => item.value));
const panelId = useId();
const { data, status } = useAsyncData(
  () => `starter:${kind.value}`,
  () => $api<StarterTitles>("/home/starter", { query: { kind: kind.value } }),
  { lazy: true, server: false },
);

/**
 * The grid is fixed per visit: a scored card stays where it is, so nothing moves from under the finger. "Не видел"
 * puts the next title of the set in that card's place. Titles already on the shelf are not offered again.
 */
const shown = ref<Record<StarterKind, string[]>>({ movie: [], tv: [], anime: [] });
const skipped = new Set<string>();
const byKey = computed(() => new Map((data.value?.items ?? []).map((item) => [keyOf(item), item])));
const isFresh = (item: MediaItem) => !skipped.has(keyOf(item)) && !scoreOf(item) && !(user.value && statusOf(item.kind, item.id));

watch(
  data,
  (value) => {
    if (!value || shown.value[kind.value].length) return;
    shown.value[kind.value] = value.items.filter(isFresh).slice(0, VISIBLE).map(keyOf);
  },
  { immediate: true },
);
const cards = computed(() => shown.value[kind.value].flatMap((key) => byKey.value.get(key) ?? []));
const loading = computed(() => cards.value.length === 0 && (status.value === "idle" || status.value === "pending"));

function notSeen(item: MediaItem) {
  skipped.add(keyOf(item));
  const list = shown.value[kind.value];
  const onScreen = new Set(list);
  const next = data.value?.items.find((candidate) => isFresh(candidate) && !onScreen.has(keyOf(candidate)));
  const index = list.indexOf(keyOf(item));
  if (next) list.splice(index, 1, keyOf(next));
  else list.splice(index, 1);
}

const saving = ref<string | null>(null);
async function choose(item: MediaItem, value: number) {
  if (saving.value) return;
  if (!user.value) {
    const action = { type: "rate", kind: item.kind, id: item.id } as const;
    if (scoreOf(item) === value) forgetGuestAction(action);
    else rememberGuestAction({ ...action, value });
    readGuest();
    return;
  }
  saving.value = keyOf(item);
  try {
    await rateAndMark(item.kind, item.id, value);
  } catch (error) {
    toast.error(getErrorMessage(error, { 404: "Не найдено" }));
  } finally {
    saving.value = null;
  }
}

const choiceOf = (item: MediaItem) => CHOICES.find((choice) => choice.value === scoreOf(item));

/** The latest scores, as the server takes them: films and series only, twenty at most. */
const picksQuery = computed(() =>
  scores.value
    .filter((score) => score.kind === "movie" || score.kind === "tv")
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 20)
    .map((score) => `${score.kind}:${score.id}:${score.rate}`)
    .join(","),
);
const picks = ref<StarterPicks["items"]>([]);
const picksLoading = ref(false);
let picksTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  picksQuery,
  (query) => {
    clearTimeout(picksTimer);
    if (count.value < PICKS_FROM || !query) return;
    // A few quick taps are one question, not several.
    picksTimer = setTimeout(async () => {
      picksLoading.value = true;
      try {
        picks.value = (await $api<StarterPicks>("/home/starter/picks", { query: { ratings: query } })).items;
      } catch {
        // The row is a bonus; the grid works without it.
      } finally {
        picksLoading.value = false;
      }
    }, 500);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(picksTimer));
const picksBecause = computed(() => {
  const names = [...new Set(picks.value.flatMap((item) => (item.because ? [item.because] : [])))].slice(0, 2);
  return names.length ? `Потому что вам понравилось ${names.map((name) => `«${name}»`).join(" и ")}` : null;
});

const redirect = { redirect: ROUTES.home };
</script>

<template>
  <section v-if="(isNeeded || !user) && !hidden" aria-labelledby="quick-start-title" class="relative mb-8 rounded-3xl bg-primary/10 p-4 ring-1 ring-primary/30 sm:p-6">
    <div class="pr-11">
      <h2 id="quick-start-title" class="text-lg font-medium text-balance sm:text-xl">
        Отметьте, что уже видели, — и мы подскажем, что посмотреть дальше
      </h2>
      <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="progressbar" aria-label="Оценено" :aria-valuenow="Math.min(count, GOAL)" aria-valuemin="0" :aria-valuemax="GOAL" class="flex gap-1.5">
          <span
            v-for="step in GOAL"
            :key="step"
            :class="['size-2.5 rounded-full transition-colors duration-300', step <= count ? 'bg-primary-hover' : 'bg-white/15']"
          />
        </div>
        <p v-if="isDone" role="status" class="flex items-center gap-1.5 text-sm font-medium">
          <Check class="size-4 text-success" aria-hidden="true" />
          Готово: {{ GOAL }} оценок уже в вашем профиле
        </p>
        <span v-else class="text-sm tabular-nums text-white/80">{{ Math.min(count, GOAL) }} из {{ GOAL }}</span>
      </div>
    </div>

    <div class="mt-4">
      <UiPillTabs v-model="kind" :options="KINDS" label="Что отмечать" :panel-id="panelId" />
    </div>

    <div :id="panelId" role="tabpanel" :aria-labelledby="tabId(panelId, kind)" class="mt-4">
      <div v-if="loading" aria-busy="true" class="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3 sm:gap-4">
        <UiSkeleton v-for="index in VISIBLE" :key="index" class="aspect-[2/3] rounded-2xl" />
        <span class="sr-only">Загружаем</span>
      </div>
      <ul v-else class="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3 sm:gap-4">
        <li v-for="item in cards" :key="keyOf(item)" class="min-w-0">
          <div class="relative aspect-[2/3] overflow-hidden rounded-2xl bg-card">
            <UiImage :src="posterSrc(item.poster)" :alt="item.title" class="size-full" img-class="object-cover" />
            <div
              v-if="choiceOf(item)"
              data-testid="quick-score"
              class="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-xs font-semibold text-white ring-1 ring-white/25"
            >
              <component :is="choiceOf(item)!.icon" class="size-3.5" aria-hidden="true" />
              {{ choiceOf(item)!.label }}
            </div>
            <span v-if="saving === keyOf(item)" class="absolute inset-0 grid place-items-center bg-black/50">
              <LoaderCircle class="size-6 animate-spin" aria-hidden="true" />
            </span>
          </div>
          <p class="mt-2 truncate text-sm font-medium" :title="item.title">
            <NuxtLink :to="ROUTES.media(item.kind, item.id)" class="hover:text-primary-hover">{{ item.title }}</NuxtLink>
          </p>
          <div class="mt-1.5 flex gap-1" role="group" :aria-label="`Оценка: ${item.title}`">
            <button
              v-for="choice in CHOICES"
              :key="choice.value"
              type="button"
              :aria-pressed="scoreOf(item) === choice.value"
              :aria-label="`${choice.label}: ${item.title}`"
              :title="choice.label"
              :disabled="saving !== null"
              class="grid h-9 flex-1 cursor-pointer place-items-center rounded-xl bg-white/8 text-white/80 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-wait aria-pressed:bg-primary aria-pressed:text-white pointer-coarse:h-11"
              @click="choose(item, choice.value)"
            >
              <component :is="choice.icon" class="size-4" aria-hidden="true" />
            </button>
          </div>
          <button
            v-if="!scoreOf(item)"
            type="button"
            class="mt-1 flex min-h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs text-muted transition-colors hover:text-white pointer-coarse:min-h-11"
            @click="notSeen(item)"
          >
            <EyeOff class="size-3.5" aria-hidden="true" />
            Не видел
          </button>
        </li>
      </ul>
    </div>

    <p v-if="count > 0 && count < PICKS_FROM" class="mt-4 text-sm text-white/80">
      Ещё {{ PICKS_FROM - count }} — и покажем, что вам может понравиться.
    </p>

    <section v-if="picks.length" aria-label="Вам может понравиться" class="mt-6" :aria-busy="picksLoading">
      <ShowcaseRow title="Вам может понравиться" :items="picks">
        <template #heading>
          <h3 class="text-lg font-medium sm:text-xl">Вам может понравиться</h3>
          <p v-if="picksBecause" class="mt-0.5 text-sm text-muted">{{ picksBecause }}</p>
        </template>
      </ShowcaseRow>
    </section>

    <div v-if="!user && count >= PICKS_FROM" class="mt-6 flex flex-col gap-3 rounded-2xl bg-card p-4 sm:flex-row sm:items-center">
      <p class="flex-1 text-sm">
        Сохраните {{ count }} {{ pluralize(count, ["оценку", "оценки", "оценок"]) }} и подборку — они останутся с вами
        на любом устройстве.
      </p>
      <div class="flex flex-wrap gap-2">
        <UiButton :to="{ path: ROUTES.register, query: redirect }">Создать аккаунт</UiButton>
        <UiButton :to="{ path: ROUTES.login, query: redirect }" variant="ghost">Войти</UiButton>
      </div>
    </div>

    <NuxtLink
      v-if="user && !isDone"
      :to="ROUTES.import"
      class="mt-4 inline-flex min-h-9 items-center text-sm text-white underline underline-offset-4 hover:text-white/80 pointer-coarse:min-h-11"
    >
      Перенести оценки из Кинопоиска
    </NuxtLink>

    <button
      type="button"
      class="absolute top-2 right-2 grid size-11 cursor-pointer place-items-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white"
      aria-label="Скрыть подсказку"
      @click="hidden = true"
    >
      <X class="size-5" aria-hidden="true" />
    </button>
  </section>
</template>
