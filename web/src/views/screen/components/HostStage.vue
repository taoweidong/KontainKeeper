<script setup lang="ts">
import { computed } from "vue";
import { hostMem } from "../utils/aggregate";
import { hostNote, type HostView } from "../utils/state";
import DiskBars from "../blocks/DiskBars.vue";
import HostFacts from "../blocks/HostFacts.vue";
import HostStateLine from "../blocks/HostStateLine.vue";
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
const props = defineProps<HostView>();

const emit = defineEmits<{ (e: "collapse"): void }>();

const mem = computed(() => hostMem(props.detail?.metrics));
const series = computed(() => props.metrics?.series ?? []);
/** 标题行只带「读」相关说明（加载中 / 没读到 / 刷新失败）：离线在状态行里
 *  写着「离线 + 多久前」，再挂一条「以下是…的最后一帧」会把身份栏撑长 */
const note = computed(() => hostNote(props, false));
</script>

<template>
  <ScreenPanel class="kk-stage" :title="`主机资源 ${pod}`">
    <template #extra>
      <!-- 身份信息并进标题行：整屏视图的纵向空间留给资源块 -->
      <HostFacts :detail="detail" bar />
      <HostStateLine :detail="detail" :note="note" note-flag />
      <button
        type="button"
        class="kk-btn kk-btn--primary"
        @click="emit('collapse')"
      >
        返回机队
      </button>
    </template>

    <div v-if="!detailRead" class="kk-blank">{{ note.text }}</div>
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
