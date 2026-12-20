"""主机身份解析：默认上报的 `hostname` 与「当前机器用户工号」。

为什么要单独成模块：这两个字段与 `agent_ver` 一样属于**默认上报数据**——status
与 hb 两帧都带，不受 `KK_HB_ITEMS` 精简影响。工号来源目前是模拟值，后续要接真实
来源（配置 / CMDB / LDAP）时只动本文件的 provider 链，帧构造与服务端都不用改。

约定：
1. 进程启动时解析一次并缓存，避免逐心跳换号（前端会把工号当机器身份展示）；
2. provider 链按序尝试，任一返回非空即采用；全部缺失或抛错时回退 8 位数字串；
3. 解析函数**永不抛错、永不返回空串**——身份字段缺失比模拟值更难排查。
"""
import random

# 与 server tables.py 的 employee_id 列宽保持一致
EMPLOYEE_ID_MAX = 32


def generate_mock_employee_id():
    """模拟工号：8 位数字字符串（10000000–99999999，不会以 0 开头）。

    用 SystemRandom 而不是 random 的全局实例：多进程 Agent 同时启动时不会拿到
    同一串；且不污染调用方的随机序列。
    """
    return str(random.SystemRandom().randint(10000000, 99999999))


def _from_config(cfg):
    """扩展点 1：从指定配置读取真实工号（Agent 侧对应 KK_EMPLOYEE_ID）。

    这里就是「后续从指定配置读取真实工号」的落点：配置键由 config.load 归一化后
    传进来，读取失败或值为空时返回空串，由 resolve_employee_id 继续走后续 provider
    或回退。
    """
    raw = (cfg or {}).get("employee_id")
    if raw is None:
        return ""
    return str(raw).strip()[:EMPLOYEE_ID_MAX]


# provider 链：先注册的先试。未来接 CMDB/LDAP 时调用 register_employee_id_provider()
# 即可，不必改 transport / 协议 / 服务端。
_EMPLOYEE_ID_PROVIDERS = (_from_config,)


def register_employee_id_provider(provider):
    """注册真实工号来源（扩展点）。

    注册到链首，且不重复注册同一函数；传 None 表示清空自定义 provider、只留配置读取。
    测试用 monkeypatch 还原模块级状态即可。
    """
    global _EMPLOYEE_ID_PROVIDERS
    if provider is None:
        _EMPLOYEE_ID_PROVIDERS = (_from_config,)
        return
    if not callable(provider):
        raise TypeError("employee id provider must be callable")
    _EMPLOYEE_ID_PROVIDERS = (provider,) + tuple(
        p for p in _EMPLOYEE_ID_PROVIDERS if p is not provider)


def resolve_employee_id(cfg=None):
    """解析工号：配置 / 已注册 provider 优先，缺失或失败一律回退 8 位数字串。"""
    for provider in _EMPLOYEE_ID_PROVIDERS:
        try:
            value = provider(cfg)
            if value:
                return str(value).strip()[:EMPLOYEE_ID_MAX]
        except Exception:
            # 单个来源坏掉不能让 Agent 起不来：继续试下一个，最后回退
            continue
    return generate_mock_employee_id()


def resolve_hostname(cfg, env=None):
    """默认上报的 hostname：env.hostname（真实系统主机名）优先，回落 Agent 标识 host。

    不另设 KK_HOSTNAME 配置——KK_HOST_NAME 已经是「主机在平台上的唯一标识」，
    再开一个键只会让两者语义混淆。env.hostname 为空（socket.gethostname 探测失败）
    时用 host 兜底，保证字段恒非空。
    """
    detected = (env or {}).get("hostname") if isinstance(env, dict) else None
    return str(detected or (cfg or {}).get("host") or "")
