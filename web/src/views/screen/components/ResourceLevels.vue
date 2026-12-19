<script setup lang="ts">
import { computed, watch } from "vue";
import type { StatsResult } from "@/api/system";
import { DISK_ALERT_PCT, durText, fillPct, pctText } from "@/utils/kk";
import {
  capText,
  intText,
  memReadout,
  numOf,
  type FleetLevels,
  type FleetSample,
  type RankRow
} from "../utils/aggregate";
import { useScreenChart } from "../utils/chart";
import { SAMPLE_HINT } from "../utils/hook";
import { buildSparkOption } from "../utils/option";
import { SCREEN_CHART_COLORS } from "../utils/theme";
import CountUp from "./CountUp.vue";
import ScreenPanel from "./ScreenPanel.vue";

/** 机队资源水位：CPU 均值 / 内存已用合计 / 磁盘使用率峰值，各带极值主机，
 *  下面一条最近一小时的迷你走势线（无坐标轴，只看形状）。
 *  三个读数都只算在线主机（口径在 aggregate.fleetLevels）。
 *  走势线用滚动采样画：选中主机后底部被横带占用，机队趋势靠这里保持可见。 */
const props = defineProps<{
  levels: FleetLevels;
  read: boolean;
  stats: StatsResult | null;
  statsRead: boolean;
  samples: FleetSample[];
}>();

const cpuAvg = computed(() => (props.read ? numOf(props.levels.cpuAvg) : null));
const mem = computed(() =>
  memReadout(props.read ? numOf(props.levels.memSumMb) : null)
);
const diskMax = computed(() =>
  props.read ? numOf(props.levels.diskMax) : null
);

const NO_TOP = "在线主机没有上报这项";

/** 极值主机分两行显示：一行放不下「最高 主机名 数值」（大屏没有悬浮，截断就是
 *  丢信息）；title 给全文，主机名很长被截时靠它看全。 */
function topTitle(top: RankRow | null, fmt: (v: number) => string): string {
  return props.read && top ? `最高 ${top.pod} ${fmt(top.value)}` : "";
}

// ---- 迷你走势线 ----
// 要两个点才画得出来；一个点时容器留白，面板高度不跳
const sparkable = computed(() => props.samples.length >= 2);

/** 磁盘峰值越过告警线整条变红——与上面的进度条、热力墙的红格同一个语义 */
const diskColor = computed(() => {
  const last = props.samples[props.samples.length - 1]?.diskMax ?? null;
  return last !== null && last >= DISK_ALERT_PCT
    ? SCREEN_CHART_COLORS.alert
    : SCREEN_CHART_COLORS.line;
});

const cpuSpark = useScreenChart(() =>
  sparkable.value
    ? buildSparkOption(
        props.samples.map(s => s.cpuAvg),
        SCREEN_CHART_COLORS.line
      )
    : null
);
const memSpark = useScreenChart(() =>
  sparkable.value
    ? buildSparkOption(
        props.samples.map(s => s.memSumMb),
        SCREEN_CHART_COLORS.lineAlt
      )
    : null
);
const diskSpark = useScreenChart(() =>
  sparkable.value
    ? buildSparkOption(
        props.samples.map(s => s.diskMax ?? null),
        diskColor.value
      )
    : null
);
watch(
  () => props.samples,
  () => {
    cpuSpark.render();
    memSpark.render();
    diskSpark.render();
  },
  { flush: "post" }
);

const SPARK_TITLE = `本屏运行期间的走势，${SAMPLE_HINT}；只看形状，不标刻度`;
</script>

<template>
  <ScreenPanel title="机队资源水位">
    <div class="kk-lv">
      <div class="kk-lv__item">
        <div class="kk-lv__label">CPU 均值</div>
        <div class="kk-lv__value">
          <CountUp :value="cpuAvg" :digits="1" />
          <span class="kk-lv__unit">%</span>
        </div>
        <!-- 百分比读数有上界（100%），条按它定标 -->
        <span class="kk-bar kk-lv__bar">
          <i :style="{ width: `${fillPct(cpuAvg)}%` }" />
        </span>
        <div class="kk-lv__top" :title="topTitle(levels.cpuTop, pctText)">
          <template v-if="read && levels.cpuTop">
            <span class="kk-lv__top-host"> 最高 {{ levels.cpuTop.pod }} </span>
            <b class="kk-lv__top-val">
              {{ pctText(levels.cpuTop.value) }}
            </b>
          </template>
          <span v-else-if="read">{{ NO_TOP }}</span>
        </div>
        <div :ref="cpuSpark.setEl" class="kk-lv__spark" :title="SPARK_TITLE" />
      </div>
      <div class="kk-lv__item">
        <div class="kk-lv__label">内存已用合计</div>
        <div class="kk-lv__value">
          <CountUp :value="mem.value" :digits="1" />
          <span class="kk-lv__unit">{{ mem.unit }}</span>
        </div>
        <!-- 合计量没有上界，不画条：按「最大值归一」的条会让人把最大误读成用满。
             占位条带同样的外边距，三列下面的走势线顶边才齐 -->
        <span class="kk-bar kk-bar--blank kk-lv__bar" />
        <div class="kk-lv__top" :title="topTitle(levels.memTop, capText)">
          <template v-if="read && levels.memTop">
            <span class="kk-lv__top-host"> 最高 {{ levels.memTop.pod }} </span>
            <b class="kk-lv__top-val">
              {{ capText(levels.memTop.value) }}
            </b>
          </template>
          <span v-else-if="read">{{ NO_TOP }}</span>
        </div>
        <div :ref="memSpark.setEl" class="kk-lv__spark" :title="SPARK_TITLE" />
      </div>
      <div class="kk-lv__item">
        <div class="kk-lv__label">磁盘使用率峰值</div>
        <div class="kk-lv__value">
          <CountUp :value="diskMax" :digits="1" />
          <span class="kk-lv__unit">%</span>
        </div>
        <span class="kk-bar kk-lv__bar">
          <i
            :class="{
              'kk-bar__alert': diskMax !== null && diskMax >= DISK_ALERT_PCT
            }"
            :style="{ width: `${fillPct(diskMax)}%` }"
          />
        </span>
        <div class="kk-lv__top" :title="topTitle(levels.diskTop, pctText)">
          <template v-if="read && levels.diskTop">
            <span class="kk-lv__top-host"> 最高 {{ levels.diskTop.pod }} </span>
            <b class="kk-lv__top-val">
              {{ pctText(levels.diskTop.value) }}
            </b>
          </template>
          <span v-else-if="read">{{ NO_TOP }}</span>
        </div>
        <div :ref="diskSpark.setEl" class="kk-lv__spark" :title="SPARK_TITLE" />
      </div>
    </div>
    <div class="kk-lv__foot">
      <span>在线 {{ read ? intText(levels.n) : "—" }} 台上报</span>
      <span
        >心跳表
        {{ statsRead ? intText(stats?.storage.heartbeats) : "—" }} 行</span
      >
      <span>
        小时聚合 {{ statsRead ? intText(stats?.storage.hourly) : "—" }} 行
      </span>
      <span>
        服务端运行 {{ statsRead ? durText(stats?.uptime_sec) : "—" }}
      </span>
    </div>
  </ScreenPanel>
</template>
