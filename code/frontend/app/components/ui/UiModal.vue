<script lang="ts">
import { X } from "lucide-vue-next";

/** Dialogs can open one over another: the page scrolls again only when the last one is gone. */
let openDialogs = 0;
</script>

<script setup lang="ts">

const open = defineModel<boolean>("open", { required: true });

const props = withDefaults(
  /** `sheet`: on a phone the dialog comes up from the bottom edge, close to the thumb. */
  defineProps<{ title: string; subtitle?: string; size?: "sm" | "md" | "lg" | "xl"; hideTitle?: boolean; sheet?: boolean }>(),
  { subtitle: undefined, size: "md", hideTitle: false, sheet: false },
);

let holdsScroll = false;
function holdScroll(value: boolean) {
  if (value === holdsScroll) return;
  holdsScroll = value;
  openDialogs += value ? 1 : -1;
  document.body.style.overflow = openDialogs > 0 ? "hidden" : "";
}

const SIZES = { sm: "max-w-[25rem]", md: "max-w-[32.1875rem]", lg: "max-w-[45rem]", xl: "max-w-[67.5rem]" } as const;

const titleId = useId();
const dialogRef = ref<HTMLElement>();
let previouslyFocused: HTMLElement | null = null;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

function close() {
  open.value = false;
}

/** Keep Tab inside the dialog. */
function trapFocus(event: KeyboardEvent) {
  const nodes = dialogRef.value?.querySelectorAll<HTMLElement>(FOCUSABLE);
  if (!nodes?.length) return;
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

watch(open, async (isOpen) => {
  if (!import.meta.client) return;
  holdScroll(isOpen);
  if (isOpen) {
    previouslyFocused = document.activeElement as HTMLElement | null;
    await nextTick();
    const autofocus = dialogRef.value?.querySelector<HTMLElement>("[autofocus]");
    (autofocus ?? dialogRef.value)?.focus();
  } else {
    previouslyFocused?.focus();
  }
});

onBeforeUnmount(() => {
  if (import.meta.client) holdScroll(false);
});
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition-opacity duration-200"
      leave-active-class="transition-opacity duration-150"
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
    >
      <!-- No backdrop blur: it is redone over the whole page on every frame of any animation inside the dialog
           (the rating ribbon follows the pointer), which drops frames on a page full of posters. -->
      <div
        v-if="open"
        :class="['fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4', props.sheet && 'max-sm:items-end max-sm:p-0']"
        @click.self="close"
        @keydown.esc.stop="close"
        @keydown.tab="trapFocus"
      >
        <div
          ref="dialogRef"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="titleId"
          tabindex="-1"
          :class="[
            'relative max-h-[calc(100dvh-2rem)] w-full overflow-y-auto overscroll-contain rounded-3xl bg-card p-5 shadow-2xl outline-none sm:p-6',
            SIZES[props.size],
            props.sheet && 'max-sm:max-h-[85dvh] max-sm:max-w-none max-sm:rounded-b-none max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))]',
          ]"
        >
          <!-- One gap under the header for every dialog, so the first field never sits against the title. -->
          <header :class="props.hideTitle ? 'sr-only' : 'mb-6 pr-10'">
            <h2 :id="titleId" class="text-xl font-semibold [overflow-wrap:anywhere]">{{ props.title }}</h2>
            <p v-if="props.subtitle" class="mt-1 text-sm text-muted [overflow-wrap:anywhere]">{{ props.subtitle }}</p>
          </header>
          <button
            type="button"
            class="absolute top-4 right-4 cursor-pointer sm:top-5 sm:right-5 rounded-full p-1 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Закрыть"
            @click="close"
          >
            <X class="size-5" aria-hidden="true" />
          </button>
          <slot />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
