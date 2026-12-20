/** 动态路由注册的回归锁：数据大屏（RBAC 内置菜单 Screen）必须注册为顶级
 *  全屏路由（不挂 Root/Layout）；普通菜单仍挂 Root.children。曾因把 Screen
 *  也压进 Root.children，真实浏览器里大屏被 Layout 包裹并裁切。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const added: any[] = [];
  const root: any = {
    path: "/",
    name: "Root",
    children: [],
    meta: { showLink: false, rank: -1 }
  };
  const permission = {
    handleWholeMenus: vi.fn(),
    flatteningRoutes: [] as any[]
  };
  const multiTags = {
    getMultiTagsCache: false,
    handleTags: vi.fn()
  };
  const router = {
    options: { routes: [] as any[] },
    addRoute: vi.fn((route: any) => {
      added.push(route);
    }),
    hasRoute: vi.fn((name: string) => added.some(r => r.name === name)),
    getRoutes: vi.fn(() => [
      { path: "/", name: "Root", children: root.children }
    ])
  };
  return {
    router,
    permission,
    multiTags,
    reset() {
      added.length = 0;
      root.children.length = 0;
      router.options.routes = [root];
      router.addRoute.mockClear();
      router.hasRoute.mockClear();
      router.getRoutes.mockClear();
      permission.handleWholeMenus.mockClear();
      multiTags.handleTags.mockClear();
    },
    added,
    root
  };
});

vi.mock("@/router/index", () => ({ router: h.router }));
vi.mock("@/store/modules/permission", () => ({
  usePermissionStoreHook: () => h.permission
}));
vi.mock("@/store/modules/multiTags", () => ({
  useMultiTagsStoreHook: () => h.multiTags
}));
vi.mock("@/api/routes", () => ({ getAsyncRoutes: vi.fn() }));

import { handleAsyncRoutes } from "./utils";

const screenRoute = {
  path: "/screen",
  name: "Screen",
  component: "/src/views/screen/index.vue",
  meta: { title: "数据大屏", icon: "ep/data-board", rank: 6, showLink: true }
};

const homeRoutes = [
  {
    path: "/home",
    name: "Home",
    component: "Layout",
    meta: { title: "首页", icon: "ep/home-filled", rank: 0, showLink: true },
    children: [
      {
        path: "/welcome",
        name: "Welcome",
        component: "/src/views/welcome/index.vue",
        meta: { title: "首页", rank: 1, showLink: true }
      }
    ]
  }
];

beforeEach(() => {
  h.reset();
});

describe("handleAsyncRoutes: 数据大屏以顶级全屏路由注册", () => {
  it("Screen 由 router.addRoute 挂到顶层，不进 Root.children，但仍进入菜单", () => {
    const routeList = [...homeRoutes, screenRoute];
    handleAsyncRoutes(routeList);

    const addedScreen = h.added.find(r => r.name === "Screen");
    expect(addedScreen).toBeDefined();
    expect(addedScreen.path).toBe("/screen");
    expect(addedScreen.meta?.backstage).toBe(true);
    expect(typeof addedScreen.component).toBe("function");
    expect(h.root.children.some((r: any) => r.name === "Screen")).toBe(false);
    expect(h.root.children.some((r: any) => r.name === "Home")).toBe(true);
    expect(h.root.children.some((r: any) => r.name === "Welcome")).toBe(true);
    expect(h.permission.handleWholeMenus).toHaveBeenCalledWith(routeList);
  });

  it("重复初始化不会重复注册 Screen", () => {
    const routeList = [...homeRoutes, screenRoute];
    handleAsyncRoutes(routeList);
    const firstCount = h.added.filter(r => r.name === "Screen").length;
    handleAsyncRoutes(routeList);
    expect(firstCount).toBe(1);
    expect(h.added.filter(r => r.name === "Screen").length).toBe(1);
  });

  it("未下发 Screen（无权限）时不会注册 /screen", () => {
    handleAsyncRoutes(homeRoutes);
    expect(h.added.some(r => r.name === "Screen")).toBe(false);
    expect(h.root.children.some((r: any) => r.path === "/screen")).toBe(false);
  });
});
