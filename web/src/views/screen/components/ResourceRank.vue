<script setup lang="ts">
import { computed, ref } from "vue";
import type { HostSummary } from "@/api/containers";
import {
  METRIC_TEXT,
  WALL_METRICS,
  capText,
  topBy,
  wallTitle,
  type WallMetric
} from "../utils/aggregate";
import { blankText } from "../utils/state";
import ScreenPanel from "./ScreenPanel.vue";

/** 资源热点：当前维度用量最高的 10 台在线主机，点击选中该主机。
 *  条宽相对榜首归一——榜首恒满条，其余按比例，一眼看出差距。 */
const props = defineProps<{
  rows: HostSummary[];
  read: boolean;
  failed?: boolean;
  selectedPod: string | null;
}>();

const emit = defineEmits<{ (e: "select", pod: string): void }>();

const metric = ref<WallMetric>("cpu");
const list = computed(() => topBy(props.rows, metric.value, 10));
const max = computed(() => list.value[0]?.value || 1);

const widthOf = (v: number) => `${(v / max.value) * 100}%`;
const textOf = (v: number) =>
  metric.value === "mem_mb" ? capText(v) : `${v.toFixed(1)}%`;
const titleOf = (pod: string) => {
  const row = props.rows.find(r => r.pod === pod);
  return row ? wallTitle(row) : pod;
};
</script>

<template>
  <ScreenPanel title="资源热点">
    <template #extra>
      <div class="kk-chips" role="group" aria-label="指标维度">
        <button
          v-for="m in WALL_METRICS"
          :key="m"
          type="button"
          class="kk-chip"
          :class="{ 'kk-chip--on': m === metric }"
          :aria-pressed="m === metric"
          @click="metric = m"
        >
          {{ METRIC_TEXT[m] }}
        </button>
      </div>
    </template>

    <div v-if="!read" class="kk-blank">
      {{ blankText(read, failed ?? false) }}
    </div>
    <div v-else-if="!list.length" class="kk-blank">
      没有在线主机上报这项指标
    </div>
    <div v-else class="kk-rank">
      <button
        v-for="(r, i) in list"
        :key="r.pod"
        type="button"
        class="kk-rank__row"
        :class="{ 'kk-rank__row--sel': r.pod === selectedPod }"
        :title="titleOf(r.pod)"
        :aria-pressed="r.pod === selectedPod"
        @click="emit('select', r.pod)"
      >
        <span class="kk-rank__no">{{ i + 1 }}</span>
        <span class="kk-rank__pod">{{ r.pod }}</span>
        <span class="kk-rank__bar"
          ><i :style="{ width: widthOf(r.value) }"
        /></span>
        <span class="kk-rank__val">{{ textOf(r.value) }}</span>
      </button>
    </div>
  </ScreenPanel>
</template>
