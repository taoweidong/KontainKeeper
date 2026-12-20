# KontainKeeper 开发环境搭建指南

> 定位：让一台开发机从零跑起 **kk-server / kk-agent / web** 三端，并具备测试与联调能力。
> 本文是本地开发步骤的**唯一权威来源**；`manual.md` 的本地开发章节只做速查。
>
> 生产部署看 [deployment.md](deployment.md)；框架设计看 [architecture.md](architecture.md)；
> 改代码前看 [二次开发指南](developer-guide.md) 与 [架构约束索引](constraints.md)。

---

## 1. 前置条件

| 工具 | 版本 | 用途 |
|---|---|---|
| Python | ≥ 3.12 | 后端两个工程的运行时 |
| [uv](https://docs.astral.sh/uv/) | 最新版 | 依赖管理与 workspace |
| Node.js | ^20.19.0 或 ≥ 22.13.0 | 前端构建；生产镜像清单为 node-20，`web/.nvmrc` 固定 v20.19.0 |
| pnpm | ≥ 9 | 前端包管理（`preinstall` 强制 only-allow pnpm） |
| Docker | 任意新版 | 起开发用 Broker、跑集成测试 |
| git | 任意新版 | 代码获取与提交 |

**Windows 开发机铁律**：`uv run` 会尝试下载 Python 3.12 而失败。一律用 `.venv` 直调：

```bash
.venv/Scripts/python.exe -m pytest ...     # 而不是 uv run pytest
.venv/Scripts/python.exe -m kk_server      # 而不是 uv run kk-server
```

Linux/macOS 对应 `.venv/bin/python`。

---

## 2. 工程结构与端口约定

本仓库是 **uv workspace**（根 `pyproject.toml` 声明 `members = [server, agent]`），外加独立 pnpm 前端工程。

| 工程 | 路径 | 技术 | 说明 |
|---|---|---|---|
| kk-server | `server/src/kk_server/` | FastAPI + SQLAlchemy async | REST `/api/*` + MQTT 桥接 + 三库支持；MVC 分层 |
| kk-agent | `agent/src/kk_agent/` | paho-mqtt + psutil | 主机端采集器；可编译单文件二进制 |
| web | `web/` | Vue3 + Element Plus + Vite + Pinia + ECharts | 独立 pnpm 工程；产物需同步给服务端托管 |

| 服务 | 默认端口 | 配置位置 | 说明 |
|---|---:|---|---|
| kk-server | **8443** | `KK_PORT`，默认见 `server/src/kk_server/main.py` | API 前缀 `/api/*` |
| vite dev | **8848** | `web/.env.development` 的 `VITE_PORT` | `/api/*` 代理到 `127.0.0.1:8443` |
| 开发 Broker | **1883** | `docker/mosquitto/mosquitto.conf` | 本机直接起 Mosquitto 时使用 |
| CI Broker | **18830** | `Jenkinsfile` / `scripts/ci_smoke.sh` | 避免与开发机 Broker 冲突 |
| PG 转发（可选） | **15432** | `scripts/pg_wsl_relay.py` | WSL 内 PG 不直接暴露时使用 |

> 部分开发机把 Broker 容器化在 wslc 的 `kk-broker`（也监听 18830）。此时按实际环境设置
> `KK_MQTT_URL=mqtt://127.0.0.1:18830`，不要死记 1883。

---

## 3. 关键流程：从零到看到主机

```text
uv sync --all-packages
        │
        ├─ 起 Broker（§4）
        ├─ 起 kk-server（§5）
        ├─ 起 vite dev（§6）
        └─ 起 kk-agent（§7）
                │
                ▼
        主机总览出现主机 → 首帧心跳出现指标 → 命令中心下发 → 审计留痕
```

### 3.1 安装依赖

```bash
git clone https://github.com/taoweidong/KontainKeeper.git
cd KontainKeeper
uv sync --all-packages        # 服务端 + Agent + dev 组
```

可选 extras（对接真实库时）：`--extra postgres` / `--extra mysql`。

---

## 4. 启动开发用 Broker

生产镜像清单不含 `eclipse-mosquitto`，Broker 统一由 `docker/broker/Dockerfile` 基于 `ubuntu:latest` 自建为
`kk-broker:latest`（apt 安装 mosquitto 2.0.x，目录约定与 eclipse 镜像一致）。

### 4.1 单独起 Broker（推荐）

```bash
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
docker run -d --name mosquitto -p 1883:1883 \
  -v "$PWD/docker/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" \
  kk-broker:latest
```

### 4.2 起整套 compose（适合纯体验）

```bash
docker compose -f docker/docker-compose.yml up --build
# http://localhost:8443 ，默认账号 admin / admin123
```

### 4.3 无 Docker 的 Windows 机

在 WSL 内装原生 Mosquitto：

```bash
wsl -d Ubuntu-22.04 -- sudo apt-get install -y mosquitto mosquitto-clients
```

v3 起 Broker 匿名开放（`allow_anonymous true`），接入管控由服务端 IP 白名单承担。
开发环境不配白名单 = 放行全部；生产环境 `KK_ENV=production` 会强制自检。

> QR1125 Phase 0 已落地 HTTP 上行 ingest（`/api/v1/ingest/*`）与 SSE 下行
> （`/api/v1/commands/stream`），与 MQTT 并存写同一 store。Agent 侧 `KK_TRANSPORT` 切换属 Phase 1，
> 详见 [design-transport.md](design-transport.md)。

---

## 5. 启动服务端

```bash
KK_MQTT_URL=mqtt://127.0.0.1:1883 .venv/Scripts/python.exe -m kk_server
```

- 监听 `http://127.0.0.1:8443`，浏览器打开即管理界面；
- 默认账号 `admin / admin123`（连续输错 5 次锁定 300 秒，按用户名与 IP 分别计数）；
- 不配 `KK_MQTT_URL` 时服务端仍能起（只读管理 + 审计导出），但命令下发返回 `503 命令通道不可用`；
- 默认数据库为当前目录 SQLite（`kk-server.db`），开发无需配置。

### 5.1 可选：PostgreSQL 18（WSL）

本地开发保持 SQLite；正式/联调环境用 PostgreSQL 18。推荐装在 WSL 里：

```bash
# WSL 内：安装 PG18（PGDG 源）+ 建号建库
apt-get install -y curl ca-certificates
install -d /usr/share/postgresql-common/pgdg
curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt jammy-pgdg main" \
  > /etc/apt/sources.list.d/pgdg.list
apt-get update && apt-get install -y postgresql-18
sudo -u postgres psql -c "CREATE ROLE kk LOGIN PASSWORD 'kk-pg-pass';"
sudo -u postgres createdb -O kk kontainkeeper
systemctl enable --now postgresql
```

端口以 `pg_lsclusters` 为准（本机 5432 被占用时可能落到 5433）。Windows 侧免管理员转发：

```bash
.venv/Scripts/python.exe scripts/pg_wsl_relay.py --listen 15432 --pg-port 5433
KK_DB_URL=postgresql://kk:kk-pg-pass@127.0.0.1:15432/kontainkeeper \
  .venv/Scripts/python.exe -m kk_server
```

首次连 PG 启动时 `_pg_tune` 会自动落地表级幂等优化（autovacuum、fillfactor、BRIN、部分索引、TOAST 压缩）。
部署侧调优见 [deployment.md](deployment.md) §4.6。

整套测试打 PG：

```bash
KK_TEST_DB_URL=postgresql://kk:kk-pg-pass@127.0.0.1:15432/kk_test \
  .venv/Scripts/python.exe -m pytest server/tests -q
```

---

## 6. 启动前端

```bash
cd web
pnpm install
pnpm dev          # http://localhost:8848，/api/* 代理到 127.0.0.1:8443
```

| 命令 | 用途 |
|---|---|
| `pnpm dev` | Vite 开发服务器（8848） |
| `pnpm typecheck` | TS 类型检查（`tsc` + `vue-tsc`） |
| `pnpm test` / `test:watch` / `test:coverage` | vitest 单测（co-located `*.spec.ts`） |
| `pnpm lint:eslint` | ESLint（`--max-warnings 0`，CI 零豁免） |
| `pnpm build` | 产物输出到 `web/dist/` |

**产物同步**：`web/dist/` 被 `.gitignore` 忽略，改前端后要让服务端托管新产物必须手工同步：

```bash
pnpm build
rm -rf ../server/src/kk_server/web/* && cp -r dist/* ../server/src/kk_server/web/
# 重启 kk-server（或重建镜像）后生效
```

`pnpm build` 要求 `web/mock/` 目录存在（空目录即可）。

---

## 7. 启动 Agent 并验证链路

v3 起 Agent 零凭据接入，只需 Broker 地址：

```bash
KK_SERVER=mqtt://127.0.0.1:1883 \
KK_HOST_NAME=demo-host \
KK_INTERVAL=5 \
.venv/Scripts/python.exe -m kk_agent
```

Linux/macOS 可用 `uv run kk-agent mqtt://127.0.0.1:1883`；Windows 仍建议 `.venv` 直调。

验证顺序：

1. 「主机总览」出现 `demo-host`；
2. 详情页出现曲线——**指标要等首帧心跳**，上线时还没有；
3. 命令中心下发命令，结果回传、审计留痕。

接入管控：MQTT 上行帧携带自报 `ip`（`KK_ADVERTISE_IP` 可覆盖），服务端按 IP 白名单校验；
HTTP/SSE 通道按真实 TCP 源 IP 校验。开发环境不配白名单即放行全部。

自定义采集插件：往 `KK_PLUGIN_DIR`（缺省 `<包目录>/plugins/`）放 `*.py`，实现 `collect() -> dict`，
随心跳自动上报，mtime 变化热加载无需重启。详见 [二次开发指南 §3.4](developer-guide.md#34-新增自定义采集插件)。

---

## 8. 测试与质量门禁

**唯一入口**：

```bash
bash scripts/quality_gate.sh          # 默认 all；可传 be / fe 只跑一侧
```

判定口径固化在脚本里：

- 后端：`pytest agent/tests server/tests`，以 junitxml 计数为准——
  `failures=0`、`errors=0`、`skipped≤5`；
- 前端：`pnpm typecheck` + `pnpm test` 全绿；
- 不用 `| tail` 汇总——失败行在进度条之前会被截掉。

手工等价：

```bash
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q --junitxml=test-results.xml
.venv/Scripts/python.exe -c "import xml.etree.ElementTree as ET; s=ET.parse('test-results.xml').getroot().find('testsuite'); print({k:s.get(k) for k in ('tests','failures','errors','skipped')})"
rm test-results.xml
```

有 Broker 时集成用例全通过；无 Broker 时允许恰好 5 条跳过（4 条 Broker 级 + 1 条 POSIX-only），
超过 5 条视为异常。集成用例读 `KK_IT_MQTT_URL`，`mqtt_e2e.py` 读 `KK_MQTT_URL`，两者都要设。

其他验证工具：

```bash
KK_IT_MQTT_URL=mqtt://127.0.0.1:1883 .venv/Scripts/python.exe -m pytest agent/tests server/tests -q
KK_MQTT_URL=mqtt://127.0.0.1:1883 .venv/Scripts/python.exe scripts/mqtt_e2e.py
.venv/Scripts/python.exe scripts/db_smoke.py
.venv/Scripts/python.exe scripts/bench_agent.py
```

---

## 9. 设计决策（本地开发为什么这样）

| 决策 | 选择 | 原因 | 代价 / 规避 |
|---|---|---|---|
| Python 运行方式 | `.venv` 直调，不用 `uv run` | Windows 上 `uv run` 会尝试下载 Python 3.12 并失败 | 新人易忘；见 §1 |
| 默认数据库 | SQLite | 零配置即可起步 | 生产切 PG18，方言差异收在 store 汇聚点 |
| Broker | 匿名开放 | 主机零凭据接入，部署 simplest | 安全边界移到服务端 IP 白名单 + 网络隔离 |
| 前端产物 | 人工同步到 `server/src/kk_server/web/` | 服务端单端口托管，构建产物不进 git | 改前端必须 `pnpm build` 后同步 |
| 菜单 | DB 下发，前端动态注册 | RBAC 二阶段后业务路由不再静态声明 | 新增页面必须同步 `_store_rbac.py` 种子 |

---

## 10. 开发规范与常见坑

完整约束见 [架构约束索引](constraints.md) 与仓库根 [`AGENTS.md`](../AGENTS.md)。高频项：

| 坑 | 规避 |
|---|---|
| 指标不出现 | 上线 status ≠ 有指标；等首帧心跳，等待条件检查 `metrics.mem_mb` |
| 心跳间隔 | `KK_INTERVAL` 下限 1s，别调回去 |
| 插件热加载 | Windows 文件时间粒度粗，测试写插件后显式 `os.utime` 递增 mtime |
| 三库方言 | 只在 `_engine_kwargs` / `_upsert` / `_ensure_schema`+`_pg_tune` / 批删助手里分叉 |
| 新列 | `create_all` 只建表不加列，登记 `tables._ADD_COLUMNS` |
| 协议改动 | 同步双端 `PROTO_VER`、`proto/messages.md`、双端测试 |
| 命令 argv | 前端 cmdline 恒 `use_shell=true`；API 层 `use_shell=false` 的 cmdline 走 shlex.split，Windows 空格路径会拆坏 |
| 日志 | 只用 loguru，不 `import logging`，不写 f-string 拼消息 |
| 轮询 | 统一 `usePolls()`，不要散落 `setInterval` |
| 安全 | 命令黑名单 + 审计不能绕过 |

---

## 11. 提交前检查清单

```bash
bash scripts/quality_gate.sh
```

- [ ] 后端门禁绿（failures/errors=0，skipped≤5）
- [ ] 前端 `typecheck` / `test` 绿
- [ ] 改过前端则 `pnpm build` 通过且产物已同步 `server/src/kk_server/web/`
- [ ] 改过协议则双端 `PROTO_VER`、协议文档、双端测试齐全
- [ ] 改动涉及约束则已对照 [constraints.md](constraints.md)
- [ ] 提交信息为中文 conventional commits，标注缺陷编号

---

相关文档：[框架设计总览](architecture.md) · [二次开发指南](developer-guide.md) ·
[架构约束索引](constraints.md) · [协议契约](../proto/messages.md) · [`AGENTS.md`](../AGENTS.md)

最后更新：2026-12-20 · 冲突时以代码与 `git` 历史为准
