<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

/** 大数字滚动：值变化时从旧值插值到新值（约 700ms，ease-out）。
 *
 *  首次出现、「没读到 → 读到」与 reduced-motion 下直接落终值——从 0 滚上来
 *  会把没读到的空档谎报成一列 0（QR-W16 同一条红线）。 */
const props = withDefaults(
  defineProps<{ value: number | null; digits?: number }>(),
  { digits: 0 }
);

const shown = ref<number | null>(props.value);
let raf = 0;

// 格式化器按小数位缓存，不在每一帧里新建 Intl
const fmt = computed(
  () =>
    new Intl.NumberFormat("zh-CN", {
      minimumFractionDigits: props.digits,
      maximumFractionDigits: props.digits
    })
);

function reduced(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

watch(
  () => props.value,
  (to, from) => {
    cancelAnimationFrame(raf);
    if (
      to === null ||
      from === null ||
      to === from ||
      reduced() ||
      typeof requestAnimationFrame === "undefined"
    ) {
      shown.value = to;
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 700);
      const eased = 1 - Math.pow(1 - p, 3);
      shown.value = from + (to - from) * eased;
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
);

onBeforeUnmount(() => cancelAnimationFrame(raf));

const text = computed(() =>
  shown.value === null ? "—" : fmt.value.format(shown.value)
);
</script>

<template>
  <span>{{ text }}</span>
</template>
