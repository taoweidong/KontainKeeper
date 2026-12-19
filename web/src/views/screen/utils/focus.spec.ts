/** 两段式状态机的回归锁（views/screen/utils/focus.ts）。
 *  轮播的启停挂在 autoRotate 的 watch 上（异步冲刷），拨完开关要等一拍再断言。 */
import { nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROTATE_MS, useScreenFocus } from "./focus";

const online = ["a", "b", "c", "d"];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(pods: string[] = online) {
  return useScreenFocus(ref<string | null>(null), ref(pods));
}

describe("useScreenFocus：选中 / 放大 / 返回", () => {
  it("初始：没选、中央是热力墙、轮播关", () => {
    const f = setup();
    expect(f.selectedPod.value).toBeNull();
    expect(f.expanded.value).toBe(false);
    expect(f.autoRotate.value).toBe(false);
  });

  it("选中只记主机，不放大；放大后才接管中央", () => {
    const f = setup();
    f.select("b");
    expect(f.selectedPod.value).toBe("b");
    expect(f.expanded.value).toBe(false);
    f.expand();
    expect(f.expanded.value).toBe(true);
  });

  it("返回机队：回到全景但保留选中", () => {
    const f = setup();
    f.select("b");
    f.expand();
    f.collapse();
    expect(f.expanded.value).toBe(false);
    expect(f.selectedPod.value).toBe("b");
  });

  it("取消选中：全部归零", () => {
    const f = setup();
    f.select("b");
    f.expand();
    f.clearSelect();
    expect(f.selectedPod.value).toBeNull();
    expect(f.expanded.value).toBe(false);
    expect(f.autoRotate.value).toBe(false);
  });
});

describe("useScreenFocus：轮播", () => {
  it("开启即切到下一台在线主机并进入大图；之后每个间隔切一台，到尾绕回", async () => {
    const f = setup();
    f.select("a");
    f.autoRotate.value = true;
    await nextTick();
    expect(f.selectedPod.value).toBe("b");
    expect(f.expanded.value).toBe(true);

    vi.advanceTimersByTime(ROTATE_MS);
    expect(f.selectedPod.value).toBe("c");
    vi.advanceTimersByTime(ROTATE_MS);
    expect(f.selectedPod.value).toBe("d");
    vi.advanceTimersByTime(ROTATE_MS);
    expect(f.selectedPod.value).toBe("a");

    f.autoRotate.value = false;
    await nextTick();
  });

  it("没选中时从第一台开始", async () => {
    const f = setup();
    f.autoRotate.value = true;
    await nextTick();
    expect(f.selectedPod.value).toBe("a");
    expect(f.expanded.value).toBe(true);

    f.autoRotate.value = false;
    await nextTick();
  });

  it("关掉轮播 = 回到全景：大图收起、选中保留、之后不再切换", async () => {
    const f = setup();
    f.select("a");
    f.autoRotate.value = true;
    await nextTick();
    vi.advanceTimersByTime(ROTATE_MS);
    expect(f.selectedPod.value).toBe("c");

    f.autoRotate.value = false;
    await nextTick();
    expect(f.expanded.value).toBe(false);
    expect(f.selectedPod.value).toBe("c");

    vi.advanceTimersByTime(ROTATE_MS * 3);
    expect(f.selectedPod.value).toBe("c");
  });

  it("轮播中点「返回机队」：轮播一并关掉，之后不再切换", async () => {
    const f = setup();
    f.autoRotate.value = true;
    await nextTick();
    f.collapse();
    await nextTick();
    expect(f.autoRotate.value).toBe(false);
    expect(f.expanded.value).toBe(false);

    vi.advanceTimersByTime(ROTATE_MS * 2);
    expect(f.selectedPod.value).toBe("a");
  });

  it("只有一台在线主机时开轮播：选中它并放大，但不会切走", async () => {
    const f = setup(["only"]);
    f.autoRotate.value = true;
    await nextTick();
    vi.advanceTimersByTime(ROTATE_MS * 2);
    expect(f.selectedPod.value).toBe("only");
    expect(f.expanded.value).toBe(true);

    f.autoRotate.value = false;
    await nextTick();
  });

  it("没有在线主机时开轮播：不选中任何主机", async () => {
    const f = setup([]);
    f.autoRotate.value = true;
    await nextTick();
    vi.advanceTimersByTime(ROTATE_MS);
    expect(f.selectedPod.value).toBeNull();
    expect(f.expanded.value).toBe(false);

    f.autoRotate.value = false;
    await nextTick();
  });
});
