<script setup lang="ts">
import { computed, watch } from "vue";
import type { FleetSample } from "../utils/aggregate";
import { useScreenChart } from "../utils/chart";
import { SAMPLE_HINT } from "../utils/hook";
import { buildFleetTrendOption } from "../utils/option";
import { blankText } from "../utils/state";

/** 底部带（中央不是单机横带时）：机队滚动趋势 + 操作提示。
 *  采样只在大屏运行期间累积（每 10s 一点、最多 60 分钟），刷新后从头采——
 *  面板把起始时刻写明，不让人误以为这是历史曲线。
 *  focused = 中央大图正在展示的主机（null 表示中央是热力墙）：大图展开时
 *  这里不重复画同一台主机的摘要，底部留给机队趋势，与中央的单机详情互补。 */
const props = defineProps<{
  samples: FleetSample[];
  read: boolean;
  failed?: boolean;
  focused?: string | null;
}>();

// 轴标签必须带秒：10 秒一个点，只到分钟会让相邻五六个刻度印着同一个「23:51」
const hms = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false
});
const fmt = (ts: number) => hms.format(new Date(ts * 1000));
const hm = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false
});

const ready = computed(() => props.read && props.samples.length >= 2);
const since = computed(() =>
  props.samples.length ? hm.format(new Date(props.samples[0].ts * 1000)) : ""
);

const chart = useScreenChart(() =>
  ready.value ? buildFleetTrendOption(props.samples, fmt) : null
);
watch(() => [props.samples, props.read], chart.render, {
  flush: "post"
});
</script>

<template>
  <div class="kk-ftrend">
    <div class="kk-ftrend__main">
      <div class="kk-blk__t">
        机队滚动趋势
        <span class="kk-blk__hint"
          >CPU 均值与内存已用合计，{{ SAMPLE_HINT }}</span
        >
        <span v-if="since" class="kk-blk__hint">自 {{ since }} 起采样</span>
      </div>
      <div v-if="!read" class="kk-blank">
        {{ blankText(read, failed ?? false) }}
      </div>
      <div v-else-if="!ready" class="kk-blank">
        正在采样，再等一个点就能画出趋势
      </div>
      <div v-else :ref="chart.setEl" class="kk-ftrend__chart" />
    </div>
    <div class="kk-ftrend__tip">
      <!-- 大图展开时中央没有热力墙与两栏，提示得换成「怎么回去」 -->
      <template v-if="focused">
        <b>正在查看 {{ focused }} 的资源大图</b>
        <span>按 Esc 或点「返回机队」回到热力墙，选中会保留</span>
      </template>
      <template v-else>
        <b>点击热力墙或资源热点里的任意主机</b>
        <span>
          底部会显示它的内存使用率、负载与每核占用、磁盘、进程和 24 小时趋势；
          点「放大」可整屏查看
        </span>
      </template>
    </div>
  </div>
</template>
