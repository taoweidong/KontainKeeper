<script setup lang="ts">
import { computed } from "vue";
import { numText } from "@/utils/kk";
import { METRIC_BINS, binIndex, dash, loadView } from "../utils/aggregate";
import { LEVEL_COLORS } from "../utils/theme";

/** 负载块：1 / 5 / 15 分钟负载三值、相对核数的负载率、每核使用率热力条。
 *  负载率 = load1 ÷ 逻辑核数，超过 1 表示有进程在排队（这是负载的定义，
 *  不是本屏另起的告警口径）。 */
const props = withDefaults(
  defineProps<{ metrics?: Record<string, any> | null; big?: boolean }>(),
  { metrics: null, big: false }
);

const view = computed(() => loadView(props.metrics));
const loads = computed(() => {
  const l = view.value.loads;
  return [l?.[0], l?.[1], l?.[2]];
});
const over = computed(() => view.value.ratio !== null && view.value.ratio > 1);
const ratioPct = computed(() =>
  view.value.ratio === null ? 0 : Math.min(100, view.value.ratio * 100)
);
const coreColor = (v: number) => LEVEL_COLORS[binIndex(v, METRIC_BINS.cpu)];
const coreHeight = (v: number) => `${Math.max(6, Math.min(100, v))}%`;
const MINUTES = [1, 5, 15];
</script>

<template>
  <div class="kk-load" :class="{ 'kk-load--big': big }">
    <div class="kk-blk__t">
      负载
      <span class="kk-blk__hint">1 / 5 / 15 分钟</span>
      <span v-if="over" class="kk-flag kk-flag--alert">排队中</span>
    </div>
    <div class="kk-load__vals">
      <span v-for="(v, i) in loads" :key="i" class="kk-load__v">
        <b :class="{ 'kk-load__b--over': i === 0 && over }">
          {{ dash(numText(v, 2)) }}
        </b>
        <i>{{ MINUTES[i] }} 分</i>
      </span>
    </div>
    <div class="kk-load__ratio">
      <span class="kk-blk__hint">相对 {{ view.cores ?? "—" }} 核</span>
      <span class="kk-bar">
        <i
          :class="{ 'kk-bar__alert': over }"
          :style="{ width: `${ratioPct}%` }"
        />
      </span>
      <b class="kk-load__r">{{ dash(numText(view.ratio, 2)) }}</b>
    </div>
    <div v-if="view.perCore.length" class="kk-cores">
      <i
        v-for="(v, i) in view.perCore"
        :key="i"
        :style="{ height: coreHeight(v), background: coreColor(v) }"
        :title="`核心 ${i + 1} ${numText(v, 1)}%`"
      />
    </div>
    <div class="kk-blk__hint">每核使用率；负载率超过 1 表示有进程在排队</div>
  </div>
</template>
