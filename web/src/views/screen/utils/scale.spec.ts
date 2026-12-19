/** 大屏舞台等比缩放的回归锁（views/screen/utils/scale.ts）。 */
import { describe, expect, it } from "vitest";

import { DESIGN_H, DESIGN_W, fitScale, stageBox } from "./scale";

describe("fitScale：等比缩放系数", () => {
  it("设计稿尺寸下系数为 1，4K 下放大到 2", () => {
    expect(fitScale(1920, 1080)).toBe(1);
    expect(fitScale(3840, 2160)).toBe(2);
  });

  it("取宽高两个方向都能放下的较小值（不拉伸、不裁切）", () => {
    expect(fitScale(1366, 768)).toBe(Math.min(1366 / 1920, 768 / 1080));
    // 带鱼屏：高度受限，系数由高度决定
    expect(fitScale(2560, 1080)).toBe(1);
    // 竖屏：宽度受限
    expect(fitScale(1080, 1920)).toBe(1080 / 1920);
  });

  it("系数恒正：任何视口下舞台的两个方向都不超出视口", () => {
    for (const [vw, vh] of [
      [1366, 768],
      [2560, 1440],
      [3440, 1440],
      [1280, 1024]
    ] as const) {
      const s = fitScale(vw, vh);
      expect(DESIGN_W * s <= vw).toBe(true);
      expect(DESIGN_H * s <= vh).toBe(true);
    }
  });

  it("视口还没量到（0 或负值）时回 0，不产出 NaN / Infinity", () => {
    expect(fitScale(0, 0)).toBe(0);
    expect(fitScale(-1, 800)).toBe(0);
    expect(Number.isFinite(fitScale(0, 1080))).toBe(true);
  });
});

describe("stageBox：舞台定位", () => {
  it("刚好铺满时贴左上角", () => {
    expect(stageBox(1, 1920, 1080)).toEqual({
      width: "1920px",
      height: "1080px",
      left: "0px",
      top: "0px",
      transform: "scale(1)"
    });
  });

  it("留边对称：舞台缩到一半时居中", () => {
    const box = stageBox(0.5, 1920, 1080);
    expect(box.left).toBe("480px");
    expect(box.top).toBe("270px");
  });

  it("非 16:9 视口只在受限方向的外侧留边", () => {
    // 2560×1080：高度铺满，左右各留 320
    const wide = stageBox(1, 2560, 1080);
    expect(wide.left).toBe("320px");
    expect(wide.top).toBe("0px");
  });

  it("系数为 0 时仍给出有限数值的定位，不抛错", () => {
    const box = stageBox(0, 1920, 1080);
    expect(Number.isFinite(parseFloat(box.left))).toBe(true);
    expect(Number.isFinite(parseFloat(box.top))).toBe(true);
  });
});
