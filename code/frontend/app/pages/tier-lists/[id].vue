<script setup lang="ts">
import { Lock, Plus, Trash2 } from "lucide-vue-next";
import { ROUTES } from "~/constants/routes";
import type { MediaItem, TierList, TierListItem, Visibility } from "~/types/api";
import { type Board, boardSignature, fromBoard, hasTitle, toBoard } from "~/utils/tierlist";

definePageMeta({ validate: (route) => /^[0-9a-f]{24}$/i.test(String(route.params.id)) });

const MAX_ITEMS = 200;
const MAX_TIERS = 10;
const TIER_COLORS = ["#ff7f7f", "#ffbf7f", "#ffdf7f", "#bfff7f", "#7fbfff", "#bf7fff", "#ff7fbf", "#7fffbf"];

const route = useRoute();
const $api = useApi();
const toast = useToast();
const { isAuthenticated } = useAuth();

const id = computed(() => String(route.params.id));
// Loaded on the server: the link preview tags come from here. The list itself is for signed-in people.
const { data: share, status: shareStatus, error: shareError, refresh: refreshShare } = await useShare("tier-list", String(route.params.id));
const list = ref<TierList | null>(null);
const status = ref<"loading" | "ready" | "missing" | "error">("loading");

const board = ref<Board>({ rows: [], pool: [] });
const meta = reactive({ title: "", description: "", visibility: "public" as Visibility });
/** What the server has, as a signature: the page is "dirty" when the editor no longer matches it. */
const savedSignature = ref("");

function apply(next: TierList) {
  list.value = next;
  board.value = toBoard(next);
  Object.assign(meta, { title: next.title, description: next.description, visibility: next.visibility });
  savedSignature.value = boardSignature(meta, board.value);
}

async function load() {
  status.value = "loading";
  try {
    apply(await $api<TierList>(`/tier-lists/${id.value}`));
    status.value = "ready";
  } catch (error) {
    status.value = getErrorStatus(error) === 404 ? "missing" : "error";
  }
}
onMounted(() => {
  if (isAuthenticated.value) void load();
});
useHead(() => {
  const title = list.value?.title ?? share.value?.name;
  return { title: title ? `${title} — Тир-лист — Полка` : "Тир-лист — Полка" };
});

const isMine = computed(() => list.value?.is_mine === true);
/** By a link only a published list for everyone opens; what is saved counts, not what is being edited. */
const isShareable = computed(() => list.value?.status === "published" && list.value.visibility === "public");
const isDirty = computed(() => isMine.value && boardSignature(meta, board.value) !== savedSignature.value);
const itemsCount = computed(() => board.value.rows.reduce((sum, row) => sum + row.items.length, 0) + board.value.pool.length);

// Leaving with unsaved work asks first.
onBeforeRouteLeave(() => !isDirty.value || window.confirm("Есть несохранённые изменения. Уйти без сохранения?"));
onMounted(() => {
  const warn = (event: BeforeUnloadEvent) => isDirty.value && event.preventDefault();
  window.addEventListener("beforeunload", warn);
  onBeforeUnmount(() => window.removeEventListener("beforeunload", warn));
});

const isSaving = ref(false);
const saveError = ref("");
const hasConflict = ref(false);

async function save(): Promise<boolean> {
  if (!list.value || isSaving.value) return false;
  saveError.value = "";
  if (!meta.title.trim()) {
    saveError.value = "Введите название";
    return false;
  }
  if (board.value.rows.some((row) => !row.tier.name.trim())) {
    saveError.value = "У каждого уровня должно быть название";
    return false;
  }
  isSaving.value = true;
  try {
    const saved = await $api<TierList>(`/tier-lists/${id.value}`, {
      method: "PUT",
      body: {
        title: meta.title.trim(),
        description: meta.description.trim(),
        visibility: meta.visibility,
        tiers: board.value.rows.map((row) => ({ id: row.tier.id, name: row.tier.name.trim(), color: row.tier.color })),
        items: fromBoard(board.value).map((item) => ({ kind: item.kind, id: item.id, tier_id: item.tier_id })),
        version: list.value.version,
      },
    });
    apply(saved);
    toast.success("Тир-лист сохранён");
    return true;
  } catch (error) {
    if (getErrorStatus(error) === 409) hasConflict.value = true;
    saveError.value = getErrorMessage(error, {
      400: getServerMessage(error) ?? undefined,
      404: "Не удалось найти тайтл или тир-лист",
      409: getServerMessage(error) ?? "Тир-лист изменён в другом окне. Обновите страницу.",
    });
    return false;
  } finally {
    isSaving.value = false;
  }
}

const isPublishing = ref(false);

async function setPublished(published: boolean) {
  if (!list.value) return;
  // Publishing shows what is saved, so unsaved edits are saved first.
  if (isDirty.value && !(await save())) return;
  isPublishing.value = true;
  try {
    apply(await $api<TierList>(`/tier-lists/${id.value}/${published ? "publish" : "unpublish"}`, { method: "POST" }));
    toast.success(published ? "Тир-лист опубликован" : "Тир-лист скрыт: теперь это черновик");
  } catch (error) {
    toast.error(getErrorMessage(error, { 400: getServerMessage(error) ?? undefined }));
  } finally {
    isPublishing.value = false;
  }
}

function addTitle(item: MediaItem) {
  if (itemsCount.value >= MAX_ITEMS || hasTitle(board.value, item.kind, item.id)) return;
  const entry: TierListItem = { kind: item.kind, id: item.id, name: item.title, poster: item.poster, year: item.year, tier_id: null };
  board.value = { rows: board.value.rows, pool: [...board.value.pool, entry] };
}

function addTier() {
  if (board.value.rows.length >= MAX_TIERS) return;
  const color = TIER_COLORS[board.value.rows.length % TIER_COLORS.length]!;
  board.value = { rows: [...board.value.rows, { tier: { id: crypto.randomUUID(), name: `Уровень ${board.value.rows.length + 1}`, color }, items: [] }], pool: board.value.pool };
}

const isConfirmingDelete = ref(false);
const isDeleting = ref(false);

async function remove() {
  isDeleting.value = true;
  try {
    await $api(`/tier-lists/${id.value}`, { method: "DELETE" });
    savedSignature.value = boardSignature(meta, board.value);
    toast.success("Тир-лист удалён");
    await navigateTo(ROUTES.profile);
  } catch (error) {
    toast.error(getErrorMessage(error, { 403: "Это не ваш тир-лист", 404: "Тир-лист уже удалён" }));
    isConfirmingDelete.value = false;
  } finally {
    isDeleting.value = false;
  }
}
</script>

<template>
  <div class="pt-10 sm:pt-14">
    <SharedTeaser v-if="!isAuthenticated" :share="share" :status="shareStatus" :error="shareError" @retry="refreshShare()" />

    <div v-else-if="status === 'loading'" aria-busy="true" class="space-y-4">
      <p class="sr-only" role="status">Загружаем тир-лист…</p>
      <UiSkeleton class="h-9 w-1/3" />
      <UiSkeleton v-for="index in 4" :key="index" class="h-24 w-full rounded-2xl" />
    </div>

    <div v-else-if="status === 'missing'" role="alert" class="mx-auto max-w-md py-20 text-center">
      <h1 class="text-2xl font-medium">Тир-лист не найден</h1>
      <p class="mt-3 text-muted">Возможно, он удалён, скрыт автором или ссылка устарела.</p>
      <UiButton :to="ROUTES.home" class="mt-6" variant="secondary">На главную</UiButton>
    </div>

    <div v-else-if="status === 'error' || !list" role="alert" class="mx-auto max-w-md py-20 text-center">
      <h1 class="text-2xl font-medium">Не удалось загрузить</h1>
      <UiButton class="mt-6" @click="load">Повторить</UiButton>
    </div>

    <template v-else>
      <!-- Someone else's published list: just the picture. -->
      <template v-if="!isMine">
        <header>
          <h1 class="text-3xl font-medium break-words">{{ list.title }}</h1>
          <p v-if="list.description" class="mt-2 max-w-2xl text-sm break-words text-white/85">{{ list.description }}</p>
          <p class="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-muted">
            <span>Автор: <NuxtLink :to="ROUTES.user(list.owner.id)" class="hover:text-white">{{ list.owner.name }}</NuxtLink></span>
            <span>{{ list.items_count }} {{ pluralize(list.items_count, ["тайтл", "тайтла", "тайтлов"]) }}</span>
            <ReportButton target-type="tier_list" :target-id="list.id" />
            <AdminRemoveButton
              :target="{ type: 'tier_list', id: list.id }"
              :label="`тир-лист «${list.title}» (${list.owner.name})`"
              text="Удалить тир-лист"
              @removed="navigateTo(ROUTES.user(list.owner.id))"
            />
          </p>
          <ShareButton
            v-if="isShareable"
            class="mt-4"
            :path="ROUTES.tierList(list.id)"
            :title="list.title"
            :text="`Тир-лист «${list.title}» на Полке`"
          />
        </header>
        <TierBoard v-model:board="board" class="mt-8" />
      </template>

      <!-- Own list: the editor. -->
      <template v-else>
        <header class="flex flex-wrap items-center gap-3">
          <h1 class="text-2xl font-medium sm:text-3xl">Редактор тир-листа</h1>
          <UiChip>{{ list.status === "published" ? "Опубликован" : "Черновик" }}</UiChip>
          <UiChip v-if="meta.visibility === 'private'"><Lock class="mr-1 size-3" aria-hidden="true" />Приватный</UiChip>
          <span v-if="isDirty" class="text-sm text-warning" role="status">Есть несохранённые изменения</span>
        </header>

        <div class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-[1fr_13.75rem]">
          <div class="flex flex-col gap-3">
            <label class="text-sm font-medium">Название
              <input v-model="meta.title" maxlength="80" class="mt-1 h-11 w-full rounded-2xl border border-transparent bg-field px-4 text-sm outline-none transition-colors hover:border-line focus:border-primary-hover">
            </label>
            <label class="text-sm font-medium">Описание <span class="text-muted">(необязательно)</span>
              <textarea v-model="meta.description" rows="2" maxlength="300" class="ui-textarea mt-1" />
            </label>
          </div>
          <fieldset class="flex flex-col gap-2">
            <legend class="mb-1 text-sm font-medium">Кто видит после публикации</legend>
            <UiRadioCard v-model="meta.visibility" value="public" title="Все" />
            <UiRadioCard v-model="meta.visibility" value="private" title="Только я" />
          </fieldset>
        </div>

        <div class="mt-6 flex flex-wrap items-center gap-3">
          <UiButton :loading="isSaving" :disabled="!isDirty" @click="save">Сохранить</UiButton>
          <UiButton v-if="list.status === 'draft'" variant="secondary" :loading="isPublishing" @click="setPublished(true)">Опубликовать</UiButton>
          <UiButton v-else variant="secondary" :loading="isPublishing" @click="setPublished(false)">Скрыть (в черновики)</UiButton>
          <ShareButton
            v-if="isShareable"
            :path="ROUTES.tierList(list.id)"
            :title="list.title"
            :text="`Тир-лист «${list.title}» на Полке`"
          />
          <template v-if="!isConfirmingDelete">
            <UiButton variant="ghost" class="ml-auto text-danger!" @click="isConfirmingDelete = true"><Trash2 class="size-4" aria-hidden="true" /> Удалить</UiButton>
          </template>
          <template v-else>
            <span class="ml-auto text-sm text-muted">Удалить тир-лист?</span>
            <UiButton variant="outline" size="sm" :loading="isDeleting" class="border-danger! text-danger!" @click="remove">Да, удалить</UiButton>
            <UiButton variant="ghost" size="sm" :disabled="isDeleting" @click="isConfirmingDelete = false">Отмена</UiButton>
          </template>
        </div>

        <div v-if="saveError" role="alert" class="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-danger/15 px-4 py-3 text-sm text-danger">
          <span class="min-w-0 flex-1">{{ saveError }}</span>
          <UiButton v-if="hasConflict" size="sm" variant="outline" @click="(hasConflict = false), (saveError = ''), load()">Обновить страницу данных</UiButton>
        </div>

        <div class="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_21.25rem]">
          <div>
            <TierBoard v-model:board="board" editable />
            <UiButton class="mt-4" variant="secondary" size="sm" :disabled="board.rows.length >= MAX_TIERS" @click="addTier"><Plus class="size-4" aria-hidden="true" /> Добавить уровень</UiButton>
          </div>
          <TitlePicker :is-added="(item) => hasTitle(board, item.kind, item.id)" :limit-reached="itemsCount >= MAX_ITEMS" @add="addTitle" />
        </div>
      </template>
    </template>
  </div>
</template>
