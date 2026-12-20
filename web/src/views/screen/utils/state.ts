/** 选中主机的状态呈现（圆点修饰类、状态文案、说明行）与加载态文案。
 *
 *  主应用的 kk-state 圆点用的是 EP 文字变量（亮色主题下是深灰字），放到大屏
 *  的深底上读不出来，所以这里按同一套三态语义（在线 / 更新中 / 离线）
 *  给出大屏自己的圆点类名——判级与 utils/kk 的 hostStateText 是同一个真相。
 *  说明行（加载中 / 读失败 / 离线）原先在横带与大图各写一遍，收口到这里。
 */
import type { HostDetail, MetricsResult } from "@/api/containers";
import { ageText, hostStateText } from "@/utils/kk";

export function hostDot(detail: HostDetail | null): string {
  if (!detail) return "kk-dot--idle";
  if (detail.online) return "kk-dot--live";
  return detail.status_reason === "updating" ? "kk-dot--warn" : "kk-dot--idle";
}

export function hostStateLabel(detail: HostDetail | null): string {
  return detail ? hostStateText(detail) : "加载中";
}

/** 选中主机的数据包：横带与大图共用同一组 prop（index.vue 用 v-bind 下发） */
export type HostView = {
  pod: string;
  detail: HostDetail | null;
  detailRead: boolean;
  detailError: string;
  detailFailed: boolean;
  metrics: MetricsResult | null;
  metricsRead: boolean;
  metricsFailed: boolean;
};

/** 机队面板的空态文案：没读到过时，先分清「还在加载」与「接口不可达」。
 *  首帧到达前显示「接口不可达」是在谎报故障（轮询失败才有 failed）。 */
export function blankText(read: boolean, failed: boolean): string {
  if (read) return "";
  return failed ? "没读到（主机接口不可达）" : "加载中…";
}

export type HostNote = {
  /** 空串 = 无需提示（正常读到且在线） */
  text: string;
  /** true = 琥珀色（数据不可信 / 读失败 / 离线旧帧）；false = 次要灰（加载中、明确不存在） */
  warn: boolean;
};

/** 选中主机的说明行，按「能否相信这一帧」的优先级给出：
 *  加载中 / 没读到 / 刷新失败 / 离线旧帧。
 *  includeOffline=false 时不含离线说明（大图状态行已写明「离线 + 多久前」）。 */
export function hostNote(
  v: Pick<HostView, "detail" | "detailRead" | "detailError" | "detailFailed">,
  includeOffline = true
): HostNote {
  if (!v.detailRead) {
    if (v.detailError === "notfound") {
      return { text: "主机不存在或尚未上报", warn: false };
    }
    if (v.detailError === "unreachable") {
      return { text: "没读到（主机接口不可达）", warn: true };
    }
    return { text: "加载中…", warn: false };
  }
  if (v.detailFailed) return { text: "刷新失败，显示上一帧", warn: true };
  if (includeOffline && v.detail && !v.detail.online) {
    return {
      text: `离线，以下是 ${ageText(v.detail.age_sec)}的最后一帧`,
      warn: true
    };
  }
  return { text: "", warn: false };
}
