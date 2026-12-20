"""默认上报身份字段的契约：EmployeeIdResolver 的 provider 链 + 8 位数字回退 + hostname 口径。"""
import re

import pytest

from kk_agent import identity
from kk_agent.identity import EmployeeIdResolver


@pytest.fixture(autouse=True)
def reset_providers():
    """每个用例前后都恢复默认链，避免注册状态串味。"""
    EmployeeIdResolver.reset_providers()
    yield
    EmployeeIdResolver.reset_providers()


# ---- 编码约定锁（AGENTS.md：Python 代码面向对象）----

def test_identity_exposes_no_module_level_functions():
    """身份解析行为必须收在 EmployeeIdResolver 类里，不散落模块级函数。"""
    leaked = [
        name for name, value in vars(identity).items()
        if callable(value)
        and not isinstance(value, type)
        and getattr(value, "__module__", None) == identity.__name__
    ]
    assert leaked == [], leaked


# ---- 模拟工号回退 ----

def test_mock_employee_id_is_eight_digits():
    """配置缺失时的回退必须是恰好 8 位的数字字符串，且首位不为 0。"""
    for _ in range(20):
        value = EmployeeIdResolver.generate_mock_id()
        assert isinstance(value, str)
        assert re.fullmatch(r"[1-9]\d{7}", value), value


def test_resolve_employee_id_falls_back_when_config_missing():
    """配置缺失（无 employee_id 键 / 空串）→ 回退模拟工号，字段恒非空。"""
    for cfg in (None, {}, {"employee_id": ""}, {"employee_id": "   "}):
        value = EmployeeIdResolver(cfg).resolve_employee_id()
        assert re.fullmatch(r"[1-9]\d{7}", value), (cfg, value)


def test_resolve_employee_id_falls_back_when_provider_raises():
    """某个来源读失败不能让 Agent 起不来：跳过后仍有回退值。"""
    def boom(_cfg):
        raise RuntimeError("CMDB unreachable")

    EmployeeIdResolver.register_provider(boom)
    assert re.fullmatch(r"[1-9]\d{7}", EmployeeIdResolver({}).resolve_employee_id())


# ---- 真实工号来源与扩展点 ----

def test_resolve_employee_id_prefers_config():
    """配了真实工号就原样上报（工号可能含字母，不能强制转成纯数字）。"""
    assert EmployeeIdResolver({"employee_id": "E202601"}).resolve_employee_id() == "E202601"


def test_resolve_employee_id_clips_to_column_width():
    """超长值收敛到服务端列宽，避免 MySQL 严格模式下整帧落库失败。"""
    value = EmployeeIdResolver({"employee_id": "X" * 100}).resolve_employee_id()
    assert len(value) == EmployeeIdResolver.EMPLOYEE_ID_MAX


def test_registered_provider_takes_priority():
    """扩展点：注册真实来源后优先于配置读取，且同函数不重复注册。"""
    calls = []

    def from_cmdb(cfg):
        calls.append(cfg)
        return "CMDB-7788"

    EmployeeIdResolver.register_provider(from_cmdb)
    EmployeeIdResolver.register_provider(from_cmdb)   # 重复注册不应叠加
    assert EmployeeIdResolver({"employee_id": "from-config"}).resolve_employee_id() == "CMDB-7788"
    assert calls == [{"employee_id": "from-config"}]
    assert EmployeeIdResolver.providers().count(from_cmdb) == 1

    EmployeeIdResolver.register_provider(None)        # 清空自定义来源
    assert EmployeeIdResolver({"employee_id": "from-config"}).resolve_employee_id() == "from-config"


def test_register_rejects_non_callable():
    with pytest.raises(TypeError, match="callable"):
        EmployeeIdResolver.register_provider("not-a-function")


# ---- hostname ----

def test_hostname_uses_detected_system_name():
    """hostname 取真实系统主机名，与 env.hostname 同源。"""
    resolver = EmployeeIdResolver({"host": "platform-id"})
    assert resolver.resolve_hostname({"hostname": "real-node-01"}) == "real-node-01"


def test_hostname_falls_back_to_agent_host():
    """探测失败（env.hostname 为空）时用 Agent 标识兜底，字段恒非空。"""
    resolver = EmployeeIdResolver({"host": "platform-id"})
    assert resolver.resolve_hostname({}) == "platform-id"
    assert resolver.resolve_hostname(None) == "platform-id"
