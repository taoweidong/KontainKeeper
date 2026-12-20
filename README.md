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

完整设计见 [docs/design.md](docs/design.md)，协议定义见 [proto/messages.md](proto/messages.md)（v4：MQTT 主题 + §8 HTTP/SSE 绑定）。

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
Jenkinsfile              CI/CD 流水线（见 docs/ci-jenkins.md）
AGENTS.md                工程约束与 AI 协作红线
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
docs/                    文档中心（README.md 为唯一入口；现行指南 + archive/ 历史归档）
```

## 文档

**唯一入口：[docs/README.md](docs/README.md)**（文档地图、术语表、维护规则）。
本 README 只做项目落地页，不复制各主题正文；完整分工如下：

| 主题 | 唯一权威 |
|---|---|
| 文档总入口（按角色/目标导航） | [docs/README.md](docs/README.md) |
| 开发环境搭建与本地运行 | [docs/development.md](docs/development.md) |
| 框架设计总览 / 详细设计 | [docs/architecture.md](docs/architecture.md) · [docs/design.md](docs/design.md) |
| 传输 redesign（Phase 0 服务端已实施，Phase 1–3 未实施） | [docs/design-transport.md](docs/design-transport.md) |
| 二次开发步骤 / 架构约束索引 | [docs/developer-guide.md](docs/developer-guide.md) · [docs/constraints.md](docs/constraints.md) |
| 使用手册（Web 界面、Agent/服务端配置、REST API、排障） | [docs/manual.md](docs/manual.md) |
| 生产部署（compose、离线、TLS、Agent 镜像） | [docs/deployment.md](docs/deployment.md) |
| CI/CD 流水线 / 真环境 E2E | [docs/ci-jenkins.md](docs/ci-jenkins.md) · [docs/e2e-real-env.md](docs/e2e-real-env.md) |
| 协议契约（主题、帧格式、QoS/retain、HTTP/SSE 绑定） | [proto/messages.md](proto/messages.md) |
| 工程约束与 AI 协作红线 | [AGENTS.md](AGENTS.md) |
| 历史评审、方案与专项分析（冻结） | [docs/archive/README.md](docs/archive/README.md) |

> 所有协议与配置以代码为唯一真相源；文档若与代码冲突，以代码与 `git` 历史为准。

## 快速开始

开发环境、Broker/Server/Web/Agent 启动命令、数据库与常见坑统一见
[开发环境搭建指南](docs/development.md)。最短路径：

1. `uv sync --all-packages`（依赖安装见 `development.md` §3）；
2. 起 Broker + `kk-server`（§4–§5）；
3. `cd web && pnpm install && pnpm dev`（§6）；
4. 起 Agent 并验证链路（§7）。

容器内 Agent 叠加见 [手册 §6.2](docs/manual.md#62-容器镜像叠加)；
指标要等首帧心跳，不是上线即有。

## 部署与生产

生产部署、TLS、白名单、升级、离线包与检查清单统一见
[生产环境部署指南](docs/deployment.md)。CI/CD 见 [docs/ci-jenkins.md](docs/ci-jenkins.md)。

## 功能与使用手册

Web 界面逐页说明、Agent 8 项采集与自定义插件、按项采集（`kind=collect`）、
服务端配置表、REST API 参考与排障统一见 [docs/manual.md](docs/manual.md)：

- Web 界面与数据大屏 → [手册 §5](docs/manual.md#5-详细使用手册web-界面)
- Agent 配置、容器镜像叠加、插件与自更新 → [手册 §6](docs/manual.md#6-客户端agent使用与配置)
- 服务端 `KK_*` 配置、REST API、协议与通道 → [手册 §7](docs/manual.md#7-服务端配置与-api-参考)
- 运维观测与常见故障 → [手册 §9](docs/manual.md#9-运维与排障)

## 测试与门禁

提交前唯一门禁：

```bash
bash scripts/quality_gate.sh
```

判定口径、手工命令与常见坑统一见 [docs/development.md §8](docs/development.md#8-测试与质量门禁)；
测试要求见 [docs/developer-guide.md §4](docs/developer-guide.md#4-测试与回归)。

## 安全说明

安全模型与红线唯一权威：[docs/constraints.md §6](docs/constraints.md#6-安全与运维)、
[AGENTS.md](AGENTS.md) 与 [docs/deployment.md](docs/deployment.md) §4.4/§4.5/§6。
本 README 不复制安全条款。

## 参与贡献

欢迎以 Issue / Pull Request 参与。开发环境搭建见[开发环境搭建指南](docs/development.md)，
提交前门禁与检查清单见 [二次开发指南 §5](docs/developer-guide.md#5-提交前检查清单)。
重大改动先对照 [架构约束索引](docs/constraints.md) 与 [框架设计总览](docs/architecture.md)，
避免与已落地的设计决策冲突；历史决策只作参考（[历史归档](docs/archive/README.md)）。

## 许可证

本项目以 [MIT License](LICENSE) 开源。

## 星标趋势

[![Stargazers over time](https://starchart.cc/taoweidong/KontainKeeper.svg?variant=adaptive)](https://starchart.cc/taoweidong/KontainKeeper)

## 贡献者

<a href="https://github.com/taoweidong/KontainKeeper/graphs/contributors"><img src="https://contrib.rocks/image?repo=taoweidong/KontainKeeper"/></a>

---

<p align="center">如果本项目对你有帮助，欢迎点 ⭐ Star 与提交 PR。</p>
