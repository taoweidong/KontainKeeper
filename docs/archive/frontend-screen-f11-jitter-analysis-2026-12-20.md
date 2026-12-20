# 数据大屏 F11 全屏「发抖」根因分析与修复（2026-12-20，live 实测）

> **归档文档（非现行）**：本文为历史记录或专项分析，已冻结不再维护；现行口径见 [docs 文档中心](../README.md)，归档清单见 [archive/README.md](README.md)。


> 现象：`/#/screen` 页面按 F11 进出全屏（或点「全屏」按钮）时画面逐帧抖动。
> 方法：msedge 真实浏览器（playwright-cli `--browser=msedge --headed`）+ `requestAnimationFrame`
> 逐帧采样 `clientWidth` / `scrollHeight` / `transform`，不是静态读码推断。
> 触发版本：`9bb3a79 feat(web): 优化数据大屏窗口宽度铺满与字号`（当日 13:39 提交，引入窗口态
> `fill-width` 模式与 `useElementSize(target)` 量测）。

---

## 1. 结论速览

| 项 | 结论 |
|---|---|
| 根因 | **ResizeObserver 反馈环**：舞台缩放由滚动容器 `clientWidth` 驱动，而滚动条的出现/消失改变 `clientWidth`，反过来改变舞台高度，再决定滚动条是否出现——逐帧自激振荡 |
| 触发条件 | 窗口态（`fill-width`）且视口高度落在「舞台高度是否溢出」的临界带内；F11 切全屏时视口高度变化正好跨过该阈值，因此表现为「按 F11 时发抖」 |
| 修复 | 窗口态滚动容器加 `scrollbar-gutter: stable`，滚动条槽位恒定占位，`clientWidth` 不再随滚动条出现/消失跳变 |
| 验证 | 修前 462 帧两档 scale 逐帧横跳；修后 440–447 帧仅 1 档 scale；进出全屏稳态均恒定 |

---

## 2. 反馈环机理（逐节点）

涉及三处代码：

1. `index.vue:72` — `useScreenScale(DESIGN_W, DESIGN_H, { mode, target: screenRoot })`
2. `utils/scale.ts:75-90` — `width = useElementSize(target).width`（量的是 `.kk-screen` 的
   **content-box 宽度，即 `clientWidth`，滚动条占位会被扣掉**）；`scale = width / DESIGN_W`
   （`fill-width` 模式只看宽度）
3. `screen.scss:93` — 窗口态 `.kk-screen--windowed { overflow: hidden auto }`：内容超高时出滚动条

闭环：

```
clientWidth ──scale=clientWidth/1920──▶ 舞台高度(=1080*scale)
    ▲                                        │
    │                                  超过 clientHeight?
    │                                        │
    └──滚动条出现/消失改变 clientWidth──────┘（10px 跳变）
```

- 视口 1699×952 时两档读数：

| 状态 | clientWidth | 滚动条 | scale | 舞台高度 | 结果 |
|---|---|---|---|---|---|
| A | 1699 | 无 | 0.885067 | 955.9 > 952 | 出滚动条 → 转 B |
| B | 1689 | 有 | 0.879858 | 950.2 < 952 | 收滚动条 → 转 A |

两档互为因果，每帧翻转一次 → 肉眼可见的「发抖」。

### 为什么是 F11

`mode: () => (isFullscreen.value ? "fit" : "fill-width")`。F11 时：

- 视口尺寸变化（浏览器 chrome 进出），窗口高度扫过临界带；
- `mode` 在 `fill-width`（用 clientWidth 算 scale）与 `fit`（用 min(视口宽/1920, 视口高/1080)，
  不看滚动条）之间切换。

即使全屏态本身用 `fit` 不抖，进/出全屏的窗口态一侧只要高度落在临界带就自激。临界带的宽度
约等于一个滚动条宽度（实测 10px），窗口高度恰好在这一带内极易触发。

---

## 3. 实测证据

环境：msedge headed，playwright-cli，`page.evaluate` 逐帧采样；视口 `1699×952`（构造在临界带内）。

| 场景 | 帧数 | 不同 scale 数 | 读数 |
|---|---|---|---|
| 修前 · 窗口态 | 462 | **2** | `0.879858` ↔ `0.885067` 逐帧横跳 |
| 修后 · 窗口态（注入验证） | 447 | **1** | `0.879858` 恒定，clientWidth 恒 1689 |
| 修后 · 窗口态（代码生效） | 440 | **1** | `0.879858` 恒定 |
| 修后 · 进/出全屏 | 1060 | 4（瞬时） | 稳态各 1 档；`0.885067` 仅为切 class 的 1 帧间隙 |
| 修后 · 退出全屏稳态 | 440 | **1** | `0.879858` 恒定，无回抖 |

修前逐帧原文（节选，交替出现）：

```
W cw=1699 sh=952 tr=0.879858   ← 无滚动条态（scale 用的是上一帧 clientWidth）
W cw=1689 sh=956 tr=0.885067   ← 有滚动条态
W cw=1699 sh=952 tr=0.879858
W cw=1689 sh=956 tr=0.885067
```

---

## 4. 修复方案

### 4.1 采用：`scrollbar-gutter: stable`（1 处 CSS）

`web/src/views/screen/screen.scss` 的 `.kk-screen--windowed` 加：

```scss
scrollbar-gutter: stable;
```

机理：滚动条槽位始终计入 `clientWidth`——无论内容是否溢出。于是 `clientWidth` 恒为
`视口宽 - 槽位宽`（实测 1699 → 1689），`scale` 恒定，舞台高度恒定，反馈环断开。

- 兼容性：Chrome 94+ / Edge 94+ / Firefox 97+，本项目大屏面向现代浏览器，无降级负担。
- 副作用：窗口态右侧恒定留一条滚动条槽位宽的空隙（无滚动条时也不回收）。窗口态本就允许纵向
  滚动，这条槽位与滚动条同色系，视觉上无感；全屏态移除 `--windowed` 类，不受影响。

### 4.2 备选（未采用）

| 方案 | 做法 | 为何不采用 |
|---|---|---|
| A | `useElementSize` 改量 `border-box` 或 `window.innerWidth` | `window.innerWidth` 不含滚动条，舞台会盖住滚动条区域；`border-box` 仍随 scrollbar 变化，不解决问题 |
| B | 窗口态一律强制 `overflow-y: scroll`（滚动条恒显） | 等效但更丑：内容不长时也常驻一条滚动条轨道；`stable` 只在需要时显示滑块、槽位恒留，更精致 |
| C | `scale` 做滞回/阈值平滑 | 掩盖症状而非断环；数值抖动仍在，且引入状态记忆，复杂且易错 |

---

## 5. 回归口径（已过）

| 编号 | 指标 | 修前 | 修后期望 | 实测 |
|---|---|---|---|---|
| R1 | 临界带窗口态 scale 档数 | 2（逐帧横跳） | 1 | 1 ✅ |
| R2 | clientWidth 恒定 | 1699↔1689 | 恒 1689 | 恒 1689 ✅ |
| R3 | 进/出全屏稳态 | — | 各 1 档，无回抖 | 1 档 ✅ |
| R4 | 静态锁：`scrollbar-gutter: stable` 在 windowed 规则内 | 不存在 | 存在 | `screen.scss.spec.ts` 新增用例 ✅ |

工程门禁：

- `pnpm vitest run src/views/screen/screen.scss.spec.ts src/views/screen/utils/scale.spec.ts` — 20/20 通过
- `pnpm typecheck` — 通过
- `pnpm test` — 57 文件 / 576 用例全通过

---

## 6. 改动文件

- `web/src/views/screen/screen.scss` — `.kk-screen--windowed` 加 `scrollbar-gutter: stable` + 注释说明反馈环
- `web/src/views/screen/screen.scss.spec.ts` — 新增回归用例，锁住槽位恒定占位
- 本文 `docs/frontend-screen-f11-jitter-analysis-2026-12-20.md`

> 说明：本次为已定位根因的缺陷修复，方案经 live 实测（修前复现 + 修后验证）闭环，按项目约定同步
> 归档分析文档。未改 `utils/scale.ts` 的计算逻辑——反馈环断在 CSS 层，改动面最小、风险最低。
