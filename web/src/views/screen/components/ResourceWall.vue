<script setup lang="ts">
import { computed, ref } from "vue";
import { useResizeObserver } from "@vueuse/core";
import type { HostSummary } from "@/api/containers";
import {
  METRIC_TEXT,
  STATUS_TEXT,
  WALL_METRICS,
  WALL_STATUS,
  filterHosts,
  intText,
  matrixLayout,
  wallCell,
  wallTitle,
  type WallCell,
  type WallMetric,
  type WallStatus
} from "../utils/aggregate";
import { LEVEL_COLORS } from "../utils/theme";
import ScreenPanel from "./ScreenPanel.vue";

/** 热力墙的一格：状态 + 该格对应的主机行（悬浮明细从行上取） */
type WallItem = WallCell & { row: HostSummary };

/** 资源热力墙：每格一台主机，色深 = 所选维度的资源水位。
 *
 *  格子按 pod 升序排列（接口已排好），位置稳定——10s 轮询下按状态重排会让
 *  整面墙跳动。格子是原生 button：键盘可达，title 给悬浮明细。 */
const props = defineProps<{
  rows: HostSummary[];
  read: boolean;
  metric: WallMetric;
  status: WallStatus;
  group: string | null;
  selectedPod: string | null;
}>();

const emit = defineEmits<{
  (e: "select", pod: string): void;
  (e: "update:metric", v: WallMetric): void;
  (e: "update:status", v: WallStatus): void;
  (e: "clear-group"): void;
}>();

const area = ref<HTMLElement | null>(null);
const w = ref(0);
const h = ref(0);

// 只量容器尺寸，布局全部由此算出：500 格不被内容撑开，也不出滚动条
useResizeObserver(area, ([entry]) => {
  w.value = entry.contentRect.width;
  h.value = entry.contentRect.height;
});

const cells = computed<WallItem[]>(() =>
  filterHosts(props.rows, props.status, props.group).map(r => ({
    ...wallCell(r, props.metric),
    row: r
  }))
);

const layout = computed(() =>
  matrixLayout(cells.value.length, w.value, h.value)
);

const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(${layout.value.cols}, ${layout.value.size}px)`,
  gridTemplateRows: `repeat(${layout.value.rows}, ${layout.value.size}px)`
}));

/** 水位色阶只在 live 格上内联（档位 → 颜色的映射在 theme.ts，可测）；
 *  离线 / 告警 / 无数据三种形态由修饰类画。 */
function cellStyle(c: WallItem) {
  return c.tone === "live" ? { background: LEVEL_COLORS[c.level] } : undefined;
}

const emptyText = computed(() => {
  if (!props.read) return "没读到（主机接口不可达）";
  if (!props.rows.length) return "还没有主机上报";
  return "这个筛选下没有主机";
});

const scaleHint = computed(
  () => `色深：${METRIC_TEXT[props.metric]}，由低到高`
);
</script>

<template>
  <ScreenPanel title="资源热力墙" class="kk-wall-panel">
    <template #extra>
      <div class="kk-chips">
        <button
          v-for="m in WALL_METRICS"
          :key="m"
          type="button"
          class="kk-chip"
          :class="{ 'kk-chip--on': m === metric }"
          @click="emit('update:metric', m)"
        >
          {{ METRIC_TEXT[m] }}
        </button>
      </div>
      <div class="kk-chips">
        <button
          v-for="s in WALL_STATUS"
          :key="s"
          type="button"
          class="kk-chip"
          :class="{ 'kk-chip--on': s === status }"
          @click="emit('update:status', s)"
        >
          {{ STATUS_TEXT[s] }}
        </button>
      </div>
      <button
        v-if="group !== null"
        type="button"
        class="kk-tag"
        title="清除分组筛选"
        @click="emit('clear-group')"
      >
        分组 {{ group }} ×
      </button>
    </template>

    <div ref="area" class="kk-wall__area">
      <!-- 没读到一律走空态：哪怕有上一轮的行，也不在「接口不可达」时画墙 -->
      <div
        v-if="read && layout.size > 0"
        class="kk-wall__grid"
        :style="gridStyle"
        role="list"
      >
        <button
          v-for="c in cells"
          :key="c.pod"
          type="button"
          role="listitem"
          class="kk-wall__cell"
          :class="[
            `kk-wall__cell--${c.tone}`,
            { 'kk-wall__cell--sel': c.pod === selectedPod }
          ]"
          :style="cellStyle(c)"
          :title="wallTitle(c.row)"
          :aria-label="c.pod"
          :aria-pressed="c.pod === selectedPod"
          @click="emit('select', c.pod)"
        />
      </div>
      <div v-else class="kk-blank">{{ emptyText }}</div>
    </div>

    <div class="kk-wall__legend">
      <span class="kk-lg">
        <span class="kk-wall__scale">
          <i
            v-for="(color, i) in LEVEL_COLORS"
            :key="i"
            :style="{ background: color }"
          />
        </span>
        {{ scaleHint }}
      </span>
      <span class="kk-lg"> <i class="kk-lg__box kk-lg__box--off" />离线 </span>
      <span class="kk-lg">
        <i class="kk-lg__box kk-lg__box--alert" />磁盘告警
      </span>
      <span class="kk-lg"> <i class="kk-lg__box kk-lg__box--na" />无数据 </span>
      <span class="kk-wall__count">
        显示 {{ intText(cells.length) }} 台，共 {{ intText(rows.length) }} 台
      </span>
    </div>
  </ScreenPanel>
</template>
