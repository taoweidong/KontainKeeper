/** 大屏图表 option 组装的回归锁（views/screen/utils/option.ts）。 */
import { describe, expect, it } from "vitest";

import { LEVEL_COLORS, SCREEN_COLORS } from "./theme";
import {
  buildFleetTrendOption,
  buildHistOption,
  buildMemGaugeOption,
  buildSparkOption
} from "./option";

describe("buildSparkOption：水位面板的迷你走势线", () => {
  const axis = (values: (number | null)[]) =>
    (buildSparkOption(values, "#22D3EE") as any).yAxis;

  it("不画坐标轴；线色由调用方给；渐变取同一个色加透明度", () => {
    const opt = buildSparkOption([1, 2, 3], "#22D3EE") as any;
    expect(opt.xAxis.show).toBe(false);
    expect(opt.yAxis.show).toBe(false);
    expect(opt.series[0].color).toBe("#22D3EE");
    expect(opt.series[0].showSymbol).toBe(false);
    const stops = opt.series[0].areaStyle.color.colorStops;
    expect(stops[0].color).toBe("rgba(34, 211, 238, 0.32)");
    expect(stops[1].color).toBe("rgba(34, 211, 238, 0)");
  });

  it("null 原样透传画断线，不补 0", () => {
    const opt = buildSparkOption([10, null, 30], "#22D3EE") as any;
    expect(opt.series[0].data).toEqual([10, null, 30]);
  });

  it("纵轴按数据自适应，上下各留两成边，线不贴边也不被裁", () => {
    const y = axis([40, 50]);
    expect(y.min({ min: 40, max: 50 })).toBe(38);
    expect(y.max({ min: 40, max: 50 })).toBe(52);
  });

  it("读数恒定时（磁盘峰值几小时不动）线落在正中，而不是贴在边上", () => {
    const y = axis([93.6]);
    expect(y.min({ min: 93.6, max: 93.6 })).toBeCloseTo(93.4);
    expect(y.max({ min: 93.6, max: 93.6 })).toBeCloseTo(93.8);
  });

  it("下界不为负：CPU 均值贴近 0 时留白压到 0 为止", () => {
    const y = axis([0.05, 0.5]);
    // 留白 0.45 × 0.2 = 0.09 > 0.05，不压会出现负的下界
    expect(y.min({ min: 0.05, max: 0.5 })).toBe(0);
    // 没越界时照常留白
    expect(y.min({ min: 0.2, max: 0.5 })).toBeCloseTo(0.14);
  });
});

describe("buildHistOption：资源分布直方图", () => {
  it("档位标签自左向右（第一档在最左），柱色取该档色阶", () => {
    const labels = ["a", "b", "c", "d", "e", "f"];
    const opt = buildHistOption([1, 2, 0, 0, 0, 3], labels) as any;
    expect(opt.xAxis.type).toBe("category");
    expect(opt.xAxis.data).toEqual(labels);
    // 档位标签一个不漏：ECharts 默认会按宽度抽稀类目标签
    expect(opt.xAxis.axisLabel.interval).toBe(0);
    expect(opt.yAxis.show).toBe(false);
    expect(opt.series[0].type).toBe("bar");
    expect(opt.series[0].data.map((d: any) => d.value)).toEqual([
      1, 2, 0, 0, 0, 3
    ]);
    expect(opt.series[0].data[5].itemStyle.color).toBe(LEVEL_COLORS[5]);
  });

  it("0 台的档位仍占一列（档位固定，不随数据增减跳动）", () => {
    const opt = buildHistOption(
      [0, 0, 0, 0, 0, 0],
      ["a", "b", "c", "d", "e", "f"]
    ) as any;
    expect(opt.xAxis.data).toHaveLength(6);
    expect(opt.series[0].data).toHaveLength(6);
  });

  it("档位超出色阶长度时回落第一档颜色，不产出 undefined", () => {
    const opt = buildHistOption(
      [1, 1, 1, 1, 1, 1, 1],
      ["a", "b", "c", "d", "e", "f", "g"]
    ) as any;
    expect(opt.series[0].data[6].itemStyle.color).toBe(LEVEL_COLORS[0]);
  });
});

describe("buildFleetTrendOption：机队滚动趋势", () => {
  it("刻度、图例与提示字号统一为 14，缩小到窗口后仍可读", () => {
    const opt = buildFleetTrendOption(
      [{ ts: 1, cpuAvg: 10, memSumMb: 1024 }],
      String
    ) as any;
    expect(opt.xAxis.axisLabel.fontSize).toBe(14);
    expect(opt.yAxis[0].axisLabel.fontSize).toBe(14);
    expect(opt.yAxis[1].axisLabel.fontSize).toBe(14);
    expect(opt.legend.textStyle.fontSize).toBe(14);
    expect(opt.tooltip.textStyle.fontSize).toBe(14);
  });

  it("x 轴文案由注入的 fmt 产生；CPU 均值与内存合计各走一条轴", () => {
    const opt = buildFleetTrendOption(
      [
        { ts: 1, cpuAvg: 10.5, memSumMb: 2048 },
        { ts: 2, cpuAvg: 20, memSumMb: 1024 }
      ],
      ts => `t${ts}`
    ) as any;
    expect(opt.xAxis.data).toEqual(["t1", "t2"]);
    expect(opt.series[0].yAxisIndex).toBeUndefined();
    expect(opt.series[1].yAxisIndex).toBe(1);
  });

  it("没读到的采样点保持 null 画断线，不画成 0", () => {
    const opt = buildFleetTrendOption(
      [
        { ts: 1, cpuAvg: null, memSumMb: null },
        { ts: 2, cpuAvg: 30, memSumMb: null }
      ],
      String
    ) as any;
    expect(opt.series[0].data).toEqual([null, 30]);
    expect(opt.series[1].data).toEqual([null, null]);
  });

  it("内存合计换算成 GB 画，与右轴刻度同单位", () => {
    const opt = buildFleetTrendOption(
      [{ ts: 1, cpuAvg: 0, memSumMb: 3 * 1024 * 1024 }],
      String
    ) as any;
    expect(opt.series[1].data).toEqual([3072]);
    expect(opt.yAxis[1].axisLabel.formatter).toBe("{value}GB");
    expect(opt.yAxis[0].max).toBe(100);
  });
});

describe("buildHistOption：直方图刻度字号", () => {
  it("刻度与柱顶标签都用 14，网格为更大的字留出空间", () => {
    const opt = buildHistOption(
      [1, 0, 0, 0, 0, 2],
      ["a", "b", "c", "d", "e", "f"]
    ) as any;
    expect(opt.xAxis.axisLabel.fontSize).toBe(14);
    expect(opt.series[0].label.fontSize).toBe(14);
    expect(opt.series[0].label.distance).toBe(2);
    expect(opt.grid.top).toBeGreaterThanOrEqual(18);
    expect(opt.grid.bottom).toBeGreaterThanOrEqual(22);
  });
});

describe("buildMemGaugeOption：内存环形仪表", () => {
  const gauge = (opt: any) => opt.series[0];

  it("未越限用主色，读数一位小数带 %", () => {
    const g = gauge(buildMemGaugeOption(67.5, { limit: 85 }));
    expect(g.progress.itemStyle.color).toBe(SCREEN_COLORS.line);
    expect(g.data).toEqual([{ value: 67.5 }]);
    expect(g.detail.formatter(67.5)).toBe("67.5%");
  });

  it("达到单机上限即越限，整体变红", () => {
    const g = gauge(buildMemGaugeOption(85, { limit: 85 }));
    expect(g.progress.itemStyle.color).toBe(SCREEN_COLORS.alert);
    expect(g.detail.color).toBe(SCREEN_COLORS.alert);
  });

  it("没设上限时多高都不算越限；没读到时表盘写「—」", () => {
    expect(
      gauge(buildMemGaugeOption(99, { limit: null })).progress.itemStyle.color
    ).toBe(SCREEN_COLORS.line);
    const g = gauge(buildMemGaugeOption(null, { limit: 85 }));
    expect(g.data).toEqual([{ value: null }]);
    expect(g.detail.formatter(null)).toBe("—");
  });

  it("放大态字号与环宽更大（横带与大图共用一个构建函数）", () => {
    const sm = gauge(buildMemGaugeOption(10, { limit: null }));
    const big = gauge(buildMemGaugeOption(10, { limit: null, big: true }));
    expect(big.detail.fontSize).toBeGreaterThan(sm.detail.fontSize);
    expect(big.progress.width).toBeGreaterThan(sm.progress.width);
    expect(big.axisLine.lineStyle.width).toBe(big.progress.width);
  });
});
