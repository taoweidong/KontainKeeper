/** 数据大屏纯计算层的回归锁（views/screen/utils/aggregate.ts）。
 *
 *  这一层没有 DOM、没有请求，全部口径在这里钉死：
 *  - 分箱边界（恰好 85% 落告警档、恰好 10% 落第二档、1024MB 落 1~2GB 档）；
 *  - 格子状态优先级：离线 > 磁盘告警 > 水位色阶，在线但没数据画「无数据」；
 *  - 机队水位与热点只算在线主机，null 不计入（没读到不补 0，QR-W16）；
 *  - 布局不溢出、缓冲定长、坏值不渲染成字面 NaN（QR29-W5）。
 */
import { describe, expect, it } from "vitest";
import type { HostListResult, HostSummary } from "@/api/containers";
import type { StatsResult } from "@/api/system";
import { DISK_ALERT_PCT } from "@/utils/kk";

import {
  MAX_CELL,
  METRIC_BINS,
  SAMPLE_CAP,
  UNGROUPED,
  REST_GROUP,
  UNKNOWN_TYPE,
  binIndex,
  byGroup,
  byHostType,
  capText,
  dash,
  diskRows,
  filterHosts,
  fleetKpi,
  fleetLevels,
  fleetSample,
  groupName,
  groupNames,
  histogram,
  hostMem,
  kpiItems,
  loadView,
  matrixLayout,
  memReadout,
  nextPod,
  parseLoad,
  procRows,
  pushSample,
  sumNet,
  topBy,
  wallCell,
  wallTitle,
  type KpiItem
} from "./aggregate";

const host = (over: Partial<HostSummary> = {}): HostSummary =>
  ({
    pod: "h1",
    image: "",
    agent_ver: "0.1.0",
    latest_agent_ver: "",
    agent_outdated: false,
    online: true,
    age_sec: 5,
    cpu: 0,
    mem_mb: 0,
    disk_pct: 0,
    disk_alert: false,
    status_reason: "",
    host_type: "container",
    os_name: "",
    ip: "",
    group_name: "",
    proto_ver: 4,
    docker_total: 0,
    docker_running: 0,
    docker_unhealthy: 0,
    caps: {},
    ...over
  }) as HostSummary;

const list = (
  items: HostSummary[],
  over: Partial<HostListResult> = {}
): HostListResult => ({
  items,
  total: items.length,
  online: items.filter(i => i.online).length,
  alerts: items.filter(i => i.disk_alert).length,
  latest_agent_ver: "",
  outdated: items.filter(i => i.agent_outdated).length,
  ...over
});

describe("binIndex：分箱边界（左闭右开）", () => {
  it("CPU 恰好 10% 落第二档、恰好 30% 落第三档", () => {
    expect(binIndex(9.99, METRIC_BINS.cpu)).toBe(0);
    expect(binIndex(10, METRIC_BINS.cpu)).toBe(1);
    expect(binIndex(30, METRIC_BINS.cpu)).toBe(2);
    expect(binIndex(100, METRIC_BINS.cpu)).toBe(5);
  });

  it("磁盘恰好 85% 落告警档，且该档起点就是全站告警口径 DISK_ALERT_PCT", () => {
    expect(METRIC_BINS.disk_pct[4].min).toBe(DISK_ALERT_PCT);
    expect(binIndex(84.9, METRIC_BINS.disk_pct)).toBe(3);
    expect(binIndex(85, METRIC_BINS.disk_pct)).toBe(4);
    expect(binIndex(95, METRIC_BINS.disk_pct)).toBe(5);
  });

  it("内存 1024MB 落 1~2GB 档、16384MB 落末档", () => {
    expect(binIndex(1023, METRIC_BINS.mem_mb)).toBe(0);
    expect(binIndex(1024, METRIC_BINS.mem_mb)).toBe(1);
    expect(binIndex(16384, METRIC_BINS.mem_mb)).toBe(5);
  });

  it("没数据回 -1：null / undefined / NaN / 字符串都不许混进任何一档", () => {
    for (const v of [null, undefined, Number.NaN, "42", {}]) {
      expect(binIndex(v, METRIC_BINS.cpu)).toBe(-1);
    }
  });

  it("越界值不丢格：负值夹进第一档，超过 100% 的坏值落末档", () => {
    expect(binIndex(-3, METRIC_BINS.cpu)).toBe(0);
    expect(binIndex(120, METRIC_BINS.cpu)).toBe(5);
  });
});

describe("histogram：各档台数", () => {
  it("null 不计入任何一档，各档之和等于有效值个数", () => {
    const bins = METRIC_BINS.cpu;
    const counts = histogram([5, 15, 25, 95, null, Number.NaN, 45], bins);
    expect(counts).toEqual([1, 2, 1, 0, 0, 1]);
    expect(counts.reduce((s, n) => s + n, 0)).toBe(5);
  });
});

describe("wallCell：格子状态优先级", () => {
  it("离线优先于一切：离线 + 告警 + 高水位 仍是空心", () => {
    const row = host({
      online: false,
      disk_alert: true,
      disk_pct: 99,
      cpu: 99
    });
    expect(wallCell(row, "cpu")).toEqual({ pod: "h1", tone: "off", level: -1 });
  });

  it("磁盘告警优先于水位色阶，任何维度下都显示", () => {
    const row = host({ disk_alert: true, disk_pct: 91, cpu: 42, mem_mb: 512 });
    for (const m of ["cpu", "mem_mb", "disk_pct"] as const) {
      expect(wallCell(row, m).tone).toBe("alert");
    }
  });

  it("在线但没有该维度的值画「无数据」，不混进色阶", () => {
    expect(wallCell(host({ cpu: null }), "cpu")).toEqual({
      pod: "h1",
      tone: "na",
      level: -1
    });
    // 同一台主机的内存有值，内存维度照常上色
    expect(wallCell(host({ cpu: null, mem_mb: 3000 }), "mem_mb")).toEqual({
      pod: "h1",
      tone: "live",
      level: 2
    });
  });

  it("正常上色：档位下标与分箱表一致", () => {
    expect(wallCell(host({ cpu: 42 }), "cpu").level).toBe(2);
    expect(wallCell(host({ disk_pct: 70 }), "disk_pct").level).toBe(3);
  });
});

describe("filterHosts / groupNames：热力墙筛选", () => {
  const rows = [
    host({ pod: "a", group_name: "组A" }),
    host({ pod: "b", group_name: "组A", online: false }),
    host({ pod: "c", group_name: "", disk_alert: true }),
    host({ pod: "d", group_name: "组B" })
  ];

  it("状态筛选四种口径", () => {
    expect(filterHosts(rows, "all", null).map(r => r.pod)).toEqual([
      "a",
      "b",
      "c",
      "d"
    ]);
    expect(filterHosts(rows, "online", null).map(r => r.pod)).toEqual([
      "a",
      "c",
      "d"
    ]);
    expect(filterHosts(rows, "offline", null).map(r => r.pod)).toEqual(["b"]);
    expect(filterHosts(rows, "alert", null).map(r => r.pod)).toEqual(["c"]);
  });

  it("分组筛选与状态筛选叠加；null 表示不按分组筛", () => {
    expect(filterHosts(rows, "online", "组A").map(r => r.pod)).toEqual(["a"]);
    expect(filterHosts(rows, "all", null)).toHaveLength(4);
  });

  it("没上报分组的主机归「未分组」，可以按它筛出来", () => {
    expect(groupName(rows[2])).toBe(UNGROUPED);
    expect(filterHosts(rows, "all", UNGROUPED).map(r => r.pod)).toEqual(["c"]);
    expect(groupNames(rows)).toEqual(["未分组", "组A", "组B"]);
  });
});

describe("matrixLayout：格子铺满不溢出", () => {
  const gap = 4;
  const fits = (n: number, w: number, h: number) => {
    const { cols, rows, size } = matrixLayout(n, w, h, gap);
    if (n <= 0) return cols === 0 && rows === 0 && size === 0;
    return (
      cols * rows >= n &&
      cols * size + (cols - 1) * gap <= w &&
      rows * size + (rows - 1) * gap <= h &&
      size > 0
    );
  };

  it("500 台在热力墙区域（928×452）约 24px 一格、铺满不滚动", () => {
    expect(matrixLayout(500, 928, 452, gap)).toEqual({
      cols: 33,
      rows: 16,
      size: 24
    });
  });

  it("1 台与 500 台、宽矮与窄高容器都不溢出", () => {
    for (const [n, w, h] of [
      [1, 928, 452],
      [2, 928, 452],
      [7, 300, 120],
      [50, 928, 452],
      [500, 928, 452],
      [500, 452, 928],
      [1000, 928, 452]
    ] as const) {
      expect(fits(n, w, h), `${n} 台 in ${w}×${h}`).toBe(true);
    }
  });

  it("几台主机时边长封顶 MAX_CELL，不让方块撑成一百多像素", () => {
    const { cols, rows, size } = matrixLayout(3, 928, 452, gap);
    expect(size).toBe(MAX_CELL);
    expect(cols).toBe(3);
    expect(rows).toBe(1);
  });

  it("没有主机或容器还没量到时回全 0（界面据此画空态）", () => {
    expect(matrixLayout(0, 928, 452)).toEqual({ cols: 0, rows: 0, size: 0 });
    expect(matrixLayout(5, 0, 0)).toEqual({ cols: 0, rows: 0, size: 0 });
  });
});

describe("wallTitle：格子悬浮文案", () => {
  it("主机名 + 三项指标 + 状态与最近心跳", () => {
    const text = wallTitle(
      host({ pod: "pod-a", cpu: 42.3, mem_mb: 1500, disk_pct: 60, age_sec: 12 })
    );
    expect(text.split("\n")).toEqual([
      "pod-a",
      "CPU 42.3%",
      "内存已用 1.5 GB",
      "磁盘 60.0%",
      "在线 12 秒前"
    ]);
  });

  it("离线主机不报「最近心跳」；更新中的离线说「更新中」；缺值是长破折号", () => {
    expect(wallTitle(host({ online: false, cpu: null }))).not.toContain("前");
    expect(
      wallTitle(host({ online: false, status_reason: "updating" }))
    ).toContain("更新中");
    expect(wallTitle(host({ online: false, cpu: null }))).toContain("CPU —");
  });
});

describe("fleetLevels：机队水位只算在线主机", () => {
  it("离线主机的高值不拉高当前水位，也不占极值主机", () => {
    const lv = fleetLevels([
      host({ pod: "a", cpu: 40, mem_mb: 1024, disk_pct: 50 }),
      host({ pod: "z", cpu: 99, mem_mb: 16384, disk_pct: 97, online: false })
    ]);
    expect(lv.n).toBe(1);
    expect(lv.cpuAvg).toBe(40);
    expect(lv.memSumMb).toBe(1024);
    expect(lv.diskMax).toBe(50);
    expect(lv.cpuTop?.pod).toBe("a");
  });

  it("null 不计入均值（没读到不是 0）：[10, null, 30] 均值是 20", () => {
    expect(
      fleetLevels([host({ cpu: 10 }), host({ cpu: null }), host({ cpu: 30 })])
        .cpuAvg
    ).toBe(20);
  });

  it("全是 null 或空列表时读数是 null，不是 0", () => {
    const none = {
      cpu: null,
      mem_mb: null,
      // 列表行的 disk_pct 类型是非空 number，但坏帧/老 Agent 实际可能缺失
      disk_pct: null as unknown as number
    };
    expect(fleetLevels([host(none)])).toMatchObject({
      cpuAvg: null,
      memSumMb: null,
      diskTop: null
    });
    expect(fleetLevels([])).toEqual({
      n: 0,
      cpuAvg: null,
      cpuTop: null,
      memSumMb: null,
      memTop: null,
      diskMax: null,
      diskTop: null
    });
  });

  it("极值并列时取先出现的主机（输入按 pod 升序，结果稳定）", () => {
    const lv = fleetLevels([
      host({ pod: "a", cpu: 70 }),
      host({ pod: "b", cpu: 70 })
    ]);
    expect(lv.cpuTop?.pod).toBe("a");
    expect(lv.cpuAvg).toBe(70);
  });
});

describe("topBy：资源热点", () => {
  const rows = [
    host({ pod: "a", cpu: 10 }),
    host({ pod: "b", cpu: 90 }),
    host({ pod: "c", cpu: 50 }),
    host({ pod: "d", cpu: 99, online: false }),
    host({ pod: "e", cpu: null }),
    host({ pod: "f", cpu: 90 })
  ];

  it("按值降序，离线与没数据的主机不进榜", () => {
    expect(topBy(rows, "cpu")).toEqual([
      { pod: "b", value: 90 },
      { pod: "f", value: 90 },
      { pod: "c", value: 50 },
      { pod: "a", value: 10 }
    ]);
  });

  it("limit 截断；并列保持 pod 升序", () => {
    expect(topBy(rows, "cpu", 2).map(r => r.pod)).toEqual(["b", "f"]);
  });
});

describe("byGroup：分组聚合", () => {
  it("均值等成员到齐再算（10 与 30 的均值是 20，不是 40）", () => {
    const { rows, rest } = byGroup([
      host({ pod: "a", group_name: "组A", cpu: 10, mem_mb: 1024 }),
      host({ pod: "b", group_name: "组A", cpu: 30, mem_mb: 3072 })
    ]);
    expect(rest).toBeNull();
    expect(rows).toEqual([
      {
        name: "组A",
        total: 2,
        online: 2,
        cpuAvg: 20,
        memSumMb: 4096
      }
    ]);
  });

  it("离线主机计入台数，不计入在线数、CPU 均值与内存合计", () => {
    const [{ rows }] = [
      byGroup([
        host({ pod: "a", group_name: "组A", cpu: 40, mem_mb: 1024 }),
        host({
          pod: "b",
          group_name: "组A",
          cpu: 99,
          mem_mb: 8192,
          online: false
        })
      ])
    ];
    expect(rows[0]).toMatchObject({
      total: 2,
      online: 1,
      cpuAvg: 40,
      memSumMb: 1024
    });
  });

  it("没上报分组的主机归「未分组」", () => {
    expect(byGroup([host({ group_name: "" })]).rows[0].name).toBe(UNGROUPED);
  });

  it("超过 limit 的分组合并成「其他」，合并后的均值按全部成员重算", () => {
    const rows = [
      host({ pod: "a", group_name: "g1", cpu: 10 }),
      host({ pod: "b", group_name: "g2", cpu: 30 }),
      host({ pod: "c", group_name: "g3", cpu: 50 })
    ];
    const { rows: out, rest } = byGroup(rows, 1);
    expect(out.map(r => r.name)).toEqual(["g1", REST_GROUP]);
    expect(rest).toEqual({
      name: REST_GROUP,
      total: 2,
      online: 2,
      cpuAvg: 40,
      memSumMb: 0
    });
  });

  it("按台数降序，并列按名称升序", () => {
    const { rows } = byGroup([
      host({ pod: "a", group_name: "乙" }),
      host({ pod: "b", group_name: "甲" }),
      host({ pod: "c", group_name: "甲" })
    ]);
    expect(rows.map(r => r.name)).toEqual(["甲", "乙"]);
  });
});

describe("byHostType：类型构成", () => {
  it("三类各归其位，没上报的归「未知」，台数降序", () => {
    expect(
      byHostType([
        host({ host_type: "container" }),
        host({ host_type: "" }),
        host({ host_type: "vm" }),
        host({ host_type: "container" })
      ])
    ).toEqual([
      { name: "容器", count: 2 },
      { name: UNKNOWN_TYPE, count: 1 },
      { name: "虚拟机", count: 1 }
    ]);
  });
});

describe("fleetKpi：KPI 读数", () => {
  const stats: StatsResult = {
    ok: true,
    uptime_sec: 100,
    hosts: { total: 99, online: 999 },
    commands: {},
    storage: { heartbeats: 1, hourly: 2 },
    broker: { connected: true, stats: null, last_msg_age_sec: 1 },
    agent_latest_ver: "v1.2.3",
    agents_outdated: 2,
    updates: { in_flight: 3, done: 4, failed: 0, timeout: 0 }
  };

  it("在线数取列表接口的宽限口径，不用 stats.hosts.online（裸列）", () => {
    const kpi = fleetKpi(
      list([
        host({ pod: "a" }),
        host({ pod: "b" }),
        host({ pod: "c", online: false })
      ]),
      stats
    );
    expect(kpi.online).toBe(2);
    expect(kpi.total).toBe(3);
    expect(kpi.offline).toBe(1);
  });

  it("离线夹住下界：在线数超过总数时不渲染负数台", () => {
    const kpi = fleetKpi(list([host()], { online: 5 }), null);
    expect(kpi.offline).toBe(0);
  });

  it("更新中的离线主机单独计数；告警最高主机取告警里磁盘最满的", () => {
    const kpi = fleetKpi(
      list([
        host({ pod: "a", online: false, status_reason: "updating" }),
        host({ pod: "b", online: false, status_reason: "" }),
        host({ pod: "c", disk_alert: true, disk_pct: 88 }),
        host({ pod: "d", disk_alert: true, disk_pct: 96 }),
        host({ pod: "e", disk_pct: 99, disk_alert: false })
      ]),
      null
    );
    expect(kpi.updating).toBe(1);
    expect(kpi.alertTop).toBe("d");
  });

  it("任一来源没读到，它负责的读数就是 null（不补 0）", () => {
    const noHosts = fleetKpi(null, stats);
    expect(noHosts.total).toBeNull();
    expect(noHosts.online).toBeNull();
    expect(noHosts.offline).toBeNull();
    expect(noHosts.alerts).toBeNull();
    expect(noHosts.agentVer).toBe("v1.2.3");

    const noStats = fleetKpi(list([host()]), null);
    expect(noStats.agentVer).toBeNull();
    expect(noStats.upgradesInFlight).toBeNull();
    expect(noStats.total).toBe(1);
  });

  it("还没上传过版本时 agentVer 是空串（与「没读到」的 null 分开）", () => {
    const s: StatsResult = { ...stats, agent_latest_ver: "" };
    expect(fleetKpi(list([host()]), s).agentVer).toBe("");
  });

  it("分组数与最大分组（带台数）", () => {
    const kpi = fleetKpi(
      list([
        host({ pod: "a", group_name: "组A" }),
        host({ pod: "b", group_name: "组A" }),
        host({ pod: "c", group_name: "组B" })
      ]),
      stats
    );
    expect(kpi.groups).toBe(2);
    expect(kpi.biggestGroup).toBe("组A");
    expect(kpi.biggestGroupCount).toBe(2);
  });

  it("升级台账：在途 / 已完成各取各的，失败 = 失败 + 超时", () => {
    const kpi = fleetKpi(list([host()]), stats);
    expect(kpi.upgradesInFlight).toBe(3);
    expect(kpi.upgradesDone).toBe(4);
    expect(kpi.upgradesFailed).toBe(0);
    const s: StatsResult = {
      ...stats,
      updates: { in_flight: 1, done: 9, failed: 2, timeout: 3 }
    };
    expect(fleetKpi(list([host()]), s).upgradesFailed).toBe(5);
  });
});

describe("kpiItems：KPI 带七格", () => {
  const stats: StatsResult = {
    ok: true,
    uptime_sec: 100,
    hosts: { total: 0, online: 0 },
    commands: {},
    storage: { heartbeats: 1, hourly: 2 },
    broker: { connected: true, stats: null, last_msg_age_sec: 1 },
    agent_latest_ver: "v1.2.3",
    agents_outdated: 2,
    updates: { in_flight: 3, done: 4, failed: 1, timeout: 1 }
  };
  const by = (items: KpiItem[]) =>
    Object.fromEntries(items.map(i => [i.key, i]));

  it("恒为七格、顺序固定；没读到的读数是 null（界面显「—」），不是 0", () => {
    const items = kpiItems(fleetKpi(null, null));
    expect(items.map(i => i.key)).toEqual([
      "total",
      "online",
      "offline",
      "alerts",
      "outdated",
      "inflight",
      "groups"
    ]);
    for (const i of items) {
      expect(i.value).toBeNull();
      expect(i.tone).toBe("");
    }
    // 说明行只写不依赖数据的常量（告警阈值），其余留空不编文案
    expect(items.filter(i => i.sub !== "").map(i => i.key)).toEqual(["alerts"]);
    expect(by(items).alerts.sub).toBe(`阈值 ${DISK_ALERT_PCT}%`);
  });

  it("离线 / 告警 / 待升级 / 在途非零时才着色，为零与没读到都不着色", () => {
    const calm = by(kpiItems(fleetKpi(list([host()]), stats)));
    expect(calm.offline.tone).toBe("");
    expect(calm.alerts.tone).toBe("");
    expect(calm.outdated.tone).toBe("");

    const busy = by(
      kpiItems(
        fleetKpi(
          list(
            [
              host({ pod: "a", online: false, agent_outdated: true }),
              host({ pod: "b", disk_alert: true, disk_pct: 90 })
            ],
            { outdated: 1 }
          ),
          stats
        )
      )
    );
    expect(busy.offline.tone).toBe("warn");
    expect(busy.alerts.tone).toBe("alert");
    expect(busy.outdated.tone).toBe("warn");
    expect(busy.inflight.tone).toBe("warn");
    expect(busy.inflight.value).toBe(3);
    expect(busy.inflight.sub).toBe("已完成 4，失败 2");
  });

  it("说明行：在线率一位小数、类型构成、更新中台数、最满的告警主机", () => {
    const items = by(
      kpiItems(
        fleetKpi(
          list(
            [
              host({ pod: "a", host_type: "vm" }),
              host({ pod: "b", online: false, status_reason: "updating" }),
              host({ pod: "c", disk_alert: true, disk_pct: 91 }),
              host({ pod: "d", disk_alert: true, disk_pct: 97 })
            ],
            { alerts: 2 }
          ),
          stats
        )
      )
    );
    expect(items.online.sub).toBe("在线率 75.0%");
    expect(items.offline.sub).toBe("其中更新中 1 台");
    expect(items.total.sub).toBe("容器 3、虚拟机 1");
    expect(items.alerts.sub).toBe("d 最满");
    // 没有告警主机时说明行写阈值，不是空话
    expect(by(kpiItems(fleetKpi(list([host()]), stats))).alerts.sub).toBe(
      `阈值 ${DISK_ALERT_PCT}%`
    );
  });

  it("待升级的说明行把「尚无版本」「有版本」「没读到」分开说", () => {
    expect(by(kpiItems(fleetKpi(list([host()]), stats))).outdated.sub).toBe(
      "当前 v1.2.3"
    );
    const none: StatsResult = { ...stats, agent_latest_ver: "" };
    expect(by(kpiItems(fleetKpi(list([host()]), none))).outdated.sub).toBe(
      "尚未上传版本"
    );
    expect(by(kpiItems(fleetKpi(list([host()]), null))).outdated.sub).toBe("");
  });
});

describe("memReadout：内存合计的数值与单位", () => {
  it("1TB 以内用 GB，过 1TB 换 TB；没读到数值为 null", () => {
    expect(memReadout(2048)).toEqual({ value: 2, unit: "GB" });
    expect(memReadout(1024 * 1024)).toEqual({ value: 1, unit: "TB" });
    expect(memReadout(null)).toEqual({ value: null, unit: "GB" });
  });
});

describe("pushSample / fleetSample：滚动趋势缓冲", () => {
  it("超过上限丢最旧，缓冲定长（挂机几天不会无限长）", () => {
    let buf: { ts: number; cpuAvg: number; memSumMb: number }[] = [];
    for (let i = 0; i < SAMPLE_CAP + 20; i++) {
      buf = pushSample(buf, { ts: i, cpuAvg: i, memSumMb: null });
    }
    expect(buf).toHaveLength(SAMPLE_CAP);
    expect(buf[0].ts).toBe(20);
    expect(buf[buf.length - 1].ts).toBe(SAMPLE_CAP + 19);
  });

  it("同一秒内重复采样只留最新一条", () => {
    const a = { ts: 100, cpuAvg: 1, memSumMb: null };
    const b = { ts: 100, cpuAvg: 2, memSumMb: null };
    const buf = pushSample(pushSample([], a), b);
    expect(buf).toEqual([b]);
  });

  it("返回新数组，不改入参", () => {
    const src = [{ ts: 1, cpuAvg: 1, memSumMb: 1 }];
    const out = pushSample(src, { ts: 2, cpuAvg: 2, memSumMb: 2 });
    expect(src).toHaveLength(1);
    expect(out).toHaveLength(2);
  });

  it("fleetSample 取水位口径：离线与 null 不计入", () => {
    expect(
      fleetSample(
        [
          host({ cpu: 40, mem_mb: 1024 }),
          host({ cpu: 100, mem_mb: 9999, online: false })
        ],
        7
      )
    ).toEqual({ ts: 7, cpuAvg: 40, memSumMb: 1024, diskMax: 0 });
  });

  it("fleetSample 带上磁盘使用率峰值（水位面板的迷你走势线要画它）", () => {
    const s = fleetSample(
      [host({ cpu: 10, mem_mb: 1, disk_pct: 61.5 }), host({ disk_pct: 93.6 })],
      9
    );
    expect(s.diskMax).toBe(93.6);
  });
});

describe("hostMem：内存读数", () => {
  it("原值齐全时直接取值", () => {
    expect(
      hostMem({
        mem_pct: 67.5,
        mem_mb: 5400,
        mem_total_mb: 8000,
        mem_avail_mb: 2600,
        swap_pct: 3,
        swap_used_mb: 120,
        swap_total_mb: 4096
      })
    ).toEqual({
      pct: 67.5,
      usedMb: 5400,
      totalMb: 8000,
      availMb: 2600,
      swapPct: 3,
      swapUsedMb: 120,
      swapTotalMb: 4096
    });
  });

  it("没给百分比但给了已用与总量时按定义推导", () => {
    expect(hostMem({ mem_mb: 2048, mem_total_mb: 8192 }).pct).toBe(25);
  });

  it("推导的前提不成立（总量 0 / 缺值）就不推导，保持 null", () => {
    expect(hostMem({ mem_mb: 2048, mem_total_mb: 0 }).pct).toBeNull();
    expect(hostMem({ mem_mb: 2048 }).pct).toBeNull();
  });

  it("metrics 缺失或全是坏值时全 null", () => {
    expect(hostMem(null).pct).toBeNull();
    expect(hostMem(undefined).usedMb).toBeNull();
    expect(hostMem({ mem_mb: "x", mem_pct: Number.NaN })).toEqual({
      pct: null,
      usedMb: null,
      totalMb: null,
      availMb: null,
      swapPct: null,
      swapUsedMb: null,
      swapTotalMb: null
    });
  });
});

describe("parseLoad / loadView：负载", () => {
  it('负载字符串 "0.12 0.34 0.56" 解析为三值，多余空白无碍', () => {
    expect(parseLoad("0.12 0.34 0.56")).toEqual([0.12, 0.34, 0.56]);
    expect(parseLoad("  1.5   0.8  ")).toEqual([1.5, 0.8]);
  });

  it("坏值回 null：非字符串 / 空 / 非数字", () => {
    expect(parseLoad(null)).toBeNull();
    expect(parseLoad(12)).toBeNull();
    expect(parseLoad("   ")).toBeNull();
    expect(parseLoad("abc")).toBeNull();
  });

  it("相对核数的负载率 = load1 ÷ 核数", () => {
    const v = loadView({
      load: "2.5 1.0 0.5",
      cpu_cores: 4,
      cpu_per_core: [10, 20, Number.NaN, 40]
    });
    expect(v.ratio).toBe(0.625);
    expect(v.cores).toBe(4);
    expect(v.perCore).toEqual([10, 20, 40]);
  });

  it("核数读不到或为 0 时不算负载率（不许除零画出 Infinity）", () => {
    expect(loadView({ load: "2 1 1" }).ratio).toBeNull();
    expect(loadView({ load: "2 1 1", cpu_cores: 0 }).ratio).toBeNull();
    expect(loadView({ cpu_cores: 4 }).loads).toBeNull();
  });
});

describe("sumNet / diskRows / procRows：单机明细取值", () => {
  it("各网卡吞吐合计，坏值跳过；没有网卡是 null", () => {
    expect(
      sumNet({
        eth0: { recv_mb: 1.5, sent_mb: 0.5 },
        eth1: { recv_mb: 2, sent_mb: "x" }
      })
    ).toEqual({ recvMb: 3.5, sentMb: 0.5 });
    expect(sumNet({})).toEqual({ recvMb: null, sentMb: null });
    expect(sumNet(null)).toEqual({ recvMb: null, sentMb: null });
  });

  it("磁盘各挂载点按使用率降序，最满的在前", () => {
    expect(
      diskRows({
        disks: {
          "/": { total_mb: 100, used_mb: 40, pct: 40 },
          "/data": { total_mb: 100, used_mb: 91, pct: 91 }
        }
      })
    ).toEqual([
      { mount: "/data", totalMb: 100, usedMb: 91, pct: 91 },
      { mount: "/", totalMb: 100, usedMb: 40, pct: 40 }
    ]);
    expect(diskRows(null)).toEqual([]);
    expect(diskRows({ disks: {} })).toEqual([]);
  });

  it("进程 Top N 截断，坏值回 null / 占位", () => {
    const rows = procRows(
      {
        procs_top: [
          { pid: 1, name: "node", user: "dev", cpu: 12.5, mem_mb: 300 },
          { pid: "x", name: 7, cpu: Number.NaN },
          { pid: 3, name: "py", user: "ops", cpu: 1, mem_mb: 20 }
        ]
      },
      2
    );
    expect(rows).toEqual([
      { pid: 1, name: "node", user: "dev", cpu: 12.5, memMb: 300 },
      { pid: null, name: "-", user: "-", cpu: null, memMb: null }
    ]);
    expect(procRows(null)).toEqual([]);
  });
});

describe("nextPod：轮播顺序", () => {
  it("在线主机里循环取下一台", () => {
    expect(nextPod(["a", "b", "c"], "a")).toBe("b");
    expect(nextPod(["a", "b", "c"], "c")).toBe("a");
  });

  it("当前主机不在列表（刚离线）则从第一台开始；列表为空回 null", () => {
    expect(nextPod(["a", "b"], "zzz")).toBe("a");
    expect(nextPod(["a", "b"], null)).toBe("a");
    expect(nextPod([], "a")).toBeNull();
  });
});

describe("capText：容量读数自动进位", () => {
  it("MB / GB / TB 三档", () => {
    expect(capText(512)).toBe("512 MB");
    expect(capText(1023)).toBe("1023 MB");
    expect(capText(325890)).toBe("318.3 GB");
    expect(capText(1024 * 1024 * 3)).toBe("3.00 TB");
  });

  it("没读到显「—」", () => {
    expect(capText(null)).toBe("—");
  });
});

describe("dash：缺值横线收口", () => {
  it('把 kk.ts 的空值 "-" 换成长破折号「—」，其余原样', () => {
    expect(dash("-")).toBe("—");
    expect(dash("42.3%")).toBe("42.3%");
    expect(dash("—")).toBe("—");
    expect(dash("")).toBe("");
  });

  it("wallTitle 里的缺值也是长破折号（与 capText 同口径）", () => {
    const title = wallTitle(
      host({ pod: "n", cpu: null, mem_mb: null, disk_pct: null })
    );
    expect(title).toContain("CPU —");
    expect(title).toContain("磁盘 —");
    expect(title).toContain("内存已用 —");
    expect(title).not.toContain("-");
  });

  it("同一行对象重复取 wallTitle 走缓存，返回同一结果；换行对象会重算", () => {
    const row = host({ pod: "a", cpu: 42 });
    const a = wallTitle(row);
    expect(wallTitle(row)).toBe(a);
    expect(wallTitle(host({ pod: "a", cpu: 80 }))).not.toBe(a);
  });
});
