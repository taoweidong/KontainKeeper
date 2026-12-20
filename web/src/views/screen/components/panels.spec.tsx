/** 面板与主机视图的回归锁（views/screen/components/*.vue）。
 *
 *  jsdom + @vue/test-utils；图表实例与路由桩掉。锁住的语义：
 *  - 分组资源：Top 6 + 「其他」（不可点），点击是 toggle，空态三态分开；
 *  - 机队趋势与水位：加载中 / 不可达 不混说，水位两行极值 + 三条迷你走势线容器；
 *  - 横带（HostBand）与大图（HostStage）：共用 HostView 数据包，
 *    说明行（加载 / 失败 / 离线）分档，按钮上抛 expand / clear / collapse；
 *  - CountUp：首帧与「没读到 ↔ 读到」直落终值，正常变化走 700ms 缓动，
 *    reduced-motion 下不做动画。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { HostDetail } from "@/api/containers";

const chartMock = vi.hoisted(() => ({ lastGet: null as null | (() => any) }));
vi.mock("../utils/chart", () => ({
  useScreenChart: (getOption: () => any) => {
    chartMock.lastGet = getOption;
    return {
      chart: { value: null },
      el: { value: null },
      setEl: () => {},
      render: () => {}
    };
  }
}));
vi.mock("vue-router", () => ({
  useRouter: () => ({ resolve: () => ({ href: "/#/hosts/detail/p1" }) })
}));
// 同 blocks.spec：TrendBlock 复用的 buildDetailOption 会拉起路由链路，桩掉
vi.mock("@/views/host/detail/utils/hook", () => ({
  buildDetailOption: (series: any[]) => ({
    legend: { data: ["CPU %", "内存 MB"] },
    series: [
      { name: "CPU %", data: series.map(s => s.cpu) },
      { name: "内存 MB", data: series.map(s => s.mem_mb) }
    ]
  })
}));
// FleetTrend 从 hook.ts 引 SAMPLE_HINT；hook.ts 会把 api/http/路由链路拉起，
// 这里替成与生产同值的常量（采样口径的推导由推导处保证，这里只测展示）
vi.mock("../utils/hook", () => ({
  SAMPLE_HINT: "每 10 秒一点，最多保留 60 分钟"
}));

import type { HostSummary } from "@/api/containers";
import CountUp from "./CountUp.vue";
import FleetTrend from "./FleetTrend.vue";
import GroupResources from "./GroupResources.vue";
import HostBand from "./HostBand.vue";
import HostStage from "./HostStage.vue";
import ResourceHistograms from "./ResourceHistograms.vue";
import ResourceLevels from "./ResourceLevels.vue";
import type { FleetLevels } from "../utils/aggregate";

const host = (pod: string, over: Partial<HostSummary> = {}): HostSummary =>
  ({
    pod,
    image: "",
    agent_ver: "0.1.0",
    latest_agent_ver: "",
    agent_outdated: false,
    online: true,
    age_sec: 5,
    cpu: 40,
    mem_mb: 3000,
    disk_pct: 50,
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

// ---- 分组资源 ----
describe("GroupResources：分组资源", () => {
  const rows = ["A", "B", "C", "D", "E", "F", "G"].flatMap(g => [
    host(`${g}1`, { group_name: g }),
    host(`${g}2`, { group_name: g })
  ]);

  it("Top 6 + 「其他」：其他不可点、标为 rest", () => {
    const w = mount(GroupResources, {
      props: { rows, read: true, group: null }
    });
    const list = w.findAll(".kk-grp__row");
    expect(list).toHaveLength(7);
    const rest = list[6];
    expect(rest.classes()).toContain("kk-grp__row--rest");
    expect(rest.attributes("disabled")).toBeDefined();
    expect(rest.find(".kk-grp__name").text()).toBe("其他");
    expect(rest.find(".kk-grp__cnt").text()).toBe("2/2");
  });

  it("点击分组行上抛 filter；点当前选中的分组再点一次清除筛选", async () => {
    const w = mount(GroupResources, {
      props: { rows, read: true, group: null }
    });
    await w.findAll(".kk-grp__row")[0].trigger("click");
    expect(w.emitted("filter")).toEqual([["A"]]);
    const w2 = mount(GroupResources, {
      props: { rows, read: true, group: "B" }
    });
    const b = w2
      .findAll(".kk-grp__row")
      .find(r => r.find(".kk-grp__name").text() === "B")!;
    expect(b.classes()).toContain("kk-grp__row--on");
    await b.trigger("click");
    expect(w2.emitted("filter")).toEqual([[null]]);
  });

  it("空态：加载中 / 不可达 / 还没有主机", () => {
    const text = (props: Record<string, unknown>) =>
      mount(GroupResources, {
        props: { rows: [], read: true, group: null, ...props }
      })
        .find(".kk-blank")
        .text();
    expect(text({ read: false })).toBe("加载中…");
    expect(text({ read: false, failed: true })).toBe(
      "没读到（主机接口不可达）"
    );
    expect(text({ rows: [] })).toBe("还没有主机上报");
  });
});

// ---- 机队趋势 ----
describe("FleetTrend：机队滚动趋势", () => {
  const sample = (ts: number) => ({
    ts,
    cpuAvg: 40,
    memSumMb: 1024,
    diskMax: 50
  });

  it("空态三态分开说；一个采样点时提示再等一个点", () => {
    const blank = (props: Record<string, unknown>) =>
      mount(FleetTrend, { props: { samples: [], read: true, ...props } })
        .find(".kk-blank")
        .text();
    expect(blank({ read: false })).toBe("加载中…");
    expect(blank({ read: false, failed: true })).toBe(
      "没读到（主机接口不可达）"
    );
    expect(blank({ samples: [sample(1)] })).toBe(
      "正在采样，再等一个点就能画出趋势"
    );
  });

  it("两个点起画图，提示写明采样口径与起始时刻", () => {
    const w = mount(FleetTrend, {
      props: { samples: [sample(1000), sample(1010)], read: true }
    });
    expect(w.find(".kk-ftrend__chart").exists()).toBe(true);
    expect(w.text()).toContain("每 10 秒一点");
    expect(w.text()).toContain("最多保留 60 分钟");
    expect(w.text()).toContain("自 ");
  });

  it("提示卡：未选中时教怎么选主机；大图展开时换成当前主机与返回提示", () => {
    const idle = mount(FleetTrend, { props: { samples: [], read: true } });
    expect(idle.find(".kk-ftrend__tip").text()).toContain(
      "点击热力墙或资源热点里的任意主机"
    );
    const focused = mount(FleetTrend, {
      props: { samples: [], read: true, focused: "p1" }
    });
    const tip = focused.find(".kk-ftrend__tip").text();
    expect(tip).toContain("正在查看 p1 的资源大图");
    expect(tip).toContain("返回机队");
  });
});

// ---- 机队资源水位 ----
describe("ResourceLevels：机队资源水位", () => {
  const levels: FleetLevels = {
    n: 3,
    cpuAvg: 42.3,
    cpuTop: { pod: "h1", value: 98.9 },
    memSumMb: 3 * 1024 * 1024,
    memTop: { pod: "h2", value: 10 * 1024 },
    diskMax: 93.6,
    diskTop: { pod: "h3", value: 93.6 }
  };

  it("三项读数 + 两行极值（主机名 / 数值）+ 三条走势线容器", () => {
    const w = mount(ResourceLevels, {
      props: { levels, read: true, stats: null, statsRead: false, samples: [] }
    });
    const text = w.text();
    expect(text).toContain("42.3");
    expect(text).toContain("3.0");
    expect(text).toContain("TB");
    expect(text).toContain("93.6");
    const tops = w.findAll(".kk-lv__top");
    expect(tops).toHaveLength(3);
    expect(tops[0].find(".kk-lv__top-host").text()).toBe("最高 h1");
    expect(tops[0].find(".kk-lv__top-val").text()).toBe("98.9%");
    expect(tops[1].find(".kk-lv__top-val").text()).toBe("10.0 GB");
    expect(w.findAll(".kk-lv__spark")).toHaveLength(3);
  });

  it("没读到：读数显「—」，不写极值；没有极值时写明没上报", () => {
    const unread = mount(ResourceLevels, {
      props: {
        levels: {
          ...levels,
          cpuAvg: null,
          cpuTop: null,
          memSumMb: null,
          memTop: null,
          diskMax: null,
          diskTop: null
        },
        read: false,
        stats: null,
        statsRead: false,
        samples: []
      }
    });
    expect(unread.findAll(".kk-lv__value").map(v => v.text())).toEqual([
      "—%",
      "—GB",
      "—%"
    ]);
    expect(unread.find(".kk-lv__top").text()).toBe("");
    const noTop = mount(ResourceLevels, {
      props: {
        levels: { ...levels, cpuTop: null },
        read: true,
        stats: null,
        statsRead: false,
        samples: []
      }
    });
    expect(noTop.findAll(".kk-lv__top")[0].text()).toBe("在线主机没有上报这项");
  });
});

// ---- 资源分布 ----
describe("ResourceHistograms：资源分布", () => {
  it("三张直方图的标题与图表容器；空态区分加载中与不可达", () => {
    const w = mount(ResourceHistograms, {
      props: { rows: [host("a")], read: true }
    });
    expect(w.findAll(".kk-hist")).toHaveLength(3);
    expect(w.findAll(".kk-hist__name").map(n => n.text())).toEqual([
      "CPU 使用率",
      "内存已用",
      "磁盘使用率"
    ]);
    expect(w.findAll(".kk-hist__chart")).toHaveLength(3);

    const loading = mount(ResourceHistograms, {
      props: { rows: [], read: false }
    });
    expect(loading.find(".kk-blank").text()).toBe("加载中…");
    const failed = mount(ResourceHistograms, {
      props: { rows: [], read: false, failed: true }
    });
    expect(failed.find(".kk-blank").text()).toBe("没读到（主机接口不可达）");
  });
});

// ---- 横带与大图 ----
const detailOf = (over: Partial<HostDetail> = {}): HostDetail =>
  ({
    pod: "p1",
    online: true,
    status_reason: "",
    age_sec: 12,
    agent_outdated: false,
    mem_limit: null,
    host_type: "container",
    ip: "10.0.0.1",
    group_name: "组A",
    agent_ver: "1.7.0",
    metrics: {
      mem_mb: 4096,
      mem_total_mb: 8192,
      mem_pct: 50,
      mem_avail_mb: 4096,
      load: "1.00 0.80 0.60",
      cpu_cores: 4,
      cpu_per_core: [10, 20, 30, 40],
      disks: { "/": { total_mb: 102400, used_mb: 30000, pct: 30 } },
      procs_top: [{ pid: 1, name: "git", user: "dev", cpu: 5, mem_mb: 100 }]
    },
    ...over
  }) as unknown as HostDetail;

const hostView = (over: Record<string, unknown> = {}) => ({
  pod: "p1",
  detail: detailOf(),
  detailRead: true,
  detailError: "",
  detailFailed: false,
  metrics: null,
  metricsRead: false,
  metricsFailed: false,
  ...over
});

describe("HostBand：底部横带", () => {
  it("身份 / 状态 / 基本信息 / 四个按钮齐全", () => {
    const w = mount(HostBand, { props: hostView() });
    expect(w.find(".kk-id__pod").text()).toBe("p1");
    expect(w.find(".kk-id__state").text()).toContain("在线");
    expect(w.find(".kk-facts").exists()).toBe(true);
    expect(w.findAll(".kk-id__actions .kk-btn").map(b => b.text())).toEqual([
      "放大",
      "详情页",
      "趋势页",
      "取消选中"
    ]);
    expect(w.find(".kk-id__note").exists()).toBe(false);
  });

  it("按钮上抛 expand / clear", async () => {
    const w = mount(HostBand, { props: hostView() });
    await w.find(".kk-btn--primary").trigger("click");
    expect(w.emitted("expand")).toHaveLength(1);
    const btns = w.findAll(".kk-id__actions .kk-btn");
    await btns[3].trigger("click");
    expect(w.emitted("clear")).toHaveLength(1);
  });

  it("加载中说明用次要色；读失败与离线旧帧是琥珀警示", () => {
    const loading = mount(HostBand, {
      props: hostView({ detail: null, detailRead: false })
    });
    const note = loading.find(".kk-id__note");
    expect(note.text()).toBe("加载中…");
    expect(note.classes()).toContain("kk-id__note--dim");

    const failed = mount(HostBand, {
      props: hostView({ detailFailed: true })
    });
    const n2 = failed.find(".kk-id__note");
    expect(n2.text()).toBe("刷新失败，显示上一帧");
    expect(n2.classes()).not.toContain("kk-id__note--dim");

    const offline = mount(HostBand, {
      props: hostView({ detail: detailOf({ online: false, age_sec: 600 }) })
    });
    const n3 = offline.find(".kk-id__note");
    expect(n3.text()).toContain("离线");
    expect(n3.text()).toContain("最后一帧");
    expect(n3.classes()).not.toContain("kk-id__note--dim");
  });
});

describe("HostStage：中央大图", () => {
  it("没读到详情时给空态文案；读到后渲染上排四块 + 整条趋势", () => {
    const loading = mount(HostStage, {
      props: hostView({ detail: null, detailRead: false })
    });
    expect(loading.find(".kk-blank").text()).toBe("加载中…");
    expect(loading.find(".kk-stage__grid").exists()).toBe(false);

    const ready = mount(HostStage, { props: hostView() });
    expect(ready.find(".kk-stage__grid").exists()).toBe(true);
    expect(ready.findAll(".kk-stage__cell")).toHaveLength(5);
    expect(ready.find(".kk-stage__cell--wide").exists()).toBe(true);
    expect(ready.find(".kk-facts--bar").exists()).toBe(true);
    expect(ready.find(".kk-id__state").text()).toContain("在线");
  });

  it("失败 / 在线的说明以旗标进标题行；离线不在标题行重复说明", () => {
    const failed = mount(HostStage, {
      props: hostView({ detailFailed: true })
    });
    expect(failed.find(".kk-id__state .kk-flag--warn").text()).toBe(
      "刷新失败，显示上一帧"
    );

    const offline = mount(HostStage, {
      props: hostView({ detail: detailOf({ online: false, age_sec: 600 }) })
    });
    const state = offline.find(".kk-id__state");
    expect(state.text()).toContain("离线");
    expect(state.text()).not.toContain("最后一帧");
    expect(offline.find(".kk-id__state .kk-flag--warn").exists()).toBe(false);
  });

  it("「返回机队」上抛 collapse", async () => {
    const w = mount(HostStage, { props: hostView() });
    await w.find(".kk-btn--primary").trigger("click");
    expect(w.emitted("collapse")).toHaveLength(1);
  });
});

// ---- CountUp ----
describe("CountUp：数字滚动", () => {
  let rafCb: ((t: number) => void) | null = null;

  beforeEach(() => {
    rafCb = null;
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
      rafCb = cb;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      rafCb = null;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("首帧直落终值；值变化走缓动，中点约 87.5%，终点精确", async () => {
    const w = mount(CountUp, { props: { value: 10 } });
    expect(w.text()).toBe("10");
    expect(rafCb).toBeNull();

    await w.setProps({ value: 20 });
    // watcher 异步冲刷后才排 rAF
    await Promise.resolve();
    expect(rafCb).not.toBeNull();
    rafCb!(performance.now() + 350);
    // rAF 回调里改的是 ref，Vue 在下一拍才重渲染
    await nextTick();
    // ease-out cubic：p=0.5 → 1-(0.5)^3 = 0.875 → 10 + 10×0.875 = 18.75 → 取整 19
    expect(w.text()).toBe("19");
    rafCb!(performance.now() + 800);
    await nextTick();
    expect(w.text()).toBe("20");
  });

  it("读到 null 直显「—」；从 null 回来也不从 0 滚上去", async () => {
    const w = mount(CountUp, { props: { value: 10 } });
    await w.setProps({ value: null });
    expect(w.text()).toBe("—");
    expect(rafCb).toBeNull();
    await w.setProps({ value: 5 });
    expect(w.text()).toBe("5");
    expect(rafCb).toBeNull();
  });

  it("reduced-motion 下不做动画，直接落终值", async () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: () => ({ matches: true })
    });
    try {
      const w = mount(CountUp, { props: { value: 10 } });
      await w.setProps({ value: 20 });
      await Promise.resolve();
      expect(w.text()).toBe("20");
      expect(rafCb).toBeNull();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: original
      });
    }
  });
});
