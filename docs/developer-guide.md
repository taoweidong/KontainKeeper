# KontainKeeper 二次开发指南

> 定位：从「准备改代码」到「可以提交」的操作手册。
> 前置：[development.md](development.md) 已跑通三端；[architecture.md](architecture.md) 已建立组件边界概念；
> [constraints.md](constraints.md) 与 [`AGENTS.md`](../AGENTS.md) 已读过。

---

## 1. 开发闭环（关键流程）

```text
读约束 → 出方案（复杂改动）→ 建分支 → 实现 → 加/改测试 → 本地门禁 → 提交 → 直连推送
  │            │              │        │         │          │
 constraints.md  docs/      git     本文 §3    本文 §4   scripts/quality_gate.sh
```

规则：

1. **先方案后动手**：复杂改动先在 `docs/` 写方案评审；用户说「给出设计方案」时**只出方案、不动代码**。
2. **增量交付**：一次提交只做一件事，按模块拆分；后端优先重构，前端随后同步。
3. **测试先行/随行**：改语义的修复必须随附锁定新语义的回归测试，docstring 标注缺陷编号；
   禁止跳过、注释、搁置测试。
4. **门禁唯一入口**：`bash scripts/quality_gate.sh`，提交前必须全绿。
5. **推送直连**：不配置 git proxy；本项目按用户约定走直连。

---

## 2. 开发规范速查（路由）

> 规则正文唯一来源：[`../AGENTS.md`](../AGENTS.md)；按主题整理与违反后果：[`constraints.md`](constraints.md)。
> 本节只做“改什么 → 读哪节”的路由，不复制规则文本。

| 你要改的 | 先读约束 | 操作步骤 |
|---|---|---|
| 新增/重构 Python 模块 | [`constraints.md` §2](constraints.md#2-python-编码约束) | 本文 §3 |
| 服务端 Store / 表 / 三库方言 | [`constraints.md` §3](constraints.md#3-后端与存储) | 本文 §3.7 |
| Agent 采集 / 传输 / 命令 | [`constraints.md` §4](constraints.md#4-agent-与协议) | 本文 §3.3–§3.5 |
| 前端页面 / 轮询 / 大屏 | [`constraints.md` §5](constraints.md#5-前端) | 本文 §3.2 / §3.8 |
| 安全 / 日志 / 部署形态 | [`constraints.md` §6](constraints.md#6-安全与运维) | [`deployment.md`](deployment.md) |
| 测试 / 提交 / 协作 | [`constraints.md` §7](constraints.md#7-协作规范) | 本文 §4–§5 |

---

## 3. 按场景操作

### 3.1 新增 REST 端点

1. 在 `server/src/kk_server/controllers/` 新建或扩展模块；模块级 `APIRouter(prefix=…, dependencies=[Depends(current_user)])`，
   router 级默认拒绝。
2. 写操作需要管理员时用 `AdminUser`；Agent 侧接口用 `agent_ip_auth`（真实 TCP 源 IP）。
3. 在 `controllers/__init__.py:register()` 追加 `include_router`，**赶在静态 catch-all mount 之前**。
4. 写操作落审计 `store.add_audit`；涉及 DB 变更走 §3.7。
5. 前端在 `web/src/api/` 加封装与 co-located spec。
6. 测试用 `httpx.AsyncClient` + `ASGITransport` 直打 `create_app`，不依赖真实端口。

### 3.2 新增前端页面

1. 新建 `web/src/views/<域>/<页>/index.vue`，数据流放 `utils/hook.ts(x)`，业务逻辑写 co-located `*.spec.ts`。
2. **必须同步 `server/src/kk_server/models/_store_rbac.py` 的 `_BUILTIN_MENUS` 种子**：
   `name/path/component` 与 views 一一对应，漏种子则菜单不注册、页面不可达。
3. 轮询统一 `const { setPoll, clearPoll } = usePolls()`；不要直接 `setInterval`，也不要用模块级全局函数。
4. 图标用 `kkIcons.ts` 离线词汇表（运行时零网络，离线部署红线）；状态与格式化用 `kk.ts` 单一真相。
5. admin-only 页挂 Rbac 子树；`pnpm build` 后产物同步到 `server/src/kk_server/web/`。
6. 大屏页面另读 [architecture.md §5](architecture.md#5-设计决策) 的 `.kk-screen` 隔离约束。

### 3.3 新增内置采集项

1. `agent/src/kk_agent/collector.py` 写 `fn(state, cfg) -> (part_dict, state_patch)` 并注册进 `ITEMS`。
2. **同步 `server/src/kk_server/config.py:COLLECT_ITEMS`**：双端白名单漂移由测试抓。
3. 若新增字段属于默认上报契约（如 `hostname` / `employee_id`），按 §3.6 处理协议文档与测试。
4. 新增模块（尤其协议字段生产者）必须连带单测。

### 3.4 新增自定义采集插件

不需要改代码。在 `KK_PLUGIN_DIR` 放 `*.py`（下划线开头不加载）：

```python
def collect() -> dict:
    return {"queue_len": 3, "service_ok": True}
```

> 说明：`collect()` 是插件协议的固定签名，属于 [`AGENTS.md`](../AGENTS.md) 允许的第三方契约例外，
> 插件文件内不需要再包一层类。

契约：`collect()` 无参，返回 JSON 可序列化字典，汇入心跳 `custom` 字段；序列化后 ≤64KB；
超时/坏输出隔离到 mtime 变化。`kind=plugin_reload` 命令可立即触发重扫。
**没有「命令插件」机制**：自定义命令逻辑用 `kind=shell` 下发 argv 调主机脚本。

### 3.5 新增命令 kind / 改执行语义

- 命令 kind 只有 `shell` / `collect` / `plugin_reload`（内部 `update`）；新增 kind 需同时改 Agent 执行器、服务端 API 校验与前端面板。
- 前端 cmdline 恒 `use_shell=true`（整条经 `sh -c`）；argv 数组直 exec 不经 shell。
- 服务端 API 层对 `use_shell=false` 的 cmdline 仍走 `shlex.split`——Windows 含空格路径会被拆坏，调 API 优先 argv 数组。
- 任何改动都不得绕过命令黑名单与审计。

### 3.6 改协议字段

必须同步四处：

1. `agent/src/kk_agent/config.py` 的 `PROTO_VER`；
2. `server/src/kk_server/__init__.py` 的 `PROTO_VER`；
3. `proto/messages.md`；
4. 双端测试。

补充规则：

- 可选新增字段（如 v4 的 `env/group/labels/caps`，以及默认字段 `hostname/employee_id`）可不抬 `PROTO_VER`；
- `ACCEPT_PROTO_VERS` 是精确集合；关闭 v3 兼容窗口前必须看统计 `proto_v3_received` 归零，否则全网闪断；
- 默认上报字段（身份、版本）不受 `KK_HB_ITEMS` 精简影响；
- HTTP/SSE 通道复用同一帧格式，见 [`proto/messages.md` §8](../proto/messages.md)。

### 3.7 数据库变更

- 新表用 `kk_` 前缀、定长 `String(n)` 主键、大字段 `_long_text()`（MySQL 必须 LONGTEXT，TEXT 仅 64KB）。
- 新列登记 `tables._ADD_COLUMNS`；`create_all` 只建表不加列。
- 方言差异只进 `_engine_kwargs` / `Store._upsert` / `_ensure_schema`+`_pg_tune` / 批删助手。
- 批删按主键 `IN`，不用 `DELETE...LIMIT`；PG/SQLite 单语句变体，MySQL 保留两段式。
- PG 专属调优进 `_pg_tune`（表级幂等、表属主可执行、PG18 特性须 `server_version_num` 守卫）。
- 新表登记进 `tests/_kk_db.py` 的 TRUNCATE 清单。

### 3.8 改数据大屏

- 路由 `/#/screen` 是独立顶级路由，不套 Layout；需登录，纯前端聚合既有只读接口。
- 样式选择器一律挂在 `.kk-screen` 下，类名不得与 `src/style/kk.scss` 词汇同名。
- 若新增缩放/尺寸监听，注意 `ResizeObserver` 反馈环；已有 `scrollbar-gutter: stable` 修复与
  [F11 抖动分析](archive/frontend-screen-f11-jitter-analysis-2026-12-20.md)，改动后必须实测全屏切换。

---

## 4. 测试与回归

| 改动 | 必跑 | 必加 |
|---|---|---|
| Agent 采集 / 传输 | `pytest agent/tests` | 帧字段、主题、QoS 契约锁 |
| Server controller / service | `pytest server/tests` | ASGITransport 用例 + 审计断言 |
| Store / DB | `pytest server/tests` + `scripts/db_smoke.py` | 三库方言路径锁 |
| 前端逻辑 | `pnpm test` | `*.spec.ts` co-located |
| 前端类型 / 构建 | `pnpm typecheck && pnpm build` | 产物同步检查 |
| 协议 | 双端全量 | 兼容窗口与字段生产者测试 |
| 全量提交前 | `bash scripts/quality_gate.sh` | 门禁全绿 |

新用例不得依赖真实 Broker / 网络 / 真实时钟 / 执行顺序；需要真实 Broker 的语义用
`scripts/mqtt_e2e.py` 单独冒烟，真环境验收用 [e2e-real-env.md](e2e-real-env.md)。

汇总不要用 `| tail`：失败行在进度条之前会被截掉。用 `--junitxml` 解析 `tests/failures/errors/skipped`。

---

## 5. 提交前检查清单

- [ ] `bash scripts/quality_gate.sh` 全绿
- [ ] 改过前端：`pnpm build` 通过且产物已同步 `server/src/kk_server/web/`
- [ ] 改过协议：双端 `PROTO_VER`、协议文档、双端测试齐全
- [ ] 改过 DB：新列登记 `_ADD_COLUMNS`，新表登记 TRUNCATE 清单，方言只在汇聚点
- [ ] 改过页面：菜单种子同步，`usePolls()` / `kkIcons.ts` / `kk.ts` 未绕过
- [ ] 新增 `.py`：以类组织，模块级函数只留明确例外
- [ ] 安全相关：黑名单与审计未绕过，日志无口令/token
- [ ] 提交信息为中文 conventional commits，标注缺陷编号
- [ ] 推送走直连（不配置代理）

---

## 6. 常见失败模式

| 现象 | 根因 | 处理 |
|---|---|---|
| 门禁后端红灯但看不到失败行 | 用 `| tail` 截断了进度条前的失败信息 | 用 `--junitxml` 解析计数 |
| pytest 收集期 ImportError | 类化重构后漏改某个测试引用 | 全局搜索旧函数名，逐个替换 |
| 新增页面 404 | 漏同步 `_store_rbac.py` 菜单种子 | 补种子，确认 path/component 与 views 一致 |
| 指标不出现 | 把 status 上线当成有指标 | 等首帧心跳，断言 `metrics.mem_mb` 非空 |
| 命令在 Windows 路径被拆坏 | `use_shell=false` 的 cmdline 走 shlex.split | 改传 argv 数组 |
| 大屏全屏抖动 | 尺寸监听与滚动条形成反馈环 | 保持 `scrollbar-gutter: stable`，实测全屏切换 |
| 关 v3 后全网掉线 | 存量 Agent 未升完 | 先确认 `proto_v3_received` 归零 |

---

相关文档：[架构约束索引](constraints.md) · [框架设计总览](architecture.md) ·
[开发环境搭建](development.md) · [`AGENTS.md`](../AGENTS.md)

最后更新：2026-12-20 · 冲突时以代码与 `git` 历史为准
