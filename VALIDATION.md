# Solo Pool 验证规范与结果

本文定义测试入口、覆盖范围、结果判定与生产验收边界。使用说明见 [README](README.md)，部署说明见 [Umbrel 指南](docs/DEPLOY-UMBREL.md)。

## 环境与运行入口

项目验收使用 Node.js 26.13.1 和 npm 12.2.3。UI 测试需要 Chrome，完整验证需要 Bitcoin Core regtest 和 Python 3.10+。可通过 `CHROME_BIN`、`BITCOIND_PATH`、`PYTHON_PATH` 指定程序。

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
| `safety` | Biome lint、生产依赖审计、部署配置、输入配置及验证门禁；缺案、错误模式、时间窗、指纹或不完整证据均拒绝 |
| `build` | 共享包、服务端、React/Vite UI 各构建一次；生产代码和测试代码类型检查 |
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
- RPC/链：短暂故障立即撤回就绪、固定任务保留期限与自动恢复；致命链/模板错误立即撤回任务，旧验证/响应不能越过撤回；cookie 轮换、同一矿机连接跨 Core 停机、停机候选落盘后自动提交和恢复后旧 share 去重。
- 模板内存：按完整交易字节共享解析对象，保留 witness 差异；覆盖引用回滚、最后持有者释放、周期/数量回收、当前任务长期保留、撤回及停机清理，以及多矿机候选和旧任务快照一致性。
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

独立验块不替代逐笔入池深检。`--strict-mempool` 将主节点也设为 1，保持全部 10,001 笔交易、负例及独立验证。PR 验证使用快速模式，手动与定时验证使用严格模式；GHCR 镜像发布独立运行。

## 证据与发布判定

总结果 `release-summary.json` 记录 profile、严格模式、阶段、耗时、错误和源码/构建指纹。矩阵、P2P、Python 及生产 JSON 是证据附件，日志和缓存不纳入源代码分发。

生产证据使用 schema 3，逐案验证奖励/成熟花费、错链拒绝、故障恢复、所有权和压力结果；大块必须同时包含实际模式、交易集合摘要、六类负例、独立节点接收及链状态。案例名或 `passed` 标签本身不足以通过。

GitHub 的镜像发布与严格验证使用独立工作流，镜像发布没有对 regtest 工作流设置依赖。部署静态检查验证该独立发布约定及验证工作流的严格参数；工作流执行状态以对应 GitHub Actions 结果为准。

## 最新工作树快照状态（2026-11-27）

本次快照汇总统一公开 job_id、按连接隔离的历史作业分配、Coinbase/通知只读缓存、简洁作业及 ZMQ 日志、RPC 故障恢复与旧请求保护、模板交易共享回收、share 解析快路径、Vite 静态缓存和基准工具兼容性修改。

验证结果采用“保留已完成的 11 阶段结果 + 修正夹具后的 production 独立复验”，并非重新执行一次完整的十二阶段入口。原组合运行时间为 2026-11-27T14:50:45.263Z–14:54:40.195Z：前 11 阶段通过，production 因旧的全局唯一作业编号假设而出现 `23 !== 21`。原失败回执保留在 `artifacts/main-snapshot-2026-11-27/retained-11-stages/release-summary.json`，未改写其失败状态。

本次只调整生产 regtest 夹具：先确认 16 个原连接共享公开编号，再由晚加入连接验证未获下发的历史编号返回 21。该次修正没有修改生产实现。修正后于 2026-11-27T15:03:16.328Z–15:09:09.869Z 单独运行 `production-audit.cjs --stress --strict-mempool`，14/14 通过、0 个发现项、清理完成，并通过严格生产证据校验。

| 检查 | 最新结果与范围 |
| --- | --- |
| 本地 lint、服务端与测试构建 | 通过，编译输出与保留阶段的生产构建一致 |
| 后端与 HTTP API | 693/693 通过，51 suites；本地复核日志 `artifacts/main-snapshot-2026-11-27/unit-tests.log` |
| 配置、诊断工具与证据门禁 | 保留已通过的 safety 阶段，67/67 |
| UI、smoke、背压 | 保留已通过阶段；UI 26/26，smoke 和背压检查通过 |
| 真实 Core 基础与 extranonce 矩阵 | 保留已通过阶段；18/18 矩阵、16/16 低高度，34 个测试区块最终活动链核对通过 |
| P2P、独立编码和矿工 | 保留已通过阶段；P2P 8/8、独立编码 6/6、独立 Python 矿工 6 块活动链验证通过 |
| 严格生产复验 | 14/14；16 矿机共享编号、真实 10,001 笔 mempool 交易、独立节点验块、verifychain 和 UTXO 核对通过 |

原组合运行源码指纹为 `90decd460c577a503b6255d949e8444dd24d8bffe530958d274e9df5ec46a393`。当前源码共 174 个文件，指纹为 `cd4701905b86c2d01b5f7be9d93c215a791728d19c9e2f5094e808bc14cc7829`，差异仅为 `scripts/production-audit.cjs` 的夹具修正；两次生产构建指纹均为 `8aa4efcf66cae5fc9b58efeaa30e1f12fdceb981709f7f94ffa8ef67eaf2e1b9`（195 个文件）。本验证文档不在该指纹范围内。

本地汇总为 `artifacts/main-snapshot-2026-11-27/snapshot-validation-summary.json`，独立生产回执为同目录的 `production.json`；其余保留证据位于 `retained-11-stages/`。这些文件按 `.gitignore` 保留在本地，不随代码快照公开分发。以下各节是不同历史指纹的验收记录，不应替代本节的最新状态。

## RPC 与模板内存优化验证记录（历史构建）

验证日期：2026-11-27。环境为 Windows x64、Node.js 26.13.1、npm 12.2.3 和 Python 3.10.11。实际使用 Bitcoin Core 31.1.0，RPC 版本为 `/Satoshi:31.1.0/`，守护进程二进制 SHA256 为 `f7f942cf00b3a019edf1a930ba5f3c02f61ac0f5100b1b6155d546e5b35d2503`。

下列历史验收覆盖 RPC 故障分级、固定恢复期限、旧请求竞态及模板交易共享与回收，同时复核 share 校验快路径和 Vite 静态资源缓存。该次严格入口从头执行全部十二阶段，共用一次构建，所有阶段和严格证据门禁均通过；结果仅适用于本节记录的历史指纹。

| 检查 | 结果 |
| --- | --- |
| 完整严格验收 | `profile=production`、`strictMempool=true`，12/12 阶段通过，耗时 503.428 秒；前六个离线阶段合计 47.010 秒 |
| 生产依赖与部署 | 204 个依赖版本无违规；生产依赖 0 项漏洞；2 个 Compose、1 个 GHCR 工作流、12 个 Docker COPY 输入静态检查通过 |
| 配置、证据门禁及诊断工具测试 | 65/65 通过，无跳过 |
| 后端与 HTTP API | 49 个 suite、673/673 通过，0 失败、0 跳过；共享包另有 6/6 通过 |
| RPC 恢复 | 瞬时错误立即返回未就绪，固定期限内保留旧任务；致命错误和期限到达撤回任务；chain/genesis 校验及恢复响应竞态均有回归 |
| 真实 Core 停机 | 同一条矿机 TCP 连接跨短暂停机；候选在停机期间先落盘确认，Core 与 cookie 恢复后自动提交、队列清空；旧 share 重提返回 22，原连接继续新任务出块 |
| 模板交易共享 | 相同字节只解析一次，witness/输出变化保持隔离；引用回滚、旧 lease、周期回收、256 模板上限、撤回与关闭均覆盖；当前任务超过五分钟保留，多矿机及旧候选字节/见证承诺一致 |
| Chrome UI | 26/26 通过；同一 Nest/Fastify 服务端口访问真实 API 路由 |
| 完整进程与背压 | smoke 和真实 TCP 背压检查通过；实际 Vite JS/CSS 的 immutable 缓存、identity/Brotli/gzip 内容一致性通过 |
| Extranonce | 18/18 个提交宽度案例及 16/16 个低高度案例通过，34 个区块完成最终活跃链复核 |
| P2P/ZMQ 与独立验证 | P2P/ZMQ 8/8；独立编码 6/6；独立矿工六块完成字节、PoW、Merkle、见证承诺及最终链检查 |
| 严格生产/压力验证 | 14/14 通过，0 个发现项；主 Core `checkmempool=1`，10,001 笔真实 mempool 交易形成含 coinbase 共 10,002 笔交易的区块；独立 Core 接收、`verifychain 4 0`、区块字节及 UTXO MuHash/数量/金额一致，候选队列、mempool 与临时资源清理完成 |
| lint、类型与构建 | Biome 检查 106 个文件，零诊断；共享包、服务端、UI 类型检查及生产/测试构建通过 |

最终验收时间窗为 `2026-11-27T14:18:40.128Z` 至 `2026-11-27T14:27:03.556Z`，均为 UTC。证据保留在 `artifacts/rpc-template-optimization-2026-11-27T14-06-49-495Z/strict-final/`：总回执为 `release-summary.json`，附件包含 `extranonce.json`、`p2p.json`、`independent/python-live-summary.json`、`production.json` 及全部阶段日志。

首轮严格运行的失败回执保留在同级 `strict/release-summary.json`：新增服务级回收计时器使六个队列测试的全局计数断言失效。修正测试以区分服务计时器，并增加服务关闭后计时器归零检查；最终验收重新执行了全部十二阶段。

该次回执中的源码及构建指纹从构建后至验收结束保持一致；本验证文档不在指纹范围内。下面的通过结果仅对应该历史指纹；后续共享作业及最新工作树的验证结果分别记录在后文。

| 指纹范围 | 文件数 | SHA256 |
| --- | ---: | --- |
| 已验收源码、测试、脚本与构建配置 | 171 | `2ba6f67634639567fd1b51a6c84f65ed53d5323d0b1d23df35f92bda02a81457` |
| 已验收服务端、共享包及 UI 编译输出 | 195 | `931b7e178749194f5f7f6dd96512a3ae5221eb73b24c6fcba106a8c7cac78b48` |

Linux/Docker 本轮仅执行静态配置检查；未执行镜像构建、Linux 原生运行、GitHub Actions、真实 ASIC 或实际主网验收。合成交易和短时诊断结果不作为生产性能承诺。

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

SQLite 使用 `synchronize: false`，启动时执行显式 migration；数据库升级仍需备份和恢复演练。受控主网策略与 regtest wire/验块、历史主网头，不等同于实际主网出块或公网长期验收。

Core 行为依据为 31.1 的 `src/txmempool.cpp`、`src/validation.cpp`、`src/node/mempool_args.cpp`；版本滚动语义依据 BIP310。

## 共享作业编号与数据缓存专项验证（2026-11-27，历史构建）

本节记录共享作业改动的历史专项构建，后续合并后的状态见最新工作树记录。该次改动统一公开模板和矿机通知的 job_id，连接分配按 owner 与 job_id 查找；相同配置共享只读 Coinbase 及通知公共数据。相同编号下各连接的收款地址、难度、版本掩码和 extranonce 仍独立，旧份额使用原分配快照。公开作业与 ZMQ 日志使用简洁格式，哈希显示顺序与 Core 一致。

验证环境：Node v26.13.1、Bitcoin Core 31.1.0，真实 Core 使用隔离临时目录和随机本地端口。

| 验证 | 结果与证据 |
| --- | --- |
| 服务端单元及集成回归 | 689/689 通过，含共享缓存、连接隔离、历史快照和活动作业剪枝；artifacts/shared-jobs-unit-tests.log |
| 回归工具和证据门禁测试 | 35/35 通过；artifacts/shared-jobs-tooling-tests.log |
| 共享作业真实 Core 专项 | 10/10 通过；5 个真实候选均经 Core 激活为主链链尖，verifychain(4,0) 通过；artifacts/shared-jobs-regtest.json |
| 既有真实 Core 基础回归 | 通过，覆盖真实 Coinbase、交易费、份额/区块、持久化重试和 ZMQ 刷新；artifacts/shared-jobs-baseline-regtest.log |
| 真实 Core P2P 回归 | 8/8 通过，覆盖握手、快速作业组合、重启及 ZMQ；artifacts/shared-jobs-p2p-regtest.json |
| 真实 Core extranonce 矩阵 | 18/18 通过，覆盖 1/4/8 × 1/4/8 字节及 standard/BIP310，另含低高度 BIP34 和最终活动链复核；artifacts/shared-jobs-extranonce-regtest.json |
| 字节级正确性诊断 | 240 次区块头、60 次通知、3 次完整候选对比通过；artifacts/shared-jobs-benchmark-correctness.log |

专用 Core 测试通过真实 Stratum TCP、生产 RPC、SQLite 统计及持久化候选队列执行。为确定性验证历史难度，测试显式调度一次 pendingDifficulty，并临时推进隔离 Core 的测试时间以生成同父块 GBT 更新；未伪造成功 RPC、份额哈希或 Core 接收结果。所有真实 Core 测试均完成临时节点和数据清理。

可通过 npm run test:regtest:shared-jobs 重跑专项。上述结果属于本轮共享作业改动的回归验证，不替代前文完整生产验收；本轮未执行 CPU/内存性能 A/B 测量。
