<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { hostMem } from "../utils/aggregate";
import { hostNote, type HostView } from "../utils/state";
import DiskBars from "../blocks/DiskBars.vue";
import HostFacts from "../blocks/HostFacts.vue";
import HostStateLine from "../blocks/HostStateLine.vue";
import LoadBlock from "../blocks/LoadBlock.vue";
import MemGauge from "../blocks/MemGauge.vue";
import ProcTop from "../blocks/ProcTop.vue";
import TrendBlock from "../blocks/TrendBlock.vue";

/** 底部横带（两段式的第一段）：选中主机的资源摘要，六块并排。
 *  机队全景保持可见；点「放大」交给 HostStage 整屏查看。
 *  数据包见 utils/state.ts 的 HostView（与大图共用，index.vue 用 v-bind 下发）。 */
const props = defineProps<HostView>();

const emit = defineEmits<{
  (e: "expand"): void;
  (e: "clear"): void;
}>();

const router = useRouter();
const mem = computed(() => hostMem(props.detail?.metrics));
const series = computed(() => props.metrics?.series ?? []);
/** 横带带离线说明（大图状态行已有「离线 + 多久前」，见 hostNote 的注释） */
const note = computed(() => hostNote(props));

/** 主应用的详情 / 趋势页在新标签打开，大屏自身不被导航走 */
function open(name: "HostDetail" | "HostTrend") {
  window.open(
    router.resolve({ name, params: { pod: props.pod } }).href,
    "_blank"
  );
}
</script>

<template>
  <div class="kk-hband">
    <div class="kk-id">
      <div class="kk-id__pod" :title="pod">{{ pod }}</div>
      <HostStateLine :detail="detail" />
      <div
        v-if="note.text"
        class="kk-id__note"
        :class="{ 'kk-id__note--dim': !note.warn }"
      >
        {{ note.text }}
      </div>
      <HostFacts :detail="detail" />
      <div class="kk-id__actions">
        <button
          type="button"
          class="kk-btn kk-btn--primary"
          @click="emit('expand')"
        >
          放大
        </button>
        <button type="button" class="kk-btn" @click="open('HostDetail')">
          详情页
        </button>
        <button type="button" class="kk-btn" @click="open('HostTrend')">
          趋势页
        </button>
        <button type="button" class="kk-btn" @click="emit('clear')">
          取消选中
        </button>
      </div>
    </div>
    <MemGauge :view="mem" :limit="detail?.mem_limit ?? null" />
    <LoadBlock :metrics="detail?.metrics" />
    <TrendBlock :series="series" :read="metricsRead" :failed="metricsFailed" />
    <DiskBars :metrics="detail?.metrics" />
    <ProcTop :metrics="detail?.metrics" />
  </div>
</template>
