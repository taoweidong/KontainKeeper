<script setup lang="ts">
import { computed } from "vue";
import { pctText } from "@/utils/kk";
import { capText, dash, procRows, type ProcRow } from "../utils/aggregate";

/** 进程块：采集器给的 CPU 占用前 N 名（procs_top，已按 CPU 降序）。 */
const props = withDefaults(
  defineProps<{
    metrics?: Record<string, any> | null;
    limit?: number;
    big?: boolean;
  }>(),
  { metrics: null, limit: 5, big: false }
);

const rows = computed(() => procRows(props.metrics, props.limit));

/** 悬浮明细：pid、进程名、用户（名和用户在窄列里会被截断，全貌放 title） */
const titleOf = (p: ProcRow) =>
  `${p.pid === null ? "-" : p.pid} ${p.name}（${p.user}）`;
</script>

<template>
  <div class="kk-proc" :class="{ 'kk-proc--big': big }">
    <div class="kk-blk__t">
      <!-- 写实际条数而不是上限：采集器只给 5 条时标着「Top 8」名不副实 -->
      进程 Top {{ rows.length || limit }}
      <span class="kk-blk__hint">按 CPU</span>
    </div>
    <div v-if="!rows.length" class="kk-blk__hint">该帧没有进程数据</div>
    <div
      v-for="(p, i) in rows"
      :key="i"
      class="kk-proc__row"
      :title="titleOf(p)"
    >
      <span class="kk-proc__name">{{ p.name }}</span>
      <span class="kk-proc__num">{{ dash(pctText(p.cpu)) }}</span>
      <span class="kk-proc__num">{{ capText(p.memMb) }}</span>
    </div>
  </div>
</template>
