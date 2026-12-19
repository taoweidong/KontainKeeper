/** 选中主机的状态呈现（圆点修饰类 + 文案）。
 *
 *  主应用的 kk-state 圆点用的是 EP 文字变量（亮色主题下是深灰字），放到大屏
 *  的深底上读不出来，所以这里按同一套三态语义（在线 / 更新中 / 离线）
 *  给出大屏自己的圆点类名——判级与 utils/kk 的 hostStateText 是同一个真相。 */
import type { HostDetail } from "@/api/containers";
import { hostStateText } from "@/utils/kk";

export function hostDot(detail: HostDetail | null): string {
  if (!detail) return "kk-dot--idle";
  if (detail.online) return "kk-dot--live";
  return detail.status_reason === "updating" ? "kk-dot--warn" : "kk-dot--idle";
}

export function hostStateLabel(detail: HostDetail | null): string {
  return detail ? hostStateText(detail) : "加载中";
}
