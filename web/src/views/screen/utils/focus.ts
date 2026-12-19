/** 大屏的两段式状态机（纯状态，不碰数据流，可脱离组件单测）。
 *
 *  - selectedPod：选中的主机（null = 没选），由调用方持有并传进来——数据流要跟着
 *    它走，而轮播又要读数据流算出的在线名单，调用方持有才能让依赖只有一个方向。
 *  - expanded：中央是否被单机大图接管。点「放大」或开轮播进入。
 *  - autoRotate：轮播开关，开启即进入大图并每 rotateMs 切到下一台在线主机。
 *
 *  回到全景（collapse）一律保留选中；关掉轮播等同回到全景（看着大图把开关
 *  关掉，画面却停在大图上，是首轮端到端实测出来的缺口）。取消选中（clear）
 *  才全部归零。 */
import { ref, watch, type Ref } from "vue";
import { useIntervalFn } from "@vueuse/core";
import { nextPod } from "./aggregate";

/** 轮播间隔：比读一组读数所需的时间长，又不至于让人以为卡住 */
export const ROTATE_MS = 8000;

export function useScreenFocus(
  selectedPod: Ref<string | null>,
  onlinePods: Ref<string[]>
) {
  /** false = 中央是资源热力墙；true = 中央是选中主机的大图 */
  const expanded = ref(false);
  const autoRotate = ref(false);

  function select(pod: string) {
    selectedPod.value = pod;
  }

  function clearSelect() {
    selectedPod.value = null;
    expanded.value = false;
    autoRotate.value = false;
  }

  function expand() {
    expanded.value = true;
  }

  /** 回到机队全景：保留选中（底部横带继续显示摘要），同时停掉轮播 */
  function collapse() {
    expanded.value = false;
    autoRotate.value = false;
  }

  function rotateOnce() {
    const next = nextPod(onlinePods.value, selectedPod.value);
    // 没有在线主机，或只有当前这一台时不动
    if (next === null || next === selectedPod.value) return;
    selectedPod.value = next;
    expanded.value = true;
  }

  const rotate = useIntervalFn(rotateOnce, ROTATE_MS, { immediate: false });

  watch(autoRotate, on => {
    // pause 幂等：开与关都先停，开的时候紧接着 resume
    rotate.pause();
    if (!on) {
      expanded.value = false;
      return;
    }
    rotateOnce();
    rotate.resume();
  });

  return {
    selectedPod,
    expanded,
    autoRotate,
    select,
    clearSelect,
    expand,
    collapse
  };
}
