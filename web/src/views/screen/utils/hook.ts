/** 数据大屏的数据流（轮询编排）。
 *
 *  三路轮询全部经 usePolls()（卸载只清本作用域的 key），每路各自 useSeq()
 *  丢弃迟到回包（QR-W4）。每一路单独记「读到过」：某一路失败时保留上一轮
 *  真值、只把同步读数变冷——用空值盖掉真读数是第二次的谎（QR-W16 / W5）。
 *
 *  请求面只有三组只读接口，与主机总览同频（10s），不给服务端放大压力：
 *  - screen-fleet         主机列表（summary，pod 升序）+ 系统统计   10s
 *  - screen-host          选中主机的最近一帧详情                  10s（仅选中时）
 *  - screen-host-metrics  选中主机的 24h 指标序列                 60s（仅选中时）
 */
import { computed, onMounted, ref, watch, type Ref } from "vue";
import {
  getHost,
  getHostMetrics,
  listHosts,
  type HostDetail,
  type HostListResult,
  type HostSummary,
  type MetricsResult
} from "@/api/containers";
import { getStats, type StatsResult } from "@/api/system";
import { mergeHostRows, nowSec } from "@/utils/kk";
import { usePolls, useSeq } from "@/utils/kkPoll";
import {
  SAMPLE_CAP,
  fleetSample,
  pushSample,
  type FleetSample
} from "./aggregate";

export const POLL_FLEET = "screen-fleet";
export const POLL_HOST = "screen-host";
export const POLL_METRICS = "screen-host-metrics";

/** 每路轮询的间隔（毫秒） */
export const FLEET_INTERVAL = 10_000;
export const HOST_INTERVAL = 10_000;
export const METRICS_INTERVAL = 60_000;

export const HOST_METRICS_HOURS = 24;

/** 滚动采样的口径说明：间隔取真实轮询间隔、上限取缓冲定长，不写死数字
 *  （360 点 × 10 秒 = 60 分钟）。底部趋势图与水位面板的迷你走势线共用。 */
export const SAMPLE_HINT = `每 ${FLEET_INTERVAL / 1000} 秒一点，最多保留 ${Math.round(
  (SAMPLE_CAP * FLEET_INTERVAL) / 60_000
)} 分钟`;

export function useScreenData(selectedPod: Ref<string | null>) {
  const { setPoll, clearPoll } = usePolls();
  const beginFleet = useSeq();
  const beginHost = useSeq();
  const beginMetrics = useSeq();

  // ---- 机队 ----
  /** 轮询 keyed 合并后的行：未变行保留引用，热力墙只 patch 变化的格子 */
  const hosts = ref<HostSummary[]>([]);
  /** 列表接口的完整响应：顶层 online / alerts / outdated 是服务端算好的口径 */
  const hostList = ref<HostListResult | null>(null);
  const stats = ref<StatsResult | null>(null);
  const hostsRead = ref(false);
  const statsRead = ref(false);
  /** 任一路没读到即为真：头部同步读数变冷 */
  const pollFailed = ref(false);
  const lastLoadedAt = ref(0);
  /** 机队滚动趋势的采样缓冲（定长，见 pushSample） */
  const samples = ref<FleetSample[]>([]);

  // ---- 选中主机 ----
  const detail = ref<HostDetail | null>(null);
  const detailRead = ref(false);
  const detailError = ref<"" | "notfound" | "unreachable">("");
  /** 读到过之后某轮刷新失败：保留上一帧并标记（横带上写明「显示上一帧」） */
  const detailFailed = ref(false);
  const detailLoadedAt = ref(0);
  const metrics = ref<MetricsResult | null>(null);
  const metricsRead = ref(false);
  const metricsFailed = ref(false);

  /** 在线主机的 pod（输入已按 pod 升序）：轮播的候选集 */
  const onlinePods = computed(() =>
    hosts.value.filter(h => h.online).map(h => h.pod)
  );

  async function loadFleet() {
    const isLatest = beginFleet();
    let missHosts = false;
    let missStats = false;
    const [hostRes, statsRes] = await Promise.all([
      listHosts("summary", { sort: "pod", order: "asc" }).catch(() => {
        missHosts = true;
        return null;
      }),
      getStats().catch(() => {
        missStats = true;
        return null;
      })
    ]);
    if (!isLatest()) return;
    const ts = nowSec();
    if (hostRes) {
      hosts.value = mergeHostRows(hosts.value, hostRes.items);
      hostList.value = hostRes;
      hostsRead.value = true;
      lastLoadedAt.value = ts;
      samples.value = pushSample(samples.value, fleetSample(hostRes.items, ts));
    }
    if (statsRes) {
      stats.value = statsRes;
      statsRead.value = true;
    }
    pollFailed.value = missHosts || missStats;
  }

  async function loadHost() {
    const pod = selectedPod.value;
    if (!pod) return;
    const isLatest = beginHost();
    try {
      const data = await getHost(pod);
      if (!isLatest()) return;
      detail.value = data;
      detailRead.value = true;
      detailError.value = "";
      detailFailed.value = false;
      detailLoadedAt.value = nowSec();
    } catch (e: any) {
      if (!isLatest()) return;
      // 读到过之后失败：保留上一帧只做标记；从没读到过才按状态分流说原因
      detailFailed.value = true;
      // 只有 404 才许说「主机不存在」，其余错误说「没读到」（QR1121-W9 同款分流）
      detailError.value =
        e?.response?.status === 404 ? "notfound" : "unreachable";
    }
  }

  async function loadMetrics() {
    const pod = selectedPod.value;
    if (!pod) return;
    const isLatest = beginMetrics();
    try {
      const data = await getHostMetrics(pod, HOST_METRICS_HOURS);
      if (!isLatest()) return;
      metrics.value = data;
      metricsRead.value = true;
      metricsFailed.value = false;
    } catch {
      if (!isLatest()) return;
      // 曲线读不到就保留上一批并标记：不拿空序列盖掉真曲线
      metricsFailed.value = true;
    }
  }

  /** 选中主机变化：旧主机的读数立即退场（不许在加载期间显示上一台的数据），
   *  再起两路轮询；取消选中时两路都停。 */
  watch(
    selectedPod,
    pod => {
      detail.value = null;
      metrics.value = null;
      detailRead.value = false;
      metricsRead.value = false;
      metricsFailed.value = false;
      detailFailed.value = false;
      detailError.value = "";
      detailLoadedAt.value = 0;
      if (pod) {
        loadHost();
        loadMetrics();
        setPoll(POLL_HOST, loadHost, HOST_INTERVAL);
        setPoll(POLL_METRICS, loadMetrics, METRICS_INTERVAL);
      } else {
        clearPoll(POLL_HOST);
        clearPoll(POLL_METRICS);
      }
    },
    { immediate: true }
  );

  onMounted(() => {
    loadFleet();
    setPoll(POLL_FLEET, loadFleet, FLEET_INTERVAL);
  });

  return {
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
    detailLoadedAt,
    metrics,
    metricsRead,
    metricsFailed,
    loadFleet,
    loadHost,
    loadMetrics
  };
}
