# Solo Pool

Solo Pool 是自托管的 Bitcoin 单人挖矿服务。一个 Node.js 进程同时提供 Stratum V1、HTTP API 和 React/Vite 仪表盘，支持矿工、worker、session 统计、算力图表、历史出块与可选 P2P 节点管理。

## 项目结构

```text
src/                 NestJS、Stratum、Bitcoin Core RPC/P2P 与持久化
ui/                  React/Vite 仪表盘
packages/shared/     API 契约、路由与地址校验
test/                集成测试、验证门禁与测试夹具
scripts/             构建、验证、诊断与部署检查
docs/                部署指南
VALIDATION.md        测试体系、验证结果与生产边界
```

## 运行要求

- Node.js 26.13.1 / npm 12.2.3
- 已同步且启用 `getblocktemplate` 的 Bitcoin Core。
- SQLite 和 ZeroMQ 使用原生模块；缺少预编译包的平台需要 Python、C/C++ 工具链与 CMake。

```sh
npm ci
```

复制 `.env.example` 为 `.env`，填写 Bitcoin RPC 设置，然后构建启动：

```sh
cp .env.example .env
npm run build
npm run start:prod
```


## Bitcoin Core 与矿机连接

节点配置示例：

```ini
server=1
rpcuser=专用RPC用户
rpcpassword=独立强密码
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
zmqpubhashblock=tcp://127.0.0.1:3000
```

RPC 使用受控网络和专用凭据，亦可通过 `BITCOIN_RPC_COOKIEFILE` 使用 cookie 认证。长轮询负责完整模板和 mempool 更新；可选 ZMQ 仅订阅 `hashblock`。固定 P2P 节点通过 `BITCOIN_P2P_FAST_PEER` 设置。

Core 短暂不可用时，就绪检查立即返回失败；已验证的任务和矿机连接默认保留 30 秒，期间发现的候选先耐久落盘，Core 恢复后自动提交。`BITCOIN_RPC_FAILURE_GRACE_MS` 可设为 0–120000 毫秒，0 表示立即撤回任务。连续故障不会延长期限，只有新验证通过的模板才会清除故障；错链、genesis 不符、IBD 或无效模板会立即撤回任务。

仪表盘与 API 默认位于 `http://127.0.0.1:3334`，API 前缀为 `/api`。矿机连接 `stratum+tcp://你的主机:3333`，用户名为 `你的Bitcoin地址.矿机名称`，密码可填 `x`。

首页地址校验依据服务端配置的网络。

### 首页矿机连接地址展示

使用独立配置 `STRATUM_PUBLIC_URL` 控制首页连接提示。未设置、空字符串或只有空白时隐藏；填写后展示指定的完整地址，不会从 `STRATUM_HOST` 或浏览器当前域名自动生成。

原生 Node.js 和普通 Docker 部署在项目根目录 `.env` 中填写：

```dotenv
STRATUM_HOST=0.0.0.0
STRATUM_PUBLIC_URL=stratum+tcp://mine.example.com:3333
```

`STRATUM_HOST` 只控制服务监听；`STRATUM_PUBLIC_URL` 只控制展示，包含矿机实际可达的域名/IP 和外部端口。IPv6 示例为 `stratum+tcp://[2001:db8::1]:3333`。如果外部 `4333` 映射到容器 `3333`，展示地址应填写 `:4333`，无需修改容器监听端口。

展示设置不会配置 DNS、端口映射或访问权限；隐藏提示也不会关闭 Stratum 服务。普通 Docker 仍需按实际访问范围设置 `STRATUM_BIND`。修改后，原生部署重启进程；普通 Docker 执行 `docker compose up -d --force-recreate`。Umbrel 请修改实际挂载的 `config.json`，步骤见[部署指南](docs/DEPLOY-UMBREL.md#首页矿机连接地址展示)。

## 收益、任务与数据

完整区块奖励支付给找到区块的矿工地址，包括补贴和交易费用，保留 SegWit 见证承诺。本程序不保存矿工私钥，不维护集中余额或代付队列。

普通 share 使用 coinbase、Merkle 分支和 80 字节区块头验证；网络目标候选经持久化队列提交，支持重试和重启恢复。数据库及 `BLOCK_SUBMIT_DATA_DIR` 应使用持久化存储。

全局和每连接通知保留最新待发任务并继承 clean 标记。VarDiff 决策在下一公开模板生效，旧任务按其分配难度验证。Extranonce1/2 分别支持 1–8 字节。

同一公开模板使用统一的 `job_id` 下发给所有矿机，份额按连接和 `job_id` 联合查找，分别保留收款地址、难度和版本掩码快照。同模板、同收款地址及相同 Coinbase 配置共享只读 Coinbase 和通知公共数据；每个连接仍使用独立的 extranonce1。

时间按 UTC 存储并由 API 输出 ISO 8601 `Z`。Found Blocks 展示最近 100 条并分页，完整历史记录保存在数据库。

## P2P 管理

设置私有 `p2p_fast_peer_uuid` 或 `P2P_FAST_PEER_UUID` 后，访问 `http://你的主机:3334/你的UUID` 建立管理会话。留空时关闭管理入口和自动发现。管理状态保存在数据库附近；主网支持自动发现，测试网络支持固定节点。

可通过 `P2P_FAST_DATA_DIR` 显式指定 P2P 数据目录；未设置或为空时默认使用 `DATABASE_PATH` 所在目录。状态以 JSON 文件保存，Umbrel 默认与 SQLite 数据库共同保存在 `/app/DB` 数据卷中，无需另建 P2P 数据库或手动创建状态文件。UUID 留空不影响 `BITCOIN_P2P_FAST_PEER` 指定的固定节点连接。字段示例和文件用途见[部署指南](docs/DEPLOY-UMBREL.md#p2p-数据目录与持久化)。

快速 peer 收到区块头后可生成有时限的推测任务，保留 PoW、目标、链、时间和版本保护，完整共识由 Core 验证。详细行为与边界见 [VALIDATION.md](VALIDATION.md)。

## 运行日志

`LOG_LEVEL` 是可选配置，未配置或留空时默认使用 `info`，不影响正常日志输出，已有配置文件无需补加 `LOG_LEVEL=info`。支持 `debug`、`info`、`warn`、`error`，不区分大小写；无效值会阻止启动。

`info` 使用简洁的 `new block` / `template update` 日志，显示与矿机通知一致的 `job_id`、来源、高度、交易数、奖励（sat）、nbits 和 clean 标记；新链尖另带 `hash`，P2P 来源另带 `peer`。`ZMQ block notification received` 中的哈希采用与 Core 一致的显示顺序。`info` 还显示 Share 拒绝原因和区块提交结果；`debug` 增加 P2P 连接、握手、会话失败、节点移除、发现完成、难度调整、逐矿机 `job_sent` 和成功 Share 信息。`peer_session_failed` 也仅在 debug 显示。`warn` 仅显示警告和错误，`error` 仅显示错误。

原生部署和普通 Docker 可在 `.env` 中设置 `LOG_LEVEL=debug`；Umbrel 可在挂载的 `config.json` 中设置 `"LOG_LEVEL": "debug"`。修改后重启进程或重新创建容器，环境变量优先于 JSON 配置。日志使用有界队列异步写出，同一连接重复的 Share 拒绝日志限频；info 下可用统一的 `job_id` 关联公共作业和 Share 拒绝，debug 下可进一步通过 `job_sent.connection_id` 定位连接。时间戳保持真实毫秒精度。

运行 `npm run test:regtest:shared-jobs` 可针对共享作业执行真实 Bitcoin Core 验证，使用独立临时数据目录和随机本地端口；结果写入 `artifacts/shared-jobs-regtest.json`。覆盖同编号连接隔离、历史难度、Coinbase 收款、BIP310、断开及重复份额、Core 接收候选和 ZMQ 日志哈希。

## Docker 与 Umbrel

本地构建运行：

```sh
docker compose up -d --build
docker compose logs -f
```

本地 Compose 默认绑定宿主 loopback，按需设置 `WEB_BIND` 与 `STRATUM_BIND`。数据卷保存数据库、节点状态与候选记录。HTTPS 可在可信代理终止；CORS 仅向显式配置的来源开放。

GitHub Actions 的 **Build And Push GHCR Image** 支持 `main` 分支推送、稳定版本标签发布及手动运行，直接构建并推送 `linux/amd64` 镜像；完整生产验证由独立的 **Real Bitcoin Core regtest** 工作流执行。镜像名称根据仓库路径生成。Umbrel 模板使用示例地址 `ghcr.io/user/solopool-github:latest`；部署时将 `user` 替换为实际发布账号或组织，镜像路径应与实际 GitHub 仓库路径一致。

Umbrel 的配置、网络、权限和数据管理见 [部署指南](docs/DEPLOY-UMBREL.md)。

## 测试与验证

```sh
npm run check
npm run validate:production
npm run validate:production -- --strict-mempool
npm run test:regtest:shared-jobs
```

日常检查为六阶段；完整验证为十二阶段，需 Chrome、Bitcoin Core 和 Python 3.10+。使用 `CHROME_BIN`、`BITCOIND_PATH`、`PYTHON_PATH` 指定程序。发布使用严格模式。

测试范围、最新工作树状态、历史验收记录、复现命令和生产边界统一维护在 [VALIDATION.md](VALIDATION.md)。验证文档按源码/构建指纹区分不同轮次，单阶段复验不标记成完整入口重跑。生成结果位于 Git 忽略的 `artifacts/`，不属于源代码分发内容。

## 许可证

仓库许可证见 [LICENSE.txt](LICENSE.txt)。源码和依赖中的版权、许可声明保持有效。分发前应核实源码、字体、图标、主题及依赖的授权；仓库尚未提供完整的第三方授权清单。
