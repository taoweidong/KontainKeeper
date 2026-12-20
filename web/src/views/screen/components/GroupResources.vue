<script setup lang="ts">
import { computed } from "vue";
import type { HostSummary } from "@/api/containers";
import { pctText } from "@/utils/kk";
import {
  REST_GROUP,
  byGroup,
  capText,
  dash,
  intText,
  type GroupRow
} from "../utils/aggregate";
import { blankText } from "../utils/state";
import ScreenPanel from "./ScreenPanel.vue";

/** 分组资源：台数最多的 6 个分组 + 「其他」。CPU 均值条按 0–100% 定标
 *  （与热力墙的 CPU 维度同一把尺），内存只给读数不给条——它没有上界，
 *  按组间最大值归一的条会让人把「最大」误读成「用满」。
 *  点击某一行让热力墙按该分组过滤；「其他」不是一个真实分组，不可点。 */
const props = defineProps<{
  rows: HostSummary[];
  read: boolean;
  failed?: boolean;
  group: string | null;
}>();

const emit = defineEmits<{ (e: "filter", group: string | null): void }>();

const grps = computed(() => byGroup(props.rows, 6).rows);

function toggle(g: GroupRow) {
  emit("filter", props.group === g.name ? null : g.name);
}
</script>

<template>
  <ScreenPanel title="分组资源">
    <div v-if="!read" class="kk-blank">
      {{ blankText(read, failed ?? false) }}
    </div>
    <div v-else-if="!grps.length" class="kk-blank">还没有主机上报</div>
    <div v-else class="kk-grp">
      <button
        v-for="g in grps"
        :key="g.name"
        type="button"
        class="kk-grp__row"
        :class="{
          'kk-grp__row--on': group === g.name,
          'kk-grp__row--rest': g.name === REST_GROUP
        }"
        :disabled="g.name === REST_GROUP"
        :title="
          g.name === REST_GROUP
            ? '其余分组合计，不是一个真实分组'
            : `按分组 ${g.name} 过滤热力墙`
        "
        :aria-pressed="group === g.name"
        @click="toggle(g)"
      >
        <span class="kk-grp__name">{{ g.name }}</span>
        <span
          class="kk-grp__cnt"
          :title="`在线 ${g.online} 台，共 ${g.total} 台`"
        >
          {{ intText(g.online) }}/{{ intText(g.total) }}
        </span>
        <span class="kk-bar">
          <i :style="{ width: `${Math.min(100, g.cpuAvg ?? 0)}%` }" />
        </span>
        <span class="kk-grp__cpu">{{ dash(pctText(g.cpuAvg)) }}</span>
        <span class="kk-grp__mem">{{ capText(g.memSumMb) }}</span>
      </button>
      <div class="kk-blk__hint kk-grp__hint">
        在线 / 总台数、CPU 均值、内存已用合计；点击按分组过滤热力墙
      </div>
    </div>
  </ScreenPanel>
</template>
