/** 状态呈现与加载态文案的回归锁（views/screen/utils/state.ts）。 */
import { describe, expect, it } from "vitest";
import type { HostDetail } from "@/api/containers";
import { blankText, hostDot, hostNote, hostStateLabel } from "./state";

const detail = (over: Partial<HostDetail> = {}): HostDetail =>
  ({ online: true, status_reason: "", age_sec: 12, ...over }) as HostDetail;

describe("hostDot / hostStateLabel：三态圆点与文案", () => {
  it("没读到 = 空心点 + 加载中", () => {
    expect(hostDot(null)).toBe("kk-dot--idle");
    expect(hostStateLabel(null)).toBe("加载中");
  });

  it("在线 / 更新中 / 离线 各有自己的圆点与文案", () => {
    expect(hostDot(detail())).toBe("kk-dot--live");
    expect(hostStateLabel(detail())).toBe("在线");
    const up = detail({ online: false, status_reason: "updating" });
    expect(hostDot(up)).toBe("kk-dot--warn");
    expect(hostStateLabel(up)).toBe("更新中");
    const off = detail({ online: false });
    expect(hostDot(off)).toBe("kk-dot--idle");
    expect(hostStateLabel(off)).toBe("离线");
  });
});

describe("blankText：机队面板空态文案", () => {
  it("读到过就是空串，不管上一轮是否失败", () => {
    expect(blankText(true, false)).toBe("");
    expect(blankText(true, true)).toBe("");
  });

  it("没读到过：加载中与接口不可达分开说（首帧不许谎报故障）", () => {
    expect(blankText(false, false)).toBe("加载中…");
    expect(blankText(false, true)).toBe("没读到（主机接口不可达）");
  });
});

describe("hostNote：选中主机的说明行", () => {
  const unread = {
    detail: null,
    detailRead: false,
    detailError: "",
    detailFailed: false
  };

  it("加载中 / 没读到 / 不存在：文案与警示档位", () => {
    expect(hostNote(unread)).toEqual({ text: "加载中…", warn: false });
    expect(hostNote({ ...unread, detailError: "unreachable" })).toEqual({
      text: "没读到（主机接口不可达）",
      warn: true
    });
    expect(hostNote({ ...unread, detailError: "notfound" })).toEqual({
      text: "主机不存在或尚未上报",
      warn: false
    });
  });

  it("读到过且在线：没有说明", () => {
    expect(
      hostNote({
        detail: detail(),
        detailRead: true,
        detailError: "",
        detailFailed: false
      })
    ).toEqual({ text: "", warn: false });
  });

  it("刷新失败优先于离线说明（这一帧是旧的，原因写刷新失败）", () => {
    expect(
      hostNote({
        detail: detail({ online: false }),
        detailRead: true,
        detailError: "",
        detailFailed: true
      })
    ).toEqual({ text: "刷新失败，显示上一帧", warn: true });
  });

  it("离线：横带带「最后一帧」说明，大图（includeOffline=false）不带", () => {
    const v = {
      detail: detail({ online: false, age_sec: 600 }),
      detailRead: true,
      detailError: "",
      detailFailed: false
    };
    const n = hostNote(v);
    expect(n.warn).toBe(true);
    expect(n.text).toContain("离线");
    expect(n.text).toContain("最后一帧");
    expect(hostNote(v, false)).toEqual({ text: "", warn: false });
  });
});
