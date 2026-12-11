<script setup lang="ts">
import { ArrowDown, ArrowUp, Trash2 } from "lucide-vue-next";
import { VueDraggable } from "vue-draggable-plus";
import type { TierListItem } from "~/types/api";
import { type Board, moveItem, moveTier, removeItem, removeTier, textOn } from "~/utils/tierlist";

/**
 * The rows of a tier list and the pool of titles not placed yet. Titles are dragged between
 * them with the mouse or a finger; every title also opens a "move to" menu, so the same
 * things can be done with the keyboard. Without `editable` it is a read-only picture.
 */
const board = defineModel<Board>("board", { required: true });
const props = defineProps<{ editable?: boolean }>();

const GROUP = "tier-items";
const DRAG_ANIMATION_MS = prefersReducedMotion() ? 0 : 250;

const rootRef = ref<HTMLElement>();

/** Applies a change made with a button, then slides what it moved. Dragging is animated by the library. */
async function slide(what: "item" | "tier", change: () => void) {
  const play = rootRef.value ? captureFlip(rootRef.value, `[data-flip^="${what}:"]`) : undefined;
  change();
  await nextTick();
  play?.();
}

const flipKey = (item: TierListItem) => `item:${item.kind}-${item.id}`;
const shiftTier = (tierId: string, delta: -1 | 1) => slide("tier", () => (board.value = moveTier(board.value, tierId, delta)));
const selected = ref<TierListItem | null>(null);
const isMenuOpen = computed({ get: () => selected.value !== null, set: (open) => !open && (selected.value = null) });

const currentTierId = computed(() => board.value.rows.find((row) => row.items.some((item) => item.kind === selected.value?.kind && item.id === selected.value?.id))?.tier.id ?? null);

function moveSelected(tierId: string | null) {
  const item = selected.value;
  selected.value = null;
  if (item) void slide("item", () => (board.value = moveItem(board.value, item, tierId)));
}

function removeSelected() {
  const item = selected.value;
  selected.value = null;
  if (item) void slide("item", () => (board.value = removeItem(board.value, item)));
}

const confirmingTier = ref<string | null>(null);
</script>

<template>
  <div ref="rootRef">
    <!-- The rows round their own corners: clipping the list would hide titles flying in from the pool. -->
    <ol class="rounded-3xl border border-line" aria-label="Уровни">
      <li v-for="(row, index) in board.rows" :key="row.tier.id" :data-flip="`tier:${row.tier.id}`" class="group/tier flex min-h-[6.75rem] border-b border-line last:border-b-0">
        <div class="flex w-28 shrink-0 flex-col items-stretch justify-center gap-2 p-2 group-first/tier:rounded-tl-[1.4375rem] group-last/tier:rounded-bl-[1.4375rem] sm:w-36" :style="{ backgroundColor: row.tier.color, color: textOn(row.tier.color) }">
          <template v-if="props.editable">
            <input
              v-model="row.tier.name"
              maxlength="30"
              :aria-label="`Название уровня ${index + 1}`"
              class="w-full rounded-lg bg-black/10 px-2 py-1 text-center text-sm font-semibold outline-none focus:bg-black/20"
              :style="{ color: textOn(row.tier.color) }"
            >
            <div class="flex flex-wrap items-center justify-center gap-1">
              <input v-model="row.tier.color" type="color" :aria-label="`Цвет уровня ${row.tier.name}`" class="size-6 cursor-pointer rounded border border-black/40 bg-transparent p-0">
              <button type="button" class="cursor-pointer rounded p-1 hover:bg-black/15 disabled:opacity-30" :disabled="index === 0" :aria-label="`Поднять уровень ${row.tier.name}`" @click="shiftTier(row.tier.id, -1)">
                <ArrowUp class="size-4" aria-hidden="true" />
              </button>
              <button type="button" class="cursor-pointer rounded p-1 hover:bg-black/15 disabled:opacity-30" :disabled="index === board.rows.length - 1" :aria-label="`Опустить уровень ${row.tier.name}`" @click="shiftTier(row.tier.id, 1)">
                <ArrowDown class="size-4" aria-hidden="true" />
              </button>
              <button
                v-if="confirmingTier !== row.tier.id"
                type="button"
                class="cursor-pointer rounded p-1 hover:bg-black/15 disabled:opacity-30"
                :disabled="board.rows.length === 1"
                :aria-label="`Удалить уровень ${row.tier.name}`"
                @click="confirmingTier = row.tier.id"
              >
                <Trash2 class="size-4" aria-hidden="true" />
              </button>
              <button v-else type="button" class="cursor-pointer rounded bg-black/25 px-2 py-1 text-xs font-semibold" @click="(board = removeTier(board, row.tier.id)), (confirmingTier = null)">
                Удалить?
              </button>
            </div>
          </template>
          <p v-else class="text-center text-lg font-bold break-words">{{ row.tier.name }}</p>
        </div>

        <VueDraggable
          v-if="props.editable"
          v-model="row.items"
          :group="GROUP"
          :animation="DRAG_ANIMATION_MS"
          ghost-class="opacity-40"
          :aria-label="`Тайтлы уровня ${row.tier.name}`"
          class="flex min-h-[6.25rem] flex-1 flex-wrap content-start gap-2 bg-card p-2 group-first/tier:rounded-tr-[1.4375rem] group-last/tier:rounded-br-[1.4375rem]"
        >
          <TierItem v-for="item in row.items" :key="`${item.kind}-${item.id}`" :data-flip="flipKey(item)" :item="item" interactive @select="selected = item" />
        </VueDraggable>
        <ul v-else class="flex min-h-[6.25rem] flex-1 flex-wrap content-start gap-2 bg-card p-2 group-first/tier:rounded-tr-[1.4375rem] group-last/tier:rounded-br-[1.4375rem]" :aria-label="`Тайтлы уровня ${row.tier.name}`">
          <li v-for="item in row.items" :key="`${item.kind}-${item.id}`"><TierItem :item="item" /></li>
        </ul>
      </li>
    </ol>

    <section v-if="props.editable || board.pool.length" class="mt-6" aria-labelledby="pool-title">
      <h2 id="pool-title" class="text-sm font-medium">Не распределено<span class="ml-2 text-muted">{{ board.pool.length }}</span></h2>
      <VueDraggable
        v-if="props.editable"
        v-model="board.pool"
        :group="GROUP"
        :animation="DRAG_ANIMATION_MS"
        ghost-class="opacity-40"
        class="mt-2 flex min-h-[6.25rem] flex-wrap content-start gap-2 rounded-2xl border border-dashed border-line bg-card/50 p-2"
        aria-label="Тайтлы без уровня"
      >
        <TierItem v-for="item in board.pool" :key="`${item.kind}-${item.id}`" :data-flip="flipKey(item)" :item="item" interactive @select="selected = item" />
        <p v-if="board.pool.length === 0" class="self-center px-2 text-xs text-muted">Найдите тайтл в поиске, он появится здесь. Перетащите его на нужный уровень.</p>
      </VueDraggable>
      <ul v-else class="mt-2 flex flex-wrap gap-2">
        <li v-for="item in board.pool" :key="`${item.kind}-${item.id}`"><TierItem :item="item" /></li>
      </ul>
    </section>

    <UiModal v-model:open="isMenuOpen" :title="selected ? `Переместить: ${selected.name}` : 'Переместить'" size="sm">
      <ul class="space-y-2">
        <li v-for="row in board.rows" :key="row.tier.id">
          <button
            type="button"
            :disabled="currentTierId === row.tier.id"
            class="flex w-full cursor-pointer items-center gap-3 rounded-xl bg-card-elevated px-4 py-2.5 text-left text-sm transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50"
            @click="moveSelected(row.tier.id)"
          >
            <span class="size-4 shrink-0 rounded" :style="{ backgroundColor: row.tier.color }" aria-hidden="true" />
            {{ row.tier.name }}
          </button>
        </li>
        <li>
          <button type="button" :disabled="currentTierId === null" class="w-full cursor-pointer rounded-xl bg-card-elevated px-4 py-2.5 text-left text-sm transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50" @click="moveSelected(null)">
            Не распределено
          </button>
        </li>
        <li>
          <button type="button" class="w-full cursor-pointer rounded-xl px-4 py-2.5 text-left text-sm text-danger transition-colors hover:bg-danger/10" @click="removeSelected">Убрать из тир-листа</button>
        </li>
      </ul>
    </UiModal>
  </div>
</template>
