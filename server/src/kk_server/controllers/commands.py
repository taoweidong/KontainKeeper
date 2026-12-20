"""命令下发与结果查询（带审计与黑名单）。

支持三类下发：
- kind=shell   执行 Linux 命令：argv 数组直传，或 cmdline 经 shlex 拆分
- kind=collect 按项采集指标：不经 shell，items 取自 COLLECT_ITEMS 白名单
- kind=plugin_reload 让 Agent 重扫采集插件目录
"""
import asyncio
import json
import shlex

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from ..config import COLLECT_ITEMS, COMMAND_KINDS
from ..models.helpers import _b64_tail, clamp, offset_or_none
from ..services.security import CommandBlacklist
from ..services.downlink import RoutingDownlink
from .deps import CurrentUser, current_user

# 会话鉴权在 router 级收口（QR-S2）：新增端点默认受保护，需要主体身份的
# 端点再用 CurrentUser 别名取值
router = APIRouter(prefix="/api", dependencies=[Depends(current_user)])


class CommandBody(BaseModel):
    pods: list[str]
    kind: str = "shell"
    argv: list[str] | None = None
    cmdline: str | None = None
    items: list[str] | None = None
    use_shell: bool = False
    timeout: int = 30


@router.get("/collect/items")
async def list_collect_items(request: Request):
    """前端「指标项 × 主机」勾选面板的数据源。"""
    return {"items": COLLECT_ITEMS}


def _build_payload(body: CommandBody):
    """校验并归一化下发载荷，返回入库用 argv（shell 存数组，其余存结构体）。"""
    if body.kind not in COMMAND_KINDS:
        raise HTTPException(status_code=400,
                            detail="kind 需为 %s" % " / ".join(COMMAND_KINDS))

    if body.kind == "collect":
        items = [i.strip() for i in (body.items or []) if i and i.strip()]
        if not items:
            raise HTTPException(status_code=400, detail="collect 需要 items")
        unknown = [i for i in items if i not in COLLECT_ITEMS]
        if unknown:
            raise HTTPException(status_code=400,
                                detail="采集项不存在: %s（可用: %s）"
                                       % (", ".join(unknown), ", ".join(COLLECT_ITEMS)))
        return {"items": items}

    if body.kind == "plugin_reload":
        return {}

    # shell
    if body.argv:
        argv = list(body.argv)
    elif body.cmdline:
        if body.use_shell:
            # shell 模式原样交给 sh -c，不做 shlex 拆分（管道/重定向是有意保留的能力）
            argv = [body.cmdline]
        else:
            try:
                argv = shlex.split(body.cmdline)
            except ValueError as e:
                raise HTTPException(status_code=400, detail="命令行解析失败: %s" % e)
    else:
        raise HTTPException(status_code=400, detail="argv 或 cmdline 必填其一")
    if not argv:
        raise HTTPException(status_code=400, detail="命令不能为空")
    if body.use_shell:
        # 入库带标记，桥接据此还原 use_shell 字段；Agent 侧还有 KK_ALLOW_SHELL 二次开关
        return {"argv": argv, "use_shell": True}
    return argv


def _parse_argv(row: dict) -> dict:
    """argv 在库里是 JSON 文本；对外统一解析成数组/结构体（QR29-D.4）。

    此前只有单条详情解析、列表回原始文本，前端要同时适配两种形状。
    解析失败的历史脏数据原样保留字符串——前端 CommandRow.argv 的联合类型
    仍需容纳 string，不能收窄。
    """
    try:
        row["argv"] = json.loads(row["argv"] or "")
    except ValueError:
        pass
    return row


@router.post("/commands")
async def create_commands(body: CommandBody, request: Request, user: CurrentUser):
    store, bridge = request.app.state.store, request.app.state.bridge

    payload = _build_payload(body)
    # 与升级路径（agent_update.upgrade_hosts）同口径：strip + 去重 + 保持顺序——
    # 重复 pod 会建两条重复命令、执行两遍（QR-S47）；纯空白项按缺失处理。
    pods = list(dict.fromkeys(p.strip() for p in (body.pods or []) if p and p.strip()))
    if not pods:
        raise HTTPException(status_code=400, detail="目标容器不能为空")
    if bridge is None:
        raise HTTPException(status_code=503, detail="服务端未配置 KK_MQTT_URL，命令通道不可用")

    # 先一次查全量校验存在性，再批量建、逐条发布：
    # 避免「部分已下发、部分 404」造成状态撕裂，也避免 N 次单查（500 台一次点击）
    missing = sorted(set(pods) - await store.containers_exist(pods))
    if missing:
        raise HTTPException(status_code=404, detail="容器不存在: %s" % ", ".join(missing))

    timeout = clamp(body.timeout, 1, 600)
    # 黑名单只约束真正会执行命令的形态；collect/plugin_reload 不经 shell
    argv_for_check = payload.get("argv") if isinstance(payload, dict) else payload
    # use_shell 形态下 argv[0] 是整条命令串，必须按 shell 语义切分后再校验，
    # 否则 basename(argv[0]) 取不到程序名，结构校验整体失效（代码审查 P0-1）
    use_shell = isinstance(payload, dict) and bool(payload.get("use_shell"))
    if body.kind == "shell" and CommandBlacklist.is_blacklisted(argv_for_check,
                                               request.app.state.cmd_blacklist,
                                               use_shell=use_shell):
        await store.add_audit(user, "command_blocked", {"argv": argv_for_check, "pods": pods})
        raise HTTPException(status_code=400, detail="命令命中黑名单，已被拒绝并记录审计")

    ids, batch_id = await store.create_commands_batch(
        pods, body.kind, payload, timeout, user)
    # 发布所需字段（id/pod/kind/argv/timeout）在建行时已全部具备，就地组装成 dict
    # 下发即可——回查数据库是 500 次单查换 0 收益（P1-1）。dispatch_command 只做
    # row["..."] 取值，dict 与 Row 同样兼容，无需改桥接。
    argv_json = json.dumps(payload, ensure_ascii=False)
    created = []
    sent_ids = []
    queued_ids = []
    # 下行通道一次请求内取一次即可（QR1128-S5）：500 台循环里逐次 new
    # RoutingDownlink 是纯浪费；「不缓存」纪律针对的是跨请求/夹具换 bridge。
    downlink = RoutingDownlink.get_downlink(request)
    for cid, pod in zip(ids, pods):
        # QR1125：经 get_downlink 路由（SSE 连接在→直推；否则回落 bridge paho）。
        # dispatch_command 同步非阻塞（paho 入队 / SSE put_nowait），不是数据库调用
        sent = downlink.dispatch_command(
            {"id": cid, "pod": pod, "kind": body.kind,
             "argv": argv_json, "timeout": timeout})
        if sent:
            sent_ids.append(cid)
            created.append({"id": cid, "pod": pod, "status": "sent"})
        else:
            # QR1128-S11：下发失败转 DB queued 等重连补投（design-transport §5.2），
            # 不再留 pending 被 timeout+slack 误判超时——mark_command_queued 的
            # 写侧此前未接线，queued 机制（store/sweep/flush/前端词表）在生产是死功能。
            queued_ids.append(cid)
            created.append({"id": cid, "pod": pod, "status": "queued"})
    await store.mark_sent_batch(sent_ids)
    await store.mark_command_queued(queued_ids)
    await store.add_audit(user, "command_create",
                    {"kind": body.kind, "argv": payload, "pods": pods,
                     "batch_id": batch_id, "ids": [c["id"] for c in created]})
    return {"items": created, "batch_id": batch_id}


@router.get("/commands/batches")
async def list_batches(request: Request, limit: int = 20):
    """最近批次的状态分布：让「500 台一次点击」变成一个可核验的对象。

    必须在 /commands/{cid} 之前注册，否则 "batches" 会当成命令 id 被吃掉。
    """
    # QR-S47：limit 也要钳下限——负数切片给 list_batches 会变成「去掉最后 N 条」
    return {"items": await request.app.state.store.batch_summary(limit=clamp(limit, 1, 100))}


@router.get("/commands")
async def list_commands(request: Request, pod: str | None = None, limit: int = 100,
                        offset: int = 0, batch: str | None = None,
                        status: str | None = None, kind: str | None = None,
                        keyword: str | None = None):
    """命令列表：筛选全部下推到后端——前端过滤会让「导出」与「所见」不一致。

    响应只加 total/offset/limit 字段，`items` 结构不变，既有前端解析不受影响。
    """
    store = request.app.state.store
    limit = clamp(limit, 1, 500)
    off = offset_or_none(offset)
    items, total = await asyncio.gather(
        store.list_commands(pod=pod or None, limit=limit, offset=off,
                            batch=batch or None, status=status or None,
                            kind=kind or None, keyword=keyword or None),
        store.count_commands(pod=pod or None, batch=batch or None, status=status or None,
                             kind=kind or None, keyword=keyword or None))
    return {"items": [_parse_argv(it) for it in items],
            "total": total, "offset": offset, "limit": limit}


@router.get("/commands/{cid}")
async def get_command(cid: str, request: Request):
    row = await request.app.state.store.get_command(cid)
    if not row:
        raise HTTPException(status_code=404, detail="命令不存在")
    # 全量 out_b64 不进响应体：4MB 输出会撑出 5MB JSON。完整输出走 /out
    row["out_tail"] = _b64_tail(row.pop("out_b64", "") or "")
    return _parse_argv(row)


@router.get("/commands/{cid}/out")
async def get_command_out(cid: str, request: Request,
                          fmt: str = Query("text", alias="format")):
    """完整输出单独走这个接口：列表只给 out_tail，避免大字段拖慢轮询。

    查询键仍是 ?format=（前端契约），内部变量改名 fmt 避免遮蔽内建 format。
    """
    if fmt not in ("text", "base64"):
        raise HTTPException(status_code=400, detail="format 需为 text 或 base64")
    out = await request.app.state.store.command_output(cid, as_text=(fmt == "text"))
    if out is None:
        raise HTTPException(status_code=404, detail="命令不存在")
    if fmt == "base64":
        return {"id": cid, "format": "base64", "out": out}
    return PlainTextResponse(out)
