# kk-server

KontainKeeper 的**管理服务端**。基于 FastAPI，通过 **MqttBridge 无状态桥接** MQTT Broker（QR1125 Phase 0 起并存 HTTP 上行 ingest + SSE 下行命令通道），提供 REST API 与多数据库存储，并托管 Vue3 前端构建产物（随包一起打包）。

- 订阅 Broker 上的主机心跳/状态/结果，落库并维护在线主机列表与指标；
- 向 Broker 发布命令（含按项采集），离线期间由 Broker 排队、主机重连自动补投；
- HTTP 上行（`/api/v1/ingest/*`）与 SSE 下行（`/api/v1/commands/stream`）双通道（QR1125 Phase 0），离线命令落 `commands.status='queued'` 由 SSE 重连/主机上线补投；
- Agent 接入管控（`KK_AGENT_IPS` 启动种子 + DB `kk_ip_rules` 动态白名单）、命令下发、审计、Agent 二进制自更新、系统可观测接口、RBAC 与导出。

服务端**不持有长连接状态**，因此可水平扩容：多实例时 `KK_MQTT_CLIENT_ID` 必须逐实例唯一。

## 架构

```
                       ┌──────────────────────────────┐
   浏览器 ──HTTP──▶     │  Vue3 前端 (web/ 构建产物)     │
                       │  index.html + static/         │
                       └───────────────┬──────────────┘
                                       │ 调 REST
                       ┌───────────────▼──────────────┐
                       │  FastAPI App (main.create_app)│
                       │  · 静态界面挂载               │
                       │  · lifespan：桥接 + janitor    │
                       └───────┬───────────────┬──────┘
       ┌───────────────────────┴───────┐   ┌───▼──────────────────────┐
       │ services/                     │   │ controllers/ (REST)      │
       │  mqtt_bridge.py 订阅/发布      │   │  auth/containers/        │
       │  downlink.py    下行路由+flush │   │  commands/exporting/     │
       │  sse_hub.py     SSE 连接中心   │   │  audit/stats/rbac/       │
       │  frame_gate.py  上行帧尺寸门禁 │   │  ipwhitelist/agent_update│
       │  security.py    命令黑名单     │   │  ingest/commands_stream  │
       │ IP 白名单校验 / 超时清扫 /     │   │                          │
       │ 僵尸下线 / 版本升级推送        │   │                          │
       └────────┬──────────────────────┘   └──────────┬───────────┘
                │  订阅/发布                          │
       ┌────────▼──────────────────────────────────────▼──────────┐
       │                 Mosquitto 2.x (MQTT Broker)               │
       └──────────────────────────────────────────────────────────┘
                                       │
                       ┌───────────────▼──────────────┐
                       │ models/store.py               │
                       │ SQLAlchemy 2 Core async       │
                       │ （SQLite / PostgreSQL / MySQL）│
                       └──────────────────────────────┘
```

**模块划分（`src/kk_server/`）**

| 模块 | 职责 |
|---|---|
| `__init__.py` | 包元信息（`__version__ = "0.1.0"`、`PROTO_VER = 4`、`ACCEPT_PROTO_VERS = (3, 4)`） |
| `__main__.py` / `main.py` | 入口与 `create_app()` 工厂（**无模块级 `app`**） |
| `config.py` | `KK_*` 环境变量解析；`COLLECT_ITEMS`（8 项）/ `COMMAND_KINDS` 常量；`ensure_whitelist_configured` 生产白名单自检 |
| `logsetup.py` | loguru 适配层（`get_logger` / `setup_logging`，幂等；文件 sink `20MB × 10` + gzip） |
| `services/mqtt_bridge.py` | MqttBridge：无状态桥接（替代已删的 `hub.py`）、清扫、升级推送、`flush_queued_upgrades` 等 |
| `services/downlink.py` | 下行路由：SSE 优先 → MQTT 兜底；`cmd_payload` 单事实源；`flush_queued` 补投离线队列 |
| `services/sse_hub.py` | SSE 连接中心（connect/touch/disconnect/push/`sweep_dead`/`flush_queued_commands`） |
| `services/frame_gate.py` | 上行帧尺寸门禁（1MB 上限） |
| `services/security.py` | 命令黑名单校验（安全红线） |
| `models/store.py` | 异步存储层聚合（基座引擎/upsert/补列/批删），分域实现见 `_store_*.py` |
| `models/tables.py` | 表定义 + `_ADD_COLUMNS` 迁移清单 |
| `models/_store_*.py` | `_store_hosts` / `_store_metrics` / `_store_commands` / `_store_command_queue` / `_store_audit` / `_store_auth` / `_store_rbac` / `_store_ipwhitelist` / `_store_maintenance` |
| `controllers/deps.py` | `current_user` / `require_admin` / `agent_ip_auth` / `refresh_agent_ips` / `host_filter_params` |
| `controllers/` | REST 路由（见下表） |
| `web/` | Vue3 构建产物（随 wheel 打包，由服务端直接托管） |

> 服务端入口是**工厂** `create_app(env)`，运行走 `python -m kk_server`（`uv run kk-server`）。
> 测试用 `uvicorn.Server` 线程 + `create_app(env)`（`log_config=None`，不传 `log_level`），或用 `httpx.AsyncClient` + `ASGITransport`。

## 运行

```bash
uv sync --all-packages                 # 仓库根执行，统一安装全部成员
# 按需装其他库驱动：uv sync --extra postgres / --extra mysql

# 启动（默认管理员 admin/admin123，生产务必设 KK_ADMIN_PASS）
.venv/Scripts/python.exe -m kk_server   # 或 uv run kk-server
# 浏览器打开 http://localhost:8443 → 登录管理界面
```

默认监听 `0.0.0.0:8443`。需要有一个可达的 MQTT Broker（`KK_MQTT_URL`）。

## 环境变量（全部 `KK_*` 前缀）

| 变量 | 说明 | 默认值 |
|---|---|---|
| `KK_HOST` | 监听地址 | `0.0.0.0` |
| `KK_PORT` | 监听端口 | `8443` |
| `KK_MQTT_URL` | Broker 地址（`mqtt://` / `mqtts://`） | 必填 |
| `KK_MQTT_CLIENT_ID` | 实例唯一 client_id（多实例必须唯一） | `kk-server` |
| `KK_MQTT_KEEPALIVE` | 保活（秒，下限 10） | `60` |
| `KK_MQTT_USERNAME` / `KK_MQTT_PASSWORD` | Broker 鉴权（启用 MQTT 鉴权时双端同名） | 空 |
| `KK_MQTT_TLS_CA` / `KK_MQTT_TLS_INSECURE` | TLS 配置 | 空 |
| `KK_TOPIC_PREFIX` | 主题前缀（**双端同名，与 Agent 一致**） | `kk/v1` |
| `KK_DB_URL` | `sqlite:///...` / `postgresql://...` / `mysql://...`（缺省回落 SQLite） | 空 |
| `KK_DB_PATH` | SQLite 路径（`KK_DB_URL` 未设时生效） | `kk-server.db` |
| `KK_DB_POOL_SIZE` / `KK_DB_MAX_OVERFLOW` | PG/MySQL 连接池大小 / 溢出（仅 PG） | `10` / `20` |
| `KK_AGENT_IPS` | Agent 接入白名单（逗号分隔 IP / CIDR；空 = 放行全部，**生产必配**；QR1124 起退为 DB `kk_ip_rules` 的启动种子） | `""` |
| `KK_ADMIN_USER` / `KK_ADMIN_PASS` | 初始管理员账号 | `admin`/`admin123` |
| `KK_CMD_BLACKLIST` | 命令黑名单（逗号分隔，命中拒绝并审计） | `rm -rf /,mkfs,reboot,shutdown,dd if=/dev/zero,chmod -R 777 /` |
| `KK_INTERVAL_MIN` | 最小上报间隔（秒），留空不检查。低于阈值只审计 + 计数，不阻断上报 | `""` |
| `KK_AGENT_BIN_DIR` | Agent 二进制存储目录 | `agent_assets` |
| `KK_WEB_DIR` | 前端静态目录（缺省用包内 `web/`） | `<包>/web` |
| `KK_PUBLIC_URL` | 服务端对外基址；配了它 Agent 自更新帧带绝对下载地址（启用自更新建议配置） | `""` |
| `KK_UPDATE_MODE` | 升级策略：`manual`（默认，不自动推、轮询答无需升级） / `auto`；未知值回落 `manual` | `manual` |
| `KK_UPDATE_QUEUE_TTL` | 升级清单 `queued` 行存活上限（秒，下限 3600） | `604800`（7d） |
| `KK_UPDATE_HMAC_KEY` | 自更新 HMAC-SHA256 签名密钥（须与 Agent `KK_UPDATE_HMAC_KEY` 一致；不配则推送路径被 Agent 拒绝） | `""` |
| `KK_CMD_QUEUE_TTL` | 离线排队命令（`queued`）存活上限（秒，下限 3600） | `86400`（24h） |
| `KK_DROP_PROTO_V3` | 置真值关闭 v3 兼容窗口（仅接受 `PROTO_VER=4` 帧） | `false` |
| `KK_ENV` | 置 `production` 时启用安全自检：默认口令 `admin123` 直接拒启动；白名单（env 或 DB 启用规则）皆空拒启动 | `""` |
| `KK_LOG_LEVEL` | 日志级别（`TRACE/DEBUG/INFO/SUCCESS/WARNING/ERROR/CRITICAL`，未知值回落 `INFO`） | `INFO` |
| `KK_LOG` | 服务端日志文件路径，**留空只写 stdout**（容器场景推荐留空，由 docker 采集 + 轮转）；设了则额外落文件，规格 `20MB × 10` + gzip（A7） | `""` |
| `KK_LOG_JSON` | 置真值时日志以 JSON 行输出（便于日志平台解析，`host`/`cmd` 等上下文进 `extra` 字段） | `false` |

## REST API 总览

除 `/api/health`、`/api/login`、`/api/logout` 外均需登录（Bearer 会话 token）；标注「管理员」的接口要求 admin 角色。

| 分组 | 方法 | 路径 | 说明 |
|---|---|---|---|
| 健康 | GET | `/api/health` | 健康检查（`ok/version/proto_ver/agents_online/broker/bridge`） |
| 认证 | POST | `/api/login` | 登录，返回 token |
| 认证 | POST | `/api/logout` | 注销（公开） |
| 认证 | GET | `/api/me` | 当前用户信息与角色/权限 |
| 认证 | GET | `/api/auth/menus` | 当前角色可见菜单树（frontend 动态路由来源，角色缺失 fail-closed 回空） |
| 主机 | GET | `/api/containers?view=summary\|full` | 主机列表（`view=summary` 只读摘要列；`group/host_type/docker_unhealthy/online/proto_ver/keyword/alert/sort/order` 过滤，`limit/offset` 分页；full 缺省封顶 5000）。每行带 `latest_agent_ver` / `agent_outdated`（服务端计算） |
| 主机 | GET | `/api/containers/{pod}` | 主机详情（同上带版本标记） |
| 主机 | GET | `/api/containers/{pod}/metrics?hours=` | 指标趋势（小时聚合，`hours` clamp 1..2160） |
| 主机 | PUT | `/api/containers/{pod}/limits` | 修改主机自定义阈值 |
| 命令 | GET | `/api/collect/items` | 可采集项白名单（8 项） |
| 命令 | POST | `/api/commands` | 下发命令（`kind=shell/collect/plugin_reload`；主机离线时转 `queued`） |
| 命令 | GET | `/api/commands/batches` | 按批次聚合的命令历史 |
| 命令 | GET | `/api/commands` | 命令列表（`limit` clamp 1..500） |
| 命令 | GET | `/api/commands/{cid}` | 命令详情与结果 |
| 命令 | GET | `/api/commands/{cid}/out` | 完整输出（`?format=text\|base64`） |
| 导出 | GET | `/api/export/commands` | CSV 导出（≤20000 行，带 BOM） |
| 导出 | GET | `/api/export/audit` | CSV 导出 |
| 导出 | GET | `/api/export/hosts` | CSV 导出（含 v4 元信息列） |
| 导出 | GET | `/api/export/metrics` | CSV 导出（必须带 `pod`） |
| 导出 | GET | `/api/export/ip-rejects` | CSV 导出 |
| 审计 | GET | `/api/audit?limit=` | 审计日志 |
| 可观测 | GET | `/api/system/stats` | 主机/命令/存储/Broker 统计与 uptime；含 `agent_latest_ver` / `agents_outdated`、`updates{in_flight,done,failed,timeout}`、`broker{connected,stats,last_msg_age_sec}` |
| 系统管理（管理员） | GET/POST | `/api/system/users` | 用户列表 / 新建 |
| 系统管理（管理员） | PUT/DELETE | `/api/system/users/{username}` | 修改 / 删除用户（内置管理员保护） |
| 系统管理（管理员） | GET/POST | `/api/system/roles` | 角色列表 / 新建（名称 2–32 字符） |
| 系统管理（管理员） | PUT/DELETE | `/api/system/roles/{name}` | 修改 / 删除角色 |
| 系统管理（管理员） | GET | `/api/system/menus` | 菜单列表 |
| 系统管理（管理员） | PUT | `/api/system/menus/{name}` | 修改菜单展示元数据 / 启停（path/component 只读，rank 0–999） |
| 系统管理（管理员） | GET/POST | `/api/system/ip-whitelist` | 动态 IP 白名单列表 / 新增（即时生效） |
| 系统管理（管理员） | PUT/DELETE | `/api/system/ip-whitelist/{rule_id}` | 修改 / 删除规则 |
| 系统管理（管理员） | GET | `/api/ip-rejects` | 被拦截 IP 聚合记录（`kk_ip_rejects`） |
| 自更新（管理员） | POST | `/api/system/agent` | 上传新版本二进制（附 version；≥64MB 返回 413） |
| 自更新（管理员） | POST | `/api/system/agent/rollback` | 回滚**待分发**二进制到上一版（无上一版 404；已在跑的 Agent 不会降级，详见 `docs/deployment.md`） |
| 自更新（管理员） | GET | `/api/system/agent/current` | 服务端当前待分发版本 + 落后主机数 |
| 自更新（管理员） | GET | `/api/system/updates?limit=` | 升级台账：各状态计数 + 逐台明细与失败原因 |
| 自更新（管理员） | POST | `/api/system/agent/upgrade` | 选机批量升级（推入升级队列） |
| 自更新（Agent 源 IP） | GET | `/api/system/agent/latest?ver=` | Agent 查询是否有可用更新（`KK_UPDATE_MODE=manual` 时恒 `available=false`） |
| 自更新（Agent 源 IP） | GET | `/api/system/agent/download` | 下载最新二进制 |
| 上行 ingest（Agent 源 IP） | POST | `/api/v1/ingest/status` \| `/hb` \| `/result` | QR1125 HTTP 上行通道（帧体同 MQTT 语义，1MB 上限超限 413/415；bridge 未就绪 503） |
| 下行 SSE（Agent 源 IP） | GET | `/api/v1/commands/stream?host=` | QR1125 SSE 下行通道（15s ping、`retry: 3000`；建连即 `flush_queued_commands`，断连 shield 置离线） |

双端通信主题布局与帧格式见 [`proto/messages.md`](../../proto/messages.md)（协议 v4）。
v1 的 WebSocket close code（`4401/4402/4403/4404`）已随 `/ws/agent` 一并删除；
v3 起接入管控为：Agent 上行帧自报 `ip` 按 `KK_AGENT_IPS` 白名单校验
（REST 自更新接口按请求真实源 IP 校验），外加 `status` 帧 `proto_ver` 一致性校验；
v4 在 `status` 帧新增可选 `env`/`group`/`labels`/`caps`/`docker`，`ACCEPT_PROTO_VERS=(3, 4)` 兼容窗口由 `KK_DROP_PROTO_V3=1` 关闭。

## 存储治理

- **摘要视图**：`?view=summary` 只读摘要列，避免 500 台逐行解析 `last_metrics`。
- **自动补列**：新增列登记 `models/tables.py::_ADD_COLUMNS`，`setup()` 自动 ALTER，既有库零手工迁移。
- **回收**：原始心跳 2 天聚合 → hourly 保留 90 天；命令状态行 30 天；
  命令输出单独 7 天清文本（保留状态行、`out_purged=1`）；大表按主键分批删。
- **三库方言收敛**：差异只出现在 `_engine_kwargs` / `_upsert` / `_ensure_schema`+`_pg_tune` / `_delete_batched` / `_purge_outputs`（见 `AGENTS.md`）。

## 部署

生产镜像见仓库根 `docker/Dockerfile`（**构建上下文必须是仓库根**，uv workspace 锁在根）：

```bash
docker build -f docker/Dockerfile -t kontainkeeper-server:local .
docker run -d -p 8443:8443 \
  -e KK_MQTT_URL=mqtt://broker:1883 \
  -e KK_ADMIN_PASS=<强密码> \
  -e KK_AGENT_IPS=10.0.0.0/24 \
  -v kk-data:/data kontainkeeper-server:local
```

生产编排（`docker/docker-compose.prod.yml`）、TLS、离线包与验证步骤见 [`docs/deployment.md`](../../docs/deployment.md)。

> **TLS 建议**：管理端 Web 应前置 TLS 终结的反向代理（SSE 需 `proxy_buffering off`）；Agent ↔ Broker 生产应走 `mqtts://`
> 或置于内网可信区。另建议在反代层限制来源 IP。
>
> **跨库验证边界**：SQLite 走完整实测；PostgreSQL 由 CI 夜测做真库冒烟（`scripts/db_smoke.py`，`postgres:18.6`）；
> MySQL 由 `MY_IMAGE` 参数按需注入，上线前仍建议在预发环境验证。

## 测试

```bash
.venv/Scripts/python.exe -m pytest server/tests -q
# 446 条：存储层（含三库方言静态校验）/ 桥接路由与白名单校验 / 黑名单 / 审计 /
# REST 接口契约（ASGI Transport）/ ingest 与 SSE 通道 / RBAC / 导出 / 端到端集成
```

集成测试（`tests/test_integration.py`）会启动真实 uvicorn + 真实 Agent 线程 + 真实 Broker，
验证「上线 → 心跳入库 → 批量 collect → 批量 shell → 结果回传 → LWT 置离线」全链路。
Broker 端口不可达时其中 4 条自动 skip（全仓不加 Broker 时 skip 共 5 条：4 条 broker-gated + 1 条 POSIX-only killpg 用例），
保证无 docker 环境仍全绿；提交前门禁统一走 `bash scripts/quality_gate.sh`。
