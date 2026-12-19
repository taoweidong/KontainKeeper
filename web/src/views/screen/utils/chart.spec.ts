/** 大屏图表像素比的回归锁（views/screen/utils/chart.ts 的 chartDpr）。
 *
 *  useScreenChart 本体依赖 canvas 与 ResizeObserver，jsdom 下无法出图，
 *  由组件单测整体桩掉；这里只锁像素比这一条纯逻辑。 */
import { describe, expect, it } from "vitest";

import { chartDpr } from "./chart";

describe("chartDpr：出图像素比", () => {
  it("下限 2：小屏预览与 1× 屏也按 2 倍出图", () => {
    expect(chartDpr(1, 1)).toBe(2);
    expect(chartDpr(0.5, 1)).toBe(2);
  });

  it("舞台放大后跟随放大倍数，抵消 transform 缩放的位图发虚", () => {
    expect(chartDpr(2, 1)).toBe(2);
    expect(chartDpr(2.5, 1)).toBe(2.5);
    expect(chartDpr(3.84, 1)).toBeCloseTo(3.84);
  });

  it("与设备像素比相乘：高分屏上再翻倍", () => {
    expect(chartDpr(1, 2)).toBe(2);
    expect(chartDpr(2, 2)).toBe(4);
  });

  it("坏值不产出 NaN / Infinity：系数或像素比非正时按 1 算", () => {
    expect(chartDpr(0, 1)).toBe(2);
    expect(chartDpr(-1, 1)).toBe(2);
    expect(chartDpr(Number.NaN, 1)).toBe(2);
    expect(chartDpr(3, 0)).toBe(3);
    expect(chartDpr(Number.POSITIVE_INFINITY, 1)).toBe(2);
  });
});
