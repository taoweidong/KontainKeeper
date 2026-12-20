"""MQTT 桥接：替代原 Hub 的内存连接表，把连接可靠性整体交给 Broker。

服务端在这里变成「无状态桥」——只负责把上行消息路由进库、把命令发布到主题：

| 原来自己做的                | 现在谁在做                                |
|-----------------------------|-------------------------------------------|
| 内存 conn dict + 在线判定   | Broker 的 retained status + LWT           |
| 心跳超时判半开连接（4404）  | MQTT keepalive，由 Broker 强制断开        |
| 离线命令 pending_for 补发   | 持久会话 + QoS1，Broker 排队重连自动补投  |
| hello 的 token 校验         | 本桥的 KK_AGENT_IPS 白名单（v3，见下）    |

接入管控（v3）：Agent 上行帧统一携带自报 ip，本桥在 _on_message 入口按
KK_AGENT_IPS 白名单统一校验（ipaddress 网段匹配）。MQTT 经 Broker 中转拿不到
发布者真实 TCP 源 IP，白名单基于自报值——适合内网可信环境。

线程模型：paho 回调跑在它自己的网络线程，而 SQLite 连接与 Store 的锁都不是
跨线程共享设计，所以这里一律 `loop.call_soon_threadsafe` 把处理调度回事件循环，
在事件循环里同步落库。多实例扩容只需改 `_sub_topics`（加 `$share/{group}/` 前缀）
并保证每个实例 client_id 唯一——共用 client_id 会被 Broker 判为重复会话而互相踢下线。
"""
import asyncio
import base64
import json
import secrets
import ssl
import threading
import time
import traceback

import paho.mqtt.client as mqtt

from .. import ACCEPT_PROTO_VERS, PROTO_VER
from ..config import ip_in_whitelist, normalize_update_mode
from ..logsetup import get_logger
from ..models.helpers import agent_download_url
from ..models.tables import ONLINE_GRACE
from ..models.version import VersionUtil
from .downlink import RoutingDownlink

def _b64_text(raw):
    """结果帧里的输出是 base64：更新失败原因要走它回传。"""
    try:
        return base64.b64decode(raw or "", validate=False).decode("utf-8", "replace")
    except Exception:
        return ""

log = get_logger("kk.bridge")

QOS_STATUS = 1
QOS_HB = 0
QOS_RESULT = 1
QOS_CMD = 1
SWEEP_INTERVAL = 30
# 心跳丢失宽限：status 的 retained online 只有在 Broker 崩溃且没发 LWT 时才会失真，
# 用「N 倍心跳周期」兜底把这种僵尸在线判成离线。数值与 tables.ONLINE_GRACE 同一
# 口径（QR29-S17：180 的三处定义收进 tables 一处），常量名沿用本侧语义。
OFFLINE_GRACE = ONLINE_GRACE
# 同类安全审计的最小落库间隔（秒）：ip_rejected / interval_violation 这类事件的
# 频率由**外部来源**控制，逐帧落库等于把审计表交给攻击者灌（P0：audit 曾无保留
# 策略，两者叠加就是磁盘 DoS）。同 key 60s 一条足够溯源，stats 计数仍逐帧累加。
AUDIT_THROTTLE = 60
# 入站帧应用层尺寸上限（QR1120-S2）：匿名 Broker 下任何发布者都能发任意大的帧，
# json.loads 前不预检就等于把内存交给外部。hb/status 正常 <10KB；result 分块
# 48KB（base64 后 ~64KB）；cmd 回执同型。统一 1MB 留足余量，超限直接丢弃。
MAX_FRAME_BYTES = 1024 * 1024
# topic 主机名长度上限（QR1120-S3）：与 tables 的 pod 列 String(120) 同口径。
# 超长 host 落 MySQL 会炸 1406 令整帧失败（status 丢在线态、hb 丢指标），
# 入口拒收比让方言错误穿透到 store 更干净。
MAX_HOST_LEN = 120


class MqttBridge:
    def __init__(self, store, settings, agent_ips, loop=None, proto_ver=None,
                 accept_proto_vers=None):
        self.store = store
        self.s = settings
        self.agent_ips = list(agent_ips)   # ip_network 对象列表；空 = 不设限
        # proto_ver 缺省取包常量：测试显式传 3 时 accept 仍是窗口集合，存量 v3 帧照常受理
        self.proto_ver = proto_ver if proto_ver is not None else PROTO_VER
        # v4 兼容窗口（P1）：v3 → v4 只新增可选字段，不接收就等于一次升级全网闪断
        self.accept_proto_vers = (tuple(accept_proto_vers)
                                  if accept_proto_vers else ACCEPT_PROTO_VERS)
        self.loop = loop
        # SSE 连接表引用（QR1128-S11）：create_app 装配时注入 app.state.sse_hub，
        # status online 补投 queued 命令时按「SSE 优先」路由；None = 纯 MQTT 部署。
        self.sse_hub = None
        self.prefix = (settings.mqtt_prefix or "kk/v1").strip("/")
        self.connected = threading.Event()
        self._stopping = threading.Event()
        # stats 的读改写发生在两条线程上（paho 网络线程 + 事件循环），dict 的
        # += 不是原子——安全计数（rejected）偏低就不可追溯（QR29-S3），全部
        # 写入收敛到 _bump() 一处加锁
        self._stats_lock = threading.Lock()
        # 同一命令 result 分块的串行锁：create_task 并发处理时，各帧的
        # get_command/append_result 完成顺序与到达顺序不一致，会让
        # append_result 的「严格递增水位」把后处理的中间块静默丢弃
        # （E2E 实测：200KB 输出 5 块只落库 2-4 块且 truncated=0）。
        # asyncio.Lock 按 await 顺序唤醒，task 启动序=帧到达序，加锁即恢复有序。
        self._result_locks = {}
        # 上次各类限速审计的落库时间（key -> ts）：只在事件循环线程读写，无需加锁
        self._audit_ts = {}
        # QR1124：拦截记录按 IP 节流的落库时间（ip -> ts）。与 _audit_ts 独立——
        # 审计按 action 全局节流（QR1120-S1 承重），专表按 IP upsert 聚合（有界）。
        # 同样只在事件循环线程读写；cap 4096 收缩防轮换 IP 撑大 dict。
        self._reject_ts = {}
        # C5 可观测性：面板只能从这些计数看出「链路是不是活的」——
        # 心跳在涨说明 Agent 在报，cmd_failed 在涨说明发布侧出了问题。
        self.stats = {"status": 0, "hb": 0, "result": 0, "rejected": 0,
                      "cmd_published": 0, "cmd_failed": 0, "upgrade_pushed": 0,
                      "sweeps": 0, "swept_timeouts": 0, "swept_offline": 0,
                      "upgrade_done": 0, "upgrade_failed": 0,
                      # 上报间隔低于 KK_INTERVAL_MIN 的心跳数：500 台规模下这是
                      # 发现「某批机器被误配成 1s 上报」的唯一手段
                      "interval_violation": 0,
                      # v4 兼容窗口内收到的 v3 旧协议帧数：窗口关闭前据此确认存量
                      # Agent 是否已全部升级（否则关窗口就是全网闪断）
                      "proto_v3_received": 0,
                      # paho 网络线程回调里的异常计数（QR29-S2）：正常时恒 0，
                      # 持续增长说明帧解析/分发路径有缺陷在偷偷丢帧
                      "bridge_errors": 0,
                      # QR1120-S2/S3：入站防线丢弃计数（正常恒 0，增长说明有
                      # 超大帧/超长主机名在打入口）。统计页对未收录键有动态兜底
                      # 渲染，COUNTER_META 正式收录由 web 侧跟进
                      "oversized_dropped": 0, "host_too_long_dropped": 0,
                      "last_msg_ts": 0, "started_at": int(time.time())}
        # _result_locks 的最近使用时间（cid -> ts）：sweep 周期回收永不到终态的条目
        self._result_lock_ts = {}

        self.cli = mqtt.Client(
            mqtt.CallbackAPIVersion.VERSION2,
            client_id=settings.mqtt_client_id,
            protocol=mqtt.MQTTv311,
            clean_session=False,   # 服务端重连后仍保留订阅；命令排队是 Agent 侧的事
        )
        self.cli.on_connect = self._on_connect
        self.cli.on_disconnect = self._on_disconnect
        self.cli.on_message = self._on_message
        if settings.mqtt_username:
            self.cli.username_pw_set(settings.mqtt_username, settings.mqtt_password)
        if settings.mqtt_tls_ca or settings.mqtt_url.startswith("mqtts://"):
            ca = settings.mqtt_tls_ca or None
            if ca is None:
                # QR-S46：无 CA 的 mqtts 只加密不认证，MITM 可截获 Broker 凭据。
                # 与 transport 对 TLS 降级的显式 warning 同口径——降级可以有，
                # 但必须留下能让运维搜到的痕迹。
                log.warning("mqtts:// 未配置 KK_MQTT_TLS_CA，已关闭服务端证书校验"
                            "（加密但可被中间人截获）")
            self.cli.tls_set(ca_certs=ca, cert_reqs=ssl.CERT_REQUIRED if ca else ssl.CERT_NONE)
            self.cli.tls_insecure_set(bool(settings.mqtt_tls_insecure))
        self.cli.reconnect_delay_set(min_delay=1, max_delay=60)

    # ---- 生命周期 ----
    def start(self):
        host, port, secure = self._parse_url(self.s.mqtt_url)
        self.cli.connect_async(host, port, keepalive=self.s.mqtt_keepalive)
        self.cli.loop_start()
        log.info("mqtt bridge connecting to %s:%s (prefix=%s client_id=%s)",
                 host, port, self.prefix, self.s.mqtt_client_id)

    def stop(self):
        self._stopping.set()
        try:
            # 先 disconnect 再停循环（QR-S46）：DISCONNECT 包要靠网络线程发出，
            # 先 loop_stop 会把包憋死在队列里，Broker 只能等 keepalive 超时回收会话，
            # 重启窗口内 Agent 的 QoS1 命令投递时序因此劣化。
            self.cli.disconnect()
            self.cli.loop_stop()
        except Exception:
            log.debug("bridge stop ignored", exc_info=True)
        self.connected.clear()

    @staticmethod
    def _parse_url(url):
        s = (url or "").strip()
        secure = s.startswith("mqtts://")
        if not (secure or s.startswith("mqtt://")):
            raise ValueError("KK_MQTT_URL 必须是 mqtt:// 或 mqtts:// 地址，当前为 %r" % url)
        rest = s.split("://", 1)[1]
        if "@" in rest:
            rest = rest.rsplit("@", 1)[1]
        if rest.startswith("["):
            host, _, port = rest[1:].partition("]")   # IPv6 字面量 [fe80::1]:1883
            port = port.lstrip(":")
        else:
            host, _, port = rest.partition(":")
        if not host:
            raise ValueError("KK_MQTT_URL 缺少主机名：%r" % url)
        # QR1120-S4：坏端口（mqtt://b:abc）此前裸抛 int() 的 ValueError，
        # 启动日志里只有 invalid literal 看不出是哪个配置项——包成可读错误。
        try:
            port_num = int(port or (8883 if secure else 1883))
        except ValueError:
            raise ValueError(
                "KK_MQTT_URL 端口非法：%r（应为 1-65535 的整数）" % port) from None
        if not 1 <= port_num <= 65535:
            raise ValueError(
                "KK_MQTT_URL 端口超出范围：%r（应为 1-65535）" % port)
        return host, port_num, secure

    def _sub_topics(self):
        """唯一需要改的地方：多实例时改成 $share/{group}/... 并逐实例换 client_id。"""
        p = self.prefix
        return [(p + "/+/status", QOS_STATUS), (p + "/+/hb", QOS_HB), (p + "/+/result", QOS_RESULT)]

    # ---- paho 回调（网络线程）----
    def _bump(self, key, n=1):
        """stats 计数的唯一写入口：paho 网络线程与事件循环线程都会到这里（QR29-S3）。"""
        with self._stats_lock:
            self.stats[key] = self.stats.get(key, 0) + n

    def _on_connect(self, client, userdata, flags, reason_code, properties=None):
        if reason_code != 0:
            log.warning("broker connect failed: %s", reason_code)
            return
        self.connected.set()
        for topic, qos in self._sub_topics():
            client.subscribe(topic, qos=qos)
        log.info("mqtt bridge ready, subscribed %s", [t for t, _ in self._sub_topics()])

    def _on_disconnect(self, client, userdata, flags, reason_code=0, properties=None):
        self.connected.clear()
        if not self._stopping.is_set():
            log.warning("broker disconnected (rc=%s), paho 将退避重连", reason_code)

    def _on_message(self, client, userdata, msg):
        """paho 网络线程回调的**兜底壳**（QR29-S2）：paho 不吞用户回调的异常，
        这里抛出去的任何错误都会把网络线程打死——表现是 HTTP 一切正常、Agent
        全部离线且永不恢复，最难排查的一类故障。帧可以丢，线程不能死；
        每次兜底计入 stats["bridge_errors"] 供面板观测。"""
        try:
            self._route_message(client, userdata, msg)
        except Exception:
            self._bump("bridge_errors")
            log.exception("桥接回调异常 topic=%s", msg.topic)

    def _route_message(self, client, userdata, msg):
        parts = msg.topic.split("/")
        depth = len(self.prefix.split("/"))
        try:
            host, suffix = parts[depth], parts[depth + 1]
        except IndexError:
            log.warning("忽略无法解析的帧 topic=%s", msg.topic)
            return
        # QR1120-S3：host 取自主题、发布者任选，超过 pod 列宽（String(120)）
        # 的帧落 MySQL 会炸 1406 整帧失败——入口拒收，计数 + 节流日志。
        if len(host) > MAX_HOST_LEN:
            self._bump("host_too_long_dropped")
            self._drop_log("host_too_long", "丢弃超长主机名帧 len=%s max=%s topic=%s",
                           len(host), MAX_HOST_LEN, msg.topic)
            return
        # QR1120-S2：json.loads 前预检尺寸——匿名 Broker 下超大帧是现成的
        # 内存 DoS 面。超限丢弃 + 计数 + 节流日志（不逐帧落审计）。
        if len(msg.payload) > MAX_FRAME_BYTES:
            self._bump("oversized_dropped")
            self._drop_log("oversized", "丢弃超大帧 bytes=%s max=%s topic=%s",
                           len(msg.payload), MAX_FRAME_BYTES, msg.topic)
            return
        try:
            body = json.loads(msg.payload.decode("utf-8", "replace"))
        except (ValueError, UnicodeDecodeError):
            log.warning("忽略无法解析的帧 topic=%s", msg.topic)
            return
        if not isinstance(body, dict) or not host:
            return
        fn = {"status": self._on_status, "hb": self._on_hb,
              "result": self._on_result}.get(suffix)
        if fn is None:
            return
        # v3 接入管控：所有上行帧统一按自报 ip 校验白名单，一处入口管三类帧，
        # 无状态、服务端重启安全。白名单为空（未配置）时不设限。
        if not ip_in_whitelist(self.agent_ips, body.get("ip")):
            self._bump("rejected")
            log.bind(host=host).warning("拒绝白名单外上报：ip=%r", body.get("ip"))
            self._dispatch(self._on_ip_rejected, host, body)
            return
        # 帧归属校验（QR29-S4）：协议 v3/v4 的 status/hb 帧都带自报 host 字段，
        # 白名单内的主机不能替他机覆写在线状态与指标（K8S 里多个 vscode-server
        # 容器各跑一个 Agent 时是真越权）。字段缺失放行——LWT 补发与存量 Agent
        # 可能不带；不一致按白名单外同型拒收 + 节流审计。result 帧的归属在
        # _on_result 里按 DB 归属另校（topic 主机 ≠ 命令归属主机）。
        reported = body.get("host")
        if reported is not None and str(reported) != host:
            self._bump("rejected")
            log.bind(host=host).warning("帧归属不一致 topic_host=%s frame_host=%r",
                                        host, reported)
            self._dispatch(self._on_host_mismatch, host, body)
            return
        self.stats["last_msg_ts"] = int(time.time())
        self._dispatch(fn, host, body)

    def _dispatch(self, fn, host, body):
        """paho 回调在自已的网络线程，处理器是协程且要用事件循环上的 engine，
        所以必须调度回那个循环，不能在这条线程里直接 await。"""
        if self.loop is None:
            # 没有循环说明装配漏了 lifespan：宁可显式拒帧，也不要静默丢数据
            self._bump("rejected")
            log.bind(host=host).error("桥接未绑定事件循环，丢弃 %s 帧",
                                      body.get("id") or "status")
            return
        self.loop.call_soon_threadsafe(self._spawn, fn, host, body)

    def _spawn(self, fn, host, body):
        task = self.loop.create_task(fn(host, body))
        task.add_done_callback(self._on_task_done)

    def _on_task_done(self, task):
        if not task.cancelled() and task.exception():
            # 带栈（QR-S46）：心跳落库失败只有一行 repr 时 traceback 全丢，
            # 排障只能看到「失败了」看不到「在哪一行」。
            exc = task.exception()
            tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
            log.error("桥接处理帧失败: %s\n%s", exc, tb.rstrip())

    def _audit_throttled(self, key):
        """外部可控的高频审计事件限速：同 key 在 AUDIT_THROTTLE 秒内只落第一条。

        返回 True 表示本次应跳过落库。key 必须取有界维度——QR1120-S1 起一律
        **按 action 全局**（单元素 tuple）：host 取自主题、ip 是帧内自报值，
        匿名 Broker 下两者都是攻击者可逐帧轮换的维度，带进 key 等于轮换即绕过
        节流（且 _audit_ts 自己成为无界增长点）。首条事件的 host/ip 仍完整记在
        审计 detail 里供溯源；stats 计数逐帧递增，不受节流影响。
        """
        now = int(time.time())
        last = self._audit_ts.get(key, 0)
        self._audit_ts[key] = now
        if len(self._audit_ts) > 4096:   # 双保险：key 维度写错时兜底收缩
            cutoff = now - AUDIT_THROTTLE * 4
            self._audit_ts = {k: v for k, v in self._audit_ts.items() if v > cutoff}
        return now - last < AUDIT_THROTTLE

    def _drop_log(self, kind, fmt, *args):
        """入口丢弃（超大帧/超长主机名）的节流日志（QR1120-S2/S3）。

        与审计节流同一本时间账、同一条「key 只取有界维度」纪律：kind 是常量，
        不带 host/topic 里的攻击者可控串。丢弃不落审计——逐帧落审计本身就是
        灌库路径；计数在 stats，痕迹在这里，60s 一条足够发现攻击。
        """
        if not self._audit_throttled(("drop_log", kind)):
            log.warning(fmt, *args)

    # ---- 三类上行帧（事件循环线程）----
    async def _on_ip_rejected(self, host, body):
        """白名单外上报：拦截记录按 IP 聚合落专表 + 审计溯源（v3 接入管控）。"""
        ip = str(body.get("ip") or "")
        # QR1124：精确帧类型——status 带 online 键、result 带 id 键、其余 hb
        # （修原推断把 result 误标 hb 的瑕疵；不改 _dispatch 签名，按 body 键判）
        kind = "status" if "online" in body else ("result" if "id" in body else "hb")
        # QR1124：专表按 IP 60s 节流（有界 dict 仿 _audit_ts）。轮换 IP 会建多行，
        # 但 upsert 按 IP 聚合 + cleanup 30 天保留 + 5 万行上限守卫，DB 有界。
        now = int(time.time())
        last = self._reject_ts.get(ip, 0)
        self._reject_ts[ip] = now
        if len(self._reject_ts) > 4096:
            cutoff = now - AUDIT_THROTTLE * 4
            self._reject_ts = {k: v for k, v in self._reject_ts.items() if v > cutoff}
        if now - last >= AUDIT_THROTTLE:
            await self.store.record_ip_reject(ip, host, kind)
        # QR1120-S1：审计 key 按 action 全局——ip 是自报值，逐帧换 ip 曾让每个新 key
        # 都过节流（轮换即绕过灌库）。首条事件的 host/ip 仍记在 detail 里。
        if self._audit_throttled(("ip_rejected",)):
            return
        await self.store.add_audit("mqtt", "ip_rejected",
                             {"host": host, "ip": ip, "kind": kind})

    async def _on_host_mismatch(self, host, body):
        """帧归属不一致的审计落库（QR29-S4）：topic 主机与 body.host 对不上。"""
        if self._audit_throttled(("host_mismatch",)):   # QR1120-S1：action 全局
            return
        await self.store.add_audit("mqtt", "host_mismatch",
                             {"topic_host": host,
                              "frame_host": str(body.get("host") or "")})

    async def _on_status(self, host, body):
        # v4 兼容窗口：proto_ver ∈ accept_proto_vers 才受理。窗口外的（更老的
        # v1/v2 或更新但未开放的版本）一律拒收并审计——协议不匹配的帧按新语义
        # 解析会得到错的在线状态，比丢掉更危险。
        try:
            proto = int(body.get("proto_ver") or 0)
        except (TypeError, ValueError):
            proto = 0
        if proto not in self.accept_proto_vers:
            self._bump("rejected")
            if not self._audit_throttled(("proto_mismatch",)):   # QR1120-S1：action 全局
                await self.store.add_audit("mqtt", "proto_mismatch",
                                     {"host": host, "proto_ver": body.get("proto_ver")})
            log.bind(host=host).warning(
                "协议版本不匹配 got=%s want=%s，忽略该帧",
                body.get("proto_ver"), self.proto_ver)
            return
        # QR-S31：受理下来的旧协议帧必须计数，这是「能否关闭兼容窗口」的唯一依据。
        # 恒 0 会让运维在存量 Agent 还没升完时关窗口 —— 那是一次全网闪断。
        if proto < PROTO_VER:
            self._bump("proto_v3_received")
        online = bool(body.get("online"))
        agent_ver = str(body.get("agent_ver") or "")
        # v4 主机元信息：env/group/labels/caps/proto_ver/docker 摘要。
        # 只在 online 路径落库（离线帧可能是缺字段的 LWT），见 Store.set_online。
        await self.store.set_online(
            host, online, ts=body.get("ts"),
            image=str(body.get("image") or ""),
            agent_ver=agent_ver,
            reason=str(body.get("reason") or ""),
            ip=body.get("ip") or "",
            env=body.get("env") if isinstance(body.get("env"), dict) else {},
            group=body.get("group") or "",
            labels=body.get("labels") if isinstance(body.get("labels"), dict) else {},
            caps=body.get("caps") if isinstance(body.get("caps"), dict) else {},
            proto_ver=proto,
            docker=body.get("docker") if isinstance(body.get("docker"), dict) else {},
            # 默认上报身份字段：status/hb 两帧都带，这里从 status 落到主机记录
            hostname=body.get("hostname") or "",
            employee_id=body.get("employee_id") or "")
        self._bump("status")
        if online:
            # 状态帧是升级成功与否的**权威佐证**：execv 前的回执帧可能来不及发出，
            # 主机重启后上报的新 agent_ver 才作数（A6.2 时序约定）
            await self.store.finish_updates_reaching(host, agent_ver)
            # D2.3 重连补投：下发时离线（queued）的升级，到此刻才真正投出去
            await self.flush_queued_upgrades(host, agent_ver)
            # QR1128-S11：queued 命令同触发点补投（design-transport §5.2 裁决）
            await self._flush_queued_commands(host)
            await self._maybe_push_upgrade(host, agent_ver)

    async def _on_hb(self, host, body):
        if not await self.store.get_container(host):
            # 没上线过的主机直接发心跳：多半是伪造或 status 帧丢了，不入库
            self._bump("rejected")
            if not self._audit_throttled(("hb_unknown_host",)):   # QR1120-S1：action 全局
                await self.store.add_audit("mqtt", "hb_unknown_host", {"host": host})
            return
        await self.store.record_hb(host, body)
        self._bump("hb")
        await self._check_interval(host, body)

    async def _check_interval(self, host, body):
        """上报间隔下限检测（P1-4）：只审计 + 计数，**照常落库**。

        为什么检测而不阻断：心跳是唯一指标源，掐掉数据流等于丢指标。
        治理目标是「发现并让人去修镜像/环境变量」，不是服务端替人背锅。
        """
        floor = getattr(self.s, "interval_min", None)
        if not floor:
            return
        try:
            interval = int(body.get("interval") or 0)
        except (TypeError, ValueError):
            return
        if interval and interval < floor:
            self._bump("interval_violation")
            # 误配 1s 上报时这里是每秒一条审计：不限速就与 ip_rejected 同型的灌库路径
            # QR1120-S1：host 虽已过白名单/归属闸门，仍是发布者任选的主题串，
            # 带进 key 同型可轮换绕过——按 action 全局收口
            if not self._audit_throttled(("interval_violation",)):
                await self.store.add_audit("mqtt", "interval_violation",
                                           {"host": host, "interval": interval,
                                            "min": floor})
            log.bind(host=host).warning("上报间隔低于下限 interval=%ss min=%ss",
                                        interval, floor)

    async def _on_result(self, host, body):
        cid = body.get("id")
        if not cid:
            return
        # 自更新回执：id 是台账主键（up- 前缀），不是 commands 表的行。
        # 不特判就会被当成未知命令写 result_unknown_cmd 审计 —— 正是 A6.2 要修的
        # 「更新结果是全平台唯一没有回执的操作」
        if str(cid).startswith("up-"):
            await self._on_update_result(host, str(cid), body)
            return
        lock = self._result_locks.get(cid)
        if lock is None:
            lock = self._result_locks[cid] = asyncio.Lock()
        # 最近使用时间：永不回 done 的命令（unknown/mismatch/半路失联）靠 sweep 兜底
        # 回收，否则 _result_locks 随机 id 灌进来只增不减（评审 P2）
        self._result_lock_ts[cid] = int(time.time())
        async with lock:
            cmd = await self.store.get_command(cid)
            if cmd is None:
                self._bump("rejected")
                if not self._audit_throttled(("result_unknown_cmd",)):   # QR1120-S1：action 全局
                    await self.store.add_audit("mqtt", "result_unknown_cmd",
                                               {"host": host, "id": cid})
                return
            if cmd["pod"] != host:
                # 归属校验：A 主机不能替 B 主机回传结果（评审 P0-3）
                self._bump("rejected")
                if not self._audit_throttled(("result_mismatch",)):   # QR1120-S1：action 全局
                    await self.store.add_audit("mqtt", "result_mismatch",
                                               {"expect": cmd["pod"], "got": host, "id": cid})
                log.bind(host=host, cmd=cid).warning(
                    "丢弃跨主机结果 expect=%s", cmd["pod"])
                return
            await self.store.append_result(body, host=host)
            self._bump("result")
            # 终态帧处理完即可回收锁；迟到重投的旧帧重建锁后会被
            # 水位去重挡掉，单帧处理也不再有并发交错
            if body.get("done"):
                self._result_locks.pop(cid, None)
                self._result_lock_ts.pop(cid, None)

    async def _on_update_result(self, host, cid, body):
        """自更新回执（A6.2）：更新台账，失败另写审计。

        只认终态帧（done=1）——中间块不带 rc，不能据此判定。
        """
        if not body.get("done"):
            return
        row = await self.store.get_update(cid)
        if not row:
            return
        if row["pod"] != host:
            self._bump("rejected")
            # QR-S46：该路径由 Broker 侧匿名发布者可控（重放任意 up- 帧），与
            # ip_rejected/host_mismatch 同型走节流，否则持续重放就是持续灌审计库。
            # QR1120-S1：key 按 action 全局——got host 取自主题可逐帧轮换，
            # 旧 key 带 (pod, host) 时换 host 即绕过。expect/got 仍记在 detail。
            if self._audit_throttled(("update_result_mismatch",)):
                return
            await self.store.add_audit("mqtt", "update_result_mismatch",
                                       {"expect": row["pod"], "got": host, "id": cid})
            return
        if row["status"] in ("done", "failed"):
            # 终态幂等：finish_update 本身不覆盖终态行，但计数与审计会重复——
            # QoS1 重发或 Agent 双发（QR-A19）都会让 upgrade_failed 翻倍、多写一条审计。
            return
        rc = body.get("rc")
        # QR1120-S5：Agent 侧把「良性不更新」（not_newer/backoff 等）从 rc=1
        # 改为 rc=0（reason 保留在 out_b64）。rc=0 一律落 done 且 reason 进台账
        # ——良性跳过不是失败，不得写 agent_update_failed 审计；rc≠0 仍 failed。
        reason = _b64_text(body.get("out_b64"))[:40]
        if rc in (None, 0):
            await self.store.finish_update(cid, "done", reason)
            self._bump("upgrade_done", 1)
            log.bind(host=host, cmd=cid).info(
                "agent upgrade done -> %s reason=%s", row["to_version"], reason)
            return
        reason = reason or "agent_reported_failure"
        await self.store.finish_update(cid, "failed", reason)
        self._bump("upgrade_failed", 1)
        await self.store.add_audit("mqtt", "agent_update_failed",
                                   {"host": host, "id": cid,
                                    "to_version": row["to_version"], "reason": reason,
                                    "rc": rc})
        log.bind(host=host, cmd=cid).warning("agent upgrade failed to=%s reason=%s",
                                             row["to_version"], reason)

    # ---- 下行 ----
    def _cmd_topic(self, host):
        return "%s/%s/cmd" % (self.prefix, host)

    def dispatch_command(self, row):
        """发布命令到该主机的 cmd 主题；返回 True = 已交给 Broker（QoS1 会排队送达）。

        帧还原收口在 downlink.cmd_payload（QR1128-S3）：SSE 直推与 MQTT 兜底
        共用同一份 payload 构造，不再各持一份「改一处须同步」的镜像实现。
        """
        payload = RoutingDownlink.cmd_payload(row)
        try:
            info = self.cli.publish(self._cmd_topic(row["pod"]),
                                    json.dumps(payload, ensure_ascii=False), qos=QOS_CMD)
        except Exception:
            self._bump("cmd_failed")
            log.bind(host=row["pod"], cmd=row["id"]).exception("发布命令失败")
            return False
        ok = info.rc in (mqtt.MQTT_ERR_SUCCESS, mqtt.MQTT_ERR_NO_CONN)
        # 入队失败（out-queue 满）也要看得见：静默丢命令与丢结果同型，都是石沉大海
        if ok:
            self._bump("cmd_published")
        else:
            self._bump("cmd_failed")
            log.bind(host=row["pod"], cmd=row["id"]).warning(
                "命令入队失败 rc=%s（Broker 未连接或队列已满）", info.rc)
        return ok

    async def _maybe_push_upgrade(self, host, agent_ver):
        # auto 模式专属路径（D2.1）：manual 下服务端不自动推，由人工在「版本与更新」页
        # 选机触发。这里再判一次模式，是为了让「桥接被别处直接调用」也不会绕过策略。
        if self._update_mode() != "auto":
            return
        latest = await self.store.get_agent_latest()
        if not latest or not VersionUtil.version_lt(agent_ver or "", latest.get("version", "")):
            return
        # in_flight 去重（评审 P1）：retained status 在服务端每次重连都会重放，
        # 不查在途台账的话，每次重连都会对过时主机重复建台账、重复推二进制
        if host in await self.store.in_flight_pods([host]):
            return
        return await self.dispatch_upgrade(host, agent_ver, latest, online=True)

    def _update_mode(self):
        # 归一收口在 config.normalize_update_mode（QR1128-S4）：写错回落 manual
        # 的安全裁决只有一份，settings 层与消费点不再各写一遍 strip/lower。
        return normalize_update_mode(getattr(self.s, "update_mode", "manual"))

    async def dispatch_upgrade(self, host, from_ver, latest, online=True):
        """建台账 + 投递 `kind=update` 帧（D2.2）。返回台账主键。

        - **先写台账再用台账主键作为 cmd 帧的 id**：回执才有地方落（A6.2）。旧实现用
          `u-<host>`，即使 Agent 回传也会被判为未知命令拒收。
        - `online=False` 时只写 `queued` **不发帧**：主机离线时帧要靠 Broker 的持久会话
          排队，而此刻它连会话都没有；等重连时补投即可（D2.3）。
        """
        # QR-S46：秒级时间戳做主键，auto 推送与人工批量同秒命中同一主机时
        # create_update 主键冲突（一次性 500/桥接任务异常）；拼入随机 token 消除。
        # host 截断保证总长 ≤ String(48)（pod 列允许 120，uid 不能跟着爆）。
        uid = "up-%s-%d-%s" % (host[:26], int(time.time()), secrets.token_hex(3))
        await self.store.create_update(uid, host, from_ver or "", latest.get("version", ""),
                                       status="pending" if online else "queued")
        if not online:
            log.bind(host=host, cmd=uid).info("upgrade queued（主机离线，重连后补投）-> %s",
                                              latest.get("version", ""))
            return uid
        await self.publish_update(host, uid, latest)
        return uid

    async def publish_update(self, host, uid, latest):
        """把一条台账对应的 update 帧投出去；失败即把台账置 `failed`。返回是否投出。"""
        payload = {"id": uid, "kind": "update",
                   "version": latest.get("version", ""),
                   "sha256": latest.get("sha256", ""),
                   "size": latest.get("size", 0),
                   "url": agent_download_url(getattr(self.s, "public_url", ""))}
        if latest.get("sig"):
            # 上传时按二进制本体算好的 HMAC（QR-P0-1）：Agent 推送路径强制验签
            payload["sig"] = latest["sig"]
        try:
            info = self.cli.publish(self._cmd_topic(host),
                                    json.dumps(payload), qos=QOS_CMD)
        except Exception:
            # 推失败意味着该主机停在旧版本；静默吞掉就再也发现不了
            await self.store.finish_update(uid, "failed", "publish_failed")
            log.bind(host=host, cmd=uid).warning("push upgrade failed", exc_info=True)
            return False
        # 返回码要单独看（QR29-S14）：paho 的 publish 只有硬异常才抛，队列满/
        # 未连接时返回 rc——不看它升级帧就静默丢、台账卡 pending 30 分钟，
        # upgrade_pushed 虚高。判据与 dispatch_command 同一套（MQTT_ERR_NO_CONN
        # 表示 QoS1 帧已入队等连接，算投出）
        if info.rc not in (mqtt.MQTT_ERR_SUCCESS, mqtt.MQTT_ERR_NO_CONN):
            await self.store.finish_update(uid, "failed", "publish_failed")
            self._bump("cmd_failed")
            log.bind(host=host, cmd=uid).warning(
                "升级帧入队失败 rc=%s（Broker 未连接或队列已满）", info.rc)
            return False
        self._bump("upgrade_pushed")
        log.bind(host=host, cmd=uid).info("pushed upgrade -> %s",
                                          latest.get("version", ""))
        return True

    async def flush_queued_upgrades(self, host, agent_ver):
        """重连补投（D2.3）：主机上线时把它 `queued` 的行补投一次。

        只补投「目标版本仍是服务端最新」的行：期间又上传了更新版本的话，补投旧目标
        等于让它白下 8–12MB 再升一次，直接丢弃更划算（行会被 30min/7d 收敛规则收走）。
        """
        latest = await self.store.get_agent_latest()
        latest_ver = (latest or {}).get("version", "")
        if not latest_ver:
            return 0
        rows = await self.store.queued_updates(host)
        n = 0
        for row in rows:
            if row["to_version"] != latest_ver:
                continue
            if agent_ver and not VersionUtil.version_lt(agent_ver, row["to_version"]):
                continue   # 状态帧已佐证主机达标，不必再投
            # 先转 pending（刷新计时窗口）再发帧：反过来会出现「帧已出去、台账仍是
            # queued」的窗口，此时若进程重启，这条会被当成「还没投」再投一次。
            await self.store.mark_update_pending(row["id"])
            await self.publish_update(host, row["id"], latest)
            n += 1
        if n:
            self._bump("upgrade_flushed", n)
            log.bind(host=host).info("补投 %d 条离线升级", n)
        return n

    async def _flush_queued_commands(self, host):
        """status online 触发点（QR1128-S11）：补投下发失败转 queued 的命令。

        Phase 0 并存路由：SSE 连接在 → 直推队列；否则 MQTT dispatch_command
        （Broker 持久会话排队）。骨架与 SSE 连接建立触发点共用 downlink.flush_queued。
        计数沿用 cmd_published / 日志，不新增 _bump 键（getsource 扫描锁纪律，
        与 sweep 的 queued 档同口径）。
        """
        hub = self.sse_hub

        def dispatch(r):
            if hub is not None and hub.is_connected(host):
                ok = hub.push_command(host, RoutingDownlink.cmd_payload(r))
                if ok:
                    self._bump("cmd_published")
                return ok
            return self.dispatch_command(r)

        n = await RoutingDownlink.flush_queued(host, self.store, dispatch)
        if n:
            log.bind(host=host).info("补投 %d 条排队命令（status online）", n)
        return n

    # ---- 周期任务 ----
    async def sweep(self):
        """命令超时收敛 + 僵尸在线判定 + 在途升级收敛：一个周期任务搞定，不需要每连接一个定时器。"""
        n = await self.store.sweep_command_timeouts()
        stale = await self.store.mark_stale_offline(OFFLINE_GRACE)
        # 在途升级的收敛此前只被测试调用过（A6.2 定义了规则却没接进生产循环），
        # 结果是丢了回执的台账永远停在 pending、把该主机的 in_flight 去重永久卡死。
        upd = await self.store.sweep_update_timeouts(
            queued_ttl=max(3600, int(getattr(self.s, "update_queue_ttl", 7 * 86400) or 0)))
        # QR1125 Phase 0：queued 命令（离线排队等 SSE 补投）按独立 TTL 收敛，
        # 与在途命令的 timeout+slack 清扫互不干扰。计数并入日志而非新增 _bump 键
        # （新增键会触发 getsource 扫描锁的前端 COUNTER_META 收录要求，留 Phase 2）。
        cmd_q = await self.store.sweep_queued_command_timeouts(
            ttl=max(3600, int(getattr(self.s, "cmd_queue_ttl", 86400) or 0)))
        # 10 分钟没有新帧的 result 锁视为死命令残留：正常分块流最多间隔数秒，
        # 保守取值只为绝不误收活跃锁。pop 不会销毁正在持有的 Lock 对象，
        # 极端迟到帧只是重建一把新锁，仍有水位去重兜底
        now = int(time.time())
        stale_cids = [c for c, ts in self._result_lock_ts.items() if now - ts > 600]
        for c in stale_cids:
            self._result_locks.pop(c, None)
            self._result_lock_ts.pop(c, None)
        self._bump("sweeps")
        self._bump("swept_timeouts", n)
        self._bump("swept_offline", stale)
        self._bump("swept_updates", upd)
        if n or stale or upd or cmd_q:
            log.info("sweep: %d 条命令置 timeout, %d 台判离线, %d 条升级收敛, %d 条排队命令过期",
                     n, stale, upd, cmd_q)
        return n, stale
