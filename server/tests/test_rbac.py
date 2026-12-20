"""RBAC（用户/角色/菜单，权限只控菜单）的接口与存储测试。

夹具绕过 lifespan（ASGI Transport 不触发启动事件），store.setup() 自带
seed_rbac 幂等种子——同时验证「二次 setup 不报错、不重置管理员改过的授权」。
"""

import httpx
import pytest
from sqlalchemy import delete, select

from _kk_db import kk_db_env, pg_reset

from kk_server.main import create_app
from kk_server.models.tables import menus, role_menus

ADMIN = "admin"
PASS = "rbac-pass-1"


@pytest.fixture
async def api(tmp_path):
    app = create_app({
        "KK_ADMIN_USER": ADMIN,
        "KK_ADMIN_PASS": PASS,
        **kk_db_env(tmp_path),
        "KK_WEB_DIR": str(tmp_path / "noweb"),
    })
    store = app.state.store
    await store.setup()
    await pg_reset(store)
    # 绕过 lifespan：ASGI Transport 不触发启动事件，这里手工补上等价初始化
    # （生产 lifespan 里 setup 之后的 ensure_admin 是登录可用的前提）
    await store.ensure_admin(ADMIN, PASS)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield type("Ctx", (), {"client": client, "store": store, "app": app})
    await store.close()


async def _login(api, username=ADMIN, password=PASS):
    r = await api.client.post("/api/login", json={"username": username,
                                                  "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}


async def _make_user(api, username, role="operator", password="ops-pass-1"):
    """管理员建用户并登录，返回该用户的鉴权头。"""
    admin_h = await _login(api)
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": username, "password": password,
                                    "role": role})
    assert r.status_code == 200, r.text
    return await _login(api, username, password)


async def test_seed_and_auth_menus(api):
    """种子幂等 + 双角色菜单口径：admin 全量、operator 无系统管理子树。"""
    await api.store.setup()  # 二次 setup：种子不得报错
    h = await _login(api)
    r = await api.client.get("/api/auth/menus", headers=h)
    assert r.status_code == 200
    body = r.json()
    assert body["roles"] == ["admin"]
    names = {m["name"] for m in body["menus"]}
    assert {"Welcome", "Home", "Hosts", "HostMonitor", "CommandShell",
            "AuditIndex", "SystemStats", "Rbac", "SysUser", "SysRole",
            "SysMenu", "SysIpWhitelist", "IpRejects", "Screen"} <= names
    # 二阶段：路由注册数据（path/component）随菜单下发，前端据此动态注册
    by_name = {m["name"]: m for m in body["menus"]}
    assert by_name["Welcome"]["path"] == "/welcome"
    assert by_name["Welcome"]["component"] == "/src/views/welcome/index.vue"
    assert by_name["Home"]["path"] == "/home"
    assert by_name["Home"]["component"] == "Layout"
    assert by_name["HostDetail"]["path"] == "/hosts/detail/:pod"
    assert by_name["HostDetail"]["show_link"] is False
    # 数据大屏是顶级业务菜单（不是 Rbac 子树）：独立全屏路由由菜单下发，
    # 此前只有静态路由因此侧边栏看不到（用户反馈「没有新增的大屏菜单」）。
    assert by_name["Screen"]["path"] == "/screen"
    assert by_name["Screen"]["component"] == "/src/views/screen/index.vue"
    assert by_name["Screen"]["icon"] == "ep/data-board"
    assert by_name["Screen"]["show_link"] is True

    ops_h = await _make_user(api, "ops1")
    r = await api.client.get("/api/auth/menus", headers=ops_h)
    ops_names = {m["name"] for m in r.json()["menus"]}
    assert {"HostMonitor", "HostUpdate", "Screen"} <= ops_names
    assert not ({"Rbac", "SysUser", "SysRole", "SysMenu",
                 "SysIpWhitelist", "IpRejects"} & ops_names)
    # 登录响应自带角色
    r = await api.client.post("/api/login", json={"username": "ops1",
                                                  "password": "ops-pass-1"})
    assert r.json()["roles"] == ["operator"]


async def test_disabled_user_login_and_session_revoked(api):
    """禁用：登录 403、会话即时吊销（旧 token 不能再用）。"""
    admin_h = await _login(api)
    h = await _make_user(api, "ops1")
    r = await api.client.get("/api/auth/menus", headers=h)
    assert r.status_code == 200

    r = await api.client.put("/api/system/users/ops1", headers=admin_h,
                             json={"enabled": False})
    assert r.status_code == 200
    r = await api.client.get("/api/auth/menus", headers=h)
    assert r.status_code == 401  # 会话已吊销
    r = await api.client.post("/api/login", json={"username": "ops1",
                                                  "password": "ops-pass-1"})
    assert r.status_code == 403
    assert "禁用" in r.json()["detail"]


async def test_admin_api_requires_admin_role(api):
    """运维角色访问 RBAC 管理接口一律 403；未登录 401。"""
    ops_h = await _make_user(api, "ops1")
    for method, path in (("get", "/api/system/users"),
                         ("post", "/api/system/users"),
                         ("get", "/api/system/roles"),
                         ("get", "/api/system/menus")):
        r = await getattr(api.client, method)(path, headers=ops_h)
        assert r.status_code == 403, (method, path, r.text)
    r = await api.client.get("/api/system/users")
    assert r.status_code == 401


async def test_user_crud_guards(api):
    """用户管理：重名 409、自删 409、最后一个管理员不可删/降级/禁用。"""
    admin_h = await _login(api)
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": "ops1", "password": "ops-pass-1",
                                    "role": "operator"})
    assert r.status_code == 200
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": "ops1", "password": "ops-pass-2",
                                    "role": "operator"})
    assert r.status_code == 409
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": "x", "password": "short",
                                    "role": "operator"})
    assert r.status_code == 422
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": "x", "password": "long-enough",
                                    "role": "no-such-role"})
    assert r.status_code == 422

    # 自删与最后一个管理员
    r = await api.client.delete("/api/system/users/admin", headers=admin_h)
    assert r.status_code == 409
    r = await api.client.put("/api/system/users/admin", headers=admin_h,
                             json={"role": "operator"})
    assert r.status_code == 409
    r = await api.client.put("/api/system/users/admin", headers=admin_h,
                             json={"enabled": False})
    assert r.status_code == 409

    # 重置密码：新口令可登录、旧口令失效
    r = await api.client.put("/api/system/users/ops1", headers=admin_h,
                             json={"password": "new-pass-9"})
    assert r.status_code == 200
    r = await api.client.post("/api/login", json={"username": "ops1",
                                                  "password": "new-pass-9"})
    assert r.status_code == 200
    r = await api.client.post("/api/login", json={"username": "ops1",
                                                  "password": "ops-pass-1"})
    assert r.status_code == 401

    # 删除普通用户（自删 409 已在上面覆盖）
    r = await api.client.delete("/api/system/users/ops1", headers=admin_h)
    assert r.status_code == 200

    items = (await api.client.get("/api/system/users",
                                  headers=admin_h)).json()["items"]
    assert "admin" in {u["username"] for u in items}
    assert all(u["role_label"] for u in items)


async def test_role_crud_and_menu_assignment(api):
    """角色管理：内置不可删、admin 授权不可改、自定义角色授权即时生效。"""
    admin_h = await _login(api)
    r = await api.client.delete("/api/system/roles/admin", headers=admin_h)
    assert r.status_code == 409
    r = await api.client.put("/api/system/roles/admin", headers=admin_h,
                             json={"menus": ["Welcome"]})
    assert r.status_code == 409

    r = await api.client.post("/api/system/roles", headers=admin_h,
                              json={"name": "viewer", "label": "只读",
                                    "remark": "只看主机"})
    assert r.status_code == 200
    r = await api.client.post("/api/system/roles", headers=admin_h,
                              json={"name": "viewer", "label": "重复"})
    assert r.status_code == 409

    r = await api.client.put("/api/system/roles/viewer", headers=admin_h,
                             json={"menus": ["Welcome", "Home", "Hosts",
                                             "HostMonitor"]})
    assert r.status_code == 200
    r = await api.client.put("/api/system/roles/viewer", headers=admin_h,
                             json={"menus": ["NoSuchMenu"]})
    assert r.status_code == 422

    await api.client.post("/api/system/users", headers=admin_h,
                          json={"username": "viewer1",
                                "password": "view-pass-1", "role": "viewer"})
    vh = await _login(api, "viewer1", "view-pass-1")
    menus = (await api.client.get("/api/auth/menus", headers=vh)).json()["menus"]
    assert {m["name"] for m in menus} == {"Welcome", "Home", "Hosts",
                                          "HostMonitor"}

    # 删除有用户的角色 → 409；摘掉用户后可删
    r = await api.client.delete("/api/system/roles/viewer", headers=admin_h)
    assert r.status_code == 409
    await api.client.delete("/api/system/users/viewer1", headers=admin_h)
    r = await api.client.delete("/api/system/roles/viewer", headers=admin_h)
    assert r.status_code == 200


async def test_menu_update_and_admin_role_bypass(api):
    """菜单元数据可编辑；admin 授权直通全量、不落 role_menus 行。"""
    admin_h = await _login(api)
    r = await api.client.put("/api/system/menus/HostMonitor", headers=admin_h,
                             json={"title": "主机看板", "rank": 9,
                                   "show_link": False})
    assert r.status_code == 200
    menu = await api.store.get_menu("HostMonitor")
    assert menu["title"] == "主机看板" and menu["rank"] == 9
    assert menu["show_link"] == 0
    # admin 的 allowed 不读 role_menus：直通全量（含刚改过的菜单）
    h = await _login(api)
    menus = (await api.client.get("/api/auth/menus", headers=h)).json()["menus"]
    assert "HostMonitor" in {m["name"] for m in menus}
    granted = await api.store._all(select(role_menus))
    assert all(g["role"] != "admin" for g in granted)


async def test_role_without_grants_fails_closed(api):
    """角色行存在而授权行为空 = 有意清空：可见菜单必须为空（fail-closed 契约），
    而不是被当成「未初始化」回落全量菜单——回归即越权可见。"""
    admin_h = await _login(api)
    r = await api.client.post("/api/system/roles", headers=admin_h,
                              json={"name": "empty-role", "label": "空授权"})
    assert r.status_code == 200, r.text
    r = await api.client.post("/api/system/users", headers=admin_h,
                              json={"username": "nobody1",
                                    "password": "nobody-pass-1",
                                    "role": "empty-role"})
    assert r.status_code == 200, r.text
    r = await api.client.post("/api/login",
                              json={"username": "nobody1",
                                    "password": "nobody-pass-1"})
    tok = r.json()["token"]
    r = await api.client.get("/api/auth/menus",
                             headers={"Authorization": "Bearer %s" % tok})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["menus"] == []
    assert body["roles"] == ["empty-role"]


async def test_multi_admin_guards_use_true_count(api):
    """QR1128-S1：count_enabled_admins 必须回真实计数——旧实现取首行存在性
    回 0/1，多管理员时「最后一个管理员」守卫误拦自降级/删他管；删除已禁用
    的 admin 不减少启用计数，同样不该被拦。"""
    admin_h = await _login(api)
    await _make_user(api, "admin2", role="admin", password="adm2-pass-1")
    await _make_user(api, "admin3", role="admin", password="adm3-pass-1")
    assert await api.store.count_enabled_admins() == 3

    # 启用计数 >1 时删除另一个启用管理员：放行（旧实现恒回 1 → 误拦 409）
    r = await api.client.delete("/api/system/users/admin3", headers=admin_h)
    assert r.status_code == 200, r.text
    assert await api.store.count_enabled_admins() == 2

    # 禁用后再删：启用计数不含禁用行，删除不触发「最后一个管理员」守卫
    await _make_user(api, "admin3", role="admin", password="adm3-pass-2")
    r = await api.client.put("/api/system/users/admin3", headers=admin_h,
                             json={"enabled": False})
    assert r.status_code == 200
    assert await api.store.count_enabled_admins() == 2
    r = await api.client.delete("/api/system/users/admin3", headers=admin_h)
    assert r.status_code == 200, r.text

    # 两个启用管理员时自降级：放行（旧实现恒回 1 → 误拦 409）
    h2 = await _login(api, "admin2", "adm2-pass-1")
    r = await api.client.put("/api/system/users/admin2", headers=h2,
                             json={"role": "operator"})
    assert r.status_code == 200, r.text
    assert await api.store.count_enabled_admins() == 1

    # 只剩一个启用管理员：守卫仍须拦自降级/自禁用（原有语义不回归）
    r = await api.client.put("/api/system/users/admin", headers=admin_h,
                             json={"role": "operator"})
    assert r.status_code == 409
    r = await api.client.put("/api/system/users/admin", headers=admin_h,
                             json={"enabled": False})
    assert r.status_code == 409


async def test_rbac_multi_writes_are_single_transaction(api, monkeypatch):
    """QR1128-S9：授权替换 delete→insert、删用户+吊销会话、改口令+吊销会话
    必须各自同事务完成（_run 多 stmt）——旧实现每条一个事务，间隙里并发
    allowed_menus 读到空授权（菜单瞬断）、中途异常留半套状态。"""
    calls = []
    real_run = api.store._run

    async def spy(*stmts):
        calls.append(len(stmts))
        return await real_run(*stmts)

    monkeypatch.setattr(api.store, "_run", spy)
    await api.store.update_role("operator", menu_list=["Welcome", "Home"])
    assert calls == [2], "delete+批量 insert 应一次 _run（2 stmt），不是逐条事务"

    calls.clear()
    await api.store.create_user("tmp-u", "tmp-pass-1", "operator")
    calls.clear()
    await api.store.delete_user("tmp-u")
    assert calls == [2], "用户行 + 会话应同事务删除"

    calls.clear()
    await api.store.update_user("admin", password="new-pass-1")
    assert calls == [2], "口令轮换 + 会话吊销应同事务"


async def test_auth_menus_fail_closed_when_role_row_missing(api):
    """QR1128-S2：用户行在并发删除窗口消失（会话仍有效）时 auth_menus 必须
    回空集合——旧实现 `or "admin"` 回落会把全量菜单发给已删除的身份
    （fail-open 越权，违反 QR-S45 与 login/me 的既有口径）。"""
    h = await _make_user(api, "ops1")
    # 只删用户行、保留会话：精确模拟 current_user 会话校验与 get_user_role
    # 之间的并发窗口（delete_user 会连带吊销会话 → 401，到不了被测分支）
    await api.store.exec_sql("DELETE FROM kk_admins WHERE username='ops1'")
    r = await api.client.get("/api/auth/menus", headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"roles": [], "menus": []}


async def test_seed_rbac_backfills_missing_route_columns(api):
    """一阶段升级库的菜单行只有展示元数据：seed_rbac 幂等回填 path/component，
    且只补路由数据——用户改过的标题保留（内置行的展示元数据不可覆盖）。"""
    # 夹具库已 seed 过：把该行退化成一阶段形态（只有展示元数据，路由列为空）
    await api.store.exec_sql(
        "UPDATE kk_menus SET path='', component='', title='旧标题' "
        "WHERE name='HostMonitor'")
    await api.store.seed_rbac()
    row = await api.store.get_menu("HostMonitor")
    assert row["path"] == "/hosts/monitor"
    assert row["component"].endswith("host/monitor/index.vue")
    assert row["title"] == "旧标题"


async def test_seed_backfills_new_builtin_menu_for_existing_operator(api):
    """存量库升级：新增内置业务菜单 Screen 在 seed 时为既有 operator 补授一次；
    管理员此前撤销的其他授权不会被重置，事后再撤销 Screen 也不会被重新授予。"""
    await api.store.update_role("operator", menu_list=["Welcome", "Home"])
    await api.store._run(
        delete(role_menus).where(role_menus.c.role == "operator",
                                 role_menus.c.menu == "Screen"),
        delete(menus).where(menus.c.name == "Screen"),
    )
    await api.store.seed_rbac()
    ops = {m["name"] for m in await api.store.allowed_menus("operator")}
    assert "Screen" in ops
    assert "HostMonitor" not in ops
    # 管理员事后撤销 Screen 后再次启动 seed：行已存在，授权不得被“自动修复”
    await api.store.update_role("operator", menu_list=["Welcome", "Home"])
    await api.store.seed_rbac()
    ops = {m["name"] for m in await api.store.allowed_menus("operator")}
    assert "Screen" not in ops
