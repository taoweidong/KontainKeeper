/** 导航栏「数据大屏」入口的回归锁（SidebarScreenLink.vue）。
 *
 *  数据大屏已纳入 RBAC 菜单（后端内置菜单种子 Screen）：未授权角色不会注册
 *  Screen 路由，导航栏快捷入口必须随菜单授权收起，否则点开只会落到 404；
 *  授权角色点击后仍按路由给出的 href 新标签打开。另锁 remaining.ts 不再静态
 *  重复声明 /screen，避免数据库下发的同名路由与静态路由并存。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";

const h = vi.hoisted(() => ({
  resolve: vi.fn(() => ({ href: "/#/screen" })),
  flatteningRoutes: [] as Array<{ name?: unknown }>
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ resolve: h.resolve })
}));

vi.mock("@/store/modules/permission", () => ({
  usePermissionStoreHook: () => ({ flatteningRoutes: h.flatteningRoutes })
}));

import SidebarScreenLink from "./SidebarScreenLink.vue";
import remainingRoutes from "@/router/modules/remaining";

const mountLink = () =>
  mount(SidebarScreenLink, {
    global: { stubs: { IconifyIconOffline: true } }
  });

beforeEach(() => {
  h.flatteningRoutes = [];
  h.resolve.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SidebarScreenLink", () => {
  it("有 Screen 菜单授权时显示入口，点击按解析后的 href 新标签打开", async () => {
    h.flatteningRoutes = [{ name: "HostMonitor" }, { name: "Screen" }];
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const w = mountLink();
    const entry = w.find(".screen-icon");
    expect(entry.exists()).toBe(true);
    await entry.trigger("click");
    expect(h.resolve).toHaveBeenCalledWith({ name: "Screen" });
    expect(open).toHaveBeenCalledWith("/#/screen", "_blank");
  });

  it("没有 Screen 菜单授权时隐藏入口（不给出会 404 的快捷方式）", () => {
    h.flatteningRoutes = [{ name: "HostMonitor" }, { name: "AuditIndex" }];
    const w = mountLink();
    expect(w.find(".screen-icon").exists()).toBe(false);
  });

  it("remaining.ts 不再静态声明 Screen（由数据库下发的菜单路由唯一注册）", () => {
    expect(remainingRoutes.some(r => r.name === "Screen")).toBe(false);
  });
});
