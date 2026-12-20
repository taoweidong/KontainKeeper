# 架构约束与开发规范索引

> 定位：把仓库根 [`AGENTS.md`](../AGENTS.md) 的承重红线按主题拆开，方便「改哪块读哪块」。
> 本文是**索引与解释**，不替代权威原文。任何冲突以 `AGENTS.md` 为准；协议字段以
> [`proto/messages.md`](../proto/messages.md) 为准；代码事实以源码为准。

---

## 1. 使用方式

| 你准备改什么 | 先读 | 典型违反后果 | 验证方式 |
|---|---|---|---|
| 新增/重构 `.py` | [§2](#2-python-编码约束) | 状态散落、测试难锁、与团队约定冲突 | code review + 结构锁测试 |
| 服务端 Store / 表 | [§3](#3-后端与存储) | 三库行为漂移、旧库缺列、长事务锁表 | `pytest server/tests` + `db_smoke.py` |
| Agent 采集/传输/命令 | [§4](#4-agent-与协议) | 回调阻塞、帧丢失、线程安全问题 | `pytest agent/tests` + `mqtt_e2e.py` |
| 前端页面/大屏 | [§5](#5-前端) | 页面不可达、样式串味、全屏抖动 | `pnpm test` + 浏览器实测 |
| 安全/日志/部署 | [§6](#6-安全与运维) | 命令滥用、凭证泄漏、启动拒启 | 门禁 + 审计断言 + `ci_smoke.sh` |
| 提交与协作 | [§7](#7-协作规范) | 红灯提交、推送失败 | `quality_gate.sh` + 直连 `git push` |

---

## 2. Python 编码约束

**权威原文**：[`AGENTS.md` 关键约束第 1 条](../AGENTS.md)。

- 所有**新增或重构**的 `.py` 必须以类和对象组织：状态与行为封装在类里，模块级函数只作为例外而非默认选择。
- **非必要不使用面向函数的写法**。新模块不得以「先函数化、以后再改」为由落地。
- 允许保留模块级函数的场景：
  - 框架签名强制：pytest `test_*` 用例、FastAPI 路由与依赖、`create_app` 工厂、脚本 `__main__` 入口；
  - 第三方协议要求的回调；
  - 无状态且被多处复用的极小工具——也应优先收进相关类的 `@staticmethod`。
- 既有函数式代码不做一次性全量重写，但**改到哪个模块就按新规收口哪个模块**。

已落地示例：

| 模块 | 类化结果 |
|---|---|
| `agent/src/kk_agent/identity.py` | `EmployeeIdResolver`（含 provider 链与结构锁测试） |
| `server/src/kk_server/services/security.py` | `CommandBlacklist` |
| `server/src/kk_server/models/version.py` | `VersionUtil` |
| `server/src/kk_server/services/frame_gate.py` | `FrameGate` |
| `server/src/kk_server/services/downlink.py` | `RoutingDownlink` |

---

## 3. 后端与存储

**权威原文**：[`AGENTS.md` 关键约束第 3–6、10 条](../AGENTS.md)。

### 3.1 三库方言只许在汇聚点

允许分叉的位置只有：

- 基座引擎装配 `_engine_kwargs`
- `Store._upsert`
- `Store._ensure_schema` + `_pg_tune`
- 批删助手 `_delete_batched` / `_purge_outputs`

不在别处再分叉。具体硬约束：

- MySQL 大字段必须 `LONGTEXT`（`TEXT` 仅 64KB，命令输出 base64 最大 5.6MB 会静默截断）；
- 主键必须定长 `String(n)`；
- MySQL upsert 是 `INSERT IGNORE`（SQLAlchemy 2.0 无 `.ignore()`，必须 `prefix_with("IGNORE")`）；
- PG/SQLite 用 `on_conflict_do_nothing`；
- PG 批量 INSERT 由 SQLAlchemy 2.0 insertmanyvalues 自动拼多值语句，asyncpg 不吃也不需要 `executemany_mode`；
- PG 热表调优在 `_pg_tune`，启动幂等执行。

### 3.2 分批删与新列

- 按主键 `IN` 批删，不用 `DELETE...LIMIT`：PG 不支持，MySQL 是方言写法，SQLite 还要编译期开关。
- PG/SQLite 用单语句变体（子查询内 `LIMIT` 挑批）；MySQL 保留先挑后删两段式 `_key_batches`。
- `create_all` 只建表不加列；新增列必须登记 `tables._ADD_COLUMNS`，由 `setup()` 的 `_ensure_schema` 自动 ALTER。

### 3.3 服务端入口与测试装配

- 入口是工厂 `kk_server.main:create_app`，**没有模块级 `app`**；运行走 `python -m kk_server`。
- 测试用 uvicorn.Server 线程 + `create_app(env)` 时必须 `log_config=None` 且不传 `log_level`，
  否则 uvicorn 的 dictConfig/setLevel 会进程内残留，令日志用例假失败。
- 或用 `httpx.AsyncClient` + `ASGITransport` 直打，不依赖真实端口。

---

## 4. Agent 与协议

**权威原文**：[`AGENTS.md` 关键约束第 2、7–9、11 条](../AGENTS.md)；协议见 [`proto/messages.md`](../proto/messages.md)。

### 4.1 线程模型

- 主循环是单线程事件循环；MQTT socket 只由 paho 后台网络线程触碰。
- 采集/命令/插件在一次性 daemon 线程跑，结果由工作线程直接经 paho 发帧（paho 发布线程安全，不回主线程）。
- 回调里不要做阻塞操作，重活丢给 worker 线程。

### 4.2 命令执行语义

- 前端 cmdline 恒 `use_shell=true`（整条经 `sh -c`，支持管道/重定向/glob）；
- argv 数组直 exec 不经 shell；
- 服务端 API 层对 `use_shell=false` 的 cmdline 仍走 `shlex.split`——Windows 含空格路径会被拆坏，
  调 API 时优先 argv 数组；
- 进程树回收按平台分路：POSIX 用 `os.killpg`，Windows 用 `taskkill /F /T`。

### 4.3 协议与心跳

- 改协议必须同步四处：双端 `PROTO_VER`、`proto/messages.md`、双端测试。
- `ACCEPT_PROTO_VERS` 是精确集合；关闭 v3 兼容窗口前必须确认统计 `proto_v3_received` 归零，
  否则全网闪断。
- 心跳间隔下限 1s；集成测试依赖它在数秒内积累多个序列点。
- Agent 上线（status）即可见主机，但**指标要等首帧心跳**；等待条件必须同时检查 `metrics.mem_mb` 非空。
- 插件热加载按 mtime 比较；Windows 文件时间粒度粗，测试写文件后需显式 `os.utime` 递增时间戳。

### 4.4 默认上报字段

- `agent_ver` 与本次新增的 `hostname` / `employee_id` 属于默认上报契约，不受 `KK_HB_ITEMS` 精简影响；
- status / hb / LWT 三处都携带这些字段；
- 服务端只在 status 上线帧落库身份字段，LWT / 离线帧不覆盖。

---

## 5. 前端

**权威原文**：[`AGENTS.md` 关键约束第 12 条](../AGENTS.md)。

### 5.1 轮询

- 定时器统一走 `web/src/utils/kkPoll.ts`：`const { setPoll, clearPoll } = usePolls()`。
- `usePolls()` 按 key 覆盖、回调在途防重入、卸载只清本作用域注册的 key。
- 不要散落 `setInterval`，也不要用模块级全局 `setPoll/clearPolls`（会误清别的页）。
- 长按等交互计时器不在此列，不要顺手套上去。

### 5.2 菜单与页面

- 菜单**完全由数据库下发**：业务路由不再静态声明，`src/router/modules/` 只剩隐藏的 Root 记账容器。
- `/api/auth/menus` 按角色下发菜单树（含 path/component），经 `handleAsyncRoutes` 动态注册。
- 未授权菜单根本不注册（直连 URL 落 404，而非 403）；接口失败 fail-closed（空树）。
- **新增页面必须同步 `models/_store_rbac.py` 的内置菜单种子**；菜单管理页只可改展示元数据与启停，
  path/component 只读。
- `pnpm build` 要求 `web/mock/` 目录存在（空目录即可）。

### 5.3 数据大屏

- `/#/screen` 是不套 Layout 的独立全屏顶级路由，需登录，纯前端聚合既有只读接口。
- 样式选择器一律挂在 `.kk-screen` 下；类名不得与全局 `src/style/kk.scss` 词汇同名。
- 历史事故：`.kk-band` 撞名把选中横带压成 0 高，而 lint/测试全绿；现有静态回归锁。
- 若改缩放/尺寸监听，注意 `ResizeObserver` 反馈环；`scrollbar-gutter: stable` 是 F11 抖动修复关键 CSS，
  分析见 [F11 抖动分析](archive/frontend-screen-f11-jitter-analysis-2026-12-20.md)。

### 5.4 产物同步

`web/dist/` 被 `.gitignore` 忽略；`pnpm build` 后必须同步到 `server/src/kk_server/web/`，否则服务端托管的还是旧产物。

---

## 6. 安全与运维

**权威原文**：[`AGENTS.md` 关键约束第 13–15 条与安全模型](../AGENTS.md)；详细部署见 [deployment.md](deployment.md)。

- **命令安全**：命令黑名单（`KK_CMD_BLACKLIST`）+ 审计（`store.add_audit`）不能绕过。
- **接入管控**：MQTT 上行帧携自报 `ip`，校验收在 `MqttBridge._route_message` 单入口；
  REST 自更新与 HTTP/SSE 走 `deps.agent_ip_auth` 的真实源 IP。
- **白名单动态化**：运行时名单存 DB `kk_ip_rules`，`KK_AGENT_IPS` 退为启动种子；
  `KK_ENV=production` 且 env 与 DB 启用规则皆空才拒启动。
- **日志**：双端只用 loguru 适配层（Agent `kk_agent.logutil.get_logger`、Server `kk_server.logsetup.get_logger`）；
  新代码不得 `import logging`；`%s` 懒格式化，不写 f-string 拼消息；维度用 `log.bind(...)`；
  生产 `diagnose=False`，日志不含口令/token。
- **KK_LOG 单写入者**：Agent 进程独占，`entrypoint-wrapper.sh` 不重定向到该路径；服务端留空只写 stdout。
- **setup_logging 幂等**：`create_app` 在测试里被调用数百次，重复 `logger.add()` 会让日志打几百遍；
  patcher 走 `Logger.patch()` 而非 `add(patch=...)`。
- **镜像合规**：生产清单无 `eclipse-mosquitto` 与 ghcr/astral 镜像；Broker 用自建 `kk-broker:latest`，
  服务端 `FROM python:3.12` + pip 装 uv，web 用 node:20 + nginx:1.20，CI 真库用 `postgres:18.6`。

---

## 7. 协作规范

**权威原文**：[`AGENTS.md` 协作规范](../AGENTS.md)。

- 每次 AI 交互涉及代码改动，提交前必须执行前后端单测，**全部通过才允许提交**；
  禁止跳过/搁置/注释测试。
- 测试必须可稳定重复、无相互依赖：新用例不得依赖真实 Broker / 网络 / 真实时钟 / 执行顺序。
- 改动语义的修复必须随附锁定新语义的回归测试，docstring 标注缺陷编号；新增模块必须连带单测。
- **唯一门禁**：`bash scripts/quality_gate.sh`（可 `be` / `fe` 只跑一侧）。
  以 junitxml 计数为准：`failures=0`、`errors=0`、`skipped≤5`；前端 `typecheck` + `test` 全绿。
- 汇总不要用 `| tail`：失败行在进度条之前会被截掉。
- 刻意没有启用 git 钩子：husky v8/v9 版本错位且 `.lintstagedrc` 会在提交时改写代码，需单独决策才激活。
- 提交信息中文 `feat/fix/docs/test/chore` 前缀，按模块分批，标注缺陷编号。
- 所有配置走 `KK_*` 环境变量（双端均是），不引入配置文件。
- 产品术语统一「主机 / host」；DB 表名与列名 `containers` / `pod` 保持历史命名不改。
- 推送走直连，不配置 git proxy。

---

## 8. 与其他文档的关系

- [二次开发指南](developer-guide.md)：按场景把这些约束变成操作步骤。
- [框架设计总览](architecture.md) §5：每条约束背后的设计决策。
- [开发环境搭建](development.md) §10：高频坑的速查表。
- [`AGENTS.md`](../AGENTS.md)：唯一权威原文。

---

最后更新：2026-12-20 · 冲突时以 `AGENTS.md`、代码与 `git` 历史为准
