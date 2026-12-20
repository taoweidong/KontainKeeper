# Mosquitto 部署说明

KontainKeeper 把「连接可靠性 / 离线排队 / 在线判定」整体交给 Mosquitto 2.x。

## Broker 镜像来源

生产镜像清单（python-3.12 / node-20 / nginx-1.20 / postgres:18.6 / redis-7.2.11 /
mongo-8.2.3 / ubuntu_latest）不含 eclipse-mosquitto，Broker 统一用 `docker/broker/Dockerfile`
基于 **ubuntu:latest** 自建：apt 源的 mosquitto 2.0.x，满足所需的 2.x 语义
（匿名开放 / LWT / retain 持久化 / QoS1 离线队列），目录约定与 eclipse 镜像一致，
compose 默认引用 `kk-broker:latest`（`BROKER_IMAGE` 可覆盖，CI 部署指向仓库标签）：

```bash
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
```

## 单一配置

`mosquitto.conf` 同时用于开发与生产（`docker-compose.yml` / `docker-compose.prod.yml`
均挂载它）：**匿名开放、无 ACL**——Agent 零凭据接入，只需知道 Broker 地址。

## v3/v4 安全模型（内网可信 + 服务端白名单）

- **Broker 匿名开放**：Agent 不再维护任何凭据（无 password_file / aclfile /
  逐主机账号），部署复杂度降到最低。
- **接入管控上收到 kk-server**：Agent 上行帧（status / hb / result）统一携带
  自报 `ip`，由服务端白名单校验（IP / CIDR 混合列表；QR1124 起运行时真相是 DB
  `kk_ip_rules`，「系统管理 → IP 白名单」界面配置即时生效，`KK_AGENT_IPS` 退为
  启动种子），白名单外的上报全部拒绝并审计（`ip_rejected`），按 IP 聚落 `kk_ip_rejects`。
- **REST 侧自更新/ingest/SSE 接口**（`/api/system/agent/latest|download`、
  `/api/v1/ingest/*`、`/api/v1/commands/stream`）按请求**真实 TCP 源 IP** 校验同一白名单。
- **status retain 持久化**：`persistence true` + `mosquitto-data` 卷，Broker
  重启后在线视图无需等一轮心跳/LWT。

### 可选：Broker 层鉴权加固（安全评审 P0）

需要 Broker 层硬边界时叠加 `docker/docker-compose.secure-mqtt.yml`：
`docker/mosquitto/mosquitto-secure.conf` + `docker/mosquitto/auth/{passwd,aclfile}`。
双端配同一套 `KK_MQTT_USERNAME` / `KK_MQTT_PASSWORD`：

- `kk-server` 账号对 `<前缀>/#` 读写（默认 `kk/v1/#`）；
- `kk-agent` 账号只可写 `status`/`hb`/`result`、只可读 `cmd`；
- 改 `KK_TOPIC_PREFIX` 时必须同步改 `aclfile` 的主题行（默认匿名配置则无需同步）。

## 边界说明（必读）

- MQTT 经 Broker 中转拿不到发布者真实 TCP 源 IP，白名单基于 Agent 自报值
  （`KK_ADVERTISE_IP` 显式覆盖 > UDP connect 自动探测出口地址）——适合内网
  可信环境，不适合不可信网络。
- 匿名 Broker 下**网络层隔离是唯一不可伪造的边界**：请用防火墙 / 安全组
  限制 1883 端口的可达范围，只放行服务端与被管理主机所在的网段。
- 主题前缀默认 `kk/v1`；若改了 `KK_TOPIC_PREFIX`，默认匿名配置只需双端一致；
  启用 `secure-mqtt` 加固时还须同步 `docker/mosquitto/auth/aclfile` 中的主题行。
