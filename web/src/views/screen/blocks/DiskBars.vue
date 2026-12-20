<script setup lang="ts">
import { computed } from "vue";
import { DISK_ALERT_PCT, fillPct, pctText } from "@/utils/kk";
import { capText, dash, diskRows } from "../utils/aggregate";

/** 磁盘块：各挂载点使用率，最满的在前。≥85%（全站告警口径）的条变红。 */
const props = withDefaults(
  defineProps<{
    metrics?: Record<string, any> | null;
    max?: number;
    big?: boolean;
  }>(),
  { metrics: null, max: 4, big: false }
);

const rows = computed(() => diskRows(props.metrics));
const shown = computed(() => rows.value.slice(0, props.max));
const isAlert = (pct: number | null) => pct !== null && pct >= DISK_ALERT_PCT;
</script>

<template>
  <div class="kk-disk" :class="{ 'kk-disk--big': big }">
    <div class="kk-blk__t">
      磁盘
      <span class="kk-blk__hint">各挂载点使用率</span>
    </div>
    <div v-if="!rows.length" class="kk-blk__hint">该帧没有磁盘数据</div>
    <div
      v-for="d in shown"
      :key="d.mount"
      class="kk-disk__row"
      :title="`${d.mount}：已用 ${capText(d.usedMb)} / 总量 ${capText(d.totalMb)}`"
    >
      <span class="kk-disk__mount">{{ d.mount }}</span>
      <span class="kk-bar">
        <i
          :class="{ 'kk-bar__alert': isAlert(d.pct) }"
          :style="{ width: `${fillPct(d.pct)}%` }"
        />
      </span>
      <span
        class="kk-disk__pct"
        :class="{ 'kk-disk__pct--alert': isAlert(d.pct) }"
      >
        {{ dash(pctText(d.pct)) }}
      </span>
    </div>
    <div v-if="rows.length > max" class="kk-blk__hint">
      另有 {{ rows.length - max }} 个挂载点
    </div>
  </div>
</template>
