# KontainKeeper 框架设计总览

> 定位：**5 分钟建立系统心智模型**。本页只回答「有哪些组件、数据怎么流、为什么这样切、哪里可以扩展」。
> 详细设计看 [design.md](design.md)；协议看 [`proto/messages.md`](../proto/messages.md)；
> 传输 redesign 看 [design-transport.md](design-transport.md)。

---

## 1. 前置条件与阅读对象

| 读者 | 先读 | 目标 |
|---|---|---|
| 新加入的开发者 | 本文 → [development.md](development.md) | 知道改动会落在哪一层 |
| 做架构决策的人 | 本文 §4 → [design.md](design.md) §2/§7/§8 | 理解取舍与风险 |
| 二次开发者 | 本文 §3/§5 → [developer-guide.md](developer-guide.md) | 找到扩展点 |
| 运维 | 本文 §3 → [deployment.md](deployment.md) | 知道Broker 是独立部署单元 |

无代码前置；建议先记住一句话：**主机主动出站，服务端无状态，可靠性交给 Broker**。

---

## 2. 一句话架构

```text
kk-agent（主机内，psutil 采集 + paho-mqtt）
   │  hb QoS0 / result QoS1 / status QoS1+retain+LWT
   ▼
Mosquitto 2.x（匿名开放 · LWT 离线 · retain status · QoS1 命令离线队列）
   │
   ▼
kk-server（FastAPI + MqttBridge 无状态桥接 + SQLAlchemy async 三库）
   │  REST 轮询
   ▼
web/（Vue3 + Element Plus + ECharts；构建产物由服务端单端口托管）
```

QR1125 Phase 0 起并存第二条通道：HTTP 上行 ingest（`/api/v1/ingest/*`）+ SSE 下行
（`/api/v1/commands/stream`）。二者写同一 store，用 DB 补偿层承担离线排队与在线判定；
**MQTT 仍是生产主通道**。当前代码里 Agent 只有 MQTT 传输（没有 `KK_TRANSPORT` 开关），
且 HTTP ingest 复用 `MqttBridge` 处理器——`MqttBridge` 仅在 `KK_MQTT_URL` 配置时创建，否则 ingest 返回 503；
因此 **Mosquitto 仍是完整链路的必需依赖**，Agent 侧切换属 Phase 1 未实施工作。

---

## 3. 组件边界与职责

| 组件 | 进程形态 | 技术 | 负责 | 不负责 |
|---|---|---|---|---|
| kk-agent | 主机内单文件二进制 / 源码进程 | Python 3.12 + psutil + paho-mqtt | 采集 8 项、命令执行、插件热加载、自更新、上报身份字段 | 不监听入站端口、不做 K8S API 调用 |
| Broker | 独立部署单元 | Mosquitto 2.x（自建 `kk-broker:latest`） | 连接保活、LWT、retain、QoS1 离线队列 | 不解析业务帧、不写 DB |
| kk-server | Web 进程 | FastAPI + uvicorn + SQLAlchemy 2 Core async | REST API、消息路由到 DB、命令发布、RBAC/白名单/审计 | 不持有 Agent 连接状态 |
| Store | 服务端内模块 | SQLite / PostgreSQL 18 / MySQL | 表定义、upsert、批删、方言收敛、PG 调优 | 不做业务鉴权 |
| web | 静态构建产物 | Vue3 + TS + Element Plus + Vite + Pinia + ECharts | 轮询展示、命令面板、审计、系统管理、大屏 | 不直接连 Broker |

代码入口：

- Agent：`agent/src/kk_agent/main.py`、`transport.py`、`collector.py`、`executor.py`
- Server：`server/src/kk_server/main.py:create_app`、`services/mqtt_bridge.py`、`models/store.py`
- Web：`web/src/api/`、`web/src/views/`
- 协议：`proto/messages.md`

---

## 4. 关键流程

### 4.1 主机上线与指标上报

```text
Agent 启动 → 构造 status 帧（含 hostname/employee_id/env/group/labels/caps）
          → PUBLISH status QoS1 retain，设置 LWT
          → MqttBridge._route_message 校验 IP 白名单
          → store.set_online 落库 online=True + 身份字段
Web 轮询 → GET /api/containers → 主机总览出现
Agent 心跳 → PUBLISH hb QoS0 → Store 写摘要列 + 原始指标
Web 详情 → GET /api/containers/{pod}/metrics → 出曲线（首帧心跳后才有）
```

### 4.2 命令下发与结果回传

```text
POST /api/commands
  → 黑名单校验 + 审计
  → get_downlink：SSE 优先 / MQTT 兜底
      ├─ 成功：下发，状态 sent
      └─ 失败：落 commands.status='queued'
Agent 执行 → 结果分块 48KB（base64 ≈64KB）→ result QoS1
  → Store 写命令状态与输出（MAX_QUEUED 溢出时 QoS0 强发 rc=-3）
SSE 建连 / status online → flush_queued → 补投 queued 命令
超 KK_CMD_QUEUE_TTL → sweep_queued_command_timeouts 收敛为 timeout
```

### 4.3 双通道并存

| 通道 | 上行 | 下行 | 可靠性承担者 | 当前状态 |
|---|---|---|---|---|
| MQTT | `kk/v1/{host}/status|hb|result` | `kk/v1/{host}/cmd` | Broker（LWT / retain / QoS1 队列） | 生产主通道 |
| HTTP/SSE | `/api/v1/ingest/{status,hb,result}` | `/api/v1/commands/stream` | DB 补偿层（queued + flush + sweep） | Phase 0 服务端已落地；Agent 未实现，ingest 仍依赖 MqttBridge |

设计目标是逐步减少对独立 Broker 的依赖；Phase 1–3 尚待评审，见 [design-transport.md](design-transport.md)。

### 4.4 数据落库与回收

- `containers` 冗余 `cpu/mem_mb/disk_pct` 摘要列，列表接口 `?view=summary` 只读这几列，避免 500 台逐行解析 JSON；
- 原始心跳 2 天 → 小时聚合保留 90 天；命令状态 30 天；命令输出单独 7 天清文本、保留状态行；
- 大表按主键 `IN` 分批删（跨方言通用，不用 `DELETE...LIMIT`）；
- 新增列必须登记 `tables._ADD_COLUMNS`，由 `_ensure_schema` 自动 ALTER。

---

## 5. 设计决策

| 决策 | 选择 | 为什么 | 代价 / 回归口径 |
|---|---|---|---|
| 连接方向 | 主机主动出站 | 不动宿主机、不用 K8S Service/Ingress 入站，主机无需暴露端口 | Agent 必须自带 Broker 地址 |
| 可靠性 | 交给 Broker，服务端无状态 | v1 自研 WS 的连接表/补发/超时判定约 200 行且带缺陷；Broker 成熟 | 引入一个关键部署单元，生产需持久化 + 监控 |
| 传输依赖 | paho-mqtt + psutil，编译单文件 | 换掉自研 RFC6455 与 `/proc` 解析；跨平台采集 | RSS 口径从 <15MB 变为 25–35MB |
| 数据库 | 三库通用，方言收在 store 既定汇聚点 | 一套代码适配 SQLite/PG/MySQL | 任何分叉都会造成行为漂移；测试锁住汇聚点 |
| 菜单权限 | DB 下发，前端动态注册 | RBAC 二阶段后业务路由不静态声明，未授权菜单根本不注册 | 新增页面必须同步 `_store_rbac.py` 种子 |
| 大屏 | `/#/screen` 独立顶级路由，样式挂 `.kk-screen` | 不套 Layout，避免全局样式互相漏 | 类名不得与 `kk.scss` 撞名；有静态回归锁 |
| Python 编码 | 新增/重构强制 OOP | 状态与行为收进类，避免函数式散落 | FastAPI 路由、pytest 用例、`create_app` 等为明确例外 |

---

## 6. 扩展点

| 想加什么 | 落点 | 约束 |
|---|---|---|
| 采集插件 | `KK_PLUGIN_DIR/*.py`，实现 `collect() -> dict` | 不改代码；返回 JSON 可序列化、≤64KB；见 [developer-guide.md §3.4](developer-guide.md#34-新增自定义采集插件) |
| 内置采集项 | `collector.py` 的 `ITEMS` + 服务端 `config.py:COLLECT_ITEMS` | 双端白名单必须一致 |
| REST 端点 | `controllers/` → `controllers/__init__.py:register()` | 写操作走 `AdminUser`；Agent 侧走 `agent_ip_auth` |
| 前端页面 | `web/src/views/<域>/<页>/index.vue` | 必须同步 `_store_rbac.py` 菜单种子；轮询走 `usePolls()` |
| 协议字段 | 双端 `PROTO_VER` + `proto/messages.md` + 双端测试 | 可选新增字段可不抬版本；抬版本必须守兼容窗口 |
| 传输通道 | `services/downlink.py:get_downlink` | SSE 优先 / MQTT 兜底；升级帧 Phase 0 仍走 MQTT |

---

## 7. 与其他文档的关系

- [design.md](design.md)：总体设计、容量估算、安全模型、风险清单——本文每节的详细版。
- [design-transport.md](design-transport.md)：QR1125 双通道 redesign 的调研、方案对比、迁移路径。
- [development.md](development.md)：把上面组件真正跑起来的命令与环境变量。
- [constraints.md](constraints.md)：改这些组件时不能踩的红线。
- [`AGENTS.md`](../AGENTS.md)：约束原文与协作规范。
- [`proto/messages.md`](../proto/messages.md)：主题、QoS、帧格式、兼容窗口。

---

最后更新：2026-12-20 · 冲突时以代码与 `git` 历史为准
