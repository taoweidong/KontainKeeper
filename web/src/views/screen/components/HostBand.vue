<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import type { HostDetail, MetricsResult } from "@/api/containers";
import { ageText } from "@/utils/kk";
import { hostMem } from "../utils/aggregate";
import { hostDot, hostStateLabel } from "../utils/state";
import DiskBars from "../blocks/DiskBars.vue";
import HostFacts from "../blocks/HostFacts.vue";
import LoadBlock from "../blocks/LoadBlock.vue";
import MemGauge from "../blocks/MemGauge.vue";
import ProcTop from "../blocks/ProcTop.vue";
import TrendBlock from "../blocks/TrendBlock.vue";

/** 底部横带（两段式的第一段）：选中主机的资源摘要，六块并排。
 *  机队全景保持可见；点「放大」交给 HostStage 整屏查看。 */
const props = defineProps<{
  pod: string;
  detail: HostDetail | null;
  detailRead: boolean;
  detailError: string;
  detailFailed: boolean;
  metrics: MetricsResult | null;
  metricsRead: boolean;
  metricsFailed: boolean;
}>();

const emit = defineEmits<{
  (e: "expand"): void;
  (e: "clear"): void;
}>();

const router = useRouter();
const mem = computed(() => hostMem(props.detail?.metrics));
const series = computed(() => props.metrics?.series ?? []);

const noteText = computed(() => {
  if (!props.detailRead) {
    if (props.detailError === "notfound") return "主机不存在或尚未上报";
    if (props.detailError === "unreachable") return "没读到（主机接口不可达）";
    return "加载中…";
  }
  if (props.detailFailed) return "刷新失败，显示上一帧";
  return "";
});

const offlineNote = computed(() =>
  props.detail && !props.detail.online
    ? `离线，以下是 ${ageText(props.detail.age_sec)}的最后一帧`
    : ""
);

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
      <div class="kk-id__state">
        <i class="kk-dot" :class="hostDot(detail)" />
        <span>{{ hostStateLabel(detail) }}</span>
        <span v-if="detail" class="kk-blk__hint">
          {{ ageText(detail.age_sec) }}
        </span>
        <span v-if="detail?.agent_outdated" class="kk-flag kk-flag--warn">
          待升级
        </span>
      </div>
      <div v-if="noteText" class="kk-id__note">{{ noteText }}</div>
      <div v-else-if="offlineNote" class="kk-id__note">{{ offlineNote }}</div>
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
