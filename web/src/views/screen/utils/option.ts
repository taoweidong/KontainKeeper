/** 大屏 ECharts option 组装（纯函数，可测）。
 *
 *  配色一律取 theme.ts 的字面量；时间轴文案由调用方注入 fmt（热路径不新建
 *  Intl，FE-16）。null 值原样透传给折线序列——ECharts 画断线而不是 0。
 */
import type { EChartsCoreOption } from "echarts/core";

import { LEVEL_COLORS, SCREEN_CHART_COLORS } from "./theme";
import type { FleetSample } from "./aggregate";

const NUM_FONT =
  'ui-monospace, sfmono-regular, menlo, consolas, "liberation mono", monospace';

const GB = 1024;

/** 图表刻度与图例统一用 14（页面辅助文字档），避免缩放到窗口后难以辨认 */
const axisLabel = { color: SCREEN_CHART_COLORS.text, fontSize: 14 };
const axisLine = { lineStyle: { color: SCREEN_CHART_COLORS.axisLine } };
const splitLine = { lineStyle: { color: SCREEN_CHART_COLORS.splitLine } };

/** 「资源分布」小直方图：纵向柱状，第一档在最左，柱色取该档的色阶。
 *  容器只有 50 来像素高，六个档位标签只能沿 x 轴排开——横条形态下每行不到
 *  9px，11px 的标签比行还高，会与条错位（1920 实测）。
 *  刻度 14px：底边留 22（14 字高 + 4 margin + 4 余量）；顶边 18 给柱顶台数标签
 *  （14 字高 + distance 2 + 2 余量），标签不贴画布顶被裁掉。 */
export function buildHistOption(
  counts: number[],
  labels: string[]
): EChartsCoreOption {
  return {
    grid: { left: 2, right: 2, top: 18, bottom: 22 },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: {
        ...axisLabel,
        interval: 0,
        margin: 4,
        fontFamily: NUM_FONT
      },
      axisLine: { show: false },
      axisTick: { show: false }
    },
    yAxis: { type: "value", show: false, minInterval: 1 },
    series: [
      {
        type: "bar",
        barWidth: "58%",
        data: counts.map((value, i) => ({
          value,
          itemStyle: { color: LEVEL_COLORS[i] ?? LEVEL_COLORS[0] }
        })),
        label: {
          show: true,
          position: "top",
          distance: 2,
          color: SCREEN_CHART_COLORS.text,
          fontSize: 14,
          fontFamily: NUM_FONT
        }
      }
    ]
  };
}

/** 机队滚动趋势：CPU 均值（左轴 %）与内存已用合计（右轴 GB）双轴折线。 */
export function buildFleetTrendOption(
  samples: readonly FleetSample[],
  fmt: (ts: number) => string
): EChartsCoreOption {
  return {
    tooltip: {
      trigger: "axis",
      backgroundColor: SCREEN_CHART_COLORS.tooltipBg,
      borderColor: SCREEN_CHART_COLORS.tooltipBorder,
      textStyle: { color: SCREEN_CHART_COLORS.text, fontSize: 14 },
      valueFormatter: (v: number | null) =>
        v === null || v === undefined ? "—" : v.toFixed(1)
    },
    legend: {
      data: ["CPU 均值 %", "内存已用 GB"],
      right: 0,
      top: 0,
      icon: "roundRect",
      itemWidth: 14,
      itemHeight: 8,
      textStyle: { color: SCREEN_CHART_COLORS.text, fontSize: 14 }
    },
    grid: { left: 52, right: 68, top: 36, bottom: 28 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: samples.map(s => fmt(s.ts)),
      axisLabel,
      axisLine
    },
    yAxis: [
      {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { ...axisLabel, formatter: "{value}%" },
        splitLine
      },
      {
        type: "value",
        min: 0,
        axisLabel: { ...axisLabel, formatter: "{value}GB" },
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "CPU 均值 %",
        type: "line",
        color: SCREEN_CHART_COLORS.line,
        showSymbol: false,
        smooth: true,
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(34, 211, 238, 0.35)" },
              { offset: 1, color: "rgba(34, 211, 238, 0)" }
            ]
          }
        },
        data: samples.map(s => s.cpuAvg)
      },
      {
        name: "内存已用 GB",
        type: "line",
        color: SCREEN_CHART_COLORS.lineAlt,
        yAxisIndex: 1,
        showSymbol: false,
        smooth: true,
        // 换算成 GB 画（读数与右轴刻度同单位）；null 原样透传画断线
        data: samples.map(s =>
          s.memSumMb === null ? null : +(s.memSumMb / GB).toFixed(1)
        )
      }
    ]
  };
}

/** 迷你走势线纵轴的上下留白：它看的是形状，线贴着边会像被裁掉。读数恒定时
 *  （磁盘峰值常几个小时不动）max − min = 0，用 1 兜底，线落在正中。 */
type Extent = { min: number; max: number };

function padMin({ min, max }: Extent): number {
  return Math.max(0, min - (max - min || 1) * 0.2);
}

function padMax({ min, max }: Extent): number {
  return max + (max - min || 1) * 0.2;
}

/** 色板色加透明度：渐变的 colorStops 要 rgba 字面量（色板全是 6 位十六进制） */
function hexA(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.floor(n / 65536) % 256;
  const g = Math.floor(n / 256) % 256;
  const b = n % 256;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 水位面板的迷你走势线：无坐标轴、无交互，只看最近一小时的形状。
 *  null 原样透传画断线——没读到的采样不补 0。 */
export function buildSparkOption(
  values: readonly (number | null)[],
  color: string
): EChartsCoreOption {
  return {
    grid: { left: 0, right: 0, top: 4, bottom: 4 },
    xAxis: { type: "category", show: false, boundaryGap: false },
    yAxis: { type: "value", show: false, min: padMin, max: padMax },
    series: [
      {
        type: "line",
        color,
        showSymbol: false,
        smooth: 0.4,
        lineStyle: { width: 1.5 },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: hexA(color, 0.32) },
              { offset: 1, color: hexA(color, 0) }
            ]
          }
        },
        data: values.slice()
      }
    ]
  };
}

/** 选中主机的内存环形仪表。有单机上限且越限时整体变红；没读到时表盘写「—」。 */
export function buildMemGaugeOption(
  pct: number | null,
  opts: { limit: number | null; big?: boolean }
): EChartsCoreOption {
  const over = opts.limit !== null && pct !== null && pct >= opts.limit;
  const color = over ? SCREEN_CHART_COLORS.alert : SCREEN_CHART_COLORS.line;
  const width = opts.big ? 14 : 10;
  return {
    series: [
      {
        type: "gauge",
        startAngle: 90,
        endAngle: -270,
        radius: "100%",
        center: ["50%", "50%"],
        pointer: { show: false },
        progress: {
          show: true,
          overlap: false,
          roundCap: true,
          width,
          itemStyle: { color }
        },
        axisLine: { lineStyle: { width, color: [[1, "#13263C"]] } },
        splitLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
        title: { show: false },
        detail: {
          valueAnimation: true,
          offsetCenter: ["0", "0"],
          // 大图环径 150 用 32（大屏刻度）；横带环径 88 的内径只放得下 22px 的
          // 「45.2%」（72px 的字超出 68px 的内圈），这是环径约束不是离档字号
          fontSize: opts.big ? 32 : 22,
          fontWeight: 600,
          fontFamily: NUM_FONT,
          color: over ? SCREEN_CHART_COLORS.alert : SCREEN_CHART_COLORS.text,
          formatter: (v: number | null) =>
            v === null || v === undefined ? "—" : `${v.toFixed(1)}%`
        },
        data: [{ value: pct }]
      }
    ]
  };
}
