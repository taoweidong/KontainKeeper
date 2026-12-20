# KontainKeeper 文档中心

> 本文是 `docs/` 的**唯一入口**。目标：从一页导航到所有主题，不让同一件事在多份文档里各写一遍。
>
> **权威顺序**：代码与 `git` 历史 > 仓库根 [`AGENTS.md`](../AGENTS.md) > 现行指南 > 历史归档。
> 文档与代码冲突时，以代码为准；约束类冲突以 `AGENTS.md` 为准；协议类冲突以
> [`proto/messages.md`](../proto/messages.md) 为准。
>
> **质量口径**：提交前唯一门禁是 `bash scripts/quality_gate.sh`。测试数量随功能增长，文档**不固化绝对数字**，
> 以门禁实时输出的 `tests / failures / errors / skipped` 为准（后端 `failures=0`、`errors=0`、`skipped≤5`；
> 前端 `pnpm typecheck` 与 `pnpm test` 全绿）。

---

## 1. 30 秒定位

| 你想做什么 | 先看 | 再看 | 前置条件 |
|---|---|---|---|
| 第一次把项目跑起来 | [开发环境搭建](development.md) | [框架设计总览](architecture.md) | Python 3.12、uv、Node 20、pnpm、Docker |
| 理解系统怎么运转 | [框架设计总览](architecture.md) | [总体设计](design.md) · [传输 redesign](design-transport.md) | 无；建议先读「一句话架构」 |
| 做二次开发 | [二次开发指南](developer-guide.md) | [架构约束索引](constraints.md) · [`AGENTS.md`](../AGENTS.md) | 已能本地跑通三端 |
| 查某条红线为什么存在 | [架构约束索引](constraints.md) | [`AGENTS.md`](../AGENTS.md) | 无 |
| 生产部署 | [部署指南](deployment.md) | [手册 §4](manual.md#4-部署导航) | 内网环境、镜像清单、TLS 终结 |
| 跑 CI / 排流水线 | [CI/CD](ci-jenkins.md) | [`Jenkinsfile`](../Jenkinsfile) | Jenkins 节点与凭据 |
| 做真环境验收 | [真环境 E2E](e2e-real-env.md) | [`scripts/e2e/`](../scripts/e2e/) | WSL + 真 Broker + 真 Agent + Playwright |
| 查 Web 页面怎么用 | [项目手册](manual.md) | [框架设计总览](architecture.md) | 已登录管理界面 |
| 查协议字段 / 主题 / QoS | [协议契约](../proto/messages.md) | [传输 redesign](design-transport.md) | 无 |

---

## 2. 文档地图

### 2.1 现行指南（唯一事实源）

| 文档 | 职责 | 何时读 | 权威边界 |
|---|---|---|---|
| [architecture.md](architecture.md) | **框架设计总览**：组件边界、关键流程、设计决策、扩展点 | 接手项目 / 做架构决策前 | 只给心智模型；细节回到 `design.md` |
| [development.md](development.md) | **基础环境搭建与本地运行**：依赖、端口、Broker、Server、Web、Agent、门禁 | 第一次跑起来 / 换机器 | 本地开发步骤唯一权威 |
| [developer-guide.md](developer-guide.md) | **二次开发步骤**：新增 API、页面、采集项、协议字段、DB 变更 | 动手改代码前 | 操作步骤唯一权威；规则路由到 `constraints.md` |
| [constraints.md](constraints.md) | **架构约束索引**：红线分类、违反后果、验证方式 | 每轮改动开始前 | 整理与解释；原文以 `AGENTS.md` 为准 |
| [design.md](design.md) | 总体设计：为什么 MQTT、容量估算、安全模型、风险 | 需要理解取舍时 | 详细设计 |
| [design-transport.md](design-transport.md) | QR1125 HTTP/SSE 传输 redesign | 改传输 / 改下行路由 | **Phase 0 已落地，Phase 1–3 未实施** |
| [deployment.md](deployment.md) | 生产部署权威指南：compose、离线、PG18、TLS、自检 | 上线与运维 | 生产环境唯一权威 |
| [manual.md](manual.md) | **使用与参考手册**：Web 界面逐页、Agent/服务端配置表、REST API、排障、术语 | 查具体功能/字段 | 使用与参考；环境/部署/二次开发只给导航 |
| [ci-jenkins.md](ci-jenkins.md) | Jenkins 流水线、节点要求、凭据、回滚 | 改 CI / 排流水线 | CI 流程 |
| [e2e-real-env.md](e2e-real-env.md) | 真环境 E2E 操作手册（35 条用例） | 版本验收 | E2E 执行 |
| [proto/messages.md](../proto/messages.md) | 双端协议契约 v4（含 §8 HTTP/SSE 绑定） | 改协议 / 查帧格式 | 协议唯一真相 |
| [AGENTS.md](../AGENTS.md) | 工程约束与 AI 协作红线 | 每次代码改动前 | 约束唯一真相 |

### 2.2 历史归档（冻结，非行为依据）

历史评审、质量账本、优化/修复方案、路线图与专项分析统一迁入 **[`archive/`](archive/README.md)**，
每份文档头部带「归档文档（非现行）」标识。引用时须带日期并与代码核对；**不要从归档文档回填现行口径**。

| 类别 | 文档 |
|---|---|
| 架构与代码评审 | [architecture-review.md](archive/architecture-review.md) · [code-review-2026-09-06.md](archive/code-review-2026-09-06.md) |
| 质量评估 | [quality-assessment-2026-09-12.md](archive/quality-assessment-2026-09-12.md) · [quality-assessment-2026-11-03.md](archive/quality-assessment-2026-11-03.md) |
| 质量账本 | [quality-review-2026-09-29.md](archive/quality-review-2026-09-29.md) · [quality-review-2026-10-06.md](archive/quality-review-2026-10-06.md) · [quality-review-2026-10-29.md](archive/quality-review-2026-10-29.md) · [quality-review-2026-11-20.md](archive/quality-review-2026-11-20.md) |
| 优化 / 修复方案 | [optimization-plan-2026-09-12.md](archive/optimization-plan-2026-09-12.md) · [service-optimization-plan.md](archive/service-optimization-plan.md) · [remediation-plan-2026-10-06.md](archive/remediation-plan-2026-10-06.md) · [remediation-plan-2026-10-29.md](archive/remediation-plan-2026-10-29.md) |
| 前端方案与分析 | [frontend-optimization-plan-2026-10-07.md](archive/frontend-optimization-plan-2026-10-07.md) · [frontend-layout-analysis-2026-10-15.md](archive/frontend-layout-analysis-2026-10-15.md) · [frontend-screen-f11-jitter-analysis-2026-12-20.md](archive/frontend-screen-f11-jitter-analysis-2026-12-20.md) |
| 路线图与评估 | [completion-plan-mqtt.md](archive/completion-plan-mqtt.md) · [v4-evolution-plan-hosts-docker.md](archive/v4-evolution-plan-hosts-docker.md) · [mqtt-transport-assessment-2026-09-13.md](archive/mqtt-transport-assessment-2026-09-13.md) · [e2e-real-env-test-2026-09-13.md](archive/e2e-real-env-test-2026-09-13.md) |
| 设计源头（superpowers） | [archive/superpowers/specs](archive/superpowers/specs/) · [archive/superpowers/plans](archive/superpowers/plans/) |

### 2.3 非 Markdown 资产

- [assets/architecture.svg](assets/architecture.svg) — 架构示意图
- [KontainKeeper-项目架构设计方案.pptx](KontainKeeper-项目架构设计方案.pptx) — 早期架构方案演示

---

## 3. 术语表

| 术语 | 含义 | 易混点 |
|---|---|---|
| 主机 / host | 被管理的 Linux 主机 | DB 与 API 路径仍用历史名 `containers` / `pod`，产品文案统一「主机」 |
| kk-agent | 主机内客户端，单文件二进制 | 不是 K8S DaemonSet；走出站连接 |
| kk-server | FastAPI 服务端 | 入口是 `create_app` 工厂，没有模块级 `app` |
| Broker | Mosquitto 2.x MQTT 中间件 | 生产用自建 `kk-broker:latest`，不是 `eclipse-mosquitto` |
| MqttBridge | 服务端无状态 MQTT 桥 | 只路由消息到 DB / 主题，不持有连接状态 |
| ingest / SSE | QR1125 HTTP 上行 / Server-Sent Events 下行 | 服务端已落地，但 Agent 仍只有 MQTT；ingest 复用 MqttBridge |
| queued | 离线排队态 | 命令与升级台账各有独立 TTL |
| LWT / retain | MQTT 遗嘱 / 保留消息 | 分别承担离线判定与上线状态回放 |
| RBAC | 基于角色的菜单授权 | 权限只控菜单可见性；菜单由 DB 下发 |
| 大屏 | `/#/screen` 独立全屏路由 | 不套 Layout，样式挂在 `.kk-screen` 下 |

---

## 4. 关键流程速览

### 4.1 首次本地跑通

```text
安装依赖 → 起 Broker → 起 kk-server → 起 vite dev → 起 Agent → 界面看到主机
   │            │             │              │             │
 development.md §3.1   §4        §5            §6           §7
```

指标要等**首帧心跳**，不是上线即有；完整命令与环境变量见 [development.md](development.md)。

### 4.2 一个需求从开发到提交

```text
读约束 → 写方案 → 实现 → 加/改测试 → 本地门禁 → 提交 → 推送
  │        │        │         │          │        │
 constraints.md  docs/  developer-guide.md  §4  quality_gate.sh  AGENTS.md
```

协议改动必须同步 `PROTO_VER` 双端、协议文档、双端测试；见 [二次开发指南 §3.6](developer-guide.md#36-改协议字段)。

### 4.3 权威信息去哪找

| 问题 | 去哪里 |
|---|---|
| 某个环境变量的默认值？ | [手册 §6/§7](manual.md) 或源码 `config.py` |
| 某个 API 怎么调？ | [手册 §7.2](manual.md#72-rest-api-目录) |
| 某条 MQTT 主题的 QoS？ | [协议契约](../proto/messages.md) |
| 为什么不能这样写？ | [架构约束索引](constraints.md) → [`AGENTS.md`](../AGENTS.md) |
| 某个历史决策是什么？ | [历史归档索引](archive/README.md)（只作参考，以代码为准） |

---

## 5. 文档维护规则

1. **单一事实源**：环境步骤只写 `development.md`；生产部署只写 `deployment.md`；设计总览写 `architecture.md`、细节写 `design.md`；
   二次开发步骤只写 `developer-guide.md`；使用/配置/API 只写 `manual.md`；约束原文只在 `AGENTS.md`（`constraints.md` 做索引与解释）。
   其他文档需要时**链接过去**，不复制正文。
2. **现行指南跟着代码走**：行为变更必须同步对应现行指南；历史归档冻结，不回填新结论。
3. **不写会过期的数字**：测试条数、文件数、覆盖率的绝对数字以门禁输出为准；文档只写判定口径与日期化的实测快照。
4. **链接用相对路径**：从 `docs/` 出发，跨目录用 `../`，避免绝对路径与机器名。
5. **术语一致**：产品文案写「主机」，代码/表名保留 `containers`/`pod`；写日志用 loguru；写定时器用 `usePolls()`。
6. **历史文档只进 `archive/`**：新增的历史记录/专项分析迁入归档并加头部归档标识；现行根目录只保留现行指南。

---

最后更新：2026-12-20 · 维护人：项目开发者 · 冲突时以代码与 `git` 历史为准
