<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, provide, ref, watch } from "vue";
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
import { DESIGN_H, DESIGN_W, useScreenScale } from "./utils/scale";
import type { HostView } from "./utils/state";
import FleetTrend from "./components/FleetTrend.vue";
import GroupResources from "./components/GroupResources.vue";
import HostBand from "./components/HostBand.vue";
import HostStage from "./components/HostStage.vue";
import KpiBand from "./components/KpiBand.vue";
import ResourceHistograms from "./components/ResourceHistograms.vue";
import ResourceLevels from "./components/ResourceLevels.vue";
import ResourceRank from "./components/ResourceRank.vue";
import ResourceWall from "./components/ResourceWall.vue";

/** 数据大屏：独立全屏顶级路由（不套 Layout，由 RBAC 内置菜单 Screen 下发给
 *  有权限的角色，见 models/_store_rbac.py；未授权角色不注册该路由）。
 *
 *  画面固定 1920×1080 设计稿：全屏时整块等比缩放居中；浏览器窗口内（未全屏）
 *  按窗口宽度等比铺满左右，高度不够时纵向滚动（utils/scale.ts）。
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

const screenRoot = ref<HTMLElement | null>(null);
const { isFullscreen, toggle } = useFullscreen();
const { scale, box } = useScreenScale(DESIGN_W, DESIGN_H, {
  mode: () => (isFullscreen.value ? "fit" : "fill-width"),
  target: screenRoot
});
// 进出全屏时从画面顶部开始展示，不继承窗口态的滚动位置
watch(isFullscreen, () => {
  nextTick(() => {
    if (screenRoot.value) screenRoot.value.scrollTop = 0;
  });
});
// 图表实例按舞台缩放倍数出图（4K 放大后不发虚），经 provide 下发。
// 缩放倍数做 150ms 防抖：拖窗口时 scale 每帧都变，每变一次 9 个 ECharts 实例
// 都要 dispose + 重建；舞台 CSS 的 transform 仍逐帧跟手，图表在停下来后重建一次。
const chartScale = ref(scale.value);
let scaleTimer: ReturnType<typeof setTimeout> | undefined;
watch(scale, s => {
  clearTimeout(scaleTimer);
  scaleTimer = setTimeout(() => (chartScale.value = s), 150);
});
onBeforeUnmount(() => clearTimeout(scaleTimer));
provide(SCREEN_SCALE, chartScale);

const kpi = computed(() => kpiItems(fleetKpi(hostList.value, stats.value)));
const levels = computed(() => fleetLevels(hosts.value));

// 横带与大图共用的一组 prop（HostView），两处各写 8 个绑定是重复
const hostView = computed<HostView>(() => ({
  pod: selectedPod.value ?? "",
  detail: detail.value,
  detailRead: detailRead.value,
  detailError: detailError.value,
  detailFailed: detailFailed.value,
  metrics: metrics.value,
  metricsRead: metricsRead.value,
  metricsFailed: metricsFailed.value
}));

// ---- 头部 ----
// 时钟 500ms 一跳：useNow 默认按动画帧更新，头部一秒要重算 60 次日期格式
const now = useNow({ interval: 500 });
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
  <div
    ref="screenRoot"
    class="kk-screen"
    :class="{ 'kk-screen--windowed': !isFullscreen }"
  >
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
          v-bind="hostView"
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
            <ResourceHistograms
              :rows="hosts"
              :read="hostsRead"
              :failed="pollFailed"
            />
          </aside>

          <ResourceWall
            v-model:metric="metric"
            v-model:status="status"
            :rows="hosts"
            :read="hostsRead"
            :failed="pollFailed"
            :group="group"
            :selected-pod="selectedPod"
            @select="select"
            @clear-group="group = null"
          />

          <aside class="kk-rail">
            <ResourceRank
              :rows="hosts"
              :read="hostsRead"
              :failed="pollFailed"
              :selected-pod="selectedPod"
              @select="select"
            />
            <GroupResources
              :rows="hosts"
              :read="hostsRead"
              :failed="pollFailed"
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
          v-bind="hostView"
          @expand="expand"
          @clear="clearSelect"
        />
        <FleetTrend
          v-else
          :samples="samples"
          :read="hostsRead"
          :failed="pollFailed"
          :focused="expanded ? selectedPod : null"
        />
      </footer>
    </div>
  </div>
</template>

<style lang="scss" src="./screen.scss" />
