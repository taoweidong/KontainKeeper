/** KPI 带的组件回归锁（views/screen/components/KpiBand.vue 与 CountUp.vue）。
 *
 *  - 七格各带标签 / 大数字 / 说明行；没读到（value 为 null）显「—」，不显 0；
 *  - 千分位与小数位；着色只在 tone 命中时落修饰类；
 *  - 数字首次出现直接落终值、变化时插值，reduced-motion 下不滚。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import type { KpiItem } from "../utils/aggregate";

import CountUp from "./CountUp.vue";
import KpiBand from "./KpiBand.vue";

const item = (over: Partial<KpiItem>): KpiItem => ({
  key: "k",
  label: "标签",
  value: 0,
  sub: "",
  tone: "",
  ...over
});

const items: KpiItem[] = [
  item({ key: "total", label: "主机总数", value: 1234, sub: "容器 1200" }),
  item({
    key: "alerts",
    label: "磁盘告警",
    value: 3,
    sub: "pod-a 最满",
    tone: "alert"
  }),
  item({ key: "offline", label: "离线", value: 2, sub: "", tone: "warn" }),
  item({ key: "cpu", label: "CPU 均值", value: 42.34, digits: 1, unit: "%" }),
  item({ key: "none", label: "升级在途", value: null, sub: "" })
];

beforeEach(() => {
  // jsdom 没有 matchMedia；给出 reduced-motion = true，数字变化直接落终值
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((q: string) => ({
      matches: q.includes("reduce"),
      media: q
    }))
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KpiBand", () => {
  it("一格一条目，标签与说明行照排", () => {
    const w = mount(KpiBand, { props: { items } });
    const cells = w.findAll(".kk-kpi__item");
    expect(cells).toHaveLength(5);
    expect(cells[0].find(".kk-kpi__label").text()).toBe("主机总数");
    expect(cells[0].find(".kk-kpi__sub").text()).toBe("容器 1200");
    expect(cells[0].find(".kk-kpi__sub").attributes("title")).toBe("容器 1200");
  });

  it("没读到显「—」，不显 0；单位只在有读数时出现", () => {
    const w = mount(KpiBand, { props: { items } });
    const cells = w.findAll(".kk-kpi__item");
    expect(cells[4].find(".kk-kpi__value").text()).toBe("—");
    expect(cells[4].find(".kk-kpi__unit").exists()).toBe(false);
    expect(cells[3].find(".kk-kpi__unit").text()).toBe("%");
  });

  it("千分位与小数位", () => {
    const w = mount(KpiBand, { props: { items } });
    const cells = w.findAll(".kk-kpi__item");
    expect(cells[0].find(".kk-kpi__value").text()).toBe("1,234");
    expect(cells[3].find(".kk-kpi__value").text()).toContain("42.3");
  });

  it("着色只在 tone 命中时落修饰类", () => {
    const w = mount(KpiBand, { props: { items } });
    const value = (i: number) => w.findAll(".kk-kpi__value")[i].classes();
    expect(value(0)).not.toContain("kk-kpi__value--warn");
    expect(value(1)).toContain("kk-kpi__value--alert");
    expect(value(2)).toContain("kk-kpi__value--warn");
    expect(value(4)).not.toContain("kk-kpi__value--alert");
  });
});

describe("CountUp", () => {
  it("首次出现直接落终值（不从 0 滚上来）", () => {
    const w = mount(CountUp, { props: { value: 500 } });
    expect(w.text()).toBe("500");
  });

  it("没读到显「—」；从没读到变为有读数时直接落终值", async () => {
    const w = mount(CountUp, { props: { value: null } });
    expect(w.text()).toBe("—");
    await w.setProps({ value: 12 });
    expect(w.text()).toBe("12");
  });

  it("小数位按 digits 固定", () => {
    expect(
      mount(CountUp, { props: { value: 3.14159, digits: 2 } }).text()
    ).toBe("3.14");
    expect(mount(CountUp, { props: { value: 0.5, digits: 1 } }).text()).toBe(
      "0.5"
    );
  });

  it("有读数变为没读到时同样直接落「—」", async () => {
    const w = mount(CountUp, { props: { value: 7 } });
    await w.setProps({ value: null });
    expect(w.text()).toBe("—");
  });
});
