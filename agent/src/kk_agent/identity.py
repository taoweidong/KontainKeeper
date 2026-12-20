"""主机身份解析：默认上报的 `hostname` 与「当前机器用户工号」。

这两个字段与 `agent_ver` 一样属于**默认上报数据**——status 与 hb 两帧都带，
不受 `KK_HB_ITEMS` 精简影响。按 AGENTS.md 约束以类组织：配置、provider 链与
解析行为都收在 `EmployeeIdResolver` 里，不散落模块级函数。

约定：
1. 进程启动时构造一次解析器并缓存结果，避免逐心跳换号（前端把工号当机器身份展示）；
2. provider 链按序尝试，任一返回非空即采用；全部缺失或抛错时回退 8 位数字串；
3. 解析结果**永不为空串**——身份字段缺失比模拟值更难排查。
"""
import random


class EmployeeIdResolver:
    """工号解析器（可扩展的 provider 链 + 8 位数字回退）。

    真实工号来源目前只有配置读取（`KK_EMPLOYEE_ID`）；后续接 CMDB / LDAP 时
    调用 `register_provider()` 即可，不必改 transport / 协议 / 服务端。
    """

    # 与 server tables.py 的 employee_id 列宽保持一致
    EMPLOYEE_ID_MAX = 32
    # None = 尚未自定义，走默认链；见 providers() / reset_providers()
    _providers = None

    def __init__(self, cfg=None):
        self.cfg = dict(cfg or {})

    @classmethod
    def _from_config(cls, cfg):
        """扩展点 1：从指定配置读取真实工号（Agent 侧对应 KK_EMPLOYEE_ID）。

        配置键由 config.load 归一化后传进来；读取失败或值为空时返回空串，由
        resolve_employee_id 继续走后续 provider 或回退。
        """
        raw = (cfg or {}).get("employee_id")
        if raw is None:
            return ""
        return str(raw).strip()[:cls.EMPLOYEE_ID_MAX]

    @classmethod
    def _default_providers(cls):
        return (cls._from_config,)

    @classmethod
    def providers(cls):
        """当前 provider 链（先注册的先试）。"""
        return cls._providers if cls._providers is not None else cls._default_providers()

    @classmethod
    def register_provider(cls, provider):
        """注册真实工号来源（扩展点），置于链首；同函数不重复注册。

        传 None 恢复默认链。provider 签名为 `provider(cfg)`，返回非空字符串即采用。
        """
        if provider is None:
            cls.reset_providers()
            return
        if not callable(provider):
            raise TypeError("employee id provider must be callable")
        cls._providers = (provider,) + tuple(p for p in cls.providers() if p is not provider)

    @classmethod
    def reset_providers(cls):
        """恢复默认 provider 链（测试隔离用）。"""
        cls._providers = None

    @staticmethod
    def generate_mock_id():
        """模拟工号：8 位数字字符串（10000000–99999999，首位非 0）。

        用 SystemRandom 而非 random 的全局实例：多进程 Agent 同时启动不会拿到
        同一串，也不污染调用方的随机序列。
        """
        return str(random.SystemRandom().randint(10000000, 99999999))

    def resolve_employee_id(self):
        """配置 / 已注册 provider 优先，缺失或失败一律回退 8 位数字串。"""
        for provider in self.providers():
            try:
                value = provider(self.cfg)
                if value:
                    return str(value).strip()[:self.EMPLOYEE_ID_MAX]
            except Exception:
                # 单个来源坏掉不能让 Agent 起不来：继续试下一个，最后回退
                continue
        return self.generate_mock_id()

    def resolve_hostname(self, env=None):
        """默认上报的 hostname：env.hostname（真实系统主机名）优先，回落 host。

        不另设 KK_HOSTNAME 配置——KK_HOST_NAME 已经是「主机在平台上的唯一标识」，
        再开一个键只会让两者语义混淆。env.hostname 为空（探测失败）时用 host 兜底。
        """
        detected = env.get("hostname") if isinstance(env, dict) else None
        return str(detected or self.cfg.get("host") or "")
