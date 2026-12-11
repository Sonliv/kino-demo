<script setup lang="ts">
/**
 * A picture that keeps its place with a shimmering placeholder and fades in once it has fully arrived,
 * so a large image is never drawn in chunks. Size, shape and rounding go on the component (`class`);
 * `imgClass` is for the picture itself (fit, hover zoom).
 */
const props = withDefaults(
  defineProps<{
    src: string | null | undefined;
    alt?: string;
    imgClass?: string;
    /** Above the fold: load at once instead of when scrolled into view. */
    eager?: boolean;
    width?: number | string;
    height?: number | string;
  }>(),
  { alt: "", imgClass: "object-cover", eager: false, width: undefined, height: undefined },
);

const image = ref<HTMLImageElement>();
const state = ref<"loading" | "loaded" | "failed">("loading");

// A picture rendered on the server may have finished before the page came alive: its load event is gone.
function syncWithElement() {
  const element = image.value;
  if (element?.complete) state.value = element.naturalWidth > 0 ? "loaded" : "failed";
}

onMounted(syncWithElement);
watch(
  () => props.src,
  () => {
    state.value = "loading";
    nextTick(syncWithElement);
  },
);
</script>

<template>
  <span class="relative block overflow-hidden bg-card-elevated">
    <span v-if="state === 'loading'" class="shimmer absolute inset-0 bg-white/5" aria-hidden="true" />
    <img
      v-if="props.src && state !== 'failed'"
      ref="image"
      :src="proxiedMedia(props.src)"
      :alt="props.alt"
      :width="props.width"
      :height="props.height"
      :loading="props.eager ? 'eager' : 'lazy'"
      decoding="async"
      :class="['size-full transition-opacity duration-300', props.imgClass, state === 'loaded' ? 'opacity-100' : 'opacity-0']"
      @load="state = 'loaded'"
      @error="state = 'failed'"
    >
    <img
      v-else
      :src="posterSrc(null)"
      :alt="props.alt"
      class="size-full object-cover"
    >
  </span>
</template>
