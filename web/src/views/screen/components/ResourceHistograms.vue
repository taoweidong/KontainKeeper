<script setup lang="ts">
import { computed, watch } from "vue";
import type { HostSummary } from "@/api/containers";
import {
  METRIC_BINS,
  METRIC_TEXT,
  WALL_METRICS,
  histogram,
  type WallMetric
} from "../utils/aggregate";
import { useScreenChart } from "../utils/chart";
import { buildHistOption } from "../utils/option";
import { blankText } from "../utils/state";
import ScreenPanel from "./ScreenPanel.vue";

/** 资源分布：CPU / 内存已用 / 磁盘使用率三张六档直方图，只统计在线主机。
 *  档位边界与热力墙共用 aggregate.METRIC_BINS——同一个值在两处永远同档。 */
const props = defineProps<{
  rows: HostSummary[];
  read: boolean;
  failed?: boolean;
}>();

function useHist(metric: WallMetric) {
  const labels = METRIC_BINS[metric].map(b => b.label);
  const counts = computed(() =>
    histogram(
      props.rows.filter(r => r.online).map(r => r[metric]),
      METRIC_BINS[metric]
    )
  );
  // 没读到不画全 0 的条：那是一副「所有主机都没负载」的假图
  const chart = useScreenChart(() =>
    props.read ? buildHistOption(counts.value, labels) : null
  );
  watch([counts, () => props.read], chart.render, { flush: "post" });
  return chart;
}

const charts = WALL_METRICS.map(useHist);

/** 每张图右侧的口径说明：内存是已用量（列表行没有内存总量，给不出使用率），
 *  磁盘是多挂载点里的最大值——写清楚，免得被读成别的口径。 */
const UNIT_HINT: Record<WallMetric, string> = {
  cpu: "使用率",
  mem_mb: "已用量，非使用率",
  disk_pct: "多挂载点取最大"
};
</script>

<template>
  <ScreenPanel title="资源分布">
    <template #extra>
      <span class="kk-blk__hint">仅在线主机，按档位计台数</span>
    </template>
    <div v-if="!read" class="kk-blank">
      {{ blankText(read, failed ?? false) }}
    </div>
    <template v-else>
      <div v-for="(m, i) in WALL_METRICS" :key="m" class="kk-hist">
        <div class="kk-hist__hd">
          <span class="kk-hist__name">{{ METRIC_TEXT[m] }}</span>
          <span class="kk-blk__hint">{{ UNIT_HINT[m] }}</span>
        </div>
        <div :ref="charts[i].setEl" class="kk-hist__chart" />
      </div>
    </template>
  </ScreenPanel>
</template>
