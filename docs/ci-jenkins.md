# Jenkins CI/CD 流水线说明

本文面向**搭建与维护这条流水线的人**（以及被它卡住时来排障的人）。
流水线定义在仓库根 [Jenkinsfile](../Jenkinsfile)；手工部署流程见[生产部署指南](deployment.md)，
两者用的是同一份 `docker/docker-compose.prod.yml` 与同一套 `KK_*` 配置。

> 一句话：**测试 → Agent 二进制 → 服务端镜像 → 镜像冒烟 → 推送 → 目标机部署 → 部署验证**，
> 每道关卡都复用仓库既有脚本，CI 里不另写一份构建逻辑。

## 1. 流水线全景

| # | Stage | 复用仓库里的什么 | 卡住的是什么问题 |
|---|---|---|---|
| ① | 检出与元信息 | — | 记录提交 SHA / 镜像 tag，后续每次部署可追溯到具体提交 |
| ② | 工具链自检 | — | 节点缺 docker/node/pnpm 时**立刻**说清缺什么，而不是跑到一半报 `command not found` |
| ③ | 后端测试 | `pytest agent/tests server/tests` | 起一个真 Broker，把 5 条集成用例从 **skipped** 变成**真跑**（见 §3） |
| ④ | Broker 端到端冒烟 | `scripts/mqtt_e2e.py` | 单测证不到的语义：retain 只落 status、LWT 触发、离线命令由 Broker 排队、大输出分块重组 |
| ⑤ | 前端构建与产物同步 | `pnpm exec eslint --max-warnings 0`（零豁免全域）+ `pnpm typecheck && pnpm build` | 产物同步进 `server/src/kk_server/web/`（镜像靠它带 UI），并检查**产物漂移**；lint 让格式漂移不再攒到无人看见（QR-2.2） |
| ⑥ | Agent 二进制 | `agent/build/build_binary.sh` | PyInstaller 单文件二进制，供镜像内置与冒烟使用 |
| ⑦ | 构建服务端镜像 | `docker/Dockerfile` + `docker/broker/Dockerfile` | 构建上下文是仓库根（uv workspace 锁在根），并打上 git 修订标签；②里已自建 kk-broker（生产镜像清单不含 eclipse-mosquitto） |
| ⑧ | 镜像部署冒烟 | `scripts/ci_smoke.sh` | **真起容器 + 真跑 Agent 二进制**走完整链路；跑不过就不许推送、不许部署 |
| ⑨ | 推送镜像 | — | 仅当配了 `IMAGE_REGISTRY`；production 额外推 `latest` |
| ⑩ | 部署 | `docker/docker-compose.prod.yml` | 目标机 `git reset --hard` 到本次提交 → `pull` → `up -d`；生产需人工确认 |
| ⑪ | 部署验证 | `GET /api/health`、`/api/login`、`/api/system/stats` | 断言「真起来了且连得上 Broker」，而不是「容器在跑」 |
| ⑫ | 离线包（可选） | `docker/offline/pack.sh` | 内网无网部署用，勾选 `PACK_OFFLINE` 才跑 |
| ⑬ | 真库 + 夜测（daily） | `scripts/db_smoke.py` + `scripts/loadtest.py`/`bench_agent.py` | PG/MySQL 真连建表扩列 + 500 连接压测 + Agent RSS 基线；默认仅 TimerTrigger 每日跑，调试打 `FORCE_NIGHTLY`，不随普通 push 跑 |

**⑧ 是这条流水线的价值核心**。只做「构建成功 + 容器起来了」的 CI 会漏掉本项目最容易坏的地方——
服务端起来了但连不上 Broker、Agent 上线了但自报 IP 不在白名单、命令发得出去但结果回不来。
`scripts/ci_smoke.sh` 把这条链路拆成一组 `check` 断言（Broker 就绪 → 健康/自检 → 登录 →
Agent 上线 → 心跳落库 → 命令下发/执行/回传 → 审计留痕），任何一条断了构建就红。

**⑬ 与阶段一~⑫ 刻意解耦**：真库建表扩列、500 连接压测、Agent RSS 基线都**耗时长且与部署无关**，
每次 push 都跑只会拖慢反馈。因此它只挂在 `TimerTrigger`（默认每日）上；调试时打 `FORCE_NIGHTLY=true`
可强制触发。它的失败**不阻断**①②③…⑫ 的发布链路——但会独立在每日报告中红出来，逼你修（见 §9）。

**⑤ 的 lint 是零豁免全域门禁**（QR-2.2 起步，QR-W10 收尾）。历史上 lint 不在任何门禁里，格式违规攒到 140 条
且无人发现（`audit/index.vue` 的表格缩进错位就是这么来的）；中间曾用「棘轮 + `LINT_DIRTY` 豁免清单」过渡，
存量脏文件逐页清完后豁免清单已删除——现在 `eslint --max-warnings 0` 护全域，任何新增违规直接红。
门禁刻意不带 `--fix`：CI 里改写工作区会污染紧随其后的产物漂移检查（同 §6.1 的「静默绿灯」一类问题），
也不要对全仓跑 `pnpm lint`（那是一条 `--fix` 链，会重写别人正在改的页面）。

## 2. 接入准备

### 2.1 构建节点要求

| 项 | 要求 | 说明 |
|---|---|---|
| Docker | ≥ 24，含 `docker compose` 插件 | 起 CI Broker、构建镜像、跑镜像冒烟 |
| git / curl | 任意新版 | — |
| python3 | ≥ 3.12 可选 | 有它就用它；没有时 uv 会自行取 3.12（`.python-version` 指定） |
| Node.js | `^20.19.0 \|\| >=22.13.0`（生产镜像清单为 node-20，`web/.nvmrc` 固定 v20.19.0） | 版本过低流水线直接拒绝，避免产出不可复现的产物 |
| pnpm | ≥ 9 | 缺则 `corepack enable && corepack prepare pnpm@9 --activate` |
| uv | 不需要预装 | 缺失时流水线经 pip 源自动装进 `$WORKSPACE/.ci-tools`，不写节点全局环境 |
| 出网 | pip / npm / apt / 容器仓库 | 首次构建需要（Broker 镜像构建期在 ubuntu 上 apt 装 mosquitto）；缓存（`.ci-cache`）在 workspace 内跨构建复用 |

节点标签由参数 `AGENT_LABEL` 指定（默认 `docker`）。

### 2.2 Jenkins 插件

只需常规几件：`workflow-aggregator`（Pipeline）、`git`、`credentials-binding`、
`timestamper`、`junit`。**不需要** SSH Agent 插件（流水线直接用凭据里的私钥文件）。

### 2.3 凭据（4 个，ID 必须一致）

| ID | 类型 | 内容 | 用途 |
|---|---|---|---|
| `kk-registry-creds` | Username with password | 镜像仓库账号 / 密码 | 推送镜像、目标机 `docker login` |
| `kk-deploy-ssh` | SSH Username with private key | 部署私钥（用户名由参数 `DEPLOY_USER` 给） | SSH 到目标机 |
| `kk-agent-ips` | Secret text | 部署目标机的 `KK_AGENT_IPS` 白名单（如 `10.0.0.0/24`） | 写入目标机 `.env` |
| `kk-admin-pass` | Secret text | 管理界面管理员强口令 | 写入目标机 `.env`；部署验证时登录 |

> 仓库是公开的，`.env` 严禁入库。流水线里凭据只经 **stdin** 落到目标机（`umask 077`），
> 不落 CI 工作区、不回显内容（注意：**不要**在 stage 里开 `set -x`，否则会把命令行打进日志）。

### 2.4 Job 配置

1. 新建 **Multibranch Pipeline**（或普通 Pipeline job + `Pipeline script from SCM`）；
2. SCM 指向本仓库，**Script Path = `Jenkinsfile`**（仓库根，默认即是）；
3. 触发方式二选一：仓库 Webhook（推荐）或 SCM 轮询；
4. 分支策略：`main` 走完整流程；其他分支建议只跑到 ⑧（把 `SKIP_DEPLOY` 默认勾上即可）。

### 2.5 部署目标机要求

| 项 | 要求 | 说明 |
|---|---|---|
| 仓库克隆 | `DEPLOY_DIR` 已是本仓库的克隆 | 流水线在其中 `git fetch` + `git reset --hard <SHA>`，保证 compose 文件与 `mosquitto.conf` 与本次提交一致 |
| Docker | ≥ 24 + compose 插件 | — |
| SSH | `DEPLOY_USER` 的公钥已加入目标机 `authorized_keys` | 支持首次连接 TOFU（`StrictHostKeyChecking=accept-new`） |
| 仓库登录 | 用镜像仓库时需能访问仓库 | 流水线会在目标机 `docker login` |
| 其他 | 见[部署指南](deployment.md) §1 与 §10 生产检查清单 | 8443 只对反代开放、1883 网络层受限等 |

> `git reset --hard` 会丢弃目标机仓库里的本地改动——**这是有意的**（部署目录不该手工改）。
> 未跟踪文件（含 `.env`）不受影响。

## 3. 为什么流水线要自己起一个 Broker

`server/tests/test_integration.py` 在没有 Broker 的环境会**整条 skip**（设计如此，保证本地无 Broker 时单测全绿）：

```
不可达时：全量 passed，仅 5 条集成用例 skipped
可达时  ：全量 passed（0 skipped）
```

也就是说，一个「跑通了 CI」但没起 Broker 的流水线，是**用 5 条 skipped 换来的假绿**——
而跳过的恰好是「Agent 上线 → 指标可见 → 批量下发 → 结果回传」这几条最该被守护的用例。

所以流水线在 ③④⑧ 三个阶段各起一次 Mosquitto（端口 `CI_MQTT_PORT`，默认 **18830**，
只绑 `127.0.0.1`，避免与节点上可能存在的开发 Broker 抢 1883），并在这些阶段结束时收掉。
集成用例读的是 `KK_IT_MQTT_URL`，流水线已自动设为 `mqtt://127.0.0.1:18830`。

**验收口径：③ 阶段必须 0 failed、0 skipped——出现 skipped 说明 Broker 没起来，是配置问题。**

## 4. 首次接入清单

1. 在节点上装齐 §2.1 的工具（`docker compose version`、`node -v`、`pnpm -v` 都能跑通）；
2. 建好 §2.3 的 4 个凭据；
3. 目标机 `git clone` 到 `DEPLOY_DIR`，并把 `kk-deploy-ssh` 对应公钥加入 `authorized_keys`；
4. **先只构建不部署**：跑一次，`SKIP_DEPLOY=true`。
   这一步会验证 ①~⑨ 全链路，并在 ⑧ 真起容器跑一遍；
5. 通过后再填 `DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_DIR` 跑正式部署；
6. 生产环境建议保持 `AUTO_APPROVE=false`，部署前点一次确认。

**首次跑 ⑤ 阶段若报「前端产物与仓库不一致」**：这是真实存在的静默问题（仓库把构建产物也提交了，
而同步动作是手工的）。按提示修正后提交即可：

```bash
cd web && pnpm install && pnpm build
rm -rf ../server/src/kk_server/web/* && cp -r dist/* ../server/src/kk_server/web/
git add server/src/kk_server/web && git commit -m "chore(web): 同步前端构建产物"
```

确属工具链差异（同内容不同哈希）而非内容漂移时，把 `STRICT_WEB_SYNC` 置 `false` 重跑，
但仍建议顺手把产物刷新为 CI 节点产出的版本，保证「本地构建 / CI 构建 / 仓库产物」三者一致。

## 5. 参数速查

| 参数 | 默认 | 说明 |
|---|---|---|
| `AGENT_LABEL` | `docker` | 构建节点标签 |
| `ENVIRONMENT` | `staging` | `production` 时额外推 `latest`，并要求人工确认 |
| `IMAGE_REGISTRY` | 空 | 留空 = 只构建不推送（此时部署改为目标机本地 `--build`） |
| `IMAGE_TAG` | 空 | 留空 = `sha-<短SHA>`；**回滚请用 `GIT_REF`，只改这一项会得到「新代码 + 旧标签」** |
| `GIT_REF` | 空 | **回滚开关**：检出到指定提交/分支/标签（须是 sha、分支名或标签名的字面量，不支持 `HEAD~2`）。留空 = 跟随 SCM 最新提交 |
| `DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_DIR` | 空 / `deploy` / `/opt/kontainkeeper` | 空 host = 不部署 |
| `DEPLOY_HEALTH_URL` | 空 | 留空 = `http://<DEPLOY_HOST>:8443`；走反代或 HTTPS 时填完整地址 |
| `ADMIN_USER` | `admin` | 部署验证登录用 |
| `TOPIC_PREFIX` | `kk/v1` | 写入目标机 `.env`，须与 Agent 一致 |
| `CI_MQTT_PORT` | `18830` | CI Broker 端口 |
| `SKIP_TESTS` | false | 跳过 ③④（仅应急；会跳过集成用例） |
| `SKIP_DEPLOY` | false | 只构建不部署（首次接入建议置 true） |
| `STRICT_WEB_SYNC` | true | 前端产物与仓库不一致时失败 |
| `AUTO_APPROVE` | false | 生产部署免人工确认 |
| `PACK_OFFLINE` | false | 额外打包离线镜像 tar（较慢，拉取全部基础镜像） |
| `FORCE_NIGHTLY` | false | 强制跑 ⑬ 真库 + 夜测（默认仅 `TimerTrigger` 每日触发，不随普通 push 跑） |
| `MY_IMAGE` | 空 | MySQL 真库冒烟镜像；生产镜像清单无 MySQL，留空即跳过 MySQL 真连（方言 SQL 仍有编译级用例），节点有镜像时可填如 `mysql:8` |

## 6. 排障

失败时按这个顺序看（`post.failure` 里也印了同一份提示）：

| 现象 | 看哪里 | 常见根因 |
|---|---|---|
| ③ 出现 skipped | `reports/pytest.log` | CI Broker 没起来（端口被占 / 镜像拉不到）；确认 `KK_IT_MQTT_URL` 与 `CI_MQTT_PORT` 一致 |
| ④ 失败 | `reports/mqtt_e2e.log` | Broker 可达但语义不对：retain/LWT/离线队列。多为协议改动未同步 |
| ⑤ 失败 | 构建日志 + `reports/web-sync-drift.txt` | 前端类型错误、`web/mock/` 缺失、或产物漂移（见 §4） |
| ⑥ 失败 | 构建日志 | PyInstaller 装不上（网络/venv）、paho 子模块未被收集 |
| ⑧ 失败 | `reports/image-smoke.log`（含容器日志尾部） | 镜像起不来、生产自检不过（口令/白名单）、Broker 连不上、命令链路断 |
| ⑨ 失败 | 构建日志 | 仓库凭据错、仓库地址不可达、tag 无推权 |
| ⑩ 失败 | 构建日志（SSH 输出） | 私钥不对、`DEPLOY_DIR` 不是克隆、目标机连不上仓库、白名单 env+DB 皆空（production 自检会拒绝启动，QR1124） |
| ⑪ 失败 | 构建日志 | 服务端没起来、Broker 未连上、口令与目标机 `.env` 不一致 |
| ⑬ 失败 | 构建日志 | PG 真连建表扩列失败（方言缺陷）；填了 `MY_IMAGE` 时 MySQL 同理 |
| ⑬ 失败 | `reports/loadtest.log` | 连接成功率 < 98%、或服务端 `agents_online` < 连接成功数（桥接漏收）——脚本现在返回 1，不再只打印 |
| ⑬ 失败 | `reports/bench_agent.log` | Agent 常驻 RSS ≥ 40MB、或有 Broker 却采不到内存（读不到=校验失明，同样红）|

两个容易踩的坑：

- **登录锁定**：同一用户名**或同一客户端 IP** 连续失败 5 次会锁 300 秒（两个维度
  分别计数）。⑪ 报登录失败时先确认凭据，别连着重跑 —— 尤其注意 Jenkins 节点与
  服务端之间若走了代理，源 IP 会退化为代理地址，等于「全局 5 次」，更容易互相连坐。
- **`KK_ENV=production` 自检**：目标机口令为默认 `admin123`，或白名单 **env `KK_AGENT_IPS` 与 DB 启用规则皆空**时，
  服务端会**直接拒绝启动**（fail-fast，QR1124：env 只是启动种子，DB 有启用规则即可放行）。⑩ 之后容器反复重启、⑪ 探活失败，多半是这个。

### 6.1 「静默绿灯」反例清单（本轮 ③/⑬ 门禁就是为堵这些洞）

绿灯不等于健康。历史上这条流水线有过几次「全绿但其实什么都没验」：

| 反例 | 为什么会假绿 | 现在的门禁 |
|---|---|---|
| 集成用例被 skip 却仍绿 | `pytest` 对 skipped 返回 0，`set -e` 抓不到 | ③ 解析 `reports/pytest.xml`，**`skipped != 0` 直接红**（有 Broker 就不该有 skip） |
| 整块测试文件被误删 | 用例从 340 掉到 180，仍 0 failed | ③ 断言 `tests >= 340`（下限，防误删），跌破即红 |
| 报告没产出 | junit `allowEmptyResults: true` 把「无文件」当通过 | 改 `false`；`reports/**` 归档在非 SKIP_TESTS 构建下 `allowEmptyArchive: false`（缺报告=红） |
| loadtest / bench 只打印不判 | 脚本恒 `exit 0`，「超标」只写在日志里 | `scripts/loadtest.py`、`scripts/bench_agent.py` 指标不达标即 `sys.exit(1)`；⑬ `set -euo pipefail` 让非零退出穿透 `| tee` 变红 |
| bench 连的是「默认端口」而不是 CI Broker | `bench_agent.py` 读 `KK_BENCH_MQTT`，默认 1883；⑬ 的 Broker 在 18830 → 每次都走「无 Broker，跳过」分支并返回 0 | ⑬ 显式注入 `KK_BENCH_MQTT="$CI_MQTT_URL"`，并在跑之前硬等 Broker 与 `/api/health` 就绪，不就绪直接 `exit 1` |
| 「有 Broker 却读不到内存」也算过 | bench 采样为空时旧实现静默 `return`（0） | 采样为空现在返回 1；只有「Broker 确实不可达」才允许跳过 |
| **⑬ 真库矩阵「配了却没跑成过」** | `db_smoke.py` 用随机库名隔离，却没有任何地方 `CREATE DATABASE`，账号也没这权限 → PG 报 `does not exist`、MySQL 报 `Access denied`，dialects 循环**从来没有通过**；而且「大字段路径」只写 4KB base64，连 TEXT 的 64KB 都没触到，即使跑通也没验到 LONGTEXT（QR-P10） | 直接用 `KK_DB_URL` 指向的库 + uuid 主机 id 隔离并自清理；输出改成 **266,660 字符分两帧往返**（MySQL 列型不是 LONGTEXT 就红）+ 同 seq 重投幂等断言。反向验证（真 MySQL 8.4，每轮先清 scratch 库）：`LONGTEXT→Text` / 幂等水位恒真 / `online=0` / 心跳不落库 —— **四条变异全红**，干净树三库全绿 |

门禁本身也会说谎，所以两条反向验证都要做过（本轮实跑结论）：

- **造一次全 skip**：把 `KK_IT_MQTT_URL` 指向空端口 → `pytest` 退出码仍是 0、`skipped=5`，
  ③ 的 XML 门禁返回 1。只盯 `pytest` 退出码的流水线在这一刻是绿的。
- **造一次假绿变真红**：把 `transport.py` 的 hb 临时改成 `retain=True` → R1 必须红。
  顺带暴露 e2e 自身的两个盲点，现已修：R1 原先靠「订阅窗口内收到的都是 retained」判定，
  而被测 Agent 每秒发实时 hb，窗口必然收到 → 随机红；现在按 `msg.retain` 判。
  另外 retained 是 **Broker 侧状态**，改坏一次就永久留在 Broker 上让后续每轮都误红，
  所以 `mqtt_e2e.py` 收尾会清掉本 PREFIX 下的 retained 帧。

> 应急回滚勾 `SKIP_TESTS` 时，③④ 整体不跑、归档允许为空——这是**唯一**被允许的「无报告」路径。

## 7. 回滚

**回滚 = 用 `GIT_REF` 重跑一次流水线，不是改 `IMAGE_TAG`。**

旧实现里 ① 恒 `checkout scm`（最新提交），`IMAGE_TAG` 只换标签不换代码，
于是「回滚」这件事在流水线里其实不可执行：填了旧标签，构建出来的仍是
「新代码 + 旧标签」的镜像，⑩ 又把目标机 `git reset --hard` 到新提交（QR-P3）。
现在 ① 可以把检出落到指定 ref，`GIT_SHA` / 自动标签 / 镜像的 OCI revision
标签 / ⑩ 的 `git reset` 全部派生自它 —— 一次重跑就把**代码、镜像、compose 配置**一起回退。

1. **找坐标**：Jenkins 构建列表里每条构建的描述现在是 `<短SHA> | <镜像标签> | <环境>`
   （① 写入），抄上一个成功构建的短 SHA 即可；也可 `git log --oneline -20`
   或 `docker images kontainkeeper-server` 反查。
2. **重跑并填 `GIT_REF=<那个短 SHA / 标签>`**，`IMAGE_TAG` **留空** ——
   它会自动等于 `sha-<该提交>`，与仓库里既有的那个镜像同名，推过的话 ⑨ 直接复用。
3. 其余参数与上次一致（`ENVIRONMENT` 别改）。回滚构建同样跑完整测试，
   **别为了快勾 `SKIP_TESTS`**：那是应急后门（§6.1 / QR-P8），省下的时间不多，
   代价是一次「没有任何验证的回滚」正上生产。
4. 按 ⑪ 探活确认；Agent 侧不需要动作（Agent 只升不降，见文末）。

参数守卫与失败口径：`GIT_REF` 只接受 sha / 分支 / 标签的字面量（首字符必须是字母或数字），
`HEAD~2`、`--help` 这类会被直接拒绝——避免流水线参数变成 git 选项注入面；
ref 解析不到提交时红在 ① 并打印 `GIT_REF 在本仓库解析不到提交：<ref>`，
而不是让 `checkout` 抛一句晦涩的 `not a valid object name`。

数据库侧无需动作：新增列由启动时 `_ensure_schema` 自动补，只增不减不删，
旧代码不读新列，回滚后遗留它们无害。但**别给大字段列写默认值**：MySQL 拒绝
`TEXT/LONGTEXT DEFAULT ''`（`1101`），`create_all` 与 `ALTER ADD COLUMN` 两条路
都会当场炸（QR-S30）——默认值放写入侧，DDL 里只写类型。

> 只回镜像、不动代码的应急做法（手工改 compose 的 `image:` 后 up）会留下
> 「代码回滚了、配置没回滚」的漂移，只在 Jenkins 本身不可用时止血，
> 事后必须按上面 1–4 正路重跑一次把三者对齐。

> 更彻底的「让全网 Agent 退回旧版」不在这条流水线的能力内——Agent 只升不降，
> 需上传版本号更高的包，详见[优化方案](archive/optimization-plan-2026-09-12.md) B6.6。

## 8. 本地等价命令（不依赖 Jenkins 也能跑同一套）

排障时用得上；也是验证流水线改动的最快方式：

```bash
# 0) 依赖
uv sync --all-packages

# 1) 后端测试（带真 Broker，期望 0 failed 0 skipped）
#    生产镜像清单不含 eclipse-mosquitto：Broker 用 ubuntu 基底自建（同 ② 的做法）
docker build -f docker/broker/Dockerfile -t kk-broker:latest .
docker run -d --name kk-ci-broker -p 127.0.0.1:18830:1883 \
  -v "$PWD/docker/mosquitto/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" kk-broker:latest
KK_IT_MQTT_URL=mqtt://127.0.0.1:18830 .venv/bin/python -m pytest agent/tests server/tests -q

# 2) Broker 语义冒烟
KK_MQTT_URL=mqtt://127.0.0.1:18830 .venv/bin/python scripts/mqtt_e2e.py

# 2b) 夜测等价（⑬：连接压测 + Agent RSS 基线，两者都退出码判定）
#     bench_agent 读 KK_BENCH_MQTT，不显式指到 18830 会走「跳过」返回 0
.venv/bin/python -m kk_server &          # KK_MQTT_URL 同上
.venv/bin/python scripts/loadtest.py 200 127.0.0.1 18830 8443
KK_BENCH_MQTT=mqtt://127.0.0.1:18830 .venv/bin/python scripts/bench_agent.py 15

# 3) 前端（pnpm build 已改跨平台，Windows cmd 与 Git Bash 同一条命令，见 QR-2.2）
cd web && pnpm install --frozen-lockfile && pnpm typecheck && pnpm build && cd ..
#    ⑤ 的 lint 现为零豁免全域门禁（`eslint --max-warnings 0`，见 Jenkinsfile ⑤ 段）；
#    本地复现门禁直接跑同一条命令即可。
rm -rf server/src/kk_server/web/* && cp -r web/dist/* server/src/kk_server/web/

# 4) Agent 二进制 + 服务端镜像
agent/build/build_binary.sh
docker build -f docker/Dockerfile -t kontainkeeper-server:local .

# 5) 镜像冒烟（会自己起 Broker 与服务端容器，跑完自动清理）
scripts/ci_smoke.sh kontainkeeper-server:local agent/dist/kk-agent
```

冒烟失败时脚本会打印三个容器的日志尾部；想保留现场供排查，加 `SMOKE_KEEP=1`。

## 9. 与优化方案的关系

[优化方案](archive/optimization-plan-2026-09-12.md) 的 **B5「CI 落地」** 原本按 GitHub Actions 规划
（真库 job + nightly 压测）。按当前决定改为 Jenkins，落地情况：

| B5 子项 | 状态 |
|---|---|
| 单测 job（含真 Broker，0 failed 0 skipped） | ✅ 已落地（③④） |
| 服务端镜像构建与部署 | ✅ 已落地（⑦⑩⑪）——**超出 B5 原范围，属本次新增** |
| 镜像级部署冒烟 | ✅ 新增（⑧，`scripts/ci_smoke.sh`） |
| 前端产物漂移检查 | ✅ 新增（⑤） |
| **真库 job**（PG/MySQL 真连建表扩列，见 ⑬） | ✅ 已落地（`scripts/db_smoke.py` + ⑬；PG 用生产镜像清单的 `postgres:18.6`，MySQL 因清单无对应镜像改为 `MY_IMAGE` 参数按需注入） |
| **nightly 压测**（500 连接 + Agent RSS 基线，见 ⑬） | ✅ 已落地（`scripts/loadtest.py` / `bench_agent.py`） |

> 真库与压测**已塞进同一条流水线**的 ⑬ 阶段，但用 `triggeredBy 'TimerTrigger'` 与 `FORCE_NIGHTLY`
> 与每日 push 解耦：普通提交跑 ①~⑫ 不碰它们，只有定时触发或手动勾选时才跑（见 §1、§5）。
> 这样既不拖慢单次交付反馈，又能每日暴露「编译得过、建不出表」一类的方言真实缺陷。

## 10. 本次配套改动的说明

| 文件 | 改动 | 为什么必须改 |
|---|---|---|
| `Jenkinsfile` | 新增 | 流水线定义 |
| `scripts/ci_smoke.sh` | 新增 | 镜像级部署冒烟；本地也能直接跑 |
| `docker/docker-compose.prod.yml` | 给 `kk-server` 加 `image: ${KK_SERVER_IMAGE:-kk-server:latest}` | 原文件只有 `build:`，**无法部署已推送到仓库的镜像**（`pull` 没有可拉的对象）。默认值与 `pack.sh` / offline compose 一致，手工部署行为不变 |
| `.env.example` | 补 `KK_SERVER_IMAGE` 注释 | 让运维能发现这个开关 |
| `.gitignore` | 忽略 `reports/`、`.ci-cache/`、`.ci-tools/`、离线镜像 tar | 前者是 CI 产物；后者是 `pack.sh` 的 GB 级产物，此前**未被忽略**（`git status` 噪音 + 误提交风险） |
