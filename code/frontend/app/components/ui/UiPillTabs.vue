<script setup lang="ts" generic="T extends string">
const model = defineModel<T>({ required: true });

const props = defineProps<{
  /** `ariaLabel`: the full name, where the one on show had to be cut short. */
  options: { value: T; label: string; ariaLabel?: string }[];
  label: string;
  /** id of the element with role="tabpanel" these tabs control. */
  panelId: string;
  /** One rounded track shared by all the tabs, the chosen one filled with the accent colour. */
  segmented?: boolean;
}>();

const tabRefs = ref<HTMLButtonElement[]>([]);
const listRef = ref<HTMLElement>();

/**
 * The highlight that slides to the selected tab. Its place is measured in the browser;
 * until then (server render, a hidden row) the selected tab paints its own highlight.
 */
const indicator = ref<{ left: string; top: string; width: string; height: string }>();
/** Off for the first placement, so the highlight does not fly in from the corner. */
const canSlide = ref(false);

function placeIndicator() {
  const tab = tabRefs.value[props.options.findIndex((option) => option.value === model.value)];
  indicator.value = tab?.offsetWidth
    ? { left: `${tab.offsetLeft}px`, top: `${tab.offsetTop}px`, width: `${tab.offsetWidth}px`, height: `${tab.offsetHeight}px` }
    : undefined;
}

/** A row that is swiped sideways (a phone) keeps the chosen tab on screen. Only the row moves, never the page. */
function revealSelected() {
  const list = listRef.value;
  const tab = tabRefs.value[props.options.findIndex((option) => option.value === model.value)];
  if (!list || !tab || list.scrollWidth <= list.clientWidth) return;
  // A piece of the neighbour stays visible, to say there is more.
  const PEEK = 32;
  if (tab.offsetLeft - PEEK < list.scrollLeft) list.scrollLeft = tab.offsetLeft - PEEK;
  else if (tab.offsetLeft + tab.offsetWidth + PEEK > list.scrollLeft + list.clientWidth) {
    list.scrollLeft = tab.offsetLeft + tab.offsetWidth + PEEK - list.clientWidth;
  }
}

let observer: ResizeObserver | undefined;
onMounted(() => {
  placeIndicator();
  revealSelected();
  requestAnimationFrame(() => (canSlide.value = true));
  // Fires when the row wraps differently, the fonts arrive or a hidden row appears.
  observer = new ResizeObserver(placeIndicator);
  if (listRef.value) observer.observe(listRef.value);
  tabRefs.value.forEach((tab) => observer?.observe(tab));
});
onBeforeUnmount(() => observer?.disconnect());
watch(
  [model, () => props.options],
  () => {
    placeIndicator();
    revealSelected();
  },
  { flush: "post" },
);

function select(index: number) {
  const option = props.options[index];
  if (!option) return;
  model.value = option.value;
  tabRefs.value[index]?.focus();
}

const step = (index: number, delta: number) =>
  select((index + delta + props.options.length) % props.options.length);
</script>

<template>
  <!-- Phones: one swipeable row instead of a second line of tabs. The 2px padding keeps the focus ring unclipped. -->
  <div
    ref="listRef"
    role="tablist"
    :aria-label="props.label"
    :class="[
      'no-scrollbar relative isolate flex',
      props.segmented
        ? 'gap-1 rounded-full bg-card-elevated p-1'
        : 'gap-2 max-sm:-m-0.5 max-sm:overflow-x-auto max-sm:p-0.5 sm:flex-wrap',
    ]"
  >
    <button
      v-for="(option, index) in props.options"
      :id="tabId(props.panelId, option.value)"
      :key="option.value"
      ref="tabRefs"
      type="button"
      role="tab"
      :aria-label="option.ariaLabel"
      :aria-selected="model === option.value"
      :aria-controls="props.panelId"
      :tabindex="model === option.value ? 0 : -1"
      :class="[
        'h-9 cursor-pointer rounded-full text-sm font-medium whitespace-nowrap transition-colors duration-200 pointer-coarse:h-11',
        props.segmented ? 'min-w-0 flex-auto px-3 max-[375px]:px-1 max-[375px]:text-xs' : 'shrink-0 px-4',
        model !== option.value
          ? props.segmented ? 'text-white/80 hover:bg-white/5 hover:text-white' : 'bg-card-elevated text-white/90 hover:bg-hover'
          : indicator
            ? props.segmented ? 'text-white' : 'bg-card-elevated text-white'
            : props.segmented ? 'bg-primary text-white' : 'bg-hover text-white shadow-[inset_0_0_0_1px_var(--color-primary)]',
      ]"
      @click="model = option.value"
      @keydown.right.prevent="step(index, 1)"
      @keydown.left.prevent="step(index, -1)"
      @keydown.home.prevent="select(0)"
      @keydown.end.prevent="select(props.options.length - 1)"
    >
      <span class="relative z-[2]">{{ option.label }}</span>
    </button>
    <!-- Above the tabs' backgrounds, below their labels. -->
    <span
      v-if="indicator"
      aria-hidden="true"
      :class="[
        'pointer-events-none absolute z-[1] rounded-full',
        props.segmented ? 'bg-primary' : 'bg-hover shadow-[inset_0_0_0_1px_var(--color-primary)]',
        canSlide && 'transition-[left,top,width,height] duration-300 ease-soft',
      ]"
      :style="indicator"
    />
  </div>
</template>
