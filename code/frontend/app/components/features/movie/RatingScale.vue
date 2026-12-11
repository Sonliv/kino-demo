<script setup lang="ts">
const props = defineProps<{ value: number | null; disabled?: boolean }>();
const emit = defineEmits<{
  select: [rate: number];
  /** The score under the held pointer while it is dragged along the scale; null when the drag ends. */
  preview: [rate: number | null];
}>();

const RATES = Array.from({ length: 10 }, (_, index) => index + 1);
const hovered = ref<number | null>(null);

const highlighted = computed(() => hovered.value ?? props.value ?? 0);

/** One ribbon runs from 1 to the highlighted number, in the muted colour of that score. */
const RIBBON_CLASSES = {
  none: "",
  low: "bg-linear-to-r from-[#5e303d] to-[#8a4450]",
  mid: "bg-linear-to-r from-[#5c4726] to-[#8a6a2e]",
  high: "bg-linear-to-r from-[#24503a] to-[#35734a]",
  top: "rating-top-fill",
} as const;
const ribbon = computed(() => RIBBON_CLASSES[ratingTone(highlighted.value)]);
/** On a narrow touch screen there is no ribbon: every number up to the chosen one is filled by itself. */
const TILE_CLASSES = {
  none: "",
  low: "pointer-coarse:@max-md/scale:bg-[#8a4450]",
  mid: "pointer-coarse:@max-md/scale:bg-[#8a6a2e]",
  high: "pointer-coarse:@max-md/scale:bg-[#35734a]",
  top: "pointer-coarse:@max-md/scale:rating-top-fill",
} as const;
const tile = computed(() => TILE_CLASSES[ratingTone(highlighted.value)]);

/** A finger cannot hover over "press again to take it away": the page gives touch screens a button for that. */
const isTouchScreen = ref(false);
onMounted(() => (isTouchScreen.value = window.matchMedia("(pointer: coarse)").matches));
const label = (rate: number) => {
  if (props.value !== rate) return `Оценить на ${rate}`;
  return isTouchScreen.value ? `Ваша оценка: ${rate}` : `Оценка ${rate}, нажмите ещё раз, чтобы снять`;
};

/*
 * With a mouse: press, slide along the scale and release on the wanted number. A press that stays on its
 * number is left alone: it ends as an ordinary click.
 * A finger or a pen only taps: sideways movement of a few pixels used to save the neighbouring score
 * while the page was being scrolled.
 */
const scaleRef = ref<HTMLElement>();
const dragged = ref<number | null>(null);
let press: { pointerId: number; rate: number } | null = null;
/** The browser may still send a click after a drag; that one must not pick a second time. */
let ignoreClick = false;
/** Where a finger came down; null when the press is not by touch. */
let touch: { x: number; y: number } | null = null;
/** A finger that travelled further than this was scrolling, not choosing. */
const TAP_SLOP_PX = 10;

/** The number closest to a horizontal position, also when the pointer has strayed past either end. */
function rateAt(x: number): number {
  const distances = [...scaleRef.value!.querySelectorAll("[role=radio]")].map((button) => {
    const box = button.getBoundingClientRect();
    return Math.abs(x - (box.left + box.width / 2));
  });
  return distances.indexOf(Math.min(...distances)) + 1;
}

function onPointerDown(event: PointerEvent) {
  ignoreClick = false;
  const isTouch = event.pointerType === "touch" || event.pointerType === "pen";
  touch = isTouch ? { x: event.clientX, y: event.clientY } : null;
  press = isTouch || props.disabled || event.button !== 0 ? null : { pointerId: event.pointerId, rate: rateAt(event.clientX) };
}

function onPointerMove(event: PointerEvent) {
  if (!press || event.pointerId !== press.pointerId) return;
  // Released outside the scale before a drag began: this is just a pointer passing by.
  if (dragged.value === null && !(event.buttons & 1)) {
    press = null;
    return;
  }
  const rate = rateAt(event.clientX);
  if (dragged.value === null) {
    if (rate === press.rate) return;
    scaleRef.value?.setPointerCapture?.(event.pointerId);
  }
  if (rate === dragged.value) return;
  dragged.value = hovered.value = rate;
  emit("preview", rate);
}

/** Ends the press; `commit` is false when the browser took the pointer away (the page started scrolling). */
function endDrag(event: PointerEvent, commit: boolean) {
  if (!press || event.pointerId !== press.pointerId) return;
  press = null;
  const rate = dragged.value;
  if (rate === null) return;
  ignoreClick = true;
  dragged.value = hovered.value = null;
  // Letting go on the saved number keeps it: only a click on it takes the rating away.
  if (commit && rate !== props.value) pick(rate);
  emit("preview", null);
}

function onClick(rate: number, event: MouseEvent) {
  const from = touch;
  touch = null;
  if (ignoreClick) {
    ignoreClick = false;
    return;
  }
  // A click without a pointer (keyboard, screen reader) has no `detail` and no place to compare.
  if (from && event.detail !== 0) {
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > TAP_SLOP_PX) return;
    // Tapping one's own score again keeps it.
    if (rate === props.value) return;
  }
  pick(rate);
}

/** Only a rating picked here pops; one that was already there just shows. */
const picked = ref<number | null>(null);

function pick(rate: number) {
  picked.value = rate === props.value ? null : rate;
  emit("select", rate);
}
</script>

<template>
  <!-- The wrapper is what the scale asks about its width: an element cannot ask about its own. -->
  <div class="@container/scale">
  <div
    ref="scaleRef"
    role="radiogroup"
    aria-label="Ваша оценка"
    :class="[
      '@container relative isolate flex touch-manipulation items-center justify-between rounded-full bg-field px-2 py-1 select-none',
      'pointer-coarse:@max-md/scale:grid pointer-coarse:@max-md/scale:grid-cols-5 pointer-coarse:@max-md/scale:gap-1 pointer-coarse:@max-md/scale:rounded-2xl pointer-coarse:@max-md/scale:p-1',
      dragged !== null && 'cursor-grabbing *:cursor-grabbing',
    ]"
    @mouseleave="dragged === null && (hovered = null)"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="endDrag($event, true)"
    @pointercancel="endDrag($event, false)"
  >
    <!--
      From the first number to the highlighted one. Placed by arithmetic: the numbers are --dot wide
      and spread evenly over the row. Faded while it only previews a score under the pointer.
    -->
    <span
      data-testid="rating-ribbon"
      :class="[
        'pointer-events-none absolute inset-y-1 left-2 -z-10 overflow-hidden rounded-full transition-[width,opacity] duration-300 ease-soft [--dot:min(2rem,10cqw)] pointer-coarse:@max-md/scale:hidden',
        ribbon,
        !highlighted ? 'opacity-0' : !props.value && dragged === null && 'opacity-60',
      ]"
      :style="{ width: `calc((100cqw - var(--dot)) * ${(Math.max(highlighted, 1) - 1) / 9} + var(--dot))` }"
      aria-hidden="true"
    >
      <!-- Keyed by the saved score: it crosses once per pick, and not while the pointer only previews. -->
      <span
        v-if="props.value"
        :key="props.value"
        class="absolute inset-y-0 left-0 w-1/4 -translate-x-full animate-[glint_0.9s_ease-in-out_0.2s_forwards] bg-linear-to-r from-transparent via-white/25 to-transparent motion-reduce:hidden"
      />
    </span>
    <button
      v-for="rate in RATES"
      :key="rate"
      type="button"
      role="radio"
      :aria-checked="props.value === rate"
      :aria-label="label(rate)"
      :disabled="props.disabled"
      :class="[
        'h-8 w-[min(2rem,10cqw)] cursor-pointer rounded-full text-sm font-semibold transition-colors duration-200 disabled:cursor-wait pointer-coarse:h-11 pointer-coarse:@max-md/scale:w-full pointer-coarse:@max-md/scale:rounded-xl',
        rate <= highlighted ? ['text-white', tile] : 'text-white/80 hover:text-white pointer-coarse:@max-md/scale:bg-white/5',
        picked === rate && props.value === rate && 'animate-pop',
      ]"
      @mouseenter="hovered = rate"
      @focus="hovered = rate"
      @blur="hovered = null"
      @click="onClick(rate, $event)"
    >
      {{ rate }}
    </button>
  </div>
  </div>
</template>
