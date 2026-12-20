/** 数据大屏的纯计算层（无 DOM、无请求，node 可测）。
 *
 *  口径继承全站既有红线：
 *  - 「没读到」不补 0（QR-W16）：来源缺失时读数是 null，由界面显「—」；
 *  - 磁盘告警是唯一的告警口径（≥85%，DISK_ALERT_PCT）；档位色阶只是展示分箱，
 *    不引入「CPU 多高算告警」这类系统里不存在的阈值；
 *  - 机队水位与资源热点只统计在线主机：离线主机的标量是最后一帧的旧值，
 *    不该占「当前热点」，也不该拉高「当前水位」。
 */
import type { HostListResult, HostSummary } from "@/api/containers";
import type { StatsResult } from "@/api/system";
import {
  DISK_ALERT_PCT,
  HOST_TYPE_LABEL,
  ageText,
  hostStateText,
  numText,
  pctText
} from "@/utils/kk";

// ---- 维度与分箱 ----

export type WallMetric = "cpu" | "mem_mb" | "disk_pct";
export type WallStatus = "all" | "online" | "offline" | "alert";
export type Bin = { label: string; min: number; max: number };

const GB = 1024;

/** 分箱边界表（左闭右开，末档上界无穷）。热力墙色阶与「资源分布」直方图共用，
 *  同一个值在两处的档位永远一致。 */
export const METRIC_BINS: Record<WallMetric, Bin[]> = {
  cpu: [
    { label: "0~10%", min: 0, max: 10 },
    { label: "10~30%", min: 10, max: 30 },
    { label: "30~50%", min: 30, max: 50 },
    { label: "50~70%", min: 50, max: 70 },
    { label: "70~90%", min: 70, max: 90 },
    { label: "90~100%", min: 90, max: Infinity }
  ],
  mem_mb: [
    { label: "<1GB", min: 0, max: GB },
    { label: "1~2GB", min: GB, max: 2 * GB },
    { label: "2~4GB", min: 2 * GB, max: 4 * GB },
    { label: "4~8GB", min: 4 * GB, max: 8 * GB },
    { label: "8~16GB", min: 8 * GB, max: 16 * GB },
    { label: "16GB+", min: 16 * GB, max: Infinity }
  ],
  disk_pct: [
    { label: "0~20%", min: 0, max: 20 },
    { label: "20~40%", min: 20, max: 40 },
    { label: "40~60%", min: 40, max: 60 },
    { label: "60~85%", min: 60, max: DISK_ALERT_PCT },
    { label: "85~95%", min: DISK_ALERT_PCT, max: 95 },
    { label: "95~100%", min: 95, max: Infinity }
  ]
};

export const WALL_METRICS: WallMetric[] = ["cpu", "mem_mb", "disk_pct"];
export const WALL_STATUS: WallStatus[] = ["all", "online", "offline", "alert"];

export const METRIC_TEXT: Record<WallMetric, string> = {
  cpu: "CPU 使用率",
  mem_mb: "内存已用",
  disk_pct: "磁盘使用率"
};

export const STATUS_TEXT: Record<WallStatus, string> = {
  all: "全部",
  online: "在线",
  offline: "离线",
  alert: "磁盘告警"
};

export const UNGROUPED = "未分组";
export const REST_GROUP = "其他";
export const UNKNOWN_TYPE = "未知";

/** 取有限数值：null / NaN / 字符串一律当作没数据（插件写坏指标不许画出字面 NaN，
 *  同 fillPct 的 QR29-W5 防护） */
export function numOf(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** 值落在哪一档（左闭右开）。负值夹进第一档；没数据回 -1。 */
export function binIndex(v: unknown, bins: Bin[]): number {
  const n = numOf(v);
  if (n === null) return -1;
  if (n < bins[0].min) return 0;
  return bins.findIndex(b => n >= b.min && n < b.max);
}

/** 各档台数：没数据的值不计入任何一档 */
export function histogram(values: unknown[], bins: Bin[]): number[] {
  const out = bins.map(() => 0);
  for (const v of values) {
    const i = binIndex(v, bins);
    if (i >= 0) out[i] += 1;
  }
  return out;
}

// ---- 热力墙 ----

export type WallTone = "live" | "off" | "alert" | "na";
export type WallCell = { pod: string; tone: WallTone; level: number };

/** 热力墙一格的状态。优先级：离线 > 磁盘告警 > 水位色阶。
 *  在线但没有该维度的值画「无数据」（斜纹），不混进任何一档的颜色。 */
export function wallCell(row: HostSummary, metric: WallMetric): WallCell {
  if (!row.online) return { pod: row.pod, tone: "off", level: -1 };
  if (row.disk_alert) return { pod: row.pod, tone: "alert", level: -1 };
  const level = binIndex(row[metric], METRIC_BINS[metric]);
  return { pod: row.pod, tone: level < 0 ? "na" : "live", level };
}

export const groupName = (row: { group_name: string }): string =>
  row.group_name || UNGROUPED;

/** 全部分组名（去重 + 名称升序），分组筛选的候选集 */
export function groupNames(rows: readonly HostSummary[]): string[] {
  return [...new Set(rows.map(groupName))].sort((a, b) =>
    a.localeCompare(b, "zh-CN")
  );
}

/** 热力墙的筛选：状态 + 分组。group 为 null 表示不按分组筛；否则与
 *  groupName(row) 比较（未上报分组的主机归「未分组」，按 UNGROUPED 筛）。 */
export function filterHosts(
  rows: readonly HostSummary[],
  status: WallStatus,
  group: string | null
): HostSummary[] {
  return rows.filter(r => {
    if (group !== null && groupName(r) !== group) return false;
    if (status === "online") return r.online;
    if (status === "offline") return !r.online;
    if (status === "alert") return r.disk_alert;
    return true;
  });
}

/** 网格布局：让 n 个正方形格子在 w×h 的区域里铺满。
 *
 *  列数按区域宽高比取 `ceil(sqrt(n·w/h))`，保证行列比例贴近容器；
 *  再由行数反推能放下的最大边长。边长封顶 MAX_CELL：几台主机时格子不该
 *  撑成一百多像素的大方块——封顶后按边长重算列数，让它们横向排开。 */
export const MAX_CELL = 48;

export function matrixLayout(
  n: number,
  w: number,
  h: number,
  gap = 4
): { cols: number; rows: number; size: number } {
  if (!(n > 0) || !(w > 0) || !(h > 0)) return { cols: 0, rows: 0, size: 0 };
  const cols0 = Math.min(n, Math.max(1, Math.ceil(Math.sqrt((n * w) / h))));
  const rows0 = Math.ceil(n / cols0);
  const size0 = Math.floor(
    Math.min((w - gap * (cols0 - 1)) / cols0, (h - gap * (rows0 - 1)) / rows0)
  );
  if (size0 < 0) return { cols: cols0, rows: rows0, size: 0 };
  if (size0 <= MAX_CELL) return { cols: cols0, rows: rows0, size: size0 };
  const size = MAX_CELL;
  const cols = Math.min(n, Math.max(1, Math.floor((w + gap) / (size + gap))));
  return { cols, rows: Math.ceil(n / cols), size };
}

/** 格子悬浮文案：主机名 + 三项指标 + 状态与最近心跳。
 *  按行对象缓存：轮询合并后未变化的行保持引用（mergeHostRows），
 *  500 格每轮只有变化的行会重新格式化（否则每轮 500 次 Intl 格式化）。 */
const titleCache = new WeakMap<HostSummary, string>();

export function wallTitle(row: HostSummary): string {
  const hit = titleCache.get(row);
  if (hit !== undefined) return hit;
  const state = hostStateText(row);
  const age = row.online ? ageText(row.age_sec) : "";
  const text = [
    row.pod,
    `CPU ${dash(pctText(numOf(row.cpu)))}`,
    `内存已用 ${capText(numOf(row.mem_mb))}`,
    `磁盘 ${dash(pctText(numOf(row.disk_pct)))}`,
    age ? `${state} ${age}` : state
  ].join("\n");
  titleCache.set(row, text);
  return text;
}

// ---- 机队水位与热点 ----

export type RankRow = { pod: string; value: number };

export type FleetLevels = {
  /** 参与统计的在线台数 */
  n: number;
  cpuAvg: number | null;
  cpuTop: RankRow | null;
  memSumMb: number | null;
  memTop: RankRow | null;
  diskMax: number | null;
  diskTop: RankRow | null;
};

/** 机队资源水位：在线主机的 CPU 均值 / 内存已用合计 / 磁盘使用率峰值，
 *  各带取到极值的主机名。并列时取先出现的（输入按 pod 升序，结果稳定）。 */
export function fleetLevels(rows: readonly HostSummary[]): FleetLevels {
  let n = 0;
  let cpuSum = 0;
  let cpuCnt = 0;
  let memSum = 0;
  let memCnt = 0;
  let cpuTop: RankRow | null = null;
  let memTop: RankRow | null = null;
  let diskTop: RankRow | null = null;
  for (const r of rows) {
    if (!r.online) continue;
    n += 1;
    const cpu = numOf(r.cpu);
    if (cpu !== null) {
      cpuSum += cpu;
      cpuCnt += 1;
      if (!cpuTop || cpu > cpuTop.value) cpuTop = { pod: r.pod, value: cpu };
    }
    const mem = numOf(r.mem_mb);
    if (mem !== null) {
      memSum += mem;
      memCnt += 1;
      if (!memTop || mem > memTop.value) memTop = { pod: r.pod, value: mem };
    }
    const disk = numOf(r.disk_pct);
    if (disk !== null && (!diskTop || disk > diskTop.value)) {
      diskTop = { pod: r.pod, value: disk };
    }
  }
  return {
    n,
    cpuAvg: cpuCnt ? cpuSum / cpuCnt : null,
    cpuTop,
    memSumMb: memCnt ? memSum : null,
    memTop,
    diskMax: diskTop ? diskTop.value : null,
    diskTop
  };
}

/** 资源热点：在线且该维度有值的主机，按值降序取前 limit 台。
 *  Array.prototype.sort 是稳定排序，并列时保持输入的 pod 升序。 */
export function topBy(
  rows: readonly HostSummary[],
  metric: WallMetric,
  limit = 10
): RankRow[] {
  return rows
    .filter(r => r.online && numOf(r[metric]) !== null)
    .map(r => ({ pod: r.pod, value: r[metric] as number }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

export type GroupRow = {
  name: string;
  total: number;
  online: number;
  cpuAvg: number | null;
  memSumMb: number | null;
};

/** 分组的累加中间态：均值要等全部成员到齐再算，中途不能往「均值」里加值 */
type GroupAcc = {
  name: string;
  total: number;
  online: number;
  cpuSum: number;
  cpuCnt: number;
  memSum: number;
  memCnt: number;
};

const toGroupRow = (g: GroupAcc): GroupRow => ({
  name: g.name,
  total: g.total,
  online: g.online,
  cpuAvg: g.cpuCnt ? g.cpuSum / g.cpuCnt : null,
  memSumMb: g.memCnt ? g.memSum : null
});

/** 按分组聚合（CPU 均值与内存已用合计只算在线主机）：台数降序取前 limit 行，
 *  其余合并成一行「其他」；分组数不足时 rest 为 null。 */
export function byGroup(
  rows: readonly HostSummary[],
  limit = 6
): { rows: GroupRow[]; rest: GroupRow | null } {
  const map = new Map<string, GroupAcc>();
  for (const r of rows) {
    const name = groupName(r);
    let g = map.get(name);
    if (!g) {
      g = {
        name,
        total: 0,
        online: 0,
        cpuSum: 0,
        cpuCnt: 0,
        memSum: 0,
        memCnt: 0
      };
      map.set(name, g);
    }
    g.total += 1;
    if (!r.online) continue;
    g.online += 1;
    const cpu = numOf(r.cpu);
    if (cpu !== null) {
      g.cpuSum += cpu;
      g.cpuCnt += 1;
    }
    const mem = numOf(r.mem_mb);
    if (mem !== null) {
      g.memSum += mem;
      g.memCnt += 1;
    }
  }
  const all = [...map.values()].sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name, "zh-CN")
  );
  if (all.length <= limit) return { rows: all.map(toGroupRow), rest: null };
  const rest = all.slice(limit).reduce<GroupAcc>(
    (acc, g) => ({
      name: REST_GROUP,
      total: acc.total + g.total,
      online: acc.online + g.online,
      cpuSum: acc.cpuSum + g.cpuSum,
      cpuCnt: acc.cpuCnt + g.cpuCnt,
      memSum: acc.memSum + g.memSum,
      memCnt: acc.memCnt + g.memCnt
    }),
    {
      name: REST_GROUP,
      total: 0,
      online: 0,
      cpuSum: 0,
      cpuCnt: 0,
      memSum: 0,
      memCnt: 0
    }
  );
  return {
    rows: [...all.slice(0, limit).map(toGroupRow), toGroupRow(rest)],
    rest: toGroupRow(rest)
  };
}

export type HostTypeCount = { name: string; count: number };

/** 主机类型构成（容器 / 虚拟机 / 物理机 / 未知），台数降序 */
export function byHostType(rows: readonly HostSummary[]): HostTypeCount[] {
  const map = new Map<string, number>();
  for (const r of rows) {
    const name = HOST_TYPE_LABEL[r.host_type] || UNKNOWN_TYPE;
    map.set(name, (map.get(name) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

// ---- KPI ----

export type FleetKpi = {
  total: number | null;
  online: number | null;
  offline: number | null;
  /** 离线里处于自更新窗口的台数 */
  updating: number | null;
  alerts: number | null;
  alertTop: string | null;
  outdated: number | null;
  /** 待分发的 Agent 版本；空串 = 还没上传过版本；null = 没读到 */
  agentVer: string | null;
  upgradesInFlight: number | null;
  upgradesDone: number | null;
  /** 升级失败 + 超时（升级台账里两类都是没升成） */
  upgradesFailed: number | null;
  groups: number | null;
  biggestGroup: string | null;
  biggestGroupCount: number | null;
  hostTypes: HostTypeCount[] | null;
};

/** KPI 带的读数。两个来源各自记账：哪一路没读到，它负责的读数就是 null。
 *  在线数取列表接口的宽限口径（与主机总览一致），不用 stats.hosts.online
 *  ——那是裸 online 列，有僵尸在线主机时两边数字会打架。 */
export function fleetKpi(
  hosts: HostListResult | null,
  stats: StatsResult | null
): FleetKpi {
  const items = hosts?.items ?? null;
  const total = items ? items.length : null;
  const online = hosts ? hosts.online : null;
  const biggest = items?.length ? byGroup(items, 1).rows[0] : null;
  return {
    total,
    online,
    offline:
      total === null || online === null ? null : Math.max(0, total - online),
    updating: items
      ? items.filter(r => !r.online && r.status_reason === "updating").length
      : null,
    alerts: hosts ? hosts.alerts : null,
    alertTop: items ? alertTopOf(items) : null,
    outdated: hosts ? hosts.outdated : null,
    agentVer: stats ? (stats.agent_latest_ver ?? "") : null,
    upgradesInFlight: stats ? (stats.updates?.in_flight ?? null) : null,
    upgradesDone: stats ? (stats.updates?.done ?? null) : null,
    upgradesFailed: stats
      ? (stats.updates?.failed ?? 0) + (stats.updates?.timeout ?? 0)
      : null,
    groups: items ? groupNames(items).length : null,
    biggestGroup: biggest ? biggest.name : null,
    biggestGroupCount: biggest ? biggest.total : null,
    hostTypes: items ? byHostType(items) : null
  };
}

/** KPI 带的一格：value 为 null 时界面显「—」（这一路没读到） */
export type KpiItem = {
  key: string;
  label: string;
  value: number | null;
  /** 小数位（默认 0） */
  digits?: number;
  /** 跟在大数字后面的单位 */
  unit?: string;
  /** 大数字下面的一行说明 */
  sub: string;
  /** warn = 琥珀（有待办）、alert = 红（有告警）；空串是常态 */
  tone: "" | "warn" | "alert";
};

/** KPI 带七格：台数、在线、离线、磁盘告警、待升级、升级在途、分组数。
 *  资源三读数不在这里——它们在左栏「机队资源水位」面板，各有极值主机注解。 */
export function kpiItems(kpi: FleetKpi): KpiItem[] {
  const rate =
    kpi.online !== null && kpi.total
      ? Math.round((kpi.online / kpi.total) * 1000) / 10
      : null;
  return [
    {
      key: "total",
      label: "主机总数",
      value: kpi.total,
      sub: kpi.hostTypes?.map(t => `${t.name} ${t.count}`).join("、") ?? "",
      tone: ""
    },
    {
      key: "online",
      label: "在线",
      value: kpi.online,
      sub: rate === null ? "" : `在线率 ${numText(rate)}%`,
      tone: ""
    },
    {
      key: "offline",
      label: "离线",
      value: kpi.offline,
      sub: kpi.updating ? `其中更新中 ${kpi.updating} 台` : "",
      tone: kpi.offline ? "warn" : ""
    },
    {
      key: "alerts",
      label: "磁盘告警",
      value: kpi.alerts,
      sub: kpi.alertTop ? `${kpi.alertTop} 最满` : `阈值 ${DISK_ALERT_PCT}%`,
      tone: kpi.alerts ? "alert" : ""
    },
    {
      key: "outdated",
      label: "待升级",
      value: kpi.outdated,
      sub:
        kpi.agentVer === null
          ? ""
          : kpi.agentVer
            ? `当前 ${kpi.agentVer}`
            : "尚未上传版本",
      tone: kpi.outdated ? "warn" : ""
    },
    {
      key: "inflight",
      label: "升级在途",
      value: kpi.upgradesInFlight,
      sub:
        kpi.upgradesDone === null
          ? ""
          : `已完成 ${kpi.upgradesDone}，失败 ${kpi.upgradesFailed}`,
      tone: kpi.upgradesInFlight ? "warn" : ""
    },
    {
      key: "groups",
      label: "分组数",
      value: kpi.groups,
      sub:
        kpi.biggestGroup && kpi.biggestGroupCount !== null
          ? `最大 ${kpi.biggestGroup} ${kpi.biggestGroupCount} 台`
          : "",
      tone: ""
    }
  ];
}

/** 内存合计读数的数值与单位：过 1TB 换单位，不让 GB 一路涨到四位数 */
export function memReadout(mb: number | null): {
  value: number | null;
  unit: string;
} {
  if (mb === null) return { value: null, unit: "GB" };
  return mb < GB * GB
    ? { value: mb / GB, unit: "GB" }
    : { value: mb / (GB * GB), unit: "TB" };
}

/** 磁盘使用率最高的告警主机名；没有告警主机回 null */
function alertTopOf(items: readonly HostSummary[]): string | null {
  let top: RankRow | null = null;
  for (const r of items) {
    const v = numOf(r.disk_pct);
    if (r.disk_alert && v !== null && (!top || v > top.value)) {
      top = { pod: r.pod, value: v };
    }
  }
  return top ? top.pod : null;
}

// ---- 机队滚动趋势 ----

export type FleetSample = {
  ts: number;
  cpuAvg: number | null;
  memSumMb: number | null;
  /** 磁盘使用率峰值（机队里最满的那个挂载点）。第一版采样没有这一项，
   *  所以是可选的：旧缓冲里的点画出来是断线，不是 0。 */
  diskMax?: number | null;
};

export const SAMPLE_CAP = 360;

/** 追加一个采样点。同一秒内的重复采样（手动刷新撞上轮询）只留最新一条；
 *  超过 cap 时丢弃最旧的——缓冲是定长的，挂机几天也不会无限长。 */
export function pushSample(
  buf: readonly FleetSample[],
  s: FleetSample,
  cap = SAMPLE_CAP
): FleetSample[] {
  const last = buf[buf.length - 1];
  const base = last && last.ts === s.ts ? buf.slice(0, -1) : buf.slice();
  base.push(s);
  return base.length > cap ? base.slice(base.length - cap) : base;
}

export function fleetSample(
  rows: readonly HostSummary[],
  ts: number
): FleetSample {
  const lv = fleetLevels(rows);
  return {
    ts,
    cpuAvg: lv.cpuAvg,
    memSumMb: lv.memSumMb,
    diskMax: lv.diskMax
  };
}

// ---- 单机视图 ----

export type HostMemView = {
  pct: number | null;
  usedMb: number | null;
  totalMb: number | null;
  availMb: number | null;
  swapPct: number | null;
  swapUsedMb: number | null;
  swapTotalMb: number | null;
};

type Metrics = Record<string, any> | null | undefined;

/** 内存读数。采集器没给百分比但给了已用与总量时按定义推导（已用 ÷ 总量），
 *  这不是编数据；三样都没有就都是 null。 */
export function hostMem(metrics: Metrics): HostMemView {
  const m = metrics || {};
  const usedMb = numOf(m.mem_mb);
  const totalMb = numOf(m.mem_total_mb);
  let pct = numOf(m.mem_pct);
  if (pct === null && usedMb !== null && totalMb !== null && totalMb > 0) {
    pct = (usedMb / totalMb) * 100;
  }
  return {
    pct,
    usedMb,
    totalMb,
    availMb: numOf(m.mem_avail_mb),
    swapPct: numOf(m.swap_pct),
    swapUsedMb: numOf(m.swap_used_mb),
    swapTotalMb: numOf(m.swap_total_mb)
  };
}

/** 负载字符串 "0.12 0.34 0.56"（1/5/15 分钟）→ 三个数；坏值回 null。
 *  用正则取数而不是 split：空白串 split 出来的空串经 Number() 会变成 0，
 *  把「没有负载数据」谎报成「负载为 0」。 */
export function parseLoad(raw: unknown): number[] | null {
  if (typeof raw !== "string") return null;
  const parts = raw.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g);
  return parts ? parts.map(Number) : null;
}

export type LoadView = {
  loads: number[] | null;
  cores: number | null;
  /** load1 ÷ 逻辑核数：超过 1 表示有进程在排队 */
  ratio: number | null;
  perCore: number[];
};

export function loadView(metrics: Metrics): LoadView {
  const m = metrics || {};
  const loads = parseLoad(m.load);
  const cores = numOf(m.cpu_cores);
  const perCore = Array.isArray(m.cpu_per_core)
    ? m.cpu_per_core.map(numOf).filter((n): n is number => n !== null)
    : [];
  return {
    loads,
    cores,
    ratio: loads && cores !== null && cores > 0 ? loads[0] / cores : null,
    perCore
  };
}

export type NetSum = { recvMb: number | null; sentMb: number | null };

/** 各网卡吞吐合计（MB/s）；一张网卡都没读到就是 null */
export function sumNet(net: unknown): NetSum {
  if (!net || typeof net !== "object") return { recvMb: null, sentMb: null };
  let recv: number | null = null;
  let sent: number | null = null;
  for (const v of Object.values(net as Record<string, any>)) {
    const r = numOf(v?.recv_mb);
    const s = numOf(v?.sent_mb);
    if (r !== null) recv = recv === null ? r : recv + r;
    if (s !== null) sent = sent === null ? s : sent + s;
  }
  return { recvMb: recv, sentMb: sent };
}

export type DiskRow = {
  mount: string;
  totalMb: number | null;
  usedMb: number | null;
  pct: number | null;
};

/** 各挂载点使用率，最满的在前 */
export function diskRows(metrics: Metrics): DiskRow[] {
  const d = metrics?.disks;
  if (!d || typeof d !== "object") return [];
  return Object.entries(d as Record<string, any>)
    .map(([mount, v]) => ({
      mount,
      totalMb: numOf(v?.total_mb),
      usedMb: numOf(v?.used_mb),
      pct: numOf(v?.pct)
    }))
    .sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
}

export type ProcRow = {
  pid: number | null;
  name: string;
  user: string;
  cpu: number | null;
  memMb: number | null;
};

/** 进程 Top N（采集器已按 CPU 降序给 procs_top，这里只做取值与截断） */
export function procRows(metrics: Metrics, limit = 5): ProcRow[] {
  const list = metrics?.procs_top;
  if (!Array.isArray(list)) return [];
  return list.slice(0, limit).map((p: any) => ({
    pid: numOf(p?.pid),
    name: typeof p?.name === "string" ? p.name : "-",
    user: typeof p?.user === "string" ? p.user : "-",
    cpu: numOf(p?.cpu),
    memMb: numOf(p?.mem_mb)
  }));
}

// ---- 轮播与格式化 ----

/** 轮播的下一台：在线主机（pod 升序）里当前主机的下一台；
 *  当前主机不在列表里（刚离线了）则从第一台开始；列表为空回 null。 */
export function nextPod(
  pods: readonly string[],
  cur: string | null
): string | null {
  if (!pods.length) return null;
  const i = cur === null ? -1 : pods.indexOf(cur);
  return pods[(i + 1) % pods.length];
}

/** 容量读数：MB 自动进位到 GB / TB（两位以内小数） */
export function capText(mb: number | null): string {
  if (mb === null) return "—";
  if (mb < GB) return `${Math.round(mb)} MB`;
  if (mb < GB * GB) return `${(mb / GB).toFixed(1)} GB`;
  return `${(mb / (GB * GB)).toFixed(2)} TB`;
}

/** 缺值统一记「—」（长破折号）：utils/kk 的 numText / pctText / durText 对缺值
 *  回 "-"（主应用表格口径），大屏这边统一换成长破折号——同一个读者看同一屏，
 *  不许一行里混着两种横线。 */
export const dash = (s: string): string => (s === "-" ? "—" : s);

const intFmt = new Intl.NumberFormat("zh-CN");

/** 台数 / 行数读数：千分位分隔；没读到显「—」 */
export function intText(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : intFmt.format(n);
}
