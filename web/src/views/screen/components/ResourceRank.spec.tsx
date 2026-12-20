/** 资源热点榜的组件回归锁（views/screen/components/ResourceRank.vue）。
 *
 *  - 只列在线且该维度有值的主机，按值降序取前 10，榜首条满宽；
 *  - 点击行上抛 select；选中行高亮并带 aria-pressed；
 *  - 维度切换在面板内部切换排序依据；
 *  - 空态文案把「没读到」与「没有在线主机上报」分开。
 */
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { HostSummary } from "@/api/containers";

import ResourceRank from "./ResourceRank.vue";

const host = (pod: string, over: Partial<HostSummary> = {}): HostSummary =>
  ({
    pod,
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

const rows = Array.from({ length: 12 }, (_, i) =>
  host(`h${String(i).padStart(2, "0")}`, {
    cpu: i * 5,
    mem_mb: (12 - i) * 1024,
    disk_pct: i * 7
  })
).concat([
  host("off", { online: false, cpu: 99, mem_mb: 99999, disk_pct: 99 }),
  host("nul", { cpu: null, mem_mb: null })
]);

function setup(props: Record<string, unknown> = {}) {
  return mount(ResourceRank, {
    props: { rows, read: true, selectedPod: null, ...props }
  });
}

const rowPods = (w: ReturnType<typeof setup>) =>
  w.findAll(".kk-rank__pod").map(p => p.text());

describe("ResourceRank：榜单口径", () => {
  it("按 CPU 降序取前 10，离线与没数据的主机不进榜", () => {
    const pods = rowPods(setup());
    expect(pods).toHaveLength(10);
    expect(pods[0]).toBe("h11");
    expect(pods[9]).toBe("h02");
    expect(pods).not.toContain("off");
    expect(pods).not.toContain("nul");
  });

  it("榜首条满宽，其余按相对榜首的比例", () => {
    const w = setup();
    const bars = w.findAll(".kk-rank__bar i").map(i => i.attributes("style"));
    expect(bars[0]).toContain("width: 100%");
    // 第二名 50%，榜首 55%
    expect(bars[1]).toContain("width: 90.909");
  });

  it("读数带单位：CPU 与磁盘是百分比", () => {
    const vals = setup()
      .findAll(".kk-rank__val")
      .map(v => v.text());
    expect(vals[0]).toBe("55.0%");
  });

  it("切到内存维度后按内存已用排序，读数换算成 GB", async () => {
    const w = setup();
    await w
      .findAll(".kk-chip")
      .find(c => c.text() === "内存已用")!
      .trigger("click");
    expect(rowPods(w)[0]).toBe("h00");
    expect(w.find(".kk-rank__val").text()).toBe("12.0 GB");
  });

  it("名次从 1 起连续编号（榜单是真正的名次序列）", () => {
    expect(
      setup()
        .findAll(".kk-rank__no")
        .map(n => n.text())
    ).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  });
});

describe("ResourceRank：选中", () => {
  it("点击行上抛 select", async () => {
    const w = setup();
    await w.findAll(".kk-rank__row")[3].trigger("click");
    expect(w.emitted("select")).toEqual([["h08"]]);
  });

  it("选中行高亮并带 aria-pressed", async () => {
    const w = setup({ selectedPod: "h05" });
    const row = w.findAll(".kk-rank__row").find(r => r.text().includes("h05"))!;
    expect(row.classes()).toContain("kk-rank__row--sel");
    expect(row.attributes("aria-pressed")).toBe("true");
  });

  it("悬浮文案带该主机的三项指标", () => {
    const w = setup();
    const title = w.find(".kk-rank__row").attributes("title");
    expect(title).toContain("h11");
    expect(title).toContain("CPU 55.0%");
    expect(title).toContain("磁盘");
  });
});

describe("ResourceRank：空态", () => {
  it("加载中 / 没读到 / 没有在线主机上报 三种空态分开说", () => {
    // 首帧到达前只能显示加载中：还没失败过就不许说「接口不可达」
    expect(setup({ read: false }).find(".kk-blank").text()).toBe("加载中…");
    expect(setup({ read: false, failed: true }).find(".kk-blank").text()).toBe(
      "没读到（主机接口不可达）"
    );
    expect(
      setup({ rows: [host("off", { online: false })] })
        .find(".kk-blank")
        .text()
    ).toBe("没有在线主机上报这项指标");
    expect(setup().find(".kk-blank").exists()).toBe(false);
  });
});
