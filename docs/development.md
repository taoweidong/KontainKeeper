# KontainKeeper 开发环境搭建指南

本文面向**第一次接触本项目的开发者**，在一台开发机上跑起全部三个工程
（服务端 / Agent / 前端）并具备测试与联调能力。

> 生产部署（安全加固、镜像制作、TLS 等）请看[生产环境部署指南](deployment.md)，
> 两者职责不重叠：开发环境用匿名 Broker 与默认口令换取「开箱即起」。
> 综合指南（使用手册 / 二次开发 / API 参考）见[项目手册](manual.md)。

## 0. 工程结构总览

本仓库是 **uv workspace**（根 `pyproject.toml` 声明 `members = [server, agent]`），
外加一个独立的 pnpm 前端工程：

| 工程 | 路径 | 技术 | 说明 |
|---|---|---|---|
| kk-server | `server/src/kk_server/` | FastAPI + SQLAlchemy async | REST `/api/*` + MQTT 桥接 + 三库支持；MVC 分层（models / services / controllers / web 托管） |
| kk-agent | `agent/src/kk_agent/` | paho-mqtt + psutil | 主机端采集器；`transport`(MQTT) / `collector` / `executor` / `updater`；可编译单文件二进制 |
| web | `web/` | Vue3 + Element Plus + Vite + Pinia + ECharts | 独立 pnpm 工程（pure-admin-thin 底座）；产物同步给服务端托管 |

```
agent/src/kk_agent/    transport.py(MQTT) / collector.py(psutil) / executor.py /
                       updater.py(自更新) / plugin_loader.py / hostinfo.py / main.py
server/src/kk_server/  models/(store,tables,version + 域 Mixin：auth/audit/commands/command_queue/metrics/hosts/ipwhitelist/maintenance/rbac) /
                       services/(mqtt_bridge,security,sse_hub,downlink,frame_gate) /
                       controllers/(auth,rbac,containers,commands,audit,exporting,stats,agent_update,health,ipwhitelist,ingest,commands_stream,deps) /
                       main.py(create_app 工厂，python -m kk_server 运行)
web/src/               api/(业务 API 层) / views/(业务页 + system/{user,role,menu,ipwhitelist,iprejects} 系统管理五页) / router/modules/(只剩隐藏 Root 记账容器)
proto/messages.md      双端通信协议契约（v4 MQTT + §8 HTTP/SSE 绑定），改协议必读
scripts/               build.sh(管理镜像) / install.sh(非容器主机 systemd 安装) / quality_gate.sh(唯一门禁) /
                       mqtt_e2e.py(Broker 冒烟) / db_smoke.py(真库冒烟) / bench_agent.py / loadtest.py / e2e/(真环境 E2E)
docker/mosquitto/      匿名 Broker 配置（mosquitto.conf，开发/生产同源）+ 可选鉴权加固（mosquitto-secure.conf + auth/）+ 自建 Broker 镜像说明
```

## 1. 前置条件

| 工具 | 版本 | 用途 |
|---|---|---|
| Python | ≥ 3.12 | 后端两个工程的运行时 |
| [uv](https://docs.astral.sh/uv/) | 最新 | 依赖管理与 workspace |
| Node.js | ^20.19.0 或 ≥ 22.13.0 | 前端构建；生产镜像清单为 node-20，`web/.nvmrc` 固定 v20.19.0 |
| pnpm | ≥ 9 | 前端包管理（`preinstall` 强制 only-allow pnpm） |
| Docker | 任意新版 | 起开发用 Mosquitto；跑集成测试 |
| git | 任意新版 | — |

> **Windows 开发机**完全受支持（psutil 跨平台、测试直读真机指标），
> 但有一条铁律见 §9.1：用 `.venv` 直调而不是 `uv run`。

## 2. 安装后端依赖

```bash
git clone https://github.com/taoweidong/KontainKeeper.git
cd KontainKeeper
uv sync --all-packages        # 服务端 + Agent + dev 组（pytest/httpx 等）
```

可选 extras（仅生产/对接真实库时需要）：`--extra postgres` / `--extra mysql`。

## 3. 启动开发用 Mosquitto（匿名，开箱即起）

方式 A：单独跑 Broker（推荐，最轻量）。生产镜像清单不含 eclipse-mosquitto，
Broker 统一用 `docker/broker/Dockerfile` 基于 ubuntu:latest 自建（apt 源的
mosquitto 2.0.x，目录约定与 eclipse 镜像一致）：

```bash
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
docker run -d --name mosquitto -p 1883:1883 \
  -v $PWD/docker/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf \
  kk-broker:latest
```

方式 B：docker compose 起整套（Broker + 服务端，适合纯体验）：

```bash
docker compose up --build      # http://localhost:8443
```

方式 C（无 Docker 的 Windows 机）：WSL 内装原生 Mosquitto，
Windows 侧经 WSL2 localhost 转发直连 `127.0.0.1:1883`：

```bash
wsl -d Ubuntu-22.04 -- sudo apt-get install -y mosquitto mosquitto-clients
```

v3 起 Broker 统一匿名开放（`allow_anonymous true`，无 passwordfile / ACL），
开发与生产同一份配置；接入管控由服务端 IP 白名单承担（开发环境不配白名单 = 放行全部，见 §6）。
**QR1124 起白名单动态化**：`KK_AGENT_IPS` 退为启动种子，DB `kk_ip_rules` 是运行时真相，
「系统管理 → IP 白名单」界面配置即时生效无需重启。

> **QR1125 Phase 0 双通道**：除 MQTT 外，服务端已落地 HTTP 上行 ingest（`/api/v1/ingest/*`）+
> SSE 下行命令通道（`/api/v1/commands/stream`），与 MQTT 并存写同一 store（上行 ingest 仍需配
> `KK_MQTT_URL`）。Agent 侧传输切换（`KK_TRANSPORT`）属 Phase 1 未实施。详见
> [design-transport.md](design-transport.md) 与 [手册 §7.3](manual.md#73-协议与通道)。

## 4. 启动服务端

```bash
.venv/Scripts/python.exe -m kk_server     # Windows
# .venv/bin/python -m kk_server           # Linux/macOS
```

- 监听 `http://127.0.0.1:8443`，浏览器打开即管理界面；
- 默认账号 `admin / admin123`（**连续输错 5 次锁定 300 秒**，且按用户名与客户端
  IP 两个维度分别计数 —— 别被自己锁了）；
- 未配 `KK_MQTT_URL` 时服务端仍能起（只读管理 + 审计导出；命令下发返回
  `503 命令通道不可用`），日志会警告
  不连 Broker——要联调 Agent 就先起 Mosquitto 再配环境变量：

```bash
KK_MQTT_URL=mqtt://127.0.0.1:1883 .venv/Scripts/python.exe -m kk_server
```

- 默认数据库为当前目录 SQLite（`kk-server.db`），开发无需任何配置。

### 4.1 数据库：本地默认 SQLite，正式环境 PostgreSQL 18（WSL）

本地开发保持 SQLite（零配置）；正式/联调环境用 **PostgreSQL 18**。推荐把 PG 装在
WSL 里（以 Ubuntu 22.04 为例，全程免管理员权限）：

```bash
# —— WSL 内：安装 PG18（PGDG 源）+ 建号建库，并注册成 systemd 服务常驻 ——
apt-get install -y curl ca-certificates
install -d /usr/share/postgresql-common/pgdg
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc   -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt jammy-pgdg main"   > /etc/apt/sources.list.d/pgdg.list
apt-get update && apt-get install -y postgresql-18
sudo -u postgres psql -c "CREATE ROLE kk LOGIN PASSWORD 'kk-pg-pass';"
sudo -u postgres createdb -O kk kontainkeeper
systemctl enable --now postgresql      # 常驻；WSL 空闲关机后随 systemd 自启
```

服务端口看 `pg_lsclusters`（本机 5432 被其它 PG 占用时，建簇脚本会自动落到
5433）。Windows 侧连 WSL 的 PG：**mirrored 网络模式下 Hyper-V 防火墙默认拦
Windows→WSL 的入站**，放行需要管理员；没有管理员权限就用仓里的用户态转发
（走 wsl.exe interop stdio 通道，与网络模式无关）：

```bash
# Windows（仓库根目录）：15432 -> WSL 5433
.venv/Scripts/python.exe scripts/pg_wsl_relay.py --listen 15432 --pg-port 5433

# 服务端切 PG（连接串走 15432）
set KK_DB_URL=postgresql://kk:kk-pg-pass@127.0.0.1:15432/kontainkeeper
.venv/Scripts/python.exe -m kk_server
```

首次连 PG 启动时，`_pg_tune` 会自动落地 PG 专属优化（QR1126 充分利用 PG18）：四热表
autovacuum 调参（containers 另压绝对阈值 25、补 audit）、`kk_containers` fillfactor=80（心跳热更新走 HOT）、
心跳/审计 ts 的 BRIN 索引（`pages_per_range=64`）、在途命令/升级部分索引（`idx_cmd_inflight`/`idx_upd_inflight`）、
三大字段 lz4 TOAST 压缩、PG18 专属 `autovacuum_vacuum_max_threshold`（按 `server_version_num` 版本守卫，PG<18 自动跳过）。
全部表级幂等、表属主即可执行。部署侧调优（io_method=worker/内存/WAL/监控）见 [deployment.md](deployment.md) §4.6 与 `docker/docker-compose.pg.yml`。

**测试也可以整套打 PG**：设 `KK_TEST_DB_URL` 后，server/tests 全部夹具改用该库
（每个测试 TRUNCATE + 重放种子隔离）；不设则维持各用各的 SQLite 文件：

```bash
set KK_TEST_DB_URL=postgresql://kk:kk-pg-pass@127.0.0.1:15432/kk_test
.venv/Scripts/python.exe -m pytest server/tests -q
```

集成测试还需要真 Broker（`KK_IT_MQTT_URL`），无 Broker 时自动跳过（门禁允许
恰好 5 条）。

## 5. 前端开发环境

```bash
cd web
pnpm install
pnpm dev          # http://localhost:8848，/api/* 代理到 127.0.0.1:8443
```

| 命令 | 用途 |
|---|---|
| `pnpm dev` | Vite 开发服务器（8848 端口，代理已配好，先起后端再起前端） |
| `pnpm typecheck` | TS 类型检查（`tsc` + `vue-tsc`） |
| `pnpm test` / `test:watch` / `test:coverage` | vitest 单测（业务 hook/utils，co-located `*.spec.ts`） |
| `pnpm lint:eslint` | ESLint（`--max-warnings 0`，CI 零豁免） |
| `pnpm build` | 产物输出到 `web/dist/` |

**产物同步**（改前端后要让自己看到效果，必须做这一步）：

```bash
pnpm build
rm -rf ../server/src/kk_server/web/* && cp -r dist/* ../server/src/kk_server/web/
# 重启 kk-server（或 docker 重建镜像）后生效
```

前端开发注意事项：

- `web/dist/` 被 `.gitignore` 忽略，产物需人工同步到 `server/src/kk_server/web/`；
- `pnpm build` 要求 `web/mock/` 目录存在（空目录即可，prod 构建的 fake server 依赖）；
- 菜单**完全由数据库下发**（2026-10-31 RBAC 二阶段）：前端 `/api/auth/menus` 按角色
  拉取可见菜单树，经 `handleAsyncRoutes` 动态注册，接口失败 fail-closed（空树）；
  **新增页面必须同步 `server/src/kk_server/models/_store_rbac.py` 的内置菜单种子**，
  `src/router/modules/` 只剩隐藏的 Root 记账容器，不要再往里写静态业务路由；
- 轮询定时器统一走 `web/src/utils/kkPoll.ts` 的 `usePolls()`
  （`const { setPoll, clearPoll } = usePolls()`），不要散落 `setInterval`，
  也不要用模块级全局 `setPoll/clearPolls`（会误清别的页）。

## 6. 运行 Agent（源码方式）

v3 起 Agent 零凭据接入——只需要 Broker 地址。任意目录执行（Linux/macOS）：

```bash
KK_SERVER=mqtt://127.0.0.1:1883 \
KK_HOST_NAME=demo-host \
KK_INTERVAL=5 \
uv run kk-agent
```

Windows 用 `.venv` 直调（理由见 §9.1）：

```powershell
$env:KK_SERVER="mqtt://127.0.0.1:1883"; $env:KK_HOST_NAME="demo-host";
$env:KK_INTERVAL="5";
.venv\Scripts\python.exe -m kk_agent
```

也可以直接传位置参数（最简形式）：

```bash
uv run kk-agent mqtt://127.0.0.1:1883
```

验证链路：管理界面「主机总览」出现 `demo-host` → 详情页看曲线（**指标要等
首帧心跳**，不是上线即有）→ 命令中心下发命令 → 结果回传、审计留痕。

> 接入管控说明：MQTT 通道 Agent 上行帧携带自报 `ip`（自动探测，`KK_ADVERTISE_IP` 可覆盖），
> 服务端按 IP 白名单校验；HTTP/SSE 通道按**真实 TCP 源 IP** 校验（更安全）。开发环境不配白名单即放行全部；
> 生产环境（`KK_ENV=production`）要求 **env `KK_AGENT_IPS` 或 DB 启用规则任一非空**否则拒启（QR1124），
> 白名单可在「系统管理 → IP 白名单」界面动态配置，见部署指南 §4.4/§4.5。

自定义采集插件：往 `KK_PLUGIN_DIR`（缺省 `<包目录>/plugins/`）放任意 `*.py`，
实现 `collect() -> dict` 即随心跳自动上报，mtime 变化热加载无需重启：

```python
def collect():
    return {"extension_count": 42}
```

## 7. 测试

```bash
# 全量 733 条（agent 287 + server 446，以 pytest 汇总为准；唯一门禁入口 bash scripts/quality_gate.sh）
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q
# 分包
.venv/Scripts/python.exe -m pytest agent/tests -q      # Agent 单测
.venv/Scripts/python.exe -m pytest server/tests -q     # Server 单测 + 端到端集成
# 前端
cd web && pnpm typecheck && pnpm test
```

- **Broker 可达**时全量 passed；**不可达**时恰好 5 条 skipped（4 条 Broker 级集成 + 1 条 POSIX-only
  命令执行用例，Windows 上跳过）——跑全量前先起 §3 的 Mosquitto。门禁口径 `skipped≤5`，具体数字以 junitxml 为准。
- `agent/tests` 覆盖 MQTT 传输（主题/QoS/retain/离线队列）、psutil 采集、
  命令执行、插件热加载、自更新；Windows 上直接读真机指标，无需伪造 /proc。
- `server/tests` 用 `httpx.AsyncClient` + `ASGITransport` 直打 `create_app`，
  不依赖真实端口；集成用例起真实 uvicorn 线程 + 真实 Agent 线程。
- 真实 Broker 冒烟（补单测证不到的 paho 排队/LWT/持久会话语义）：

```bash
python scripts/mqtt_e2e.py                     # 默认连 127.0.0.1:1883，退出码 0 = 通过
```

- 压测工具：`scripts/bench_agent.py`（Agent 资源占用）、`scripts/loadtest.py`。

## 8. Agent 二进制构建

制作管理镜像或验证自更新时才需要；日常源码开发不用：

```bash
cd agent && bash build/build_binary.sh   # 产出 agent/dist/kk-agent（Windows 为 .exe）
```

脚本自动安装 PyInstaller 并带上 paho/psutil 的 hidden-import。
完整的管理镜像叠加流程（叠加进 vscode-server 基础镜像）见部署指南 §7。

## 9. 开发约定与常见坑

### 9.1 Windows：务必 `.venv` 直调

`uv run` 在 Windows 开发机会尝试下载 Python 3.12 而失败。统一用：

```bash
.venv/Scripts/python.exe -m pytest ...      # 而非 uv run pytest
.venv/Scripts/python.exe -m kk_server       # 而非 uv run kk-server
```

### 9.2 协议改动四件套

改 `proto/messages.md` 协议时必须同步：

1. `agent/src/kk_agent/config.py` 的 `PROTO_VER`；
2. `server/src/kk_server/__init__.py` 的 `PROTO_VER`；
3. 协议文档本身；
4. 双端测试。

### 9.3 其他高频坑

| 坑 | 说明 |
|---|---|
| 指标不出现 | Agent 上线（status）≠ 有指标；**指标要等首帧心跳**，测试等待条件须同时检查 `metrics.mem_mb` 非空 |
| 心跳间隔下限 | `KK_INTERVAL` 下限 1s，别调回去——集成测试依赖数秒内积累多个序列点 |
| 插件热加载失效 | Windows 文件时间粒度粗，测试写插件后需显式 `os.utime` 递增 mtime |
| 三库方言 | 方言差异只允许收在 store 的既定汇聚点（`_engine_kwargs` / `Store._upsert` / `Store._ensure_schema`+`_pg_tune` / 批删助手 `_delete_batched`/`_purge_outputs`）；新增列须登记 `tables._ADD_COLUMNS`；分批删按主键 `IN`，不要 `DELETE...LIMIT` |
| 命令 argv | 前端 cmdline 恒 `use_shell=true` 经 sh -c（内网灵活优先）；argv 数组直 exec 不经 shell。API 层 `use_shell=false` 的 cmdline 走 shlex.split，Windows 含空格路径会拆坏 |
| 服务端入口 | 是工厂 `create_app`，没有模块级 `app`；运行 `python -m kk_server` |
| 安全红线 | 命令黑名单（`KK_CMD_BLACKLIST`）+ 审计（`store.add_audit`）不能绕过 |
| 配置来源 | 双端全部走 `KK_*` 环境变量，不引入配置文件 |

### 9.4 提交规范

- 提交信息用**中文**，`feat/fix/docs/test/chore` 前缀，按模块分批提交；
- 信息里标注覆盖的缺陷编号（P0-x / P1-x / R-x，台账见
  [architecture-review.md](architecture-review.md)）。

## 10. 提交前检查清单

```bash
bash scripts/quality_gate.sh          # 唯一门禁入口：后端 pytest（junitxml 计 failures/errors=0、skipped≤5）+ 前端 typecheck/test
# 分包手工等价
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q   # 全绿（无 Broker 时仅 5 条集成用例 skip）
cd web && pnpm typecheck && pnpm test && pnpm build              # 前端通过（产物需同步）
```

- [ ] `bash scripts/quality_gate.sh` 全绿（后端全量测试通过 + 前端 typecheck/test 通过）
- [ ] 改过前端则 `pnpm build` 通过且产物已同步 `server/src/kk_server/web/`
- [ ] 改过协议则 §9.2 四件套齐了
- [ ] 提交信息符合 §9.4

---

- 总体设计与取舍：[design.md](design.md)；协议契约：[proto/messages.md](../proto/messages.md)
- 面向 AI 协作的工程约束：仓库根 [AGENTS.md](../AGENTS.md)
- 本文档与代码冲突时，以代码与 `git` 历史为准。
