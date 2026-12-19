/** 大屏舞台的等比缩放。
 *
 *  设计稿固定 1920×1080，整块舞台按 `min(视口宽/1920, 视口高/1080)` 缩放后
 *  居中，两侧或上下留边——不用拉伸铺满（非 16:9 的带鱼屏会把圆环拉成椭圆），
 *  也不用 rem/vw 相对布局（同一张图在不同比例的屏上版式会走样）。
 */
import { computed } from "vue";
import { useWindowSize } from "@vueuse/core";

export const DESIGN_W = 1920;
export const DESIGN_H = 1080;

/** 等比缩放系数：取宽高两个方向都能放下的较小值；视口还没量到（0）时回 0 */
export function fitScale(
  vw: number,
  vh: number,
  dw = DESIGN_W,
  dh = DESIGN_H
): number {
  if (!(vw > 0) || !(vh > 0)) return 0;
  return Math.min(vw / dw, vh / dh);
}

/** 舞台定位：transform-origin 取左上角先缩放，再平移到视口中心（留边对称） */
export function stageBox(
  scale: number,
  vw: number,
  vh: number,
  dw = DESIGN_W,
  dh = DESIGN_H
) {
  return {
    width: `${dw}px`,
    height: `${dh}px`,
    left: `${(vw - dw * scale) / 2}px`,
    top: `${(vh - dh * scale) / 2}px`,
    transform: `scale(${scale})`
  };
}

/** 响应式外壳：窗口尺寸变化即重算。useWindowSize 在无 window 的环境
 *  （单测）保持初始值不抛错。 */
export function useScreenScale(dw = DESIGN_W, dh = DESIGN_H) {
  const { width, height } = useWindowSize();
  const scale = computed(() => fitScale(width.value, height.value, dw, dh));
  const box = computed(() =>
    stageBox(scale.value, width.value, height.value, dw, dh)
  );
  return { scale, box };
}
