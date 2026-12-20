/** 内容块渲染的回归锁（views/screen/blocks/*.vue）。
 *
 *  jsdom + @vue/test-utils；图表实例桩掉（本锁只测读数 / 旗标 / 列表 /
 *  空态，不测 ECharts 画布）。锁住的语义：
 *  - 没读到显「—」不补 0；阈值与全站同一个口径（磁盘 85%）；
 *  - 内存越限、负载排队、磁盘告警的旗标与修饰类；
 *  - 状态行的圆点 / 文案 / 待升级 / 说明旗标，说明旗标的警示档位跟着 note.warn。
 */
// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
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
// TrendBlock 复用主机详情页的 buildDetailOption：那个模块会把 api/http/路由
// 链路一并拉起（单测环境没有 VITE_ROUTER_HISTORY）。它自己有 15 条独立单测，
// 这里只桩一个同形的最小实现。
vi.mock("@/views/host/detail/utils/hook", () => ({
  buildDetailOption: (series: any[]) => ({
    legend: { data: ["CPU %", "内存 MB"] },
    series: [
      { name: "CPU %", data: series.map(s => s.cpu) },
      { name: "内存 MB", data: series.map(s => s.mem_mb) }
    ]
  })
}));

import { SCREEN_CHART_COLORS } from "../utils/theme";
import DiskBars from "./DiskBars.vue";
import HostFacts from "./HostFacts.vue";
import HostStateLine from "./HostStateLine.vue";
import LoadBlock from "./LoadBlock.vue";
import MemGauge from "./MemGauge.vue";
import ProcTop from "./ProcTop.vue";
import TrendBlock from "./TrendBlock.vue";

describe("MemGauge：内存环形仪表", () => {
  const view = {
    pct: 55,
    usedMb: 8192,
    totalMb: 16384,
    availMb: 8192,
    swapPct: 5,
    swapUsedMb: 200,
    swapTotalMb: 4096
  };

  it("读数齐全：已用/总量、可用、swap；没设上限不亮旗标", () => {
    const w = mount(MemGauge, { props: { view, limit: null } });
    expect(w.text()).toContain("8.0 GB / 16.0 GB");
    expect(w.text()).toContain("8.0 GB");
    expect(w.text()).toContain("5.0%");
    expect(w.find(".kk-flag").exists()).toBe(false);
    // 未越限时表盘数字走图表的次要文字色（SCREEN_CHART_COLORS.text），不是主色
    expect(chartMock.lastGet!().series[0].detail.color).toBe(
      SCREEN_CHART_COLORS.text
    );
  });

  it("达到单机上限即越限：旗标 + 环形整体变红", () => {
    const w = mount(MemGauge, { props: { view, limit: 50 } });
    expect(w.find(".kk-flag--alert").text()).toBe("越限");
    expect(chartMock.lastGet!().series[0].detail.color).toBe(
      SCREEN_CHART_COLORS.alert
    );
  });

  it("没设上限时只提示上限读数；没读到显「—」", () => {
    const w = mount(MemGauge, {
      props: {
        view: {
          pct: null,
          usedMb: null,
          totalMb: null,
          availMb: null,
          swapPct: null,
          swapUsedMb: null,
          swapTotalMb: null
        },
        limit: 80
      }
    });
    expect(w.text()).toContain("上限 80%");
    expect(w.find(".kk-flag--alert").exists()).toBe(false);
    const detail = chartMock.lastGet!().series[0].detail;
    expect(detail.formatter(null)).toBe("—");
  });
});

describe("LoadBlock：负载与每核", () => {
  it("三值读数、相对核数负载率与每核条数", () => {
    const w = mount(LoadBlock, {
      props: {
        metrics: {
          load: "2.50 1.50 1.00",
          cpu_cores: 4,
          cpu_per_core: [10, 20, 30, 40]
        }
      }
    });
    const vals = w.findAll(".kk-load__v b").map(b => b.text());
    expect(vals).toEqual(["2.50", "1.50", "1.00"]);
    expect(w.text()).toContain("相对 4 核");
    expect(w.find(".kk-load__r").text()).toBe("0.63");
    expect(w.findAll(".kk-cores i")).toHaveLength(4);
    expect(w.find(".kk-flag--alert").exists()).toBe(false);
  });

  it("负载率超过 1：亮「排队中」且条变红", () => {
    const w = mount(LoadBlock, {
      props: {
        metrics: { load: "5.00 4.00 3.00", cpu_cores: 4, cpu_per_core: [] }
      }
    });
    expect(w.find(".kk-flag--alert").text()).toBe("排队中");
    expect(w.find(".kk-bar__alert").exists()).toBe(true);
    expect(w.find(".kk-cores").exists()).toBe(false);
  });

  it("没有负载数据：三值是「—」，不算排队", () => {
    const w = mount(LoadBlock, { props: { metrics: null } });
    expect(w.findAll(".kk-load__v b").map(b => b.text())).toEqual([
      "—",
      "—",
      "—"
    ]);
    expect(w.find(".kk-flag--alert").exists()).toBe(false);
    expect(w.text()).toContain("相对 — 核");
  });
});

describe("DiskBars：各挂载点使用率", () => {
  const metrics = {
    disks: {
      "/": { total_mb: 102400, used_mb: 96000, pct: 93.6 },
      "/data": { total_mb: 512000, used_mb: 100000, pct: 20 },
      "/a": { total_mb: 1, used_mb: 0, pct: 10 },
      "/b": { total_mb: 1, used_mb: 0, pct: 5 },
      "/c": { total_mb: 1, used_mb: 0, pct: 1 }
    }
  };

  it("最满的在前，超过 max 的行折叠成「另有 N 个挂载点」", () => {
    const w = mount(DiskBars, { props: { metrics } });
    const rows = w.findAll(".kk-disk__row");
    expect(rows).toHaveLength(4);
    expect(rows[0].find(".kk-disk__mount").text()).toBe("/");
    expect(w.text()).toContain("另有 1 个挂载点");
  });

  it("≥85% 的挂载点读数变红且条变红", () => {
    const w = mount(DiskBars, { props: { metrics } });
    const first = w.findAll(".kk-disk__row")[0];
    expect(first.find(".kk-disk__pct--alert").text()).toBe("93.6%");
    expect(first.find(".kk-bar__alert").exists()).toBe(true);
    const second = w.findAll(".kk-disk__row")[1];
    expect(second.find(".kk-disk__pct--alert").exists()).toBe(false);
  });

  it("big 形态与自定义 max；空帧给提示", () => {
    const w = mount(DiskBars, { props: { metrics, max: 2, big: true } });
    expect(w.findAll(".kk-disk__row")).toHaveLength(2);
    expect(w.find(".kk-disk--big").exists()).toBe(true);
    expect(w.text()).toContain("另有 3 个挂载点");
    const empty = mount(DiskBars, { props: { metrics: null } });
    expect(empty.text()).toContain("该帧没有磁盘数据");
  });
});

describe("ProcTop：进程 Top N", () => {
  it("标题写实际条数，行内是名字 / CPU / 内存，悬浮带 pid 与用户", () => {
    const w = mount(ProcTop, {
      props: {
        metrics: {
          procs_top: [
            { pid: 42, name: "git", user: "dev", cpu: 34.1, mem_mb: 334 },
            { pid: 43, name: "node", user: "root", cpu: 2, mem_mb: 2048 }
          ]
        },
        limit: 8
      }
    });
    expect(w.find(".kk-blk__t").text()).toContain("进程 Top 2");
    const rows = w.findAll(".kk-proc__row");
    expect(rows).toHaveLength(2);
    expect(rows[0].attributes("title")).toBe("42 git（dev）");
    expect(rows[0].text()).toContain("34.1%");
    expect(rows[0].text()).toContain("334 MB");
    expect(rows[1].text()).toContain("2.0 GB");
  });

  it("空帧给提示，标题回落上限数", () => {
    const w = mount(ProcTop, { props: { metrics: null, limit: 5 } });
    expect(w.find(".kk-blk__t").text()).toContain("进程 Top 5");
    expect(w.text()).toContain("该帧没有进程数据");
  });
});

describe("HostFacts：主机基本信息", () => {
  const detail = {
    host_type: "vm",
    ip: "10.0.0.8",
    group_name: "华东机房",
    agent_ver: "1.7.0",
    hostname: "real-node-01",
    employee_id: "E202601",
    metrics: {
      os: "Ubuntu 22.04.4 LTS",
      kernel: "6.8.0-45-generic",
      uptime_sec: 7200,
      net: {
        eth0: { recv_mb: 1.5, sent_mb: 0.25 },
        eth1: { recv_mb: 0.5, sent_mb: 0.25 }
      }
    }
  } as unknown as HostDetail;

  it("横带九项信息齐全（含默认上报身份字段），网络是各网卡合计", () => {
    const w = mount(HostFacts, { props: { detail } });
    const rows = w.findAll(".kk-facts__row");
    expect(rows).toHaveLength(9);
    const text = w.text();
    expect(text).toContain("虚拟机");
    expect(text).toContain("华东机房");
    expect(text).toContain("10.0.0.8");
    expect(text).toContain("real-node-01");
    expect(text).toContain("E202601");
    expect(text).toContain("Ubuntu 22.04.4 LTS 6.8.0-45-generic");
    expect(text).toContain("1.7.0");
    expect(text).toContain("下行 2.00 MB/s 上行 0.50 MB/s");
  });

  it("大图标题行仍七项：身份字段只在横带竖排展示，不挤占资源块", () => {
    const w = mount(HostFacts, { props: { detail, bar: true } });
    expect(w.findAll(".kk-facts__row")).toHaveLength(7);
    expect(w.text()).not.toContain("real-node-01");
    expect(w.text()).not.toContain("E202601");
  });

  it("没读到一律「—」；未知类型归「未知」；bar 形态带修饰类", () => {
    const w = mount(HostFacts, { props: { detail: null, bar: true } });
    expect(w.find(".kk-facts--bar").exists()).toBe(true);
    expect(w.findAll(".kk-facts__row")).toHaveLength(7);
    // 七项都是缺值形态：前六项单「—」，网络项是「下行 — 上行 —」
    const dds = w.findAll(".kk-facts__row dd").map(d => d.text());
    expect(dds.slice(0, 6).every(v => v === "—")).toBe(true);
    expect(dds[6]).toBe("下行 — 上行 —");
    const unknown = mount(HostFacts, {
      props: {
        detail: { host_type: "weird", metrics: {} } as unknown as HostDetail
      }
    });
    expect(unknown.text()).toContain("未知");
  });
});

describe("HostStateLine：状态行", () => {
  const detail = (over: Partial<HostDetail> = {}): HostDetail =>
    ({
      online: true,
      status_reason: "",
      age_sec: 12,
      agent_outdated: false,
      ...over
    }) as HostDetail;

  it("加载中：空心点 + 加载中文案，没有年龄", () => {
    const w = mount(HostStateLine, { props: { detail: null } });
    expect(w.find(".kk-dot--idle").exists()).toBe(true);
    expect(w.text()).toContain("加载中");
    expect(w.find(".kk-blk__hint").exists()).toBe(false);
  });

  it("在线 + 待升级：实心点、年龄、待升级旗标", () => {
    const w = mount(HostStateLine, {
      props: { detail: detail({ agent_outdated: true }) }
    });
    expect(w.find(".kk-dot--live").exists()).toBe(true);
    expect(w.text()).toContain("在线");
    expect(w.find(".kk-blk__hint").exists()).toBe(true);
    expect(w.find(".kk-flag--warn").text()).toBe("待升级");
  });

  it("noteFlag：说明以旗标接在状态行后，警示档位跟着 note.warn", () => {
    const warn = mount(HostStateLine, {
      props: {
        detail: detail(),
        note: { text: "刷新失败，显示上一帧", warn: true },
        noteFlag: true
      }
    });
    expect(warn.find(".kk-flag--warn").text()).toBe("刷新失败，显示上一帧");

    const dim = mount(HostStateLine, {
      props: {
        detail: detail(),
        note: { text: "加载中…", warn: false },
        noteFlag: true
      }
    });
    expect(dim.find(".kk-flag--warn").exists()).toBe(false);
    expect(dim.text()).toContain("加载中…");
  });

  it("noteFlag 关闭时只显示状态行本身（横带的说明另起一行）", () => {
    const w = mount(HostStateLine, {
      props: { detail: detail(), note: { text: "离线旧帧", warn: true } }
    });
    expect(w.text()).not.toContain("离线旧帧");
  });
});

describe("TrendBlock：24h 趋势", () => {
  const point = { ts: 1, cpu: 10, mem_mb: 1024, mem_pct: 20, disk_pct: 50 };

  it("加载中 / 不可达 / 没有序列 三种空态分开说", () => {
    expect(
      mount(TrendBlock, {
        props: { series: [], read: false, failed: false }
      })
        .find(".kk-blank")
        .text()
    ).toBe("加载中…");
    expect(
      mount(TrendBlock, {
        props: { series: [], read: false, failed: true }
      })
        .find(".kk-blank")
        .text()
    ).toBe("没读到（指标接口不可达）");
    expect(
      mount(TrendBlock, { props: { series: [], read: true, failed: false } })
        .find(".kk-blank")
        .text()
    ).toBe("该时间窗内没有序列数据");
  });

  it("有序列时渲染图表容器，option 取到序列", () => {
    const w = mount(TrendBlock, {
      props: { series: [point], read: true, failed: false }
    });
    expect(w.find(".kk-trend__chart").exists()).toBe(true);
    const opt = chartMock.lastGet!();
    expect(opt.series).toHaveLength(2);
    expect(opt.series[0].data).toEqual([10]);
  });

  it("读到过但刷新失败：保留图表并挂「刷新失败」旗标", () => {
    const w = mount(TrendBlock, {
      props: { series: [point], read: true, failed: true }
    });
    expect(w.find(".kk-flag--warn").text()).toBe("刷新失败，显示上一批");
    expect(w.find(".kk-trend__chart").exists()).toBe(true);
  });
});
