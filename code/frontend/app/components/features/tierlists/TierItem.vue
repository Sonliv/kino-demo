<script setup lang="ts">
import { MEDIA_KINDS } from "~/constants/media";
import type { TierListItem } from "~/types/api";

/** One title as a small poster. In the editor it is also a button that opens the "move to" menu. */
const props = defineProps<{ item: TierListItem; interactive?: boolean }>();
const emit = defineEmits<{ select: [] }>();
</script>

<template>
  <component
    :is="props.interactive ? 'button' : 'div'"
    :type="props.interactive ? 'button' : undefined"
    :title="`${props.item.name}${props.item.year ? ` (${props.item.year})` : ''} · ${MEDIA_KINDS[props.item.kind].label}`"
    :aria-label="props.interactive ? `${props.item.name}: переместить` : props.item.name"
    :class="['block h-[5.25rem] w-14 shrink-0 overflow-hidden rounded-lg bg-card-elevated', props.interactive && 'cursor-grab transition-transform duration-150 hover:scale-105 active:cursor-grabbing']"
    @click="props.interactive && emit('select')"
  >
    <img :src="posterSrc(props.item.poster)" :alt="props.interactive ? '' : props.item.name" loading="lazy" draggable="false" class="size-full object-cover">
  </component>
</template>
