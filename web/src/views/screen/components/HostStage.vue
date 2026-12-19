<script setup lang="ts">
import { computed } from "vue";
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
import ScreenPanel from "./ScreenPanel.vue";

/** 中央大图（两段式的第二段）：放大后接管整个中段——左右两栏收起，上排四个
 *  资源块（内存 / 负载与每核 / 磁盘 / 进程），下排一整条 24h 趋势，身份信息
 *  并进标题行。只占热力墙那 960 宽时四行排布纵向差 100 多像素（仪表环被裁、
 *  每核条整块不见、磁盘进程只露两行，1920 实测），机队上下文由顶部 KPI 带
 *  与底部机队趋势留着。内容块与底部横带共用，只是尺寸更大（各块的 big 形态）。 */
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

const emit = defineEmits<{ (e: "collapse"): void }>();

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
</script>

<template>
  <ScreenPanel class="kk-stage" :title="`主机资源 ${pod}`">
    <template #extra>
      <!-- 身份信息并进标题行：整屏视图的纵向空间留给资源块 -->
      <HostFacts :detail="detail" bar />
      <span class="kk-id__state">
        <i class="kk-dot" :class="hostDot(detail)" />
        <span>{{ hostStateLabel(detail) }}</span>
        <span v-if="detail" class="kk-blk__hint">
          {{ ageText(detail.age_sec) }}
        </span>
        <span v-if="detail?.agent_outdated" class="kk-flag kk-flag--warn">
          待升级
        </span>
        <span
          v-if="noteText"
          class="kk-flag"
          :class="detailError === 'notfound' ? '' : 'kk-flag--warn'"
        >
          {{ noteText }}
        </span>
      </span>
      <button
        type="button"
        class="kk-btn kk-btn--primary"
        @click="emit('collapse')"
      >
        返回机队
      </button>
    </template>

    <div v-if="!detailRead" class="kk-blank">{{ noteText }}</div>
    <div v-else class="kk-stage__grid">
      <div class="kk-stage__cell">
        <MemGauge :view="mem" :limit="detail?.mem_limit ?? null" big />
      </div>
      <div class="kk-stage__cell">
        <LoadBlock :metrics="detail?.metrics" big />
      </div>
      <div class="kk-stage__cell">
        <DiskBars :metrics="detail?.metrics" :max="8" big />
      </div>
      <div class="kk-stage__cell">
        <ProcTop :metrics="detail?.metrics" :limit="8" big />
      </div>
      <div class="kk-stage__cell kk-stage__cell--wide">
        <TrendBlock
          :series="series"
          :read="metricsRead"
          :failed="metricsFailed"
        />
      </div>
    </div>
  </ScreenPanel>
</template>
