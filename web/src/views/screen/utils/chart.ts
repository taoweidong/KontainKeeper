/** 大屏图表实例的注册与生命周期。
 *
 *  按需注册（echarts/core），与 detail / trend 两页各管各的 use 列表；实例封装
 *  仿 trend 的 useTrendChart（init / resize / dispose），差别在 devicePixelRatio：
 *  舞台整块被 CSS transform 放大（4K 屏 ×2），canvas 位图跟着放大发虚，
 *  让 ECharts 按放大后的物理像素出图才能保持锐利。
 */
import {
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance,
  type InjectionKey,
  type Ref
} from "vue";
import { useResizeObserver } from "@vueuse/core";
import * as echarts from "echarts/core";
import { BarChart, GaugeChart, LineChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsCoreOption, EChartsType } from "echarts/core";

echarts.use([
  LineChart,
  BarChart,
  GaugeChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer
]);

/** 出图用的像素比：至少 2（小屏预览也清晰），舞台放大后跟随放大倍数。 */
export function chartDpr(scale: number, dpr = 1): number {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return Math.max(2, s * d);
}

/** 舞台缩放系数的注入键：页面根 provide，各图表实例 inject——
 *  组件树里不用把 scale 一层层传下去。 */
export const SCREEN_SCALE: InjectionKey<Ref<number>> =
  Symbol("kk-screen-scale");
const SCALE_ONE = ref(1);

/** 挂一个图表实例到容器上：ResizeObserver 自适应宽度，卸载时 dispose。
 *  返回 setter 供模板 ref 使用；数据变化后由调用方显式调 render()。 */
export function useScreenChart(getOption: () => EChartsCoreOption | null) {
  const chart = ref<EChartsType | null>(null);
  const el = ref<HTMLElement | null>(null);
  const scale = inject(SCREEN_SCALE, SCALE_ONE);
  let dprUsed = 0;

  function wantDpr(): number {
    const base =
      typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    return chartDpr(scale.value, base);
  }

  function render() {
    if (!el.value) return;
    const want = wantDpr();
    // 像素比变了（窗口缩放）只能重建实例——init 之后 ECharts 不提供改它的入口；
    // 容器换了节点（空态与图表互斥渲染）同样要重建，旧实例还拴在已卸载的 DOM 上
    if (
      chart.value &&
      (want !== dprUsed || chart.value.getDom() !== el.value)
    ) {
      chart.value.dispose();
      chart.value = null;
    }
    if (!chart.value) {
      chart.value = echarts.init(el.value, undefined, {
        devicePixelRatio: want
      });
      dprUsed = want;
    }
    const opt = getOption();
    // merge 而非 notMerge：每 10s 全量重建会重置动画与数值滚动
    if (opt) chart.value.setOption(opt, false);
  }

  useResizeObserver(el, () => chart.value?.resize());
  // 容器在「空态 ↔ 图表」之间 v-if / v-show 切换时 el 会换节点，跟着重画
  watch(el, () => render());
  onMounted(render);
  onBeforeUnmount(() => {
    chart.value?.dispose();
    chart.value = null;
  });
  if (scale !== SCALE_ONE) watch(scale, () => render());

  /** 模板 ref 一律用它，不要绑 `el`：Vue 3.5 起 v-for 里的 `:ref` 若绑定一个
   *  ref 对象，Vue 会把值收成数组（[dom]），echarts.init 拿到的就不是 DOM 了
   *  （ResourceHistograms 三张直方图实测：this.dom.getContext is not a function）。
   *  函数 ref 不走这条收集逻辑，v-for 内外都是单个节点。 */
  function setEl(dom: Element | ComponentPublicInstance | null) {
    el.value =
      dom && typeof HTMLElement !== "undefined" && dom instanceof HTMLElement
        ? dom
        : null;
  }

  return { chart, el, setEl, render };
}
