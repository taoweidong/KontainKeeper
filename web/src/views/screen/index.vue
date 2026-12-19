<script setup lang="ts">
import { computed, provide, ref } from "vue";
import { useRouter } from "vue-router";
import { useEventListener, useFullscreen, useNow } from "@vueuse/core";
import { ageText, syncReadout } from "@/utils/kk";
import { SCREEN_SCALE } from "./utils/chart";
import {
  fleetKpi,
  fleetLevels,
  kpiItems,
  type WallMetric,
  type WallStatus
} from "./utils/aggregate";
import { useScreenFocus } from "./utils/focus";
import { useScreenData } from "./utils/hook";
import { useScreenScale } from "./utils/scale";
import FleetTrend from "./components/FleetTrend.vue";
import GroupResources from "./components/GroupResources.vue";
import HostBand from "./components/HostBand.vue";
import HostStage from "./components/HostStage.vue";
import KpiBand from "./components/KpiBand.vue";
import ResourceHistograms from "./components/ResourceHistograms.vue";
import ResourceLevels from "./components/ResourceLevels.vue";
import ResourceRank from "./components/ResourceRank.vue";
import ResourceWall from "./components/ResourceWall.vue";

/** 数据大屏：独立全屏顶级路由（不套 Layout，见 router/modules/remaining.ts）。
 *
 *  画面固定 1920×1080 设计稿，整块舞台等比缩放居中（utils/scale.ts）。
 *  单机详情是两段式：点主机先在底部横带出摘要，点「放大」或开轮播后
 *  由 HostStage 接管整个中段（左右两栏收起，底部回到机队趋势）；
 *  「返回机队」回到热力墙并保留选中。 */
defineOptions({ name: "Screen" });

const router = useRouter();

// ---- 视图状态 ----
const selectedPod = ref<string | null>(null);
const metric = ref<WallMetric>("cpu");
const status = ref<WallStatus>("all");
/** 热力墙的分组过滤；null = 不按分组筛 */
const group = ref<string | null>(null);

const {
  hosts,
  hostList,
  stats,
  hostsRead,
  statsRead,
  pollFailed,
  lastLoadedAt,
  samples,
  onlinePods,
  detail,
  detailRead,
  detailError,
  detailFailed,
  metrics,
  metricsRead,
  metricsFailed
} = useScreenData(selectedPod);

// 选中 / 放大 / 轮播的状态机（纯状态，单测在 utils/focus.spec.ts）
const { expanded, autoRotate, select, clearSelect, expand, collapse } =
  useScreenFocus(selectedPod, onlinePods);

const { scale, box } = useScreenScale();
// 各图表实例按舞台缩放倍数出图（4K 放大后不发虚），经 provide 下发
provide(SCREEN_SCALE, scale);

const kpi = computed(() => kpiItems(fleetKpi(hostList.value, stats.value)));
const levels = computed(() => fleetLevels(hosts.value));

// ---- 头部 ----
const now = useNow();
// 格式化器建一次逐帧复用（FE-16：不在 computed 里每秒新建 Intl）
const dateFmt = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "long"
});
const timeFmt = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false
});
const dateText = computed(() => dateFmt.format(now.value));
const timeText = computed(() => timeFmt.format(now.value));

/** Broker 三态分开说：没问到 ≠ 断开 ≠ 正常 */
const brokerText = computed(() => {
  if (!statsRead.value) return "未知";
  return stats.value?.broker.connected ? "正常" : "断开";
});
const brokerDot = computed(() => {
  if (!statsRead.value) return "kk-dot--idle";
  return stats.value?.broker.connected ? "kk-dot--live" : "kk-dot--bad";
});
const msgText = computed(() => {
  if (!statsRead.value) return "";
  const age = stats.value?.broker.last_msg_age_sec;
  return age === null || age === undefined
    ? "尚无消息"
    : `最近消息 ${ageText(age)}`;
});

const { isFullscreen, toggle } = useFullscreen();

function backToApp() {
  router.push("/");
}

// Esc：收起大图 / 取消选中（演示时不用去够鼠标）
useEventListener(window, "keydown", (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  if (expanded.value) collapse();
  else if (selectedPod.value) clearSelect();
});
</script>

<template>
  <div class="kk-screen">
    <div class="kk-screen__stage" :style="box">
      <header class="kk-hd">
        <h1 class="kk-hd__title">KontainKeeper 机队监控</h1>
        <div class="kk-hd__clock">
          <span class="kk-hd__date">{{ dateText }}</span>
          <b class="kk-hd__time">{{ timeText }}</b>
        </div>
        <div class="kk-hd__meta">
          <span class="kk-hd__item" :title="msgText">
            <i class="kk-dot" :class="brokerDot" />
            Broker {{ brokerText }}
          </span>
          <span class="kk-hd__item" :title="msgText">
            {{ msgText }}
          </span>
          <span class="kk-hd__item" :class="{ 'kk-stale': pollFailed }">
            {{ syncReadout(pollFailed, lastLoadedAt) }}
          </span>
          <label class="kk-hd__rotate">
            <input v-model="autoRotate" type="checkbox" />
            轮播
          </label>
          <button type="button" class="kk-btn" @click="toggle">
            {{ isFullscreen ? "退出全屏" : "全屏" }}
          </button>
          <button type="button" class="kk-btn" @click="backToApp">
            返回系统
          </button>
        </div>
      </header>

      <KpiBand :items="kpi" />

      <!-- 放大态：大图接管整个中段，左右两栏收起（kk-cols--focus） -->
      <main
        class="kk-cols"
        :class="{ 'kk-cols--focus': expanded && selectedPod }"
      >
        <HostStage
          v-if="expanded && selectedPod"
          :pod="selectedPod"
          :detail="detail"
          :detail-read="detailRead"
          :detail-error="detailError"
          :detail-failed="detailFailed"
          :metrics="metrics"
          :metrics-read="metricsRead"
          :metrics-failed="metricsFailed"
          @collapse="collapse"
        />
        <template v-else>
          <aside class="kk-rail">
            <ResourceLevels
              :levels="levels"
              :read="hostsRead"
              :stats="stats"
              :stats-read="statsRead"
              :samples="samples"
            />
            <ResourceHistograms :rows="hosts" :read="hostsRead" />
          </aside>

          <ResourceWall
            v-model:metric="metric"
            v-model:status="status"
            :rows="hosts"
            :read="hostsRead"
            :group="group"
            :selected-pod="selectedPod"
            @select="select"
            @clear-group="group = null"
          />

          <aside class="kk-rail">
            <ResourceRank
              :rows="hosts"
              :read="hostsRead"
              :selected-pod="selectedPod"
              @select="select"
            />
            <GroupResources
              :rows="hosts"
              :read="hostsRead"
              :group="group"
              @filter="g => (group = g)"
            />
          </aside>
        </template>
      </main>

      <footer class="kk-sp kk-foot">
        <!-- 选中且未放大才出横带：放大后中央已经是这台主机的大图，底部再画一遍
             同一组摘要纯属重复，留给机队趋势 -->
        <HostBand
          v-if="selectedPod && !expanded"
          :pod="selectedPod"
          :detail="detail"
          :detail-read="detailRead"
          :detail-error="detailError"
          :detail-failed="detailFailed"
          :metrics="metrics"
          :metrics-read="metricsRead"
          :metrics-failed="metricsFailed"
          @expand="expand"
          @clear="clearSelect"
        />
        <FleetTrend
          v-else
          :samples="samples"
          :read="hostsRead"
          :focused="expanded ? selectedPod : null"
        />
      </footer>
    </div>
  </div>
</template>

<style lang="scss" src="./screen.scss" />
