"""默认上报身份字段的契约：工号来源链 + 8 位数字回退 + hostname 取值口径。"""
import re

import pytest

from kk_agent import identity


# ---- 模拟工号回退 ----

def test_mock_employee_id_is_eight_digits():
    """配置缺失时的回退必须是恰好 8 位的数字字符串，且首位不为 0。"""
    for _ in range(20):
        value = identity.generate_mock_employee_id()
        assert isinstance(value, str)
        assert re.fullmatch(r"[1-9]\d{7}", value), value


def test_resolve_employee_id_falls_back_when_config_missing():
    """配置缺失（无 employee_id 键 / 空串）→ 回退模拟工号，字段恒非空。"""
    for cfg in (None, {}, {"employee_id": ""}, {"employee_id": "   "}):
        value = identity.resolve_employee_id(cfg)
        assert re.fullmatch(r"[1-9]\d{7}", value), (cfg, value)


def test_resolve_employee_id_falls_back_when_provider_raises(monkeypatch):
    """某个来源读失败不能让 Agent 起不来：跳过后仍有回退值。"""
    def boom(_cfg):
        raise RuntimeError("CMDB unreachable")

    monkeypatch.setattr(identity, "_EMPLOYEE_ID_PROVIDERS", (boom,))
    assert re.fullmatch(r"[1-9]\d{7}", identity.resolve_employee_id({}))


# ---- 真实工号来源与扩展点 ----

def test_resolve_employee_id_prefers_config():
    """配了真实工号就原样上报（工号可能含字母，不能强制转成纯数字）。"""
    assert identity.resolve_employee_id({"employee_id": "E202601"}) == "E202601"


def test_resolve_employee_id_clips_to_column_width():
    """超长值收敛到服务端列宽，避免 MySQL 严格模式下整帧落库失败。"""
    value = identity.resolve_employee_id({"employee_id": "X" * 100})
    assert len(value) == identity.EMPLOYEE_ID_MAX


def test_registered_provider_takes_priority(monkeypatch):
    """扩展点：注册真实来源后优先于配置读取，且同函数不重复注册。"""
    calls = []

    def from_cmdb(cfg):
        calls.append(cfg)
        return "CMDB-7788"

    monkeypatch.setattr(identity, "_EMPLOYEE_ID_PROVIDERS", identity._EMPLOYEE_ID_PROVIDERS)
    identity.register_employee_id_provider(from_cmdb)
    identity.register_employee_id_provider(from_cmdb)   # 重复注册不应叠加
    assert identity.resolve_employee_id({"employee_id": "from-config"}) == "CMDB-7788"
    assert calls == [{"employee_id": "from-config"}]
    assert identity._EMPLOYEE_ID_PROVIDERS.count(from_cmdb) == 1

    identity.register_employee_id_provider(None)        # 清空自定义来源
    assert identity.resolve_employee_id({"employee_id": "from-config"}) == "from-config"


def test_register_rejects_non_callable():
    with pytest.raises(TypeError, match="callable"):
        identity.register_employee_id_provider("not-a-function")


# ---- hostname ----

def test_hostname_uses_detected_system_name():
    """hostname 取真实系统主机名，与 env.hostname 同源。"""
    assert identity.resolve_hostname({"host": "platform-id"},
                                     {"hostname": "real-node-01"}) == "real-node-01"


def test_hostname_falls_back_to_agent_host():
    """探测失败（env.hostname 为空）时用 Agent 标识兜底，字段恒非空。"""
    assert identity.resolve_hostname({"host": "platform-id"}, {}) == "platform-id"
    assert identity.resolve_hostname({"host": "platform-id"}, None) == "platform-id"
