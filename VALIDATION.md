# Solo Pool 验证规范与结果

本文定义测试入口、覆盖范围、结果判定与生产验收边界。使用说明见 [README](README.md)，部署说明见 [Umbrel 指南](docs/DEPLOY-UMBREL.md)。

## 环境与运行入口

使用 Node.js 22。UI 测试需要 Chrome，完整验证需要 Bitcoin Core 31.1 和 Python 3.10+。可通过 `CHROME_BIN`、`BITCOIND_PATH`、`PYTHON_PATH` 指定程序。

```sh
npm ci
npm run check
npm run validate:production -- artifacts/release
npm run validate:production -- artifacts/release-strict --strict-mempool
npm run validate:production -- --list
```

每次运行使用独立输出目录。已有 `release-summary.json` 时拒绝覆盖。任一必要命令、证据或清理检查失败均返回非零。

- 日常入口执行前六阶段，无需 Core 或 Python。
- 完整入口执行全部十二阶段，共用一次已验证构建。
- 严格入口保留全部阶段，对大 mempool 执行逐笔内部深检，作为发布验收入口。

测试创建独立 loopback Core、钱包、端口、SQLite 和候选目录，只清理自身拥有的资源。测试期间应保持源码及构建不变。

## 十二阶段

| 阶段 | 内容与必要覆盖 |
| --- | --- |
| `safety` | 生产依赖审计、部署配置、输入配置及验证门禁；缺案、错误模式、时间窗、指纹或不完整证据均拒绝 |
| `build` | 共享包、服务端、UI 各构建一次；生产代码和测试代码类型检查、Angular 模板检查 |
| `regression` | 共享契约、后端与 HTTP API；真实 SQLite、统计、UTC、schema/index、鉴权与协议状态机 |
| `ui` | ChromeHeadless；路由、服务、组件、分页、时间、连接提示和 P2P 菜单 |
| `smoke` | 编译后完整进程与受控 RPC；数据库创建、静态资源/API、管理鉴权、真实 TCP Stratum、候选与去重 |
| `backpressure` | 暂停读取与正常矿工的真实 TCP；单 pending、clean 继承、协议顺序、最新模板交付及清理 |
| `all` | 真实双 Core、见证交易、全额奖励、未知父块落盘重建、GBT 唤醒及原链/替代链 hashblock |
| `extranonce` | 18 个宽度/提交案例及 16 个低高度案例，34 块最终活跃链复核 |
| `p2p-fast` | 真实 P2P/ZMQ 八案，包含握手、头、重启前后通知、重连、fast 组合及取消 |
| `encoding` | 独立 Python 的 CompactSize、BIP34、交易/区块 framing、txid/wtxid 与损坏负例 |
| `independent-miner` | 标准库矿工通过公开 TCP 出六块，独立验证字节、PoW、Merkle、见证承诺、收益及最终链 |
| `production` | 真实 Core 十四案，包含成熟花费、重组、错链、存储故障、强杀恢复、cookie、16 矿工、10k/20k GBT 及真实大 mempool |

## 主网关键回归边界

- 收益：单矿工地址获得补贴与全部费用；覆盖四种主网收款脚本、见证承诺、实际 coinbase 成熟签名花费和独立节点广播。
- 编码：BIP34 小高度与符号扩展、UTF-8/脚本长度、完整 extranonce 字节、Merkle 路径、block weight、序列化与 nonce/version/ntime 边界。
- 工作分配：任务所有权、重复 share、clean 后重复、迟到/未知任务、旧任务原难度、网络候选低于 share 难度时优先接管。
- 版本：GBT 必需位不可滚动、mask 更新顺序、越界位拒绝。BIP310 `min-bit-count` 为诊断信息，位数不足允许降级并保持连接。
- VarDiff：完整窗口、burst、平滑、上下限、上下调步长、pending 只在下一公开模板生效及连接隔离。
- 提交：耐久接管、fsync/rename/unlink 故障、幂等、未知父块重试、RPC 超时/拒绝、重启恢复和有界关闭。
- RPC/链：链与 genesis 检查、IBD、坏 GBT 撤回就绪、乱序响应、cookie 轮换、Core 重启、重组/成熟/侧链状态。
- P2P：认证、节点持久化、地址过滤、畸形帧、握手/取消、慢 RPC 隔离、推测任务期限、权威模板回退和重复公告。

Extranonce 采用 `[1,4,8] × [1,4,8] × 普通/BIP310` 共 18 案，提交高度为 102–116、128、149、150。每案包含真实 witness 交易、3,300 sat 费用、Core 回执、clean 后去重；另有高度 1–16 的守卫。Core 补齐中间高度，补块不计为矩阵案例。生产支持 1–8 字节，代表集合不声明穷举全部宽度。

## 大 mempool 与严格模式

快速模式仅对测试拥有的大 mempool 主节点使用 `-checkmempool=0`，其余小型场景保持 regtest 深检。该参数不写入生产 Core 配置、容器或矿池 `.env`。

Core 的 `CTxMemPool::check()` 在比率为 0 时跳过内部图/花费/费用一致性断言及输入重检；正常接收的输入、政策/共识脚本和区块验证仍执行。快速与严格覆盖不能视为完全等价，严格模式用于检查大集合内部状态。

两种模式共同执行：

1. 真实发送坏签名、超额花费和已花费输入；预检及 `sendrawtransaction` 均拒绝，错误码/原因符合预期，mempool 不增加。本地夹具异常属于失败。
2. 10,001 笔独立 witness 交易经 Stratum/BIP310、耐久队列形成 10,002 交易块，逐 txid 检查，奖励、PoW、Merkle/见证承诺、最终链和 pending/failed/mempool 全归零。
3. 独立 Core 显式 `checkmempool=1`、`checkblockindex=1`，导入 107 个父块，拒绝错误 Merkle 根、超额 coinbase 和错误见证承诺 proposal。
4. 独立节点实际接收完整有效大块，验证原始字节、活跃链、`verifychain 4 0`，并比较两节点 UTXO MuHash/数量/总额。

独立验块不替代逐笔入池深检。`--strict-mempool` 将主节点也设为 1，保持全部 10,001 笔交易、负例及独立验证。PR 使用快速模式，手动、定时和 GHCR 发布使用严格模式。

## 证据与发布判定

总结果 `release-summary.json` 记录 profile、严格模式、阶段、耗时、错误和源码/构建指纹。矩阵、P2P、Python 及生产 JSON 是证据附件，日志和缓存不纳入源代码分发。

生产证据使用 schema 3，逐案验证奖励/成熟花费、错链拒绝、故障恢复、所有权和压力结果；大块必须同时包含实际模式、交易集合摘要、六类负例、独立节点接收及链状态。案例名或 `passed` 标签本身不足以通过。

GitHub 的镜像发布依赖严格验证工作流。部署静态检查验证依赖关系和严格参数；工作流执行状态以对应 GitHub Actions 结果为准。

## 验证记录

验证日期：2026-11-27（UTC+08:00）。环境为 Windows x64、Node.js 22.22.2、Bitcoin Core 31.1.0、Python 3.10.11 和 ChromeHeadless 142。

| 检查 | 结果 |
| --- | --- |
| 完整严格入口 | `profile=production`、`strictMempool=true`，12/12 阶段通过，587.37 秒 |
| 生产依赖审计 | 0 告警；部署配置静态检查通过 |
| 配置、证据门禁及诊断工具测试 | 55/55 通过，无跳过 |
| 共享契约 | 5/5 通过 |
| 后端与 HTTP API | 30 套件、566/566 通过 |
| ChromeHeadless UI | 26/26 通过 |
| 进程、TCP 背压及双 Core | smoke、慢读/正常矿工、完整区块与链切换检查通过 |
| Extranonce | 18/18 宽度案例及 16/16 低高度案例通过，最终活跃链复核通过 |
| P2P/ZMQ | 8/8 通过 |
| 独立 Python | 编码 6/6；普通/BIP310 各三块，共六块，字节与最终链检查通过 |
| 严格生产/压力验证 | 14/14 通过，396.76 秒；临时进程及数据清理完成 |
| 真实大 mempool | 主节点与独立节点均显式 `checkmempool=1`；10,001 笔交易形成 10,002 交易块，两节点接收及最终链检查通过 |
| 大块证据 | 六类负例被拒绝；完整块 SHA256、UTXO MuHash/数量/总额一致，`verifychain 4 0=true`，pending/failed/mempool 均为 0 |
| 区块头诊断工具 | 198 项正确性检查通过；0/500/2,000 笔合成交易的构造与候选组装均完成单轮计时 |
| GC 诊断工具 | 240 次 header、60 次 notify、3 次完整候选与 210 次返回缓冲区生命周期检查通过；fanout/share/blocked 单轮运行通过 |

严格入口在构建后及全部验证结束时核对相同的源码与构建身份：

| 指纹范围 | 文件数 | SHA256 |
| --- | ---: | --- |
| 受验证的源码、测试、脚本与构建配置 | 202 | `ba6d66140ed6d869ef25c31978ed4019ecbfbf24653a8bf7834805b5e74dd44d` |
| 服务端、共享包及 UI 编译输出 | 199 | `af32a103be38afa363dad2e819cb7eee427da0e5097cd048d5ae33e9a240506b` |

指纹范围由 `scripts/regtest.cjs` 的 `captureProvenance()` 定义；说明文档和本机私有配置不计入该源码指纹。机器可读回执、日志和编译输出作为本地证据保存，不随源码上传；复现时由验证入口生成。

该记录为所列环境的本地验证，未执行 Docker 镜像构建、GitHub Actions、真实 ASIC 或实际主网验收。诊断工具的短时计时不作为生产性能承诺。

仓库发布配置：源码分支为 `dev`，Umbrel 镜像示例为 `ghcr.io/user/solopool:latest`（部署时替换 `user`）。该 Compose 配置通过 `node scripts/check-deployment.cjs` 静态检查；运行时源码、测试与脚本已按完整严格验证回执逐文件核对。

## 诊断工具

```sh
npm run build:server
npm run benchmark:headers -- --rounds 3 --iterations 1000
npm run benchmark:gc -- --scenario correctness --verify-only
npm run test:backpressure
```

区块头基准测量当前代码的 header 构造和候选组装。GC 基准默认测量本项目的 fanout、share 和阻塞写；可选 `--reference-root <目录>` 指定显式参考项目。诊断只使用提供的源码及编译产物，运行前核对两者一致，不依赖 Git 历史。

合成交易、短时 CPU/GC 计时、内存快照和受控 socket 不构成实际矿机容量、p99 延迟或长期稳定性承诺。

## 生产验收边界

部署机器仍需验证 Linux/目标架构的原生模块、非 root 权限、挂载、健康检查与信号停机，真实 ASIC/BIP310、48–72 小时持续负载、慢读/洪泛、备份恢复、磁盘满/断电和公网 fast 行为。

SQLite 使用 `synchronize: true`，数据库升级需备份和恢复演练。受控主网策略与 regtest wire/验块、历史主网头，不等同于实际主网出块或公网长期验收。

Core 行为依据为 31.1 的 `src/txmempool.cpp`、`src/validation.cpp`、`src/node/mempool_args.cpp`；版本滚动语义依据 BIP310。
