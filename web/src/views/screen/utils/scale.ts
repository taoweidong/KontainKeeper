/** 大屏舞台的等比缩放。
 *
 *  设计稿固定 1920×1080，始终等比缩放、不拉伸（否则非 16:9 的屏会把圆环拉成椭圆），
 *  也不用 rem/vw 相对布局（同一张图在不同比例的屏上版式会走样）。
 *  - 全屏（fit）：按 `min(视口宽/1920, 视口高/1080)` 缩放并居中，完整展示不滚动；
 *  - 浏览器窗口内（fill-width）：按视口宽度等比铺满左右，高度超出时从顶部开始纵向滚动，
 *    不再因窗口偏矮而在两侧留白、把整屏字号一起压小。
 */
import { computed, toValue, type MaybeRefOrGetter, type Ref } from "vue";
import { useElementSize, useWindowSize } from "@vueuse/core";

export const DESIGN_W = 1920;
export const DESIGN_H = 1080;

export type ScreenScaleMode = "fit" | "fill-width";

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

/** 按模式取缩放系数：fill-width 只看宽度（可纵向滚动），fit 宽高都放得下 */
export function screenScale(
  vw: number,
  vh: number,
  dw = DESIGN_W,
  dh = DESIGN_H,
  mode: ScreenScaleMode = "fit"
): number {
  if (mode === "fill-width") return vw > 0 ? vw / dw : 0;
  return fitScale(vw, vh, dw, dh);
}

/** 舞台定位：transform-origin 取左上角先缩放，再平移到目标位置。
 *  fit 居中（留边对称）；fill-width 左右贴边，高度足够时垂直居中，不够时顶格以便滚动。 */
export function stageBox(
  scale: number,
  vw: number,
  vh: number,
  dw = DESIGN_W,
  dh = DESIGN_H,
  mode: ScreenScaleMode = "fit"
) {
  const fill = mode === "fill-width";
  const top = fill ? Math.max(0, (vh - dh * scale) / 2) : (vh - dh * scale) / 2;
  return {
    width: `${dw}px`,
    height: `${dh}px`,
    left: `${fill ? 0 : (vw - dw * scale) / 2}px`,
    top: `${top}px`,
    transform: `scale(${scale})`
  };
}

export interface UseScreenScaleOptions {
  /** 缩放模式；默认 fit（保持全屏等比居中）。传 getter 可跟随全屏状态切换 */
  mode?: MaybeRefOrGetter<ScreenScaleMode>;
  /** 量测滚动容器本身，避免纵向滚动条占用的宽度把右侧裁掉 */
  target?: Ref<HTMLElement | null>;
}

/** 响应式外壳：窗口尺寸变化即重算。useWindowSize 在无 window 的环境
 *  （单测）保持初始值不抛错；传入 target 时优先使用容器实测尺寸。 */
export function useScreenScale(
  dw = DESIGN_W,
  dh = DESIGN_H,
  options: UseScreenScaleOptions = {}
) {
  const { width: winWidth, height: winHeight } = useWindowSize();
  const targetSize = options.target ? useElementSize(options.target) : null;
  const width = computed(() =>
    targetSize && targetSize.width.value > 0
      ? targetSize.width.value
      : winWidth.value
  );
  const height = computed(() =>
    targetSize && targetSize.height.value > 0
      ? targetSize.height.value
      : winHeight.value
  );
  const mode = computed<ScreenScaleMode>(() => toValue(options.mode ?? "fit"));
  const scale = computed(() =>
    screenScale(width.value, height.value, dw, dh, mode.value)
  );
  const box = computed(() =>
    stageBox(scale.value, width.value, height.value, dw, dh, mode.value)
  );
  return { scale, box };
}
