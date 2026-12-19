/** 资源热力墙的组件回归锁（views/screen/components/ResourceWall.vue）。
 *
 *  jsdom + @vue/test-utils 挂真实组件。锁住的语义：
 *  - 一格一台主机，格子形态按「离线 > 磁盘告警 > 水位」的优先级落修饰类；
 *  - 点击与键盘都能选中；选中格有高亮与 aria-pressed；
 *  - 状态筛选、分组筛选只改变格子集合，维度切换与清除分组走事件上抛；
 *  - 空态三种文案分开（没读到 / 没有主机 / 筛选为空），「显示 N 台，共 M 台」如实计数。
 */
// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick, watch } from "vue";
import type { HostSummary } from "@/api/containers";
import { LEVEL_COLORS } from "../utils/theme";

vi.mock("@vueuse/core", async () => {
  const actual =
    await vi.importActual<typeof import("@vueuse/core")>("@vueuse/core");
  return {
    ...actual,
    // jsdom 没有 ResizeObserver：容器一挂上就按热力墙的实际尺寸回调一次，
    // 让 matrixLayout 有尺寸可算（500 台 → 约 25px 一格）。同步触发，
    // 挂载后等一拍即完成「赋 ref → 回调 → 布局重算 → 重渲染」。
    useResizeObserver: (
      el: { value: HTMLElement | null },
      cb: (
        entries: Array<{
          contentRect: { width: number; height: number };
        }>
      ) => void
    ) =>
      watch(
        el,
        v => {
          if (v) cb([{ contentRect: { width: 928, height: 492 } }]);
        },
        { flush: "sync", immediate: true }
      )
  };
});

import ResourceWall from "./ResourceWall.vue";

const host = (pod: string, over: Partial<HostSummary> = {}): HostSummary =>
  ({
    pod,
    image: "",
    agent_ver: "0.1.0",
    latest_agent_ver: "",
    agent_outdated: false,
    online: true,
    age_sec: 5,
    cpu: 42,
    mem_mb: 3000,
    disk_pct: 50,
    disk_alert: false,
    status_reason: "",
    host_type: "container",
    os_name: "",
    ip: "",
    group_name: "组A",
    proto_ver: 4,
    docker_total: 0,
    docker_running: 0,
    docker_unhealthy: 0,
    caps: {},
    ...over
  }) as HostSummary;

const rows = [
  host("a"),
  host("b", { online: false, cpu: 99 }),
  host("c", { disk_alert: true, disk_pct: 91 }),
  host("d", { cpu: null }),
  host("e", { group_name: "组B" })
];

type Wall = ReturnType<typeof mount>;

/** 挂载后等一拍：模板 ref 赋值触发尺寸回调 → 网格布局重算 → 重渲染 */
async function setup(props: Record<string, unknown> = {}): Promise<Wall> {
  const w = mount(ResourceWall, {
    props: {
      rows,
      read: true,
      metric: "cpu",
      status: "all",
      group: null,
      selectedPod: null,
      ...props
    }
  });
  await nextTick();
  return w;
}

const cells = (w: Wall) => w.findAll(".kk-wall__cell");

describe("ResourceWall：格子形态", () => {
  it("一台主机一格，悬浮文案带主机名", async () => {
    const w = await setup();
    expect(cells(w)).toHaveLength(5);
    expect(cells(w)[0].attributes("title")).toContain("a");
    expect(cells(w)[0].attributes("aria-label")).toBe("a");
  });

  it("优先级：离线 > 磁盘告警 > 水位色阶；在线但没数据画无数据", async () => {
    const w = await setup();
    const cls = (i: number) => cells(w)[i].classes();
    expect(cls(0)).toContain("kk-wall__cell--live");
    // b 的 CPU 99 最高，但离线优先——空心，不上色
    expect(cls(1)).toContain("kk-wall__cell--off");
    expect(cells(w)[1].attributes("style") ?? "").not.toContain("background");
    expect(cls(2)).toContain("kk-wall__cell--alert");
    expect(cls(3)).toContain("kk-wall__cell--na");
  });

  it("在线格的水位色取色阶对应档位（CPU 42 落第三档）", async () => {
    const w = await setup();
    const style = cells(w)[0].attributes("style") ?? "";
    // jsdom 把颜色字面量规范成 rgb()；#11637A 即 rgb(17, 99, 122)
    expect(style).toMatch(/rgb\(17,\s*99,\s*122\)/);
    expect(LEVEL_COLORS[2].toLowerCase()).toBe("#11637a");
  });
});

describe("ResourceWall：选中", () => {
  it("点击格子上抛 select", async () => {
    const w = await setup();
    await cells(w)[2].trigger("click");
    expect(w.emitted("select")).toEqual([["c"]]);
  });

  it("格子是原生 button：Enter / 空格激活与 Tab 可达由浏览器保证", async () => {
    // jsdom 没实现「键盘事件激活按钮」这段浏览器行为，所以这里不断言按键，
    // 只锁住前提——格子必须是原生 button，而不是挂了 click 的 div
    const w = await setup();
    for (const c of cells(w)) {
      expect(c.element.tagName).toBe("BUTTON");
      expect(c.attributes("type")).toBe("button");
    }
  });

  it("选中格高亮并带 aria-pressed", async () => {
    const w = await setup({ selectedPod: "a" });
    expect(cells(w)[0].classes()).toContain("kk-wall__cell--sel");
    expect(cells(w)[0].attributes("aria-pressed")).toBe("true");
    expect(cells(w)[1].attributes("aria-pressed")).toBe("false");
  });
});

describe("ResourceWall：筛选与切换", () => {
  it("状态筛选只留下对应形态的格子，计数如实说明", async () => {
    const w = await setup({ status: "alert" });
    expect(cells(w)).toHaveLength(1);
    expect(cells(w)[0].attributes("aria-label")).toBe("c");
    expect(w.find(".kk-wall__count").text()).toBe("显示 1 台，共 5 台");
  });

  it("分组筛选只留下该分组；分组标签可清除", async () => {
    const w = await setup({ group: "组B" });
    expect(cells(w)).toHaveLength(1);
    expect(cells(w)[0].attributes("aria-label")).toBe("e");
    const tag = w.find(".kk-tag");
    expect(tag.text()).toContain("组B");
    await tag.trigger("click");
    expect(w.emitted("clear-group")).toHaveLength(1);
  });

  it("没设分组时不显示分组标签", async () => {
    const w = await setup();
    expect(w.find(".kk-tag").exists()).toBe(false);
  });

  it("维度与状态切换上抛 update 事件，组件自身不改状态", async () => {
    const w = await setup();
    const byText = (t: string) =>
      w.findAll(".kk-sp__extra .kk-chip").find(c => c.text() === t)!;
    await byText("内存已用").trigger("click");
    await byText("离线").trigger("click");
    expect(w.emitted("update:metric")).toEqual([["mem_mb"]]);
    expect(w.emitted("update:status")).toEqual([["offline"]]);
    // 未收到新的 props 前仍是 CPU 维度 + 全部状态：5 格都在
    expect(cells(w)).toHaveLength(5);
  });

  it("当前维度与状态的 chip 高亮", async () => {
    const w = await setup({ metric: "disk_pct", status: "online" });
    expect(w.findAll(".kk-chip--on").map(c => c.text())).toEqual([
      "磁盘使用率",
      "在线"
    ]);
  });
});

describe("ResourceWall：空态与图例", () => {
  it("三种空态文案分开说", async () => {
    const text = async (props: Record<string, unknown>) =>
      (await setup(props)).find(".kk-blank").text();
    expect(await text({ read: false })).toBe("没读到（主机接口不可达）");
    expect(await text({ rows: [] })).toBe("还没有主机上报");
    expect(await text({ status: "offline", rows: [host("a")] })).toBe(
      "这个筛选下没有主机"
    );
    // 空态下不渲染网格
    expect((await setup({ rows: [] })).find(".kk-wall__grid").exists()).toBe(
      false
    );
  });

  it("图例：六级色阶 + 离线 / 磁盘告警 / 无数据三种形态", async () => {
    const w = await setup();
    expect(w.findAll(".kk-wall__scale i")).toHaveLength(6);
    const legend = w.find(".kk-wall__legend").text();
    expect(legend).toContain("CPU 使用率");
    expect(legend).toContain("离线");
    expect(legend).toContain("磁盘告警");
    expect(legend).toContain("无数据");
  });

  it("500 台也只渲染 500 格，布局不丢主机", async () => {
    const many = Array.from({ length: 500 }, (_, i) => host(`h${i}`));
    const w = await setup({ rows: many });
    expect(cells(w)).toHaveLength(500);
    expect(w.find(".kk-blank").exists()).toBe(false);
    expect(w.find(".kk-wall__count").text()).toBe("显示 500 台，共 500 台");
  });
});
