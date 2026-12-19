<script setup lang="ts">
import { watch } from "vue";
import type { MetricPoint } from "@/api/containers";
import { buildDetailOption } from "@/views/host/detail/utils/hook";
import { useScreenChart } from "../utils/chart";
import { SCREEN_CHART_COLORS } from "../utils/theme";

/** 选中主机的 24h 趋势：CPU % 与内存 MB 双轴折线。option 复用主机详情页的
 *  buildDetailOption（同一张图在两个页面长一样），只把配色换成大屏字面量。 */
const props = defineProps<{
  series: MetricPoint[];
  read: boolean;
  failed: boolean;
}>();

/** 详情页的 option 原样复用，只把图例挪到顶部居中：它默认落在右下，
 *  横带里图只有 200 来像素高，会压住 x 轴最右一个时间标签（1920 实测）；
 *  顶部中间在两个轴名（CPU % / MB）之间，是空的。 */
function option() {
  const base = buildDetailOption(props.series, 24, SCREEN_CHART_COLORS);
  return {
    ...base,
    legend: { ...base.legend, left: "center", right: "auto", top: 0 }
  };
}

const chart = useScreenChart(() => (props.series.length ? option() : null));
watch(() => props.series, chart.render, { flush: "post" });
</script>

<template>
  <div class="kk-trend">
    <div class="kk-blk__t">
      24 小时趋势
      <span class="kk-blk__hint">CPU 与内存</span>
      <span v-if="read && failed" class="kk-flag kk-flag--warn">
        刷新失败，显示上一批
      </span>
    </div>
    <!-- 空态与图表互斥渲染（v-if）：在 display:none 的容器上 init 会得到 0 尺寸 -->
    <div v-if="!read" class="kk-blank">
      {{ failed ? "没读到（指标接口不可达）" : "加载中…" }}
    </div>
    <div v-else-if="!series.length" class="kk-blank">
      该时间窗内没有序列数据
    </div>
    <div v-else :ref="chart.setEl" class="kk-trend__chart" />
  </div>
</template>
