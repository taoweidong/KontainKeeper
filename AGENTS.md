# AGENTS.md — KontainKeeper

Linux 主机（含 K8S 下 vscode-server 容器 IDE）的直连管理与指标提取平台：主机内置 Agent 主动出站 MQTT 连 Broker，服务端无状态桥接（心跳指标 + 远程命令 + 自定义采集）。不使用 K8S 集群能力、不触碰宿主机、对容器用户无感知。

## 一句话架构

```
Agent (kk-agent, psutil 采集 + paho-mqtt 发布)
  │ hb QoS0 / result QoS1
  ▼
Mosquitto 2.x（匿名开放 · LWT 离线 · retain status · QoS1 cmd 离线队列）
  ▼
kk-server (FastAPI + MqttBridge 无状态桥接 + SQLAlchemy async 三库)
  ▼
web/ Vue3 前端（REST 轮询 + ECharts，构建产物由 kk-server 托管）
```

可靠性（连接/重连/离线排队/在线判定）整体交给 Broker，服务端只做「消息路由到 DB / 命令发布到主题」。

**镜像合规（生产环境清单约束）**：环境可用镜像为 `python-3.12` / `node-20` / `nginx-1.20` / `postgres:18.6` / `redis-7.2.11` / `mongo-8.2.3` / `ubuntu_latest`——不含 eclipse-mosquitto，也没有 ghcr/astral 镜像。因此：Broker 统一由 `docker/broker/Dockerfile` 基于 ubuntu:latest 自建为 `kk-broker:latest`（apt 的 mosquitto 2.0.x，目录约定与 eclipse 镜像一致，compose/离线包/冒烟脚本默认引用它）；服务端镜像 `FROM python:3.12` + pip 装 uv（不再 COPY ghcr.io/astral-sh/uv）；`web/Dockerfile` 用 node:20 + nginx:1.20；CI 真库冒烟用 postgres:18.6。redis 与 mongo 本项目不使用。基础镜像都留了 ARG，内网 registry 命名不同时 `--build-arg` 覆盖。

## 目录与架构边界

- `agent/src/kk_agent/` — 主机内客户端（**独立 UV 项目**）。**不再是纯标准库**：采集用 `psutil`（跨平台、8 个采集项），传输用 `paho-mqtt`（重连退避/保活/out-queue），可编译为单文件二进制嵌入镜像，常驻 RSS 口径 **25–35MB**。模块：`transport.py`（MQTT，替代已删的 `ws.py`+`conn.py`）、`collector.py`（psutil，含 `collect_items()` 按项采集）、`executor.py`、`updater.py`（自更新 sha256/HMAC）、`plugin_loader.py`（插件热加载，输出 64KB 封顶 + mtime 隔离）、`hostinfo.py`（v4 status 帧的 `env/group/labels/caps` 生产者）、`logutil.py`（loguru 适配层）、`config.py`、`_util.py`、`main.py`（事件循环）。
- `server/src/kk_server/` — FastAPI 服务端，MVC 分层：`models/`（SQLAlchemy 2 Core + async engine，SQLite/PG/MySQL 三库通用；`store.py` 聚合 + `_store_*.py` 分域 + `helpers.py`/`tables.py`/`version.py`）→ `services/`（`mqtt_bridge.py` 无状态桥接、`downlink.py` 下行路由 + 离线命令 flush、`sse_hub.py` SSE 连接中心、`frame_gate.py` 上行帧尺寸门禁、`security.py` 命令黑名单）→ `controllers/`（REST `/api/*`，含 `ingest.py` HTTP 上行、`commands_stream.py` SSE 下行、`rbac.py`、`ipwhitelist.py`、`exporting.py`、`stats.py`、`agent_update.py` 等，`deps.py` 公共鉴权依赖）→ `web/`（Vue3 构建产物，随包打包、服务端直接托管）；`main.py` 的 `create_app` 只做装配。**没有 WS 入口**（`agent_ws.py`/`hub.py` 已删；实时下行是 QR1125 的 SSE `/api/v1/commands/stream`）。
- `web/` — **独立 pnpm 工程**（Vue3 + TS + Element Plus + Vite + Pinia + ECharts，底座 pure-admin-thin v6.2.0）。`src/api/` 业务 API 层、`src/views/` 业务页：主机侧 host/monitor 总览、host/detail 详情、host/trend 使用趋势、host/update 版本与更新，命令侧 command/shell 命令面板、command/collect 采集面板，audit 审计、system 统计，外加系统管理五页 system/{user,role,menu,ipwhitelist,iprejects}（RBAC，2026-10-31 起，仅管理员角色可见）与 welcome 首页；另有 `screen/` **数据大屏**（`/#/screen`，不套 Layout 的独立全屏顶级路由，纯前端聚合既有只读接口；样式选择器一律挂在 `.kk-screen` 下、类名不得与全局 `src/style/kk.scss` 的词汇同名——两侧样式会互相漏，`.kk-band` 撞名曾把选中横带压成 0 高而 lint/测试全绿，现由 `screen.scss.spec.ts` 静态锁住）；`src/router/modules/` 只剩隐藏的 Root 记账容器（业务菜单由数据库下发，见「关键约束」RBAC 条目）。`web/dist/` 被 .gitignore 忽略，产物需人工同步到 `server/src/kk_server/web/`。
- `proto/messages.md` — 双端通信协议契约（**当前 v4：status 帧新增可选 `env`/`group`/`labels`/`caps`，主题布局与 QoS/retain 一个字节没改；接入管控沿用 v3 = 去 token、匿名 Broker + 服务端 `KK_AGENT_IPS` 白名单、上行帧携带自报 `ip`**。v3→v4 有兼容窗口 `ACCEPT_PROTO_VERS=(3,4)`，只有 `KK_DROP_PROTO_V3=1` 才关闭；关窗口前必须看统计里的 `proto_v3_received` 确认存量 Agent 已升完，否则是全网闪断。可选 Broker 鉴权加固走双端 `KK_MQTT_USERNAME/PASSWORD`，见 deployment.md）。改协议必须同步：`agent/src/kk_agent/config.py` 的 `PROTO_VER`、`server/src/kk_server/__init__.py` 的 `PROTO_VER`、协议文档、双端测试。
- `agent/tests/`、`server/tests/`、`scripts/build.sh`（把 agent 叠加进 vscode-server 镜像）。
- `scripts/install.sh` + `deploy/systemd/kk-agent.service` — **非容器 Linux 主机**（物理机/VM）的 Agent
  安装路径：同一个 `agent/dist/kk-agent` 二进制、同一套 `KK_*`，只把容器里的 supervisor 换成
  systemd `Restart=always`。env 文件只创建不覆盖、二进制内容未变不 restart、单元里刻意不做沙箱
  （收口文件系统会让 root 命令通道**静默失效**）。测试钩子 `KK_INSTALL_UNIT_DIR` / `KK_INSTALL_BIN` /
  `KK_INSTALL_DRY_RUN`——不带钩子会往 `/etc/systemd/system` 真装一个单元，别在开发机的 WSL 里裸跑。
- `Jenkinsfile` — **CI/CD 流水线**（测试 → Agent 二进制 → 服务端镜像 → 镜像冒烟 → 推送 → 部署 → 部署验证），
  走 Jenkins 而非 GitHub Actions（仓库无 `.github/workflows/`）。配套 `scripts/ci_smoke.sh`（镜像级部署冒烟，
  真起容器 + 真跑 Agent 二进制）与 `docs/ci-jenkins.md`（节点要求 / 凭据 ID / 参数 / 排障 / 回滚）。
  `scripts/mqtt_e2e.py` 被流水线复用作 Broker 语义冒烟。

## 常用命令

```bash
# 提交前门禁（唯一入口，口径见文末「协作规范」；be / fe 可只跑一侧）
bash scripts/quality_gate.sh

# 后端（仓库根目录；uv run 会去下载 Python 3.12 而失败，务必用 .venv 直调）
.venv/Scripts/python.exe -m pytest agent/tests -q      # Agent 单测
.venv/Scripts/python.exe -m pytest server/tests -q      # Server 单测 + 集成
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q   # 全量（以 pytest 汇总为准）：Broker 可达时全 passed；不可达时仅 5 条集成用例 skipped
# 汇总别用 `| tail -3`：失败行在进度条之前，会被截掉（曾因此漏看红灯两轮）。
# 要看清结果用 --junitxml 再解析 tests/failures/errors/skipped 计数。
.venv/Scripts/python.exe -m kk_server                   # 起服务端（默认 admin/admin123）

# 前端（web/ 目录）
pnpm dev         # 开发（VITE_PROXY 代理到后端，默认 http://127.0.0.1:8443；可被 VITE_PROXY 覆盖）
pnpm typecheck   # TS 类型检查
pnpm test        # vitest 单测（业务逻辑层：utils/api/store/hook）
pnpm build       # 产物输出到 web/dist/
```

依赖：`uv sync --all-packages`（服务端 + dev）；`--extra postgres` / `--extra mysql` 按需装驱动。前端 `pnpm install`。前端有 typecheck、eslint/prettier/stylelint 配置（`web/eslint.config.js`）与 **vitest 单测**（`pnpm test` / `pnpm test:coverage`，用例是 `src/**/*.spec.ts(x)`，配置在 `web/vitest.config.ts`：默认 node 环境，需要浏览器 API 的文件在头部声明 `// @vitest-environment jsdom`）。

```bash
# CI/CD（定义在根 Jenkinsfile，节点要求与凭据见 docs/ci-jenkins.md）
# 生产镜像清单不含 eclipse-mosquitto：Broker 统一由 docker/broker/Dockerfile 基于 ubuntu:latest 自建
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
docker run -d --name kk-ci-broker -p 127.0.0.1:18830:1883 \
  -v "$PWD/docker/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" kk-broker:latest
KK_IT_MQTT_URL=mqtt://127.0.0.1:18830 .venv/Scripts/python.exe -m pytest agent/tests server/tests -q  # 有 Broker 才是全 passed（无 Broker 时 5 条集成用例 skipped）
KK_MQTT_URL=mqtt://127.0.0.1:18830 .venv/Scripts/python.exe scripts/mqtt_e2e.py                      # Broker 语义冒烟（LWT/离线队列）
docker build -f docker/Dockerfile -t kontainkeeper-server:local .                                    # 上下文必须是仓库根
bash scripts/ci_smoke.sh kontainkeeper-server:local agent/dist/kk-agent                              # 镜像级部署冒烟（Broker 缺失时自动构建 kk-broker）
```

> CI 用的临时 Broker 端口是 **18830**（不是 1883），避免与开发机上的 Broker 抢端口；
> 集成用例读 `KK_IT_MQTT_URL`，`mqtt_e2e.py` 读 `KK_MQTT_URL` —— 两者都要设。

## 关键约束与陷阱

- **Python 代码一律面向对象（新增 / 重构强制）**：所有新增或重构的 `.py` 代码必须以类和对象组织——状态与行为封装在类里，模块级函数只作为例外而非默认选择；**非必要不使用面向函数的写法**。仅以下场景允许保留模块级函数：框架签名强制（pytest `test_*` 用例、FastAPI 路由与依赖、`create_app` 工厂、脚本 `__main__` 入口）、第三方协议要求的回调、以及无状态且被多处复用的极小工具（也应优先收进相关类的 `@staticmethod`）。既有函数式代码不做一次性全量重写，但改动到哪个模块就按本条收口到哪个模块；新模块不得以「先函数化、以后再改」为由落地。
- **Agent 线程模型**：主循环是单线程事件循环，MQTT socket 只由 paho 的后台网络线程触碰；采集/命令/插件在一次性 daemon 线程跑，结果由工作线程直接经 paho 发帧（paho 发布线程安全，不回主线程）；回调里不要做阻塞操作，重活丢给 worker 线程。
- **三库方言差异只许出现在 store 的既定汇聚点**（基座引擎装配 `_engine_kwargs` / `Store._upsert` / `Store._ensure_schema`+`_pg_tune` / 批删助手 `_delete_batched`/`_purge_outputs`），不要在别处再分叉：MySQL 大字段必须 LONGTEXT（TEXT 仅 64KB，命令输出 base64 最大 5.6MB 会静默截断）、主键必须定长 `String(n)`、upsert 是 `INSERT IGNORE`（SQLAlchemy 2.0 无 `.ignore()`，必须 `prefix_with("IGNORE")`）；PG/SQLite 用 `on_conflict_do_nothing`；PG 批量 INSERT 由 SQLAlchemy 2.0 insertmanyvalues 自动拼多值语句（asyncpg **不吃也不需要** `executemany_mode`，传入会被引擎直接拒绝）+ 热表 autovacuum/BRIN 调优（`_pg_tune`，启动幂等执行）。
- **分批删按主键 `IN`，不要用 `DELETE...LIMIT`**：PG 不支持，MySQL 的是方言专属写法，SQLite 还要编译期开关。PG/SQLite 的批删收口为**单语句变体**（子查询内 LIMIT 挑批，每批一次往返）；MySQL 保留先挑后删的两段式（`_key_batches`）。
- **`create_all` 只建表不加列**：新增列必须登记 `tables._ADD_COLUMNS`，由 `setup()` 的 `_ensure_schema` 自动 ALTER（SQLite 查 `PRAGMA table_info`，其余查 `information_schema` 且 MySQL 要 `DATABASE()` 限定 schema）。
- **Windows 开发机兼容**：采集基于 psutil（跨平台，不解析 /proc、不注入 fs_root），`agent/tests` 直接读真机/容器指标即可，无需伪造 /proc 树；命令执行的进程树回收按平台分路——POSIX 用 `os.killpg`、Windows 用 `taskkill /F /T`（`executor.py`）。注：`resource` 模块仅 Unix 有，Agent 已不依赖它。
- **命令执行语义**：前端 cmdline 恒 `use_shell=true`（整条命令经 `sh -c`，内网灵活优先，管道/重定向/glob 全支持）；argv 数组直 exec 不经 shell。服务端 API 层对 `use_shell=false` 的 cmdline 仍走 shlex.split——Windows 上含空格路径（如 `D:\Program Files\...`）会被拆坏，调 API 时优先 argv 数组。
- **服务端入口是工厂** `kk_server.main:create_app`，没有模块级 `app`；运行走 `python -m kk_server`。测试用 uvicorn.Server 线程 + `create_app(env)`（**必须 `log_config=None` 且不传 `log_level`**：uvicorn 的 dictConfig/setLevel 会进程内残留、令 test_logsetup 假失败，见 A7.3 与 test_integration 夹具注释），或用 `httpx.AsyncClient` + `ASGITransport`（`test_api.py` 的做法，不依赖真实端口）。
- 心跳间隔下限 1s（`agent/src/kk_agent/config.load`），集成测试依赖它在数秒内积累多个序列点；别把下限调回去。
- **自更新窗口的离线语义（B6）**：execv 前 Agent 必须调 `Transport.announce_update()`（发 `reason=updating` 且**等 PUBACK**，否则帧随进程替换一起丢），服务端把它落进 `containers.status_reason`；空 reason 的 LWT 在 120s 内不覆盖它（`store.set_online`）。更新轮询带 ±20% 抖动，同版本失败按 5/10/30min 退避（成功或版本变化清零，门禁在 `apply_manifest_receipt`，轮询与推送两条路径共用）。
- Agent 上线（status）即可在 API 看到主机，但**指标要等首帧心跳**；集成测试的等待条件必须同时检查 `metrics.mem_mb` 非空。
- 插件热加载按 mtime 比较，Windows 文件时间粒度粗：测试写文件后需显式 `os.utime` 递增时间戳。
- 前端**轮询**定时器统一走 `web/src/utils/kkPoll.ts`：`const { setPoll, clearPoll } = usePolls()`（按 key 覆盖、回调在途防重入、卸载只清本作用域注册的 key），不要直接 `setInterval` 散落各处，也不要用模块级全局 `setPoll/clearPolls`（会误清别的页）；长按等**交互计时器**不在此列（`directives/longpress`），别顺手套上去。菜单**完全由数据库下发**（2026-10-31 RBAC 二阶段）：业务路由不再静态声明（`router/modules/` 只剩隐藏的 Root 记账容器），`/api/auth/menus` 按角色下发可见菜单树（含 path/component），经 `handleAsyncRoutes` 动态注册——未授权的菜单**根本不注册**（直连 URL 落 404，而非 403）；接口失败 fail-closed（空树）。菜单表的 name/path/component 与前端 views 一一对应，**新增页面必须同步 `models/_store_rbac.py` 的内置菜单种子**；菜单管理页只可改展示元数据与启停，path/component 只读。`pnpm build` 要求 `web/mock/` 目录存在（空目录即可）。
- 安全红线：命令黑名单（`KK_CMD_BLACKLIST`）+ 审计（`store.add_audit`）不能绕过；Agent 接入管控靠上行帧自报 `ip` 按服务端 IP 白名单校验（校验收在 `MqttBridge._route_message` 一处入口，REST 自更新接口走 `deps.agent_ip_auth` 的真实源 IP）。**白名单动态化（QR1124）**：运行时名单存 DB `kk_ip_rules`，「系统管理 → IP 白名单」界面配置即时生效（`refresh_agent_ips` 收口刷新桥接 + REST 两处快照）；`KK_AGENT_IPS` 退为启动种子（首次播种、改过不重置）；`KK_ENV=production` 且 env 与 DB 启用规则皆空才拒启动（`ensure_whitelist_configured`，lifespan 建库后）。拦截记录按 IP 聚合落 `kk_ip_rejects`（每 IP 60s 节流 + 30 天保留 + 行数上限），`ip_rejected` 审计的全局节流纪律（QR1120-S1）不破。
- **日志（A7，单一日志后端 loguru）**：双端只允许经适配层取日志（Agent `kk_agent.logutil.get_logger`、Server `kk_server.logsetup.get_logger`），**新代码不得 `import logging`**（stdlib 仅允许出现在 server 的 `InterceptHandler` 内，有静态回归用例锁住）；调用风格继续 `%s` 懒格式化，适配层内部才做 `msg % args`，**不写 f-string 拼消息**；需要主机/命令/批次维度时用 `log.bind(...)`（会渲染成 `host=… cmd=…` 并进 JSON 的 `extra`），不要拼进消息串；生产红线 `diagnose=False`，日志不得含口令/token/环境变量。
- **`KK_LOG` 一个文件只有一个写入者（A7.4）**：`KK_LOG` 由 Agent 进程独占（loguru 文件 sink 负责轮转/保留），`entrypoint-wrapper.sh` 不再把 Agent 输出重定向到该路径（supervisor 消息走 `KK_SUPERVISOR_LOG`）；服务端 `KK_LOG` 留空即只写 stdout，由 docker 采集——两侧 compose 都设了 `logging.max-size: 50m / max-file: 5`。
- `setup_logging` 的 sink 装配**必须幂等**（`create_app` 在测试里被调用数百次，重复 `logger.add()` 会让一条日志打几百遍）；patcher 走 `Logger.patch()` 而非 `add(patch=...)`（后者是运行期 TypeError）。

## 协作规范（AI 交互测试门禁，2026-10-29 起生效）

**每一次 AI 交互涉及代码改动时，提交前必须执行前端与后端的单元测试，全部通过后才允许提交代码；测试未通过时不得提交**，需先定位并修复问题，再重新运行验证。禁止「跳过 / 搁置 / 注释掉测试」式的提交；发现既有用例与新行为冲突时，要么证明新行为是正确裁决并同步改锁（在测试 docstring 写明依据），要么改代码——二选一，不许静默绕过。

**唯一入口：`bash scripts/quality_gate.sh`**（可 `be` / `fe` 只跑一侧）。它把下面的判定口径写成了代码——
以 junitxml 的 `failures/errors/skipped` 计数为准、`skipped > 5` 直接判红——所以不再需要谁记住这段 prose，
也不再依赖 `| tail`（失败行在进度条之前，会被截掉，本仓两次因此漏看红灯）。
手工命令与退出码口径见下，二者等价。

> **刻意没有启用 git 钩子**：`web/.husky/pre-commit` 是 husky v8 写法（引用 `_/husky.sh`）而装的是 v9，
> `.husky/_` 根本不存在，且 `core.hooksPath` 未设——所以它一直是死文件，这是既成事实而非本轮决定。
> 不去「修好并激活」的理由：`.lintstagedrc` 会让每次提交对暂存文件跑 `prettier --write` + `eslint --fix` +
> `stylelint --fix`，即**提交时代码被改写**；本仓常有并行会话同时改 `web/src/views/**`，激活它是扩大他人
> 影响面的动作，需要单独决策。在此之前，门禁靠 `quality_gate.sh` 显式执行。

```bash
# 后端（仓库根目录）。有 Broker 时全 passed；无 Broker 时允许恰好 5 条集成用例 skipped，
# skipped > 5 视为异常，须排查而不是忽略。
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q --junitxml=test-results.xml
# 汇总必须解析 junitxml，**不许用 `| tail` 截断**：失败行在进度条之前，会被截掉
# （本仓库已两次因此漏看红灯）。
.venv/Scripts/python.exe -c "import xml.etree.ElementTree as ET; s=ET.parse('test-results.xml').getroot().find('testsuite'); print({k: s.get(k) for k in ('tests','failures','errors','skipped')})"
# 跑完即删临时文件，不进版本库：rm test-results.xml

# 前端（web/ 目录）：类型检查 + 单元测试（vitest）
pnpm typecheck && pnpm test
```

判定口径：

- 后端 `failures` / `errors` 必须为 0，`skipped` 必须恰好 5（Broker 级集成用例）；
- 前端 `pnpm typecheck` 与 `pnpm test` 都必须绿；
- 测试必须可稳定重复、无相互依赖：新用例不得依赖真实 Broker / 网络 / 真实时钟 / 执行顺序；
- 改动语义的修复（旧行为本身是缺陷）必须随附锁定新语义的回归测试，并在 docstring 标注缺陷编号（QR29-xx 等）；
- 覆盖率盲区比低覆盖率更危险：新增模块（尤其是协议字段的生产者，如 `hostinfo`）必须连带单测。

## 背景阅读

改协议、Agent 资源策略或部署方式前先读 `docs/design.md`（总体设计）与 `proto/messages.md`（v4 MQTT 主题与帧格式，§3.1.1 是兼容窗口与 v4 字段的契约）。

现行文档（唯一事实源，统一从 `docs/README.md` 进入）：

- 架构：`docs/architecture.md`（总览） / `docs/design.md`（详设） / `docs/design-transport.md`（HTTP/SSE redesign；Phase 0 服务端已实施，Phase 1–3 未实施）
- 开发：`docs/development.md`（环境搭建） / `docs/developer-guide.md`（二次开发） / `docs/constraints.md`（红线索引） / `docs/manual.md`（使用与配置参考）
- 交付：`docs/deployment.md`（生产部署） / `docs/ci-jenkins.md`（CI/CD） / `docs/e2e-real-env.md`（真环境 E2E）
- 历史评审、路线图与专项分析冻结在 `docs/archive/`（见 `docs/archive/README.md`），不作为行为依据。

文档与代码冲突时，以代码与 `git` 历史为准；约束原文以本文件为准。

## 约定

- 提交信息用中文，`feat/fix/docs/test/chore` 前缀，按模块分批提交；信息里标注覆盖的缺陷编号（P0-x / P1-x / R-x）。
- 所有配置走 `KK_*` 环境变量（双端均是），不引入配置文件。
- 日志后端收敛在 loguru 一处，轮转/保留/结构化都由库保证；**格式前缀只由 sink 提供**，测试断言日志时断言消息体，不要依赖格式前缀。
- 产品术语统一用「主机 / host」；但**不改数据库表名与列名**（`containers` / `pod` 保持历史命名，改名迁移成本换不到功能收益）。
