/** 数据大屏数据流的回归锁（views/screen/utils/hook.ts 的 useScreenData）。
 *
 *  挂一个最小宿主组件（jsdom + @vue/test-utils），让 onMounted 与 usePolls 的
 *  作用域清理真实运行。锁住的语义：
 *  - 三路轮询的 key、间隔与「仅选中时才发单机请求」；
 *  - 切主机时迟到回包整条丢弃（QR-W4），旧主机的读数立即退场；
 *  - 单路失败保留上一轮真值、只把读数变冷（QR-W16 / W5）；
 *  - 卸载后本页的轮询全部停表；404 与不可达分流（QR1121-W9 同款）。
 *  全程 fake timers，无真实等待。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, ref, type Ref } from "vue";
import { mount } from "@vue/test-utils";
import type { HostDetail, HostSummary } from "@/api/containers";
import { pollKeys } from "@/utils/kkPoll";

const api = vi.hoisted(() => ({
  listHosts: vi.fn(),
  getStats: vi.fn(),
  getHost: vi.fn(),
  getHostMetrics: vi.fn()
}));

vi.mock("@/api/containers", () => ({
  listHosts: api.listHosts,
  getHost: api.getHost,
  getHostMetrics: api.getHostMetrics
}));
vi.mock("@/api/system", () => ({ getStats: api.getStats }));

import {
  FLEET_INTERVAL,
  HOST_INTERVAL,
  METRICS_INTERVAL,
  POLL_FLEET,
  POLL_HOST,
  POLL_METRICS,
  useScreenData
} from "./hook";

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const host = (pod: string, over: Partial<HostSummary> = {}): HostSummary =>
  ({
    pod,
    image: "",
    agent_ver: "0.1.0",
    latest_agent_ver: "",
    agent_outdated: false,
    online: true,
    age_sec: 5,
    cpu: 10,
    mem_mb: 1024,
    disk_pct: 50,
    disk_alert: false,
    status_reason: "",
    host_type: "container",
    os_name: "",
    ip: "",
    group_name: "",
    proto_ver: 4,
    docker_total: 0,
    docker_running: 0,
    docker_unhealthy: 0,
    caps: {},
    ...over
  }) as HostSummary;

const hostList = (items: HostSummary[]) => ({
  items,
  total: items.length,
  online: items.length,
  alerts: 0,
  latest_agent_ver: "",
  outdated: 0
});

const detailOf = (pod: string): HostDetail =>
  // 只带用例读到的字段，其余交给类型系统闭嘴（host() 工厂同款做法）
  ({
    pod,
    metrics: { mem_pct: 50 },
    host_type: "container"
  }) as unknown as HostDetail;

const metricsOf = (pod: string) => ({
  pod,
  hours: 24,
  source: "raw" as const,
  series: [],
  mem_limit: null,
  disk_limit: 85,
  disk_limit_raw: null
});

type Data = ReturnType<typeof useScreenData>;

function setup() {
  const selectedPod = ref<string | null>(null);
  let data!: Data;
  const wrapper = mount(
    defineComponent({
      setup() {
        data = useScreenData(selectedPod as Ref<string | null>);
        return () => h("div");
      }
    })
  );
  return { wrapper, selectedPod, data };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  api.listHosts.mockResolvedValue(hostList([host("a"), host("b")]));
  api.getStats.mockResolvedValue({ ok: true });
  api.getHost.mockImplementation(async (pod: string) => detailOf(pod));
  api.getHostMetrics.mockImplementation(async (pod: string) => metricsOf(pod));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("useScreenData：轮询编排", () => {
  it("挂载即拉机队并注册 10s 轮询；未选中主机时不发任何单机请求", async () => {
    const { data } = setup();
    await flush();
    expect(api.listHosts).toHaveBeenCalledTimes(1);
    expect(api.listHosts.mock.calls[0][0]).toBe("summary");
    expect(api.listHosts.mock.calls[0][1]).toEqual({
      sort: "pod",
      order: "asc"
    });
    expect(api.getStats).toHaveBeenCalledTimes(1);
    expect(api.getHost).not.toHaveBeenCalled();
    expect(api.getHostMetrics).not.toHaveBeenCalled();
    expect(pollKeys()).toEqual([POLL_FLEET]);
    expect(data.hosts.value.map(r => r.pod)).toEqual(["a", "b"]);
    expect(data.hostsRead.value).toBe(true);
    expect(data.statsRead.value).toBe(true);
    expect(data.pollFailed.value).toBe(false);
    expect(data.samples.value).toHaveLength(1);
  });

  it("机队每 10s 刷新一次，采样缓冲随之追加", async () => {
    setup();
    await flush();
    vi.advanceTimersByTime(FLEET_INTERVAL);
    await flush();
    vi.advanceTimersByTime(FLEET_INTERVAL);
    await flush();
    expect(api.listHosts).toHaveBeenCalledTimes(3);
    expect(api.getStats).toHaveBeenCalledTimes(3);
  });

  it("选中主机后立即拉详情与序列，并注册 10s / 60s 两路轮询", async () => {
    const { data, selectedPod } = setup();
    await flush();
    selectedPod.value = "a";
    await flush();
    expect(api.getHost).toHaveBeenCalledWith("a");
    expect(api.getHostMetrics).toHaveBeenCalledWith("a", 24);
    expect(data.detail.value?.pod).toBe("a");
    expect(data.detailRead.value).toBe(true);
    expect(data.metricsRead.value).toBe(true);
    expect([...pollKeys()].sort()).toEqual(
      [POLL_FLEET, POLL_HOST, POLL_METRICS].sort()
    );

    // 一分钟内：详情 6 次（10s 一次），序列只再拉 1 次（60s 一次）。
    // 逐 tick 推进并在中间冲刷微任务：一次 advance 六个 tick 会被 kkPoll 的
    // 在途防重入合并成一次（kkPoll.spec 同款写法）。
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(HOST_INTERVAL);
      await flush();
    }
    expect(api.getHost).toHaveBeenCalledTimes(7);
    expect(api.getHostMetrics).toHaveBeenCalledTimes(2);
    expect(HOST_INTERVAL).toBe(10_000);
    expect(METRICS_INTERVAL).toBe(60_000);
  });

  it("取消选中：读数立即清空，两路单机轮询停表", async () => {
    const { data, selectedPod } = setup();
    await flush();
    selectedPod.value = "a";
    await flush();
    selectedPod.value = null;
    await flush();
    expect(data.detail.value).toBeNull();
    expect(data.metrics.value).toBeNull();
    expect(data.detailRead.value).toBe(false);
    expect(pollKeys()).toEqual([POLL_FLEET]);
  });

  it("卸载后本页注册的轮询全部停表", async () => {
    const { wrapper, selectedPod } = setup();
    await flush();
    selectedPod.value = "a";
    await flush();
    wrapper.unmount();
    expect(pollKeys()).toEqual([]);
  });
});

describe("useScreenData：竞态与失败", () => {
  it("切主机后上一台的迟到回包整条丢弃（QR-W4）", async () => {
    const { data, selectedPod } = setup();
    await flush();
    const slow = deferred<HostDetail>();
    api.getHost.mockImplementationOnce(() => slow.promise);
    selectedPod.value = "a";
    await flush();
    selectedPod.value = "b";
    await flush();
    expect(data.detail.value?.pod).toBe("b");

    slow.resolve(detailOf("a"));
    await flush();
    expect(data.detail.value?.pod).toBe("b");
  });

  it("切主机时旧主机的读数立即退场，加载期间不显示上一台的数据", async () => {
    const { data, selectedPod } = setup();
    await flush();
    selectedPod.value = "a";
    await flush();
    expect(data.detail.value?.pod).toBe("a");
    const slow = deferred<HostDetail>();
    api.getHost.mockImplementationOnce(() => slow.promise);
    selectedPod.value = "b";
    await flush();
    expect(data.detail.value).toBeNull();
    expect(data.detailRead.value).toBe(false);
  });

  it("列表这一路失败：保留上一轮主机与采样，读数变冷；恢复后变暖", async () => {
    const { data } = setup();
    await flush();
    const before = data.hosts.value;
    api.listHosts.mockRejectedValueOnce(new Error("boom"));
    vi.advanceTimersByTime(FLEET_INTERVAL);
    await flush();
    expect(data.hosts.value).toBe(before);
    expect(data.hostsRead.value).toBe(true);
    expect(data.samples.value).toHaveLength(1);
    expect(data.pollFailed.value).toBe(true);

    vi.advanceTimersByTime(FLEET_INTERVAL);
    await flush();
    expect(data.pollFailed.value).toBe(false);
    expect(data.samples.value).toHaveLength(2);
  });

  it("统计这一路失败不影响主机这一路，各记各的「读到过」", async () => {
    const { data } = setup();
    await flush();
    api.getStats.mockRejectedValueOnce(new Error("boom"));
    vi.advanceTimersByTime(FLEET_INTERVAL);
    await flush();
    expect(data.hostsRead.value).toBe(true);
    expect(data.statsRead.value).toBe(true);
    expect(data.stats.value).toEqual({ ok: true });
    expect(data.pollFailed.value).toBe(true);
  });

  it("两路都没读到之前「读到过」是 false：0 与没读到是两件事（QR-W16）", async () => {
    api.listHosts.mockRejectedValue(new Error("down"));
    api.getStats.mockRejectedValue(new Error("down"));
    const { data } = setup();
    await flush();
    expect(data.hostsRead.value).toBe(false);
    expect(data.statsRead.value).toBe(false);
    expect(data.hostList.value).toBeNull();
    expect(data.stats.value).toBeNull();
    expect(data.pollFailed.value).toBe(true);
  });

  it("序列失败时保留上一批曲线并标记，不拿空序列盖掉真曲线", async () => {
    const { data, selectedPod } = setup();
    await flush();
    selectedPod.value = "a";
    await flush();
    const before = data.metrics.value;
    api.getHostMetrics.mockRejectedValueOnce(new Error("boom"));
    await data.loadMetrics();
    expect(data.metrics.value).toBe(before);
    expect(data.metricsRead.value).toBe(true);
    expect(data.metricsFailed.value).toBe(true);
  });

  it("详情 404 说「不存在」，其余错误说「没读到」（QR1121-W9 同款分流）", async () => {
    const { data, selectedPod } = setup();
    await flush();
    api.getHost.mockRejectedValueOnce({ response: { status: 404 } });
    selectedPod.value = "ghost";
    await flush();
    expect(data.detailError.value).toBe("notfound");
    expect(data.detailRead.value).toBe(false);

    api.getHost.mockRejectedValueOnce(new Error("net"));
    await data.loadHost();
    expect(data.detailError.value).toBe("unreachable");
  });
});
