/** 数据大屏色板（深空指挥中心）。
 *
 *  CSS 变量在 screen.scss 的 `.kk-screen` 根上同名定义，供模板与样式使用；
 *  这里是给 ECharts 与内联 style 用的字面量——echarts 不解析 CSS 变量
 *  （同 utils/kkChart.ts 的理由）。大屏固定深色，不跟随全局 `html.dark`，
 *  所以不走 readChartColors() 那条运行时读 EP 变量的管线。
 */
import type { ChartColors } from "@/utils/kkChart";

export const SCREEN_COLORS = {
  /** 页面底色 */
  bg: "#050A14",
  /** 面板底色 */
  panel: "#0B1424",
  /** 电光青：主色 */
  line: "#22D3EE",
  /** 靛蓝：第二序列 */
  lineAlt: "#5B8CFF",
  /** 珊瑚红：磁盘告警、越限 */
  alert: "#FF5A5A",
  /** 琥珀：待升级、更新中、未终态 */
  warn: "#FFB224",
  /** 主文字 */
  text: "#D8E3F4",
  /** 次文字 */
  textDim: "#8B9BB4",
  axisLine: "#1E3048",
  splitLine: "#142238"
} as const;

/** 水位色阶（由暗到亮），下标 = 分箱档位（见 aggregate.ts 的 METRIC_BINS）。
 *  青色单色相梯度只表达「多少」，不表达好坏——唯一的告警语义是磁盘 ≥85%
 *  （DISK_ALERT_PCT），那一档走 alert 色。 */
export const LEVEL_COLORS = [
  "#0B2A3A",
  "#0E4256",
  "#11637A",
  "#158AA0",
  "#1BB8CC",
  "#22D3EE"
] as const;

/** 传给既有 option 构建函数（buildDetailOption 等）的大屏配色 */
export const SCREEN_CHART_COLORS: ChartColors = {
  text: SCREEN_COLORS.textDim,
  axisLine: SCREEN_COLORS.axisLine,
  splitLine: SCREEN_COLORS.splitLine,
  tooltipBg: "#0F1D33",
  tooltipBorder: "#1E3A55",
  alert: SCREEN_COLORS.alert,
  line: SCREEN_COLORS.line,
  lineAlt: SCREEN_COLORS.lineAlt
};
