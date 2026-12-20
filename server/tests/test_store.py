"""存储层单测。"""
import json
import time

import pytest
from sqlalchemy import insert, select

from kk_server.models.helpers import _PWDF_ITERS, _PWDF_ITERS_LEGACY, _pwdf
from kk_server.models.store import Store, admins
from _kk_db import kk_db_url, pg_reset

from kk_server.models.tables import commands, containers, heartbeats, hourly


@pytest.fixture
async def store(tmp_path):
    st = Store(kk_db_url(tmp_path))
    await st.setup()
    await pg_reset(st)
    yield st
    await st.close()


async def test_container_and_heartbeat_roundtrip(store):
    await store.upsert_container("pod-a", "img:1", "0.1.0", 60)
    await store.record_hb("pod-a", {"t": "hb", "interval": 60,
                              "metrics": {"cpu": 3.2, "mem_mb": 500.0},
                              "custom": {"p1": {"x": 1}}})
    rows = await store.list_containers()
    assert len(rows) == 1 and rows[0]["pod"] == "pod-a"
    assert rows[0]["last_seen"] > 0

    series, source = await store.metrics_series("pod-a", 24)
    assert source == "raw" and len(series) == 1
    assert series[0]["cpu"] == 3.2 and series[0]["mem_mb"] == 500.0

    detail = await store.get_container("pod-a")
    hb = json.loads(detail["last_metrics"])
    assert hb["custom"] == {"p1": {"x": 1}}


async def test_command_lifecycle(store):
    """协议 v2 结果帧：out_b64 分块累加，done 盖章终态；全量输出走 command_output。"""
    await store.upsert_container("pod-b", "img", "0.1.0", 60)
    cid = await store.create_command("pod-b", "shell", ["echo", "hi"], 30, "admin")
    assert (await store.get_command(cid))["status"] == "pending"

    await store.mark_sent(cid)
    assert (await store.get_command(cid))["status"] == "sent"

    await store.append_result({"id": cid, "seq": 0, "total": 2, "out_b64": "aGVsbG8g", "done": False})
    mid = await store.get_command(cid)
    assert mid["status"] == "running" and mid["out_chunks"] == 1
    assert await store.command_output(cid) == "hello "

    await store.append_result({"id": cid, "seq": 1, "total": 2, "out_b64": "d29ybGQ=", "done": True,
                         "rc": 0, "timed_out": False, "elapsed_ms": 12, "truncated": False})
    done = await store.get_command(cid)
    assert done["status"] == "done" and done["rc"] == 0 and done["elapsed_ms"] == 12
    assert await store.command_output(cid) == "hello world"
    assert [r["out_tail"] for r in await store.list_commands(pod="pod-b")] == ["hello world"]


async def test_command_binary_output_survives(store):
    """二进制输出不再被 utf-8/replace 污染（评审 L2）。"""
    import base64
    await store.upsert_container("pod-bin", "img", "0.1.0", 60)
    cid = await store.create_command("pod-bin", "shell", ["cat"], 30, "admin")
    raw = bytes(range(256))
    await store.append_result({"id": cid, "seq": 0, "total": 1, "done": True, "rc": 0,
                         "out_b64": base64.b64encode(raw).decode()})
    assert base64.b64decode(await store.command_output(cid, as_text=False)) == raw


async def test_rc_minus_three_marks_truncated(store):
    """Agent 回 rc=-3（分块没能全部送达）时，命令要盖 truncated 而不是静默当成功。"""
    await store.upsert_container("pod-fail", "img", "0.1.0", 60)
    cid = await store.create_command("pod-fail", "shell", ["yes"], 30, "admin")
    await store.append_result({"id": cid, "seq": 3, "total": 80, "out_b64": "", "done": True,
                         "rc": -3, "timed_out": False, "elapsed_ms": 900})
    row = await store.get_command(cid)
    assert row["status"] == "done" and row["truncated"] == 1


async def test_sweep_converges_stuck_commands(store):
    await store.upsert_container("pod-s", "img", "0.1.0", 60)
    cid = await store.create_command("pod-s", "shell", ["echo"], 30, "admin")
    await store.mark_sent(cid)
    await store.exec_sql("UPDATE kk_commands SET sent_at=:a WHERE id=:b",
                           {"a": int(time.time()) - 600, "b": cid})
    assert await store.sweep_command_timeouts() >= 1
    row = await store.get_command(cid)
    assert row["status"] == "timeout" and row["finished_at"]


async def test_pending_without_sent_at_still_swept(store):
    """publish 失败停在 pending（sent_at 为 NULL）的行也必须被扫到。"""
    await store.upsert_container("pod-p", "img", "0.1.0", 60)
    cid = await store.create_command("pod-p", "shell", ["echo"], 30, "admin")
    await store.exec_sql("UPDATE kk_commands SET created_at=:a WHERE id=:b",
                           {"a": int(time.time()) - 600, "b": cid})
    assert await store.sweep_command_timeouts() >= 1
    assert (await store.get_command(cid))["status"] == "timeout"


async def test_online_column_and_grace(store):
    """在线真相来自 retained status / LWT，不再查内存连接表。"""
    await store.set_online("pod-o", True, image="img", agent_ver="0.2.0")
    assert await store.is_online("pod-o") is True and await store.online_count() == 1
    row = await store.get_container("pod-o")
    assert row["image"] == "img" and row["last_seen"], "last_seen 必须是时间戳，列表要算 age"

    await store.set_online("pod-o", False)
    assert await store.is_online("pod-o") is False and await store.online_count() == 0

    # retained online 失真（Broker 崩了没发 LWT）时靠宽限兜底
    await store.set_online("pod-o", True)
    await store.exec_sql("UPDATE kk_containers SET status_ts=:a WHERE pod=:b",
                           {"a": 1000, "b": "pod-o"})
    assert await store.is_online("pod-o") is False
    # QR1128-S10：online_count 与 online_set/is_online 同款宽限口径——
    # 僵尸在线不得计入 health 探活的在线数（旧实现裸 online==1 计数虚高）
    assert await store.online_count() == 0
    assert await store.mark_stale_offline() >= 0


async def test_hb_without_ip_keeps_the_status_ip(store):
    """心跳没报 ip 时，不能把 status 帧建立的地址抹成空串。

    协议里 hb 确实自报 ip（§3.2），但「探测失败即空串」是允许的形态：拿它覆盖 status
    侧刚写好的地址，详情页的连接信息会在一次心跳后变空白——和「离线帧不覆盖元信息」
    是同一条不变量，只是走的是心跳路径。
    """
    await store.set_online("pod-ip", True, agent_ver="0.4.0", ip="10.0.0.9")
    await store.record_hb("pod-ip", {"interval": 60, "metrics": {"cpu": 1.0}})
    assert (await store.get_container("pod-ip"))["ip"] == "10.0.0.9"
    # 帧里真报了另一个地址才覆盖：换网卡 / 换出口是真实场景
    await store.record_hb("pod-ip", {"interval": 60, "ip": "10.0.0.10",
                                     "metrics": {"cpu": 1.0}})
    assert (await store.get_container("pod-ip"))["ip"] == "10.0.0.10"


async def test_default_identity_fields_persisted_and_survive_offline(store):
    """默认上报的 hostname / 工号在 status 上线帧落库，离线帧不得抹掉。

    与 v4 元信息同款口径：LWT 可能不带这两个字段，拿空值覆盖已落库的身份会让
    前端在主机掉线瞬间丢失 hostname/工号。摘要列也必须带上，列表页才不用二次查。
    """
    await store.set_online("pod-id", True, image="img", agent_ver="0.4.0",
                           hostname="real-node-01", employee_id="E202601")
    row = await store.get_container("pod-id")
    assert row["hostname"] == "real-node-01" and row["employee_id"] == "E202601"

    rows = await store.list_containers("summary")
    assert any(r["pod"] == "pod-id" and r["hostname"] == "real-node-01"
               and r["employee_id"] == "E202601" for r in rows)

    await store.set_online("pod-id", False)   # 模拟不带身份字段的 LWT
    row = await store.get_container("pod-id")
    assert row["hostname"] == "real-node-01" and row["employee_id"] == "E202601"

    # 与 Agent 侧 _clip 同宽：MySQL 严格模式下超长值不能让整帧落库失败
    await store.set_online("pod-id", True, hostname="H" * 200, employee_id="E" * 100)
    row = await store.get_container("pod-id")
    assert len(row["hostname"]) == 78 and len(row["employee_id"]) == 32


async def test_keyword_search_covers_identity_fields(store):
    """hostname / 工号是主机身份，总览页关键字搜索要能命中。"""
    await store.set_online("pod-kw", True, hostname="build-node-7", employee_id="E202601")
    assert [r["pod"] for r in await store.list_containers(keyword="build-node")] == ["pod-kw"]
    assert [r["pod"] for r in await store.list_containers(keyword="E2026")] == ["pod-kw"]


async def test_status_reason_persisted_and_lwt_does_not_clobber_updating(store):
    """B6.1：status 的 reason 要落库；Broker 补发的空 reason(LWT) 不得抹掉刚写的 updating。

    自更新时序：Agent 发 offline/updating → execv → 连接被断 → Broker 补发 LWT(空)。
    没有这层保护，离线视图看到的仍是「原因未知的离线」，B6.1 白做。
    """
    await store.set_online("pod-u", True, image="img", agent_ver="0.3.0", reason="online")
    assert (await store.get_container("pod-u"))["status_reason"] == "online"

    # 自更新前的宣告
    await store.set_online("pod-u", False, reason="updating")
    row = await store.get_container("pod-u")
    assert row["online"] == 0 and row["status_reason"] == "updating"

    # 紧随其后的 LWT（reason 为空）在宽限窗口内不得把它抹成空白
    await store.set_online("pod-u", False, reason="")
    assert (await store.get_container("pod-u"))["status_reason"] == "updating"

    # 摘要视图也要带上该列（列表页据此显示离线原因）
    rows = await store.list_containers("summary")
    assert any(r["pod"] == "pod-u" and r["status_reason"] == "updating" for r in rows)


async def test_status_reason_blank_after_grace(store):
    """宽限窗口外，空 reason 正常落为空白（不保留陈旧的 updating）。"""
    await store.set_online("pod-g", True, reason="online")
    await store.set_online("pod-g", False, reason="updating")
    await store.exec_sql("UPDATE kk_containers SET status_ts=:a WHERE pod=:b",
                           {"a": int(time.time()) - 1000, "b": "pod-g"})
    await store.set_online("pod-g", False, reason="")
    assert (await store.get_container("pod-g"))["status_reason"] == ""


async def test_containers_exist_is_one_query(store):
    for p in ("a", "b", "c"):
        await store.upsert_container(p, "img", "0.2.0", 60)
    assert await store.containers_exist(["a", "c", "ghost"]) == {"a", "c"}


async def test_batch_create_is_single_transaction(store):
    await store.upsert_container("x", "img", "0.2.0", 60)
    ids, batch_id = await store.create_commands_batch(
        ["x"] * 50, "collect", {"items": ["cpu"]}, 30, "admin")
    assert len(set(ids)) == 50
    assert (await store.get_command(ids[0]))["kind"] == "collect"
    # 一次调用一个批次：50 行共享同一个 batch_id（G3 按批次聚合的前提）
    assert batch_id.startswith("b-")
    rows = await store.list_commands(batch=batch_id, limit=100)
    assert len(rows) == 50 and {r["batch_id"] for r in rows} == {batch_id}


async def test_admin_sessions(store):
    assert await store.ensure_admin("admin", "pw1") is True       # 首次创建
    assert await store.ensure_admin("admin", "pw1") is False      # 口令一致，不改动
    assert await store.verify_admin("admin", "pw1") is True
    # 密码轮换：KK_ADMIN_PASS 变化应被应用（覆盖旧口令）
    assert await store.ensure_admin("admin", "pw2") is True
    assert await store.verify_admin("admin", "pw2") is True
    assert await store.verify_admin("admin", "pw1") is False     # 旧口令失效
    assert await store.verify_admin("admin", "wrong") is False
    assert await store.verify_admin("nobody", "pw") is False

    tok = await store.create_session("admin")
    assert await store.get_session(tok) == "admin"
    await store.delete_session(tok)
    assert await store.get_session(tok) is None


async def test_cleanup_aggregates_and_prunes(store):
    await store.upsert_container("pod-c", "img", "0.1.0", 60)
    now = int(time.time())
    # 3 小时前的心跳 → 应被聚合并清理
    for i in range(5):
        await store.exec_sql(
            "INSERT INTO kk_heartbeats(pod,ts,cpu,mem_mb,metrics)"
            " VALUES(:p,:t,:c,:m,:x)",
            {"p": "pod-c", "t": now - 3 * 3600 + i * 60, "c": 1.0 + i,
             "m": 100.0 + i, "x": "{}"})

    await store.cleanup(now)
    rows, source = await store.metrics_series("pod-c", 24 * 7)
    assert source == "hourly" and len(rows) >= 1
    assert rows[-1]["cpu"] is not None
    # 原始明细已被清出 raw 窗口
    raw, _ = await store.metrics_series("pod-c", 2)
    assert raw == []


async def test_summary_view_written_with_heartbeat(store):
    """B6：心跳顺手落摘要列，列表页不必再解析完整 last_metrics。"""
    await store.upsert_container("pod-sum", "img:1", "0.1.0", 60)
    await store.record_hb("pod-sum", {
        "interval": 60, "metrics": {"cpu": 12.5, "mem_mb": 800.0,
                                    "disks": {"/": {"pct": 91.0}, "/data": {"pct": 40.0}}}})
    rows = await store.list_containers(view="summary")
    assert len(rows) == 1
    row = rows[0]
    assert row["cpu"] == 12.5 and row["mem_mb"] == 800.0
    # 磁盘告警取的是「最满的那块盘」，不是第一块
    assert row["disk_pct"] == 91.0
    # v4 起摘要视图多带标量与小 JSON（类型/分组/能力/Docker 摘要/协议版本），
    # 默认上报的 hostname / 工号也是列表列；last_metrics 与 labels（运维可写大）
    # 仍留在详情侧。
    assert set(row) == {"pod", "image", "agent_ver", "hb_interval", "online",
                        "last_seen", "cpu", "mem_mb", "disk_pct", "status_reason",
                        "host_type", "os_name", "ip", "group_name", "caps",
                        "docker_total", "docker_running", "docker_unhealthy",
                        "proto_ver", "hostname", "employee_id"}, \
        "摘要视图不该把 last_metrics / labels 这种大字段带出来"


async def test_summary_tolerates_broken_metrics(store):
    """坏数据不能让整帧心跳落不了库：摘不到的标量落 None / 0。"""
    await store.upsert_container("pod-bad", "img", "0.1.0", 60)
    await store.record_hb("pod-bad", {"metrics": {"cpu": "oops", "disks": "nope"}})
    row = (await store.list_containers(view="summary"))[0]
    assert row["cpu"] is None and row["disk_pct"] == 0.0
    # 完整视图仍然可用：last_metrics 原样保留
    assert "oops" in (await store.get_container("pod-bad"))["last_metrics"]


async def test_labels_and_caps_are_bounded(store):
    """labels/caps 来自 Agent 自报的 status 帧，等同外部输入，入库前必须有界。

    os/kernel/arch/ip/group 都过了 `_clip`，这两个 JSON 字段漏了封顶：MySQL 的补列
    是 TEXT（64KB），非严格模式静默截断、严格模式直接报错，而截断后的 JSON 前端
    parse 不出来。超限的键值对**整对丢弃**（不切断 JSON），并留 `_truncated` 标记，
    让「被截断」与「没上报」在库里可辨。
    """
    huge = {"k%02d" % i: "v" * 300 for i in range(60)}      # 序列化后 ≈18KB
    await store.set_online("pod-big", True, labels=huge, caps={"shell": True})
    row = (await store.list_containers("full"))[0]
    assert len(row["labels"]) <= 4096, "落库长度必须封顶，实得 %d" % len(row["labels"])
    parsed = json.loads(row["labels"])                      # 必须仍是合法 JSON
    assert parsed.get("_truncated") == "1" and len(parsed) < len(huge)
    assert json.loads(row["caps"]) == {"shell": True}, "正常小字段不受封顶影响"


async def test_upsert_container_leaves_no_null_meta(store):
    """labels/caps 不再有 server_default（MySQL 不接受 TEXT 带默认值，QR-S30），
    写入侧必须自己给空串：否则 MySQL 严格模式 1364，库里还会混出 NULL 与 '' 两种
    「没上报」。
    """
    await store.upsert_container("pod-nm", "img", "0.1.0", 60)
    row = await store.get_container("pod-nm")
    assert row["labels"] == "" and row["caps"] == "", \
        "未上报的元信息统一落空串，不留 NULL 形态"


async def test_list_containers_view_param_guarded(store):
    await store.upsert_container("pod-v", "img", "0.1.0", 60)
    assert len(await store.list_containers()) == 1
    assert len(await store.list_containers("summary")) == 1
    # 未知 view 不能静默退化成全列查询——那会让前端以为拿到了摘要
    with pytest.raises(ValueError):
        await store.list_containers("nope")


async def test_schema_migration_adds_missing_columns(tmp_path):
    """既有库升级：create_all 不加列，setup() 必须自己 ALTER 补上。"""
    import sqlalchemy as sa

    path = str(tmp_path / "legacy.db")
    # 先造一个「旧版本」的库：containers 没有摘要列，commands 没有 out_purged
    legacy = sa.MetaData()
    sa.Table("kk_containers", legacy,
             sa.Column("pod", sa.String(120), primary_key=True),
             sa.Column("image", sa.String(200), nullable=False, server_default=""),
             sa.Column("agent_ver", sa.String(40), nullable=False, server_default=""),
             sa.Column("hb_interval", sa.Integer, nullable=False, server_default="60"),
             sa.Column("first_seen", sa.BigInteger, nullable=False),
             sa.Column("last_seen", sa.BigInteger, nullable=False),
             sa.Column("last_metrics", sa.Text, nullable=False),
             sa.Column("online", sa.Integer, nullable=False, server_default="0"),
             sa.Column("status_ts", sa.BigInteger, nullable=False, server_default="0"))
    eng = sa.create_engine("sqlite:///" + path)
    legacy.create_all(eng)
    eng.dispose()

    st = Store(path)
    await st.setup()
    async with st.engine.begin() as conn:
        cols = await st._table_columns(conn, "kk_containers")
        cmd_cols = await st._table_columns(conn, "kk_commands")
    assert {"cpu", "mem_mb", "disk_pct"} <= cols, cols
    assert "out_purged" in cmd_cols, cmd_cols
    # 补列后功能照常：心跳能写、命令能建
    await st.upsert_container("old-pod", "img", "0.1.0", 60)
    await st.record_hb("old-pod", {"metrics": {"cpu": 1.0}})
    assert (await st.list_containers(view="summary"))[0]["cpu"] == 1.0
    await st.close()


async def test_cleanup_purges_stale_command_output(store):
    """B3：命令输出按 7 天清，状态行保留 30 天——两条保留期互不影响。"""
    await store.upsert_container("pod-out", "img", "0.1.0", 60)
    cid = await store.create_command("pod-out", "shell", ["echo"], 30, "admin")
    await store.append_result({"id": cid, "seq": 0, "total": 1, "done": True, "rc": 0,
                         "out_b64": "aGVsbG8="})
    now = int(time.time())
    await store.exec_sql("UPDATE kk_commands SET finished_at=:a WHERE id=:b",
                         {"a": now - 8 * 86400, "b": cid})
    stats = await store.cleanup(now)
    assert stats["outputs_purged"] == 1
    row = await store.get_command(cid)
    # 状态行还在（8 天 < 30 天），但输出已清理且留下可解释的标记
    assert row["status"] == "done" and row["rc"] == 0
    assert row["out_purged"] == 1 and await store.command_output(cid) == ""
    # 再跑一次不能重复计数
    assert (await store.cleanup(now))["outputs_purged"] == 0
    # 满 30 天后整行才被删
    assert (await store.cleanup(now + 31 * 86400))["commands_deleted"] == 1
    assert await store.get_command(cid) is None


async def test_cleanup_prunes_hourly_beyond_retention(store):
    """hourly 只增不减会让表无限膨胀：90 天外的聚合行必须回收。"""
    now = int(time.time())
    old_hour = (now - 120 * 86400) // 3600
    fresh_hour = (now - 3600) // 3600
    for h in (old_hour, fresh_hour):
        await store.exec_sql(
            "INSERT INTO kk_hourly(pod,hour,samples,cpu_avg,cpu_max,mem_avg,mem_max,"
            "last_metrics) VALUES(:p,:h,1,1.0,2.0,3.0,4.0,'{}')",
            {"p": "pod-h", "h": h})
    stats = await store.cleanup(now)
    assert stats["hourly_deleted"] == 1
    left = await store._all(select(hourly.c.hour))
    assert [r["hour"] for r in left] == [fresh_hour]


async def test_cleanup_deletes_heartbeats_in_batches(store):
    """分批删除：一次清掉远超 batch 的行，不能因为 LIMIT 只删一批就返回。"""
    await store.upsert_container("pod-bulk", "img", "0.1.0", 60)
    now = int(time.time())
    old = now - 5 * 86400
    rows = [{"p": "pod-bulk", "t": old + i, "c": 1.0, "m": 1.0, "x": "{}"}
            for i in range(23)]        # 23 > 默认 batch 5 的倍数，逼出多轮循环
    await store.exec_sql(
        "INSERT INTO kk_heartbeats(pod,ts,cpu,mem_mb,metrics)"
        " VALUES(:p,:t,:c,:m,:x)", rows)
    # 新心跳要留下
    await store.record_hb("pod-bulk", {"metrics": {"cpu": 9.0}})
    stats = await store.cleanup(now, raw_days=2)
    assert stats["heartbeats_deleted"] == 23
    left = await store._all(select(heartbeats.c.cpu))
    assert [r["cpu"] for r in left] == [9.0]


async def test_counts_feeds_stats_endpoint(store):
    """C5：stats 面板要的行数与状态分布。"""
    await store.upsert_container("c1", "img", "0.1.0", 60)
    await store.set_online("c1", True)
    await store.upsert_container("c2", "img", "0.1.0", 60)
    cid = await store.create_command("c1", "shell", ["echo"], 30, "admin")
    await store.record_hb("c1", {"metrics": {"cpu": 1.0}})
    counts = await store.counts()
    assert counts["hosts"] == {"total": 2, "online": 1}
    assert counts["commands"] == {"pending": 1}
    assert counts["storage"]["heartbeats"] == 1
    await store.mark_sent(cid)
    assert (await store.counts())["commands"] == {"sent": 1}


async def test_record_hb_refreshes_status_ts(store):
    """P1-4：长驻主机仅靠心跳也要保持在线。record_hb 必须刷新 status_ts，
    否则 mark_stale_offline 会在数个周期后把它误判离线（列表抖动）。"""
    await store.upsert_container("pod-hb", "img", "0.1.0", 60)
    await store.set_online("pod-hb", True)
    # 模拟「早已上线、很久没发 status 帧」：把 status_ts 推到很久以前
    await store.exec_sql("UPDATE kk_containers SET status_ts=:a WHERE pod=:b",
                         {"a": 1000, "b": "pod-hb"})
    assert await store.is_online("pod-hb") is False  # 宽限兜底已判离线

    # 持续心跳应当把它重新拉回在线（仅 last_seen 不刷新 status_ts 时做不到）
    await store.record_hb("pod-hb", {"interval": 60, "metrics": {"cpu": 1.0}})
    assert await store.is_online("pod-hb") is True
    assert (await store.get_container("pod-hb"))["status_ts"] > 1000


async def test_append_result_is_idempotent_on_redelivery(store):
    """P1-6：QoS1「至少一次」，Broker 重投同 seq 块会重复拼接导致输出翻倍。
    以 last_seq 为水位，同 seq 重投必须被幂等丢弃。"""
    await store.upsert_container("pod-dup", "img", "0.1.0", 60)
    cid = await store.create_command("pod-dup", "shell", ["echo"], 30, "admin")
    base = {"id": cid, "total": 2}

    await store.append_result({**base, "seq": 0, "out_b64": "QUJD", "done": False})
    await store.append_result({**base, "seq": 1, "out_b64": "REVG", "done": True, "rc": 0})
    assert await store.command_output(cid) == "ABCDEF"

    # 重投：同 seq 块再发一次，输出不得翻倍
    await store.append_result({**base, "seq": 0, "out_b64": "QUJD", "done": False})
    await store.append_result({**base, "seq": 1, "out_b64": "REVG", "done": True, "rc": 0})
    assert await store.command_output(cid) == "ABCDEF"
    row = await store.get_command(cid)
    assert row["out_chunks"] == 2 and row["last_seq"] == 1

    # 无 seq 的帧仍按原语义无条件追加（向后兼容）
    await store.append_result({"id": cid, "out_b64": "R0hJ", "done": True})
    assert await store.command_output(cid) == "ABCDEFGHI"


async def test_append_result_late_chunk_keeps_terminal_status(store):
    """迟到重投的非终态分块不得把已终态的命令拉回 running。
    （否则 sweep 超时器随后会把它错误收敛成 timeout——终态被覆盖。）"""
    await store.upsert_container("pod-late", "img", "0.1.0", 60)
    cid = await store.create_command("pod-late", "shell", ["echo"], 30, "admin")
    base = {"id": cid, "total": 2}

    await store.append_result({**base, "seq": 0, "out_b64": "QUJD", "done": False})
    await store.append_result({**base, "seq": 1, "out_b64": "REVG", "done": True, "rc": 0})
    assert (await store.get_command(cid))["status"] == "done"

    # 乱序迟到：done 终态之后 seq=0 的分块才被重投
    await store.append_result({**base, "seq": 0, "out_b64": "QUJD", "done": False})
    row = await store.get_command(cid)
    assert row["status"] == "done", "迟到分块不得回退终态"
    assert row["out_chunks"] == 2, "迟到分块不得重复拼接"


async def test_lost_command_marking(store):
    await store.upsert_container("pod-d", "img", "0.1.0", 60)
    cid = await store.create_command("pod-d", "shell", ["x"], 30, "admin")
    await store.mark_sent(cid)
    # created_at 被改成 2 小时前 → cleanup 应标记 lost
    await store.exec_sql("UPDATE kk_commands SET created_at=:a WHERE id=:b",
                           {"a": int(time.time()) - 7200, "b": cid})
    await store.cleanup()
    assert (await store.get_command(cid))["status"] == "lost"


async def test_verify_admin_rehashes_legacy_hash(store):
    """P2 安全：120k 存量哈希首次成功登录时原地升级到 310k，旧管理员不被锁出。"""
    salt = "a" * 32
    legacy = _pwdf(salt, "old-pass", _PWDF_ITERS_LEGACY)
    await store._run(insert(admins).values(
        username="legacy", salt=salt, pw_hash=legacy, created=1))
    assert await store.verify_admin("legacy", "old-pass") is True
    # 旧哈希已被原地升级为新迭代数
    row = await store._one(select(admins.c.pw_hash).where(admins.c.username == "legacy"))
    assert row["pw_hash"] == _pwdf(salt, "old-pass", _PWDF_ITERS)
    # 错误口令仍被拒；升级只触发一次
    assert await store.verify_admin("legacy", "wrong") is False
    assert await store.verify_admin("legacy", "old-pass") is True


async def test_list_containers_pagination(store):
    """P2：full 视图分页 limit/offset 工作正常；count_containers 反映全量。"""
    for i in range(5):
        await store.upsert_container(f"pod-{i}", "img", "0.1.0", 60)
    page = await store.list_containers("full", limit=2, offset=1)
    assert len(page) == 2
    assert await store.count_containers() == 5
    # 不存在的 view 仍被拒
    import pytest as _pytest
    with _pytest.raises(ValueError):
        await store.list_containers("bogus")


async def test_cleanup_prunes_audit_beyond_retention(store):
    """评审 P0：审计表必须有保留期——ip_rejected 这类外部可控写入否则只增不减。"""
    now = int(time.time())
    await store.add_audit("mqtt", "ip_rejected", {"host": "old"})
    await store.exec_sql("UPDATE kk_audit SET ts = :t", {"t": now - 91 * 86400})
    await store.add_audit("mqtt", "command_create", {"keep": 1})   # 新记录不被清
    stats = await store.cleanup(now, audit_days=90)
    assert stats["audit_deleted"] == 1
    rows = await store.list_audit(limit=10)
    assert [r["action"] for r in rows] == ["command_create"]


# ---- QR-S1 / QR-S4 / QR-S8：out_tail 镜像、索引迁移、时序拉平 ----

async def test_schema_migration_creates_missing_index(tmp_path):
    """QR-S4：create_all 不给既有表补索引，重新 setup() 必须把缺失索引建回来。"""
    import sqlalchemy as sa

    path = str(tmp_path / "noindex.db")
    st = Store(path)
    await st.setup()
    async with st.engine.begin() as conn:
        await conn.exec_driver_sql("DROP INDEX idx_hb_ts")
        names = {r[1] for r in (await conn.exec_driver_sql(
            "PRAGMA index_list(kk_heartbeats)")).fetchall()}
    assert "idx_hb_ts" not in names
    await st.close()

    st2 = Store(path)
    await st2.setup()
    async with st2.engine.begin() as conn:
        names = {r[1] for r in (await conn.exec_driver_sql(
            "PRAGMA index_list(kk_heartbeats)")).fetchall()}
    assert "idx_hb_ts" in names, "_ensure_schema 必须补建缺失索引（小时聚合全表扫描的根治）"
    await st2.close()


async def test_out_tail_maintained_and_list_carries_no_out_b64(store):
    """QR-S1：分块追加同步维护 out_tail 镜像；列表只读小列、不再拖 out_b64 大字段。"""
    import base64 as b64

    await store.upsert_container("pod-tail", "img", "0.1.0", 60)
    cid = await store.create_command("pod-tail", "shell", ["echo"], 30, "admin")
    chunk1 = b64.b64encode(("x" * 3000).encode()).decode()
    chunk2 = b64.b64encode(b"tail-end").decode()
    await store.append_result({"id": cid, "seq": 0, "total": 2, "out_b64": chunk1,
                               "done": False})
    await store.append_result({"id": cid, "seq": 1, "total": 2, "out_b64": chunk2,
                               "done": True, "rc": 0})

    rows = await store.list_commands(pod="pod-tail", limit=10)
    assert len(rows) == 1
    r = rows[0]
    assert "out_b64" not in r, "列表路径绝不能再携带大字段（QR-S1 的核心诉求）"
    assert r["out_tail"].endswith("tail-end"), "预览是可读文本且含最后一块"
    assert "tail-end" in await store.command_output(cid), "大字段本体不受镜像影响"

    # 幂等水位同样约束 out_tail：重投同 seq 不改变预览
    await store.append_result({"id": cid, "seq": 1, "total": 2, "out_b64": chunk2,
                               "done": True, "rc": 0})
    assert (await store.list_commands(pod="pod-tail", limit=10))[0]["out_tail"] \
        == r["out_tail"]


async def test_list_commands_tail_false_has_no_out_tail(store):
    await store.upsert_container("pod-t2", "img", "0.1.0", 60)
    cid = await store.create_command("pod-t2", "shell", ["echo"], 30, "admin")
    await store.append_result({"id": cid, "seq": 0, "total": 1, "out_b64": "QUJD",
                               "done": True, "rc": 0})
    rows = await store.list_commands(pod="pod-t2", limit=10, tail=False)
    assert "out_tail" not in rows[0]


async def test_verify_admin_missing_user_no_short_circuit(store):
    """QR-S8：用户不存在也要吃满一次同代价 PBKDF2，「存在/不存在」响应时间不可分辨。"""
    import time as _t

    t0 = _t.perf_counter()
    assert await store.verify_admin("no-such-user-xyz", "pw") is False
    missing = _t.perf_counter() - t0

    await store.ensure_admin("timing-user", "right")
    t0 = _t.perf_counter()
    assert await store.verify_admin("timing-user", "wrong") is False
    exists = _t.perf_counter() - t0

    assert missing > exists * 0.3, \
        "不存在用户耗时 %fs 与存在用户 %fs 差距过大，时序侧信道未抹平" % (missing, exists)


# ---- QR-S43/S44：帧级容错与列宽收敛、口令重置吊销会话 ----

async def test_record_hb_interval_guards(store):
    """心跳 interval 坏值回落、越界钳制（QR-S43）：坏值此前直接 ValueError，
    整帧心跳（含指标点）一起丢；自报 2e9 可让死机主机永判在线。"""
    now = int(time.time())
    await store.set_online("h-i1", True)
    await store.record_hb("h-i1", {"ts": now, "interval": "abc",
                                   "metrics": {"cpu": 1.0}})
    row = await store.get_container("h-i1")
    assert row["hb_interval"] == 60 and row["last_metrics"] != ""
    await store.record_hb("h-i1", {"ts": now, "interval": 2_000_000_000,
                                   "metrics": {"cpu": 2.0}})
    assert (await store.get_container("h-i1"))["hb_interval"] == 3600
    await store.record_hb("h-i1", {"ts": now, "interval": -5,
                                   "metrics": {"cpu": 3.0}})
    assert (await store.get_container("h-i1"))["hb_interval"] == 1
    # 0/缺失与「没报」同义，回落默认 60（`or` 兜底是既有语义，不在此改）
    await store.record_hb("h-i1", {"ts": now, "interval": 0,
                                   "metrics": {"cpu": 4.0}})
    assert (await store.get_container("h-i1"))["hb_interval"] == 60


async def test_set_online_clips_agent_reported_strings(store):
    """reason/agent_ver/image 与 meta 各字段同款收敛到列宽（QR-S43）：
    MySQL 严格模式下超长 reason 报 1406，该主机 status 整帧落库失败、永远离线。"""
    await store.set_online("h-clip", True, image="i" * 500, agent_ver="v" * 100,
                           reason="r" * 100)
    row = await store.get_container("h-clip")
    assert row["online"] == 1
    assert len(row["image"]) == 200
    assert len(row["agent_ver"]) == 40
    assert len(row["status_reason"]) == 20


async def test_update_user_password_reset_revokes_sessions(store):
    """重置口令与禁用同款吊销既有会话（QR-S44）：口令泄露后管理员重置，
    攻击者手里的 12h token 不能继续有效；仅改角色不吊销。"""
    await store.create_user("u-rev", "old-pass", "operator")
    tok = await store.create_session("u-rev")
    assert await store.get_session(tok) == "u-rev"
    await store.update_user("u-rev", password="new-pass")
    assert await store.get_session(tok) is None
    tok2 = await store.create_session("u-rev")
    await store.update_user("u-rev", role="admin")
    assert await store.get_session(tok2) == "u-rev"


# ---- QR-S50：append_result 的水位幂等边界 ----

async def test_append_result_without_seq_appends_unconditionally(store):
    """无 seq 的老/畸形帧：无法去重，回退无条件追加（保持既有语义）；
    两次同内容块都进 out_b64，终态由 done 帧盖章。"""
    await store.upsert_container("pod-seq", "img", "0.1.0", 60)
    cid = await store.create_command("pod-seq", "shell", ["echo"], 30, "admin")
    await store.append_result({"id": cid, "seq": None, "out_b64": "aGVsbG8g"})
    await store.append_result({"id": cid, "seq": None, "out_b64": "aGVsbG8g"})
    row = await store.get_command(cid)
    assert row["out_chunks"] == 2           # 无水位：不去重
    await store.append_result({"id": cid, "seq": None, "out_b64": "", "done": True,
                               "rc": 0})
    assert (await store.get_command(cid))["status"] == "done"


async def test_append_result_with_bad_seq_treated_as_no_watermark(store):
    """seq 坏值（"abc"）按「无水位帧」处理：无条件追加而不是抛错丢帧。"""
    await store.upsert_container("pod-seq2", "img", "0.1.0", 60)
    cid = await store.create_command("pod-seq2", "shell", ["echo"], 30, "admin")
    await store.append_result({"id": cid, "seq": "abc", "out_b64": "aGVsbG8="})
    row = await store.get_command(cid)
    assert row["out_chunks"] == 1 and row["out_b64"] == "aGVsbG8="
    assert row["status"] == "running"       # 无 seq 的非终态块保持 running
