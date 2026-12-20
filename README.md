<div align="center">

# KontainKeeper

Linux 主机（典型形态：K8S 下的 vscode-server 容器 IDE）的**直连管理与指标提取平台**

[![License: MIT](https://img.shields.io/github/license/taoweidong/KontainKeeper)](https://github.com/taoweidong/KontainKeeper/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/taoweidong/KontainKeeper?style=social)](https://github.com/taoweidong/KontainKeeper/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/taoweidong/KontainKeeper?style=social)](https://github.com/taoweidong/KontainKeeper/network/members)
[![GitHub issues](https://img.shields.io/github/issues/taoweidong/KontainKeeper)](https://github.com/taoweidong/KontainKeeper/issues)
[![Python](https://img.shields.io/badge/python-3.12%2B-blue?logo=python&logoColor=white)](https://www.python.org/downloads/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110%2B-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![MQTT](https://img.shields.io/badge/MQTT-Eclipse%20Mosquitto%202.x-660066?logo=eclipse&logoColor=white)](https://mosquitto.org/)
[![Vue](https://img.shields.io/badge/Vue-3-42b883?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![SQLAlchemy](https://img.shields.io/badge/SQLAlchemy-2.0-777877?logo=sqlalchemy)](https://www.sqlalchemy.org/)
[![uv](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/uv/main/assets/badge/v0.json)](https://github.com/astral-sh/uv)
[![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)

</div>

- 不依赖 K8S 集群能力（无 kube-api / exec / svc），不触碰宿主机
- Agent 随镜像内置（镜像制作期介入），主机启动后台自启，**用户无感知**
- Agent 主动出站 **MQTT** 连 Broker → 心跳上报指标 + 远程命令 + 自定义采集
- 服务端 FastAPI 无状态桥接，支持 SQLite / PostgreSQL / MySQL
- 前端 Vue3 + Element Plus + ECharts，构建产物由服务端直接托管

完整设计见 [docs/design.md](docs/design.md)，协议定义见 [proto/messages.md](proto/messages.md)（v4 MQTT）。

## 架构一览

![KontainKeeper 系统架构](docs/assets/architecture.svg)

连接可靠性、重连退避、离线命令排队、在线判定全部由 Broker 承担，服务端不持有长连接状态。

<details><summary>PlantUML 源码</summary>

```plantuml
@startuml
!theme plain
skinparam linetype ortho
skinparam shadowing false
skinparam backgroundColor #FFFFFF
skinparam rectangle {
  BackgroundColor #EEF3FB
  BorderColor #3B6FB5
  FontColor #1F2D3D
  FontSize 13
}
skinparam queue {
  BackgroundColor #E8F0FE
  BorderColor #4285F4
  FontColor #1A3A6B
}
skinparam database {
  BackgroundColor #E6F4EA
  BorderColor #2E7D32
}
skinparam actor {
  BackgroundColor #FCE8E6
  BorderColor #C5221F
}
title KontainKeeper 系统架构（MQTT 收尾 + Vue3 前端）

actor "运维人员" as Ops

rectangle "Linux 主机\n(vscode-server 容器 / 物理机)" as Host {
  [kk-agent\npsutil 采集 + paho-mqtt] as Agent
  [自定义采集插件\n*.py 热加载] as Plugin
}

queue "Mosquitto 2.x\n匿名开放 · LWT · 离线队列" as Broker

rectangle "kk-server (FastAPI, 无状态)" as Server {
  [MqttBridge\n桥接 / 命令下发] as Bridge
  [Store\nSQLAlchemy 2 async] as Store
  [REST API\n/api/*] as API
}

database "SQLite / PostgreSQL / MySQL" as DB

rectangle "管理前端\n(服务端单端口托管)" as Web {
  [Vue3 + Element Plus + ECharts] as UI
}

Ops --> UI : 浏览器 :8443
UI --> API : REST 轮询
API --> Bridge
Bridge --> Broker : MQTT 发布 (QoS1)
Agent --> Broker : MQTT 出站 (仅出站)
Broker --> Bridge : status / hb / result
Plugin --> Agent : collect()
Store --> DB : 异步写入

note right of Broker
  连接可靠性 / 重连退避 / 离线排队
  / 在线判定 全部由 Broker 承担
end note
@enduml
```

</details>

## 仓库结构

```
pyproject.toml           UV 工作区虚拟根（package=false，members=[server, agent]）
agent/                   kk-agent 客户端（独立 UV 项目，编译为单文件二进制）
  src/kk_agent/          Agent 源码：transport(MQTT)/collector(psutil)/executor/updater
  tests/                 Agent 单元测试
  build/                 PyInstaller 编译脚本
  deploy/                容器叠加片段 + entrypoint-wrapper
server/                  服务端（独立 UV 项目，FastAPI）
  src/kk_server/         服务端源码（models/services/controllers/web）；web/ 为 Vue3 构建产物（随包打包）
  tests/                 Server 单元测试 + 端到端集成
docker/                  镜像与编排：Dockerfile（服务端）/ broker/（kk-broker）/ mosquitto/ / offline/ / docker-compose*.yml
web/                     Vue3 前端（独立 pnpm 工程，pure-admin-thin 底座）
  src/api/               业务 API 层（containers/commands/audit/system/rbac/exporting/ipwhitelist/agent 等）
  src/views/             业务页（host/monitor、host/detail、host/trend、host/update、command/shell、command/collect、audit、system）+ 系统管理五页（system/user、role、menu、ipwhitelist、iprejects）+ 数据大屏 screen + welcome
proto/                   双端通信协议契约（v4：匿名 Broker + IP 白名单）
scripts/                 构建与部署脚本
deploy/                  Agent systemd 单元（非容器主机安装，配 scripts/install.sh 使用）
docs/                    deployment(生产部署) / development(开发搭建) / design / 评审与路线图
```

## 文档

按用途分列，职责不重叠：

| 场景 | 文档 |
|---|---|
| **生产部署**（从零搭建：Broker / 服务端 / 前端 / Agent 镜像 / TLS / 验证） | [生产环境部署指南](docs/deployment.md) |
| **开发搭建**（跑起三个工程、测试、联调、常见坑） | [开发环境搭建指南](docs/development.md) |
| 总体设计与取舍 | [设计文档](docs/design.md) |
| 缺陷清单与处置映射（P0/P1/P2 + R1–R13） | [架构评审](docs/architecture-review.md) |
| 八阶段落地计划 | [实现路线图 v3](docs/completion-plan-mqtt.md) |
| MQTT 主题布局、帧格式、QoS/retain 语义、IP 白名单接入管控 | [通信协议 v4](proto/messages.md) |
| Mosquitto 匿名配置与安全模型 | [部署说明](docker/mosquitto/README.md) |
| 离线部署（内网无网场景的镜像打包与加载） | [离线部署说明](docker/offline/README.md) |

> 所有协议与配置以代码为唯一真相源；文档若与代码冲突，以代码与 `git` 历史为准。

## 快速开始（本机体验全链路）

五分钟冒烟，用开发配置（匿名 Broker + 默认口令）跑通全链路；
完整开发环境（前端工程、测试、常见坑）见[开发环境搭建指南](docs/development.md)。

```bash
uv sync --all-packages          # 安装服务端依赖 + dev 组

# 0. 起一个 MQTT Broker（匿名开放；接入管控由服务端 KK_AGENT_IPS 白名单承担）
#    生产镜像清单不含 eclipse-mosquitto：Broker 统一基于 ubuntu:latest 自建（kk-broker）
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
docker run -d --name mosquitto -p 1883:1883 \
  -v $PWD/docker/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf \
  kk-broker:latest

# 1. 启动服务端
.venv/Scripts/python.exe -m kk_server      # 或 uv run kk-server
#   浏览器打开 http://127.0.0.1:8443 → 登录管理界面（默认 admin/admin123）

# 2. 启动一个 Agent（任意目录；v4 匿名接入零凭据，只需 Broker 地址）
KK_SERVER=mqtt://127.0.0.1:1883 \
KK_HOST_NAME=demo-host KK_INTERVAL=5 uv run kk-agent

# 3. 管理界面：主机总览出现 demo-host → 详情页看曲线 → 命令中心下发命令 → 结果回传
```

> Windows 开发机若用 `.venv` 直调失败，注意 `uv run` 会尝试下载 Python 3.12，
> 直接用 `.venv/Scripts/python.exe` 更稳。

## 部署到生产

三步速览（完整步骤、环境变量参考与验证清单见[生产环境部署指南](docs/deployment.md)）：

```bash
# 1. 准备 .env（强口令 + Agent 接入白名单；KK_ENV=production 未配白名单会拒绝启动）
cp .env.example .env && vim .env
#   KK_AGENT_IPS=10.0.0.0/24,192.168.1.5   ← 只有名单内 IP 的 Agent 能上报

# 2. 起生产栈（匿名 Broker + 服务端白名单）
docker compose -f docker/docker-compose.prod.yml --env-file .env up -d --build
```

- **前端零部署**：构建产物已随包提交，由服务端 8443 端口直接托管；只有改过
  `web/` 前端代码才需重建同步（见部署指南 §5）。
- **主机侧**：用 `scripts/build.sh` 把 Agent 叠加进 vscode-server 镜像，
  Agent 匿名接入零凭据，无需注入任何令牌（见部署指南 §7）。
- **离线部署**：内网无网场景用 `docker/offline/pack.sh` 打 tar 包，`docker/docker-compose.offline.yml`
  + `docker/offline/load.sh` 导入本地镜像启动（见 `docker/offline/README.md`）。
- **TLS 硬约束**：管理界面必须前置 TLS 终结的反向代理，切勿让管理员令牌明文
  跨越不可信网络（见部署指南 §6）。

## 自定义采集插件

在目标主机往插件目录放任意 `*.py`（实现 `collect() -> dict`），随心跳自动上报，
mtime 变化即热加载，无需重启：

```python
def collect():
    return {"extension_count": 42}
```

也可在命令中心对勾选的主机下发 `plugin_reload` 立即采集回传。

## 按项采集（`kind=collect`）

服务端可对批量主机下发「只采集指定指标项」的命令，不经 shell、直接调 psutil：

```bash
curl -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"kind":"collect","items":["cpu","mem","net"],"pods":["web-01","web-02"]}' \
  https://kk-server.ops:8443/api/commands
```

采集项白名单（8 项，双端一致）：`cpu, mem, disk, disk_io, net, proc, user, sys`。
可选项清单也可从 `GET /api/collect/items` 获取。

## 管理界面

- **主机总览**：在线状态、CPU/内存/磁盘摘要、多选批量下发（10s 轮询）
- **主机详情**：ECharts 指标曲线、使用趋势、磁盘/网卡/进程/登录用户、最近命令（30s 轮询）
- **命令中心**：采集面板（勾选指标项 × 主机）+ 命令面板（argv 数组 / cmdline 双模）、
  历史列表与输出查看（自适应 3s/10s 轮询）
- **数据大屏**：`/#/screen` 独立全屏页（不套 Layout，需登录；纯前端聚合既有只读接口，10s/60s 轮询）
- **版本与更新**：Agent 版本台账、上传/回滚待分发二进制、选机批量升级
- **审计日志**：登录、命令下发、黑名单拦截全量留痕
- **系统统计**：`GET /api/system/stats` 返回主机/命令/存储/Broker 四组可观测数据
- **系统管理**：用户 / 角色 / 菜单 / IP 白名单 / 拦截记录五页（RBAC，仅管理员角色可见）
- **离线与接入管控**：`KK_AGENT_IPS` 白名单外上报被拒并落 `kk_ip_rejects`（界面配置即时生效）

## 测试

```bash
uv sync --all-packages
.venv/Scripts/python.exe -m pytest agent/tests -q     # Agent 单元测试
.venv/Scripts/python.exe -m pytest server/tests -q    # Server 单测 + 端到端集成
.venv/Scripts/python.exe -m pytest agent/tests server/tests -q   # 全量 733 条（agent 287 + server 446，以 pytest 汇总为准）：Broker 可达时全 passed；不可达时仅 5 条集成用例 skipped

cd web && pnpm typecheck && pnpm build                # 前端类型检查与构建
```

`agent/tests` 覆盖 MQTT 传输（主题/QoS/retain/离线队列）、psutil 采集、命令执行、
插件热加载、自更新。`server/tests` 覆盖存储层（含三库方言静态校验与 SQLite 真执行）、桥接路由与归属校验、
黑名单、审计、REST 接口契约（ASGI Transport）、以及**真实服务端 + 真实 Agent 线程**的端到端集成
（需 Broker，端口不可达时自动 skip）。

> 已知验证边界：SQLite 走完整实测；PostgreSQL 由 CI 夜测做真库冒烟
> （`scripts/db_smoke.py`，Jenkinsfile ⑬ 跑生产镜像清单的 `postgres:18.6`，覆盖建表/扩列/基础读写；
> MySQL 不在镜像清单内，由 `MY_IMAGE` 参数按需注入），
> 上线前仍建议按真实规模在预发环境验证。

## 安全说明

- Agent ↔ Broker：匿名接入（零凭据，只需 Broker 地址）；接入管控由服务端
  `KK_AGENT_IPS` 白名单承担——上行帧携带自报 `ip`，白名单外的上报全部拒绝并审计
- 适用边界：内网可信环境（MQTT 经 Broker 中转拿不到发布者真实源 IP，白名单基于
  Agent 自报值）；需要更强隔离时用防火墙限制 1883 端口可达范围
- 管理端：会话 token（默认 12 小时过期），命令下发全量审计
- 命令黑名单拦截危险操作（`rm -rf /`、`mkfs` 等）；cmdline 经 sh -c 执行（内网灵活优先），
  argv 数组直传 exec 不经 shell，两种形态均过黑名单与审计
- 自更新二进制强制 `sha256` 校验（可选 HMAC）；下载/查询接口按请求源 IP 校验白名单

## 参与贡献

欢迎以 Issue / Pull Request 参与。开发环境搭建见[开发环境搭建指南](docs/development.md)，
其 §10 为提交前检查清单（`bash scripts/quality_gate.sh` 全绿 + 协议四件套同步）。
重大改动建议先对照 [实现路线图 v3](docs/completion-plan-mqtt.md) 与
[架构评审](docs/architecture-review.md)，避免与已落地的设计决策冲突。

## 许可证

本项目以 [MIT License](LICENSE) 开源。

## 星标趋势

[![Stargazers over time](https://starchart.cc/taoweidong/KontainKeeper.svg?variant=adaptive)](https://starchart.cc/taoweidong/KontainKeeper)

## 贡献者

<a href="https://github.com/taoweidong/KontainKeeper/graphs/contributors"><img src="https://contrib.rocks/image?repo=taoweidong/KontainKeeper"/></a>

---

<p align="center">如果本项目对你有帮助，欢迎点 ⭐ Star 与提交 PR。</p>
