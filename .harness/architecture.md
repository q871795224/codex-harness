# 项目架构

## 分层

- `src/` 是 Vite + React + TypeScript 前端。`src/core/domain/` 放共享类型和领域逻辑，`src/features/` 按界面功能组织代码。
- `src-tauri/src/` 是 Rust 原生层，负责 Tauri 命令、本地 SQLite、固定域名网络客户端、系统能力和 Codex App Server 连接。
- 前端原生调用统一经过 `src/core/runtime/bridge.ts`；Rust 命令在 `src-tauri/src/lib.rs` 注册。
- `src-tauri/src/app_server.rs` 独占 App Server WebSocket/Unix socket 协议。新增协议方法应先在这里封装，再从 bridge 提供类型化入口。

新增 Agent 能力时，按 [能力接入原则](skills.md#agent-能力接入原则) 选择 Skill 或自定义工具；具体选择与现有能力范围统一维护在该文档。

## 插件

- `src/core/plugins/` 提供插件生命周期、实例存储、React host 和 slot 解析；`src/plugins/` 放随 App 发布的内置插件。
- 插件实例属于 `global`、`workspace` 或 `thread`。切换页面只改变 contribution 可见性，不能中断后台任务或连接。
- 插件通过 `src/extensions/types.ts` 的 context、service、event 和 slot 契约接入能力；插件不得直接连接 App Server、读取 Harness 数据库或执行任意 shell。
- Codex 原生设置、Skills、MCP、附件和会话状态由 Harness 核心管理；插件只消费明确暴露的 service。
- 新会话空白区的增强 UI 使用 `newThreadPanels` slot，紧凑入口可声明 `placement: 'header'` 放到新会话提示行右侧，默认仍在下方面板区；宿主把类型化的会话设置更新函数传给插件，插件不能自行连接 App Server。
- 输入框的符号触发补全（如 `$` Skill、`@` 文件之外的 `#`）使用 `composerCompletions` slot：插件声明单字符触发符并按 query 返回补全项，核心 Composer 负责面板、键盘导航和正文/折叠粘贴插入；插件不得自行渲染输入框弹窗。
- 内置「用量分析」插件的外层页签名为「用量」，通过 `harness.codexAnalytics` 查询 Harness 执行期的 Codex 统计，通过 `harness.usage` 保留账号额度和本机历史汇总；两种范围独立展示，不相加。旧 `builtin.codex-analytics` 实例设置迁入 `builtin.usage` 后移除旧入口。
- 精细统计的采集点在 `app_server.rs`，持久化、聚合在 `codex_analytics.rs` 及其子模块；插件不直接读取 SQLite、凭据或执行命令。Codex Business/Personal 历史由 Rust 通过 `ccusage` 采集，额度协议在 `app_server.rs` 封装，AIS 只访问固定 Compass 域名。
- 用量页固定展示 Codex、Codex Personal、AIS 三个账号来源卡片，下方为总览、模型、工作区、Skill、MCP、AGENTS.md、会话。账号 Token 使用所选日期范围；账号剩余额度是当前窗口，AIS 是本月预算。三类资源以观测次数和使用工作区为主，Skill 选择与读取不相加。
- 分析工作区按 thread 绑定的完整 cwd 归属，不按目录名合并。`analysis_workspaces` 保存绑定路径；历史归属与归档会话名称经 App Server `thread/read` 补查，名称只在内存缓存。查询使用已有核心连接，限制并发和超时，不启动 daemon 或模型轮次。
- 官方费用通过 `account/usage/read({ threadId })` 查询会话累计估算。模型额度图仅在整个会话落入所选日期、各模型 Token 与采集账本一致时展示 credits；任一记录不可核对时显示不可用，不按 Token 比例分摊累计费用。会话详情可独立查看整个会话累计估算，美元金额允许缺失。
- 会话底部的美元字段独立于 credits 解析，原生金额优先且保留接口返回的零值。当前 Codex 会话运行期间每次查询完成后间隔 15 秒刷新；切换会话、轮次变化或结束时立即查询，空闲时再补查两次，覆盖延迟账单。缺失、查询失败与旧金额待更新分别显示；费用字段投影和视图应用结果记录到 `codex-cost` 诊断日志，详见 [test.md](test.md#token-埋点)。
- 路由整组费用通过持久化的 `relayChildren` 登记读取全部子会话（含归档和目录未加载项）。`thread_cost_observations` 只保存 thread、来源、最高已观测金额、时间与回退标记；原生金额和估算分开保留，原生零值有效，原生缺失时的估算零值不代表费用已查齐。升级首次读取在 blocking worker 中从已有 `codex-cost/read.completed` 数值投影一次性恢复记录，不复制正文或完整响应。查询失败或缺失保留历史金额；确认金额回退后持续标为待核对，不通过相加累计快照或推测重置边界补账。任何子会话缺失、回退或登记查询失败时，不展示确定的整组总额和路由占比。该记录用于会话费用展示，不混入用量分析的官方账本。
- Codex Radar 从官网 `/data/codex-four-task-results.json` 读取当前四项测试，按 60/45/22.5/22.5 权重计算 150 分总分，费用和耗时均为同轮四项合计；不再读取旧 64 题 Bench 均值。请求由 Rust 固定域名客户端完成并缓存，内置会话启动器只能通过 `harness.codexRadar` 读取整理后的指标。原生层保留全部有效模型指标，不按分数截断；会话启动器固定显示 9 档：参考模型为 6.1 Sol medium/high、6.2 Sol medium/ultra、6.1 Terra max，AGI 为 6.3 Astra medium、6.2 Astra medium、6 Astra medium，简单任务为 6 Luna max。设置页“Codex 默认模型”的“覆盖 Radar 自动选择”勾选框决定新会话是否保留配置的模型与推理强度；默认不勾选，延续 Radar 自动推荐。偏好读取完成前不自动选模型，Radar 自动或手动选择均只修改当前会话，不回写全局默认模型。默认只比较 6.1 Sol medium/high 和 6.2 Sol medium，优先分数，前两名相差不超过 2 分时选择费用更低的一项；Terra 仅作对照，AGI 和简单任务不参与默认推荐。以 App Server 目录核对每档能力，不可用档位保留置灰；缺少指标时保留空值。没有可用且有足够测评覆盖的 Sol 时保留当前设置，仍允许手动选择可用档位。自动加载使用 30 分钟缓存；手动刷新必须绕过缓存并重新请求，失败时明确提示，不能把旧缓存当作刷新成功。部分模型请求失败时保留成功结果并提示数据不完整。

## Codex 会话模型设置

- 每个会话通过 bridge 的 `threadModelSettings.v1:<threadId>` 保存最后一次成功选择的模型、推理强度和服务档位；不依赖发送消息。恢复时按会话传给 App Server，推理强度通过 `config.model_reasoning_effort` 恢复，显式请求参数优先；模型目录缺失时保留选择，不回退到第一项。
- 新建会话保存原生接口返回的有效设置，fork 继承来源设置并独立保存。旧会话没有记录时先由原生恢复，再保存有效设置；不从全局默认推断旧会话模型。临时生成会话不保存，成功删除会话后清除设置。
- 普通会话的手动模型调整不回写全局默认。全局默认与 Radar 仅初始化本次明确创建的空草稿；历史消息尚未加载、临时空详情或跨会话切换都不能触发初始化。

## 工作区使用频次

- 新会话工作区下拉框按近 30 天成功发起的对话轮次降序排列；次数相同保留目录原顺序，零记录工作区继续展示。该排序不改变侧栏顺序或 Router 候选范围。
- Codex 与 Claude 在原生 Provider 收到接受回包后异步记录，按 Provider 和 turn ID 去重；工作目录经 Git 解析归到主工作区，worktree 合并计数。Codex 的命名、Router、记忆、快捷 Agent 等后台来源不计入；中断后的已接受轮次仍计一次，失败发送不计。采集从启用版本开始，不导入历史日志或会话正文。
- [store/workspace_usage.rs](../src-tauri/src/store/workspace_usage.rs) 只持久化 Provider、turn ID、工作区路径及接受时间；`workspace_usage` IPC 查询滚动 30 天内的次数。下拉框关闭时初次读取并每分钟刷新，打开期间保持顺序稳定；指标读取失败保留已有顺序。

## 工作区 Router

- 新 Codex / Claude 普通会话默认未选工作区，空白 thread 使用 `~/.codex-harness/workspaces/general`，不继承其他会话或 daemon 的 cwd；手动选工作区后跳过 Router，重置会话保留当前 cwd。
- `core/workspace-router` 在首次发送前默认通过固定89服务的Chinese Decision 2B选择纯文字主工作区；图片或超过25工作区使用只读、禁工具和MCP的ephemeral App Server thread，Codex配置默认 `gpt-6.1-terra` / `medium`，设置页管理模型、强度和按完整 root 绑定的用途说明。每次路由读取一次配置快照，解析结果必须属于候选目录。
- 选择后在最终 cwd 重建尚未发送的 thread，保留执行设置、未发送草稿及项目绑定；项目机器标识同步到新 thread，附件引用区间随之修正。原始需求完整转交，相关工作区另附路径提示。路由失败保留草稿，不在猜测的目录自动执行；正式通用任务使用 ~/sgw，目录不可用时保留草稿并提示手动选择。未发送的自动草稿、Codex 路由判断和简介生成继续使用中立目录。切换到其他会话不打断路由，也不得被后台完成抢回选择。
- 反馈卡片独立于执行，点击“不准”并保存实际工作区只记纠错，不切换 cwd、插话或中断。成功发送后续用户消息才记默认准；首次发送、失败发送和系统继续不计。明确反馈可覆盖默认准，历史保留。
- 设置、候选配置快照、选择、来源 thread/client message/turn ID、耗时与反馈历史经已有 appState 接口持久化；每次尝试独立留存，路由重试不覆盖旧尝试。用户正文、图片和原始模型回复不复制进状态库或日志。诊断来源为 `workspace-router`，实际模型 usage 仍由核心账本采集。
- 原生 `workspace_router_decision.rs` 封装判断后端的固定 HTTP 客户端，`workspace_router_context.rs` 负责文档读取和文字预算，`store/router.rs` 管理持久缓存索引及跨实例租约；简介正文保存为独立文件，纠错原文从 Provider 读取。缓存、纠错和后端约定见 [workspace-router.md](workspace-router.md)。

## 成员与团队

- `core/teams` 管理成员、团队、任务快照和受控调度；App 创建单例，原生 `TeamMode` 和内置 `teams` 插件共享它。插件只通过 `harness.teams` service 接入。
- 会话视图与团队视图统称工作视图；`app_state.interfaceMode` 记录选择，切换时保留已挂载视图与运行服务。原生团队视图使用左侧导航，可在没有当前会话或团队插件时操作。
- 团队运行以保留的 `core.teams` 内部记录满足 `plugin_runs` 外键，启动时迁移旧 `builtin.teams:default` 运行。该记录不进入插件列表，不允许经插件接口修改或删除；移除插件视图不删除核心团队运行。
- 每次执行复用 `harness.agentRuns`，保留来源会话；团队运行使用 detached 模式，不触发旧委派的自动回传 UI。成员 Skill 来自核心 App Server 列表，启动时重新验证，并通过原生 Skill 输入提供；MCP 仍是共享配置。
- `store/teams.rs` 保存版本化任务文档和成员 Markdown 记忆，正文不进 SQLite。SQLite 写事务只协调文件写入，原子替换前比较版本；记忆路径验证成员 ID，工作区键同时校验完整 scope，拒绝符号链接。
- 任务内顺序协作，多个任务可并行使用各自隔离 worktree。重启不会自动接管。调度规则与预算语义以 `agent-interaction.md` 第八节为准。

## Harness 记忆

- 记忆是核心能力，`features/memory/MemoryButton.tsx` 直接接入输入框操作区，不依赖插件启停；`core/memory/` 负责分页读取会话、预算截断和 ephemeral Agent 的结构化提炼。
- 核心设置的“记忆”页管理模型、推理强度、提示词、轮数和预算，使用 state.sqlite 的 app_state 键 `memory.settings.v1`；每次提炼读取一次设置，运行中的任务保持启动时配置。
- `src-tauri/src/store/memory.rs` 通过现有 `state.sqlite` 的 `memory_*` 表维护名称与关联，Markdown 正文和索引保存到 `memory/`。模型只返回标题、类型、归属、正文、适用条件和依据说明；Harness 自动组装来源会话、所选提炼轮次范围、目录、记忆 ID 和写入时间，忽略模型返回的元数据。来源范围不代表逐条证据定位，历史可能按预算省略；Harness 校验内容与范围后写文件。
- 领域由“设置 → 工作区”的 tag 管理入口维护，绑定/解绑为增量操作，删除定义或解除关联均保留 Markdown 文件。提炼仅提供来源工作区关联的领域，写入时重新校验；Agent 不创建领域或修改关联。
- Harness tab 在同一文件树中展示虚拟 `harness` 文档分组和 `memory` 目录；记忆文件经核心 store 读取和编辑，保存时比较读取版本并校验 scope，正文保存与索引重建共用批次写入，插件只消费 `harness.files` 服务。
- 文件写入由 SQLite 写锁协调，未完成的正文/索引批次在下次记忆操作时恢复。详细范围及当前阶段限制见 `docs/memory/phase-1/README.md`。

## Jev 决策服务

- `src-tauri/src/jev.rs` 按需调用固定 Vercel `/v1/evaluate` 端点和 `typesafe-ai/jev`；核心通过 `bridge.ts` 的 `jevStatus`、`jevEvaluate` 接入，领域类型位于 `src/core/domain/jev.ts`。
- 密钥只由 Rust 从 `~/.codex-harness/secrets` 的 `VERCEL_API_KEY` 读取，每次调用重新读取；状态接口只报告本地是否配置，不代表远端权限或额度已验证。
- 调用方显式提供 state 和 questions；不自动携带会话、加载记忆或触发模型调用。结果保留答案、usage 和费用，缺失费用与零费用分开表示；不持久化或记录输入、回答、密钥。
- 这是独立的决策服务，不接入聊天 Provider 或绕过 App Server 的 Skill/MCP 管理。后续插件使用需通过 extension service 契约接入。

## 输入纠正

共享 Composer 在原有本地词库之外提供可选的 Compass Gemini 分句纠正，经过 bridge 与固定原生客户端，不经聊天 Provider 或插件。草稿按句版本检查、前后文遮蔽、发送同步失效、回写与双重保护约定见 [input-correction.md](input-correction.md)，评测和未来更换模型入口见 [实验记录](../docs/experiments/input-correction-20261217.md)。

## 会话自动命名

- Codex 和 Claude 会话共用核心的只读 Codex 临时会话生成标题。Composer 单独提供排除项目背景卡的命名输入，普通粘贴内容保留；项目正文由主会话按需通过工具读取。
- 首次请求含 `seatalk://conversation?` 时，独立标题任务通过核心 Rust 命令读取 Bridge 的只读消息引用接口，优先保留分支主消息和被点击消息，不读取群主线或下载附件。最多解析 3 个去重引用，消息正文总计最多 4,000 字符，与用户诉求合计最多 8,000 字符；8 秒超时或读取失败时沿用原输入，不阻塞主会话，不等待或使用主 Agent 回答。
- 项目简称属于项目元数据 `shortName`，创建时为空，可在项目文档插件中编辑或清空，不推进文档版本。首次自动命名在同一次模型调用中提议简称，Harness 校验后仅在字段为空时原子保存，并使用返回的最终值拼接 `[简称] 任务标题`。已有简称直接复用；模型不读写项目存储。改名或调整简称不批量重命名历史会话。

## Codex 运行时

- Harness 启动时复用或启动共享 `codex app-server daemon`，初始化一次连接并转发事件。关闭 Harness 不停止 daemon。Harness 通过 `detached_spawn.rs` 执行 `daemon start/restart`，用 `responsibility_spawnattrs_setdisclaim` 放弃 macOS 责任进程归属，避免发布把旧 bundle 改名为 `.app.backup-*` 后系统仍以它的名义弹隐私授权。
- Codex 活跃轮次归属由原生层写入 `state.sqlite.active_turn_owners`，只保存 thread、turn 和随机运行实例 ID；`instances/` 下的 OS 文件锁随进程退出释放，用于区分旧实例退出与稳定版/开发版同时运行。`thread/resume` 按 daemon 返回的活跃轮次在 SQLite 写事务中恢复归属，原生层通过 `harnessOwnership` 元数据告知前端；不根据会话 originator 或旧内存布尔值自动认领未知轮次。
- 旧实例仍存活时保持只读；用户可通过原生 `app_server_take_over` 显式接管，先核对 daemon 当前轮次与 expected turn ID，再转交归属。未知归属的升级前轮次也需显式接管。原实例后续插话、停止与审批响应由原生层检查归属并拒绝；此约束只协调 Harness 实例，不能撤销 CLI 等外部客户端的权限。团队调度恢复规则不受会话操作权恢复影响。
- 待处理 server request 不落库，由 App Server 在 `thread/resume` 后重放；前端按请求 ID 去重，原生层仅允许响应当前连接实际收到且尚未 resolved/完成的请求，断线后重新获取，不重试磁盘上的旧请求 ID。实例锁文件保留以避免 unlink 后出现不同 inode 的锁竞争。
- 普通对话经 `useHarness` 调用 `thread/start`、`turn/start`、`turn/steer` 等方法；Quick Agent 经 `harness.agentRuns` 创建独立 child thread。
- App Server 当前协议的 `UserInput` 支持 `text`、`localImage`、`skill` 和 `mention`；`turn/start` 还支持可选的 `turnTrigger` 来源标识。协议字段必须以当前 CLI 生成的 schema 和实际运行版本为准。
- Composer 通过 `+`、`@` 或剪贴板添加 PNG、JPEG、GIF、WebP 图片，发送前统一构造成 `localImage`。剪贴板图片由 Rust 原生层读取并转换成系统临时目录下的 PNG，前端草稿只保留路径，不保存 base64；临时文件不在发送后立即删除，以免破坏排队和重试。
- Composer 选中 `$skill` 后，文本项保留可见 marker，并带 CLI 兼容的 `text_elements`；独立的 `skill` 项仍由 App Server 解析。普通文件对齐 CLI，只发送路径文本，不发送 `mention` 或文件正文。图片使用 `localImage`，正文包含 CLI 兼容的 `[Image #N]` 与 UTF-8 字节范围 `text_elements`。
- `thread/tokenUsage/updated` 提供 Codex 会话的累计和最近一次 usage，前端已用于会话统计。累计值不能直接当成单 turn 值相加。
- Rust 原生层在 `~/.codex-harness/logs/harness-<version>-<timestampMs>-<pid>-<segment>.jsonl` 留存低基数的 App Server 请求和 usage 诊断；每段约 2 MiB，永久保留，不自动删除。每条记录带 `harnessVersion`，升级和进程重启写新文件，旧版 `harness.jsonl` / `harness.previous.jsonl` 原样保留。`turnTrigger` 区分来源；`rpc.rejected` 保存服务端数值错误码、请求标识及白名单原因分类，不保存任意错误正文或 data。
- Codex 分析使用有界非阻塞队列和独立 SQLite 写线程。初始化、队列或写入失败一律 fail-open，不得阻塞 App Server 或阻止 Harness 启动；页面显示丢弃/写入错误计数。真实 Token 仅累加已登记 Harness 轮次的 `thread/tokenUsage/updated.tokenUsage.last`；累计值的签名永久保存用于重放去重，不参与相加，回退或缺口标记不完整。启动应答之前的通知和有明确父任务关系的子 Agent 通知使用有界暂存。
- Skill 显式选择与 `commandActions.read` 观测读取分别统计，后者只采用 App Server 提供的路径，不自行解析 shell。多文件输出不强行分摊；AGENTS.md 自动加载没有证据时显示未采集。`turn/steer` 的追加输入只关联已经登记的轮次。模型记录有效配置，重路由仅标记，不将整轮消耗改归新模型。
- 用户输入、Skill 和 MCP 内容默认由后台 `o200k_base` 本地分词；单项内容超过 64 KiB 或缺失时保留事件并标记计数不可用。插件可选择官方 `/responses/input_tokens`，其请求使用独立的有界单并发线程，失败保留本地结果，不能混充实际 usage。

## 运行时约定

- 应用内置 `harness-runtime` Skill 与 CLI 在 `.agents/skills/harness-runtime/` 维护并编译进应用；Codex 会话通过原生 Skill 输入加载，由 `runtime_skill.rs` 分发真实文件副本，不依赖软链或私有安装。CLI 调用本机管理入口。原生层复用项目文档 listener，单独发布带认证的 `management-server.json`；`management.rs` 负责请求关联和去重，`core/management` 调用挂载的界面服务，工作区和插件查询不从数据库重建最终列表。管理入口也提供固定分组的应用设置、Router缓存/反馈、项目元数据、通知已读及只读SeaTalk诊断；设置复用UI setter或共享设置模块，禁止任意appState。Skill的按需参考文档与CLI一起版本化分发。管理协议、覆盖范围、写入及 fallback 见 `docs/management.md`。全部自有 Skill 的维护与未来接入规则见 [skills.md](skills.md)；发布和审计两份暂不接入 App 分发与主动加载。

- 本机管理 HTTP 服务由 Harness Rust setup 启动，退出时停止，不依赖当前会话或项目绑定。启动失败必须报错；地址文件通过原子替换发布，异常退出的旧地址在下次启动覆盖。稳定版与开发版同时运行时，管理 CLI 使用最后启动实例的地址；实例退出只删除自己发布且仍持有的地址，不能删除其他实例的记录。

- MCP 是共享 App Server daemon 的全局配置：核心启动时加载一次，仅在用户手动 reload 时刷新。读取 `config/read`、`mcpServerStatus/list`，并结合 `mcpServer/startupStatus/updated` 区分配置启用、实际运行、启动失败和认证异常；打开设置页不能重复请求。
- Codex 更新属于 Harness 核心：启动及运行期间定时检查最新稳定版并持久化到 `state.sqlite`；成功后间隔 24 小时，失败后间隔 15 分钟重试，设置底部刷新按钮同时强制检查更新并展示结果；安装必须调用当前实际选中的 `codex update`，然后重启共享 App Server daemon、重新 initialize，并校验 CLI/App Server 版本。不能更新 Codex App 或其他封装 CLI。
- 快捷命令只能调用 Rust 固定允许的命令；VPN 成功以 Cisco 客户端的 `state: Connected` 为准，不能仅依据命令退出成功。
- “发布”是按远端仓库识别的 workspace 专属受控命令，仅对 Codex Harness 与 Jewell 仓库显示。发布状态按 workspace root 共享给其中所有 thread；后台 runner 脱离 Harness 生命周期执行并将状态、日志写入 `~/.codex-harness/release-runs/`，正常路径不启动 Agent。
- macOS 系统通知默认由 `src-tauri/Info.plist` 的 `NSUserNotificationAlertStyle=alert` 保持到用户处理，系统通知设置仍可覆盖。

## 应用内通知

- 核心通知服务位于 `src/core/notifications/`。通知中心及管理入口只展示允许收录的错误和告警，由 `isDiagnosticNotification` 统一投影。新来源须显式声明 `diagnostic`，旧纪录按来源及事件识别，已读只影响相应诊断记录。
- 一轮执行失败、发布和快捷命令失败、需关注的发布异常、异步等待调度异常进入通知中心。其他即时操作反馈在当前界面显示。SeaTalk 逐会话同步失败进入诊断日志。
- 会话待回应、定时提醒、关注会话、异步任务和桌宠仍使用原有业务状态。会话提醒设置保留在通知中心，仅桌宠已显示且有活动会话时提供；到期反馈仍在来源会话显示，已读与实际处理相互独立。主应用常驻采集这些状态，桌宠只在显示时接收自己的快照。
- 待回应由源请求解除。关注会话在启动时查询最近一轮摘要，按轮次去重，人为设置的提醒到期后在会话里显示。系统通知插件继续使用独立渠道。
- 发布错误显示失败阶段和简短原因，详细日志按 run ID 打开。已有记录保存在 `notifications.history`，诊断过滤不删除历史或修改业务状态。
- Codex 自定义 provider 是合法配置，不因 `model_provider = "custom"` 自动告警或生成桌宠角标；启动时收口旧的 provider 自动检查通知，不再轮询配置。手动恢复仍须由用户触发，真实执行或恢复失败沿用对应错误反馈。

## 桌面宠物

- macOS 宠物使用独立的透明置顶窗口。启用后关闭主窗口会隐藏主界面，React 通知和会话服务随应用继续运行。点击 Dock 图标或宠物右键菜单中的通知可恢复主窗口，完全退出应用时一起退出。角色单击打开独立助理窗口，长按从当前位置拖动。
- 宠物读现有通知记录和会话状态。原生层仅传递状态、数量、通知 ID 与会话 ID。主窗口负责导航和已读，宠物和独立助理窗口使用各自的 capability 与命令白名单。独立助理复用主窗口持有的 Codex 会话和操作服务，通过受限 IPC 同步助理状态。
- Rust 从应用资源目录读取内置桌宠，从 Codex 宠物目录只读读取原有素材。用户导入素材保存在 Harness 的宠物目录。大肥鱼原画视频是可选下载包，由 Rust 校验后存入独立的宠物媒体目录。桌面导入文件与动画格式见 [桌面宠物](../docs/desktop-pet.md)。
- 默认内置大肥鱼使用共享固定布局及连续视频轮播；桌宠以不抢焦点的辅助浮窗参与系统显示，排除窗口轮换与 AltTab。修改前读 [桌宠开发约定](desktop-pet.md)，其中包含命中区、混合 DPI 拖动、素材校验与窗口权限边界。

## SeaTalk 会话续聊

- `core/seatalk` 在应用核心挂载，普通活动会话默认同步到 Bridge 的 `harness-sessions` OpenAPI Bot；每个会话一条主消息，后续更新与远程输入都使用原生回复分支。同步不依赖插件 tab 或当前选中会话；完整使用和恢复语义见 `docs/seatalk/README.md`。
- 会话同步发送显式携带 `silent: true`，自动已读由配套 Bridge 与 STGW 执行。回复只处理对应分支，根消息会把机器人私聊整体已读；发送回执与自动已读状态分开，已读失败不重发消息。
- Rust `local_connector.rs` 只代理固定 loopback `/local/harness/*` 动作；Bridge 管理 Bot 凭据、原生发送回执、会话分支映射和入站指令原子领取，Harness 核心通过现有会话运行时提交输入、队列、停止与审批，不由 Bridge 直接连接 App Server。
- 接收者和操作者使用账号显式配置的员工编号；仅接受该账号已映射私聊分支中的用户消息。远程执行先恢复会话核对轮次归属，不切换电脑选择、不自动接管其他实例。消息与指令均使用持久去重编号，结果不明的外部动作不自动重放。
- 会话通道只同步已提交的用户消息和助手最终回复，过滤过程说明、工具和正常轮次状态，正文使用 Markdown。审批与选择题使用 Bridge 会话卡片，回调经原生卡片、操作者和分支校验后走原有领取与请求版本校验；旧 Bridge 保留文字指令。会话通道在线时抑制旧提问通知插件的重复发送，离线时保留原有提问卡片。

## SeaTalk 中间提问通知

- 独立插件 `builtin.question-notifications` 默认开启，通过核心 `harness.conversations.onUserInputRequested` 消费 `item/tool/requestUserInput` 和 `agentMessage.delivery=async`；不依赖 SeaTalk 草稿插件或异步等待任务。
- 每题一张交互卡片。原生层按 thread、turn、提问类型、稳定 item 标识和 question ID 在 SQLite 原子登记一次发送尝试，更新、重放、重启和多实例不重复发；发送失败保留登记，不自动重试，也不影响提问本身。标记为敏感的问题只发送提醒，不发送题目和选项。
- 桌面链路为 `SeaTalk 卡片 → 本机 Bridge /local/open/harness → codex-harness://question → Harness`。Bridge 固定用 bundle ID `com.local.codex-harness` 打开稳定版，不依赖两个 flavor 对同一协议的系统优先级；不提供开发版入口。手机端不配置跳转，不远程唤醒电脑。
- 默认 Bridge account 为 `harness-notify`，接收者 `self` 由该账号的 `notificationTargetEmployeeCode` 显式解析；未配置则发送失败。Bot 凭据继续由 Bridge 环境文件管理，Harness 插件配置只含本机地址、账号名和接收者标识。
- 链接只含 thread、turn、稳定请求标识、题号、题目版本摘要和可选的选项下标。Rust 暂存冷启动及运行中收到的链接，WebView 就绪后订阅并一次性取走；打开会话后重新核对当前请求和题目版本。已处理或更新的问题显示当前状态，不提交旧请求。
- 链接选择预填现有逐题表单；已有答案换行追加，普通聊天草稿不变。未发送的问题答案保存在独立草稿键中，敏感答案只留内存；原有回答通道提交成功后清除。打开链接与预填均不发送回答或创建 turn。

## 状态与 Provider

- Superbot 是公司 Collab 的核心云端会话。`src-tauri/src/superbot.rs` 固定域名与 naming/SuperBot 作用域，凭据只在原生层复用 Multica 默认登录；前端通过 bridge 的封闭操作枚举接入。列表合并普通聊天与 SeaTalk 来源，保留来源及用户级归档状态；会话 ID 使用 `superbot:` 前缀、没有本机 cwd，会话页复用核心标题、消息与输入组件，由 `core/superbot/transcript.ts` 适配远端消息和工具记录；不挂载本机项目/工作区插件与输入注入；共享 Composer 接入纠正、延迟发送与 Collab 服务端队列，普通会话附件经原生层上传，云端仓库信息只作展示。全局快捷命令可用，依赖本机工作区的快捷 Agent 保留禁用。首版 HTTP 轮询恢复远端状态，除用户主动复制引用时单独保存的单条文字快照，正文/工具记录只留内存，未发送草稿复用核心存储。支持范围和运行环境核对见 [Superbot 会话](../docs/superbot.md)。

- UI 状态、插件实例、插件 Run、输入区未发送草稿和用量快照保存在 `~/.codex-harness/state.sqlite`；草稿只保存文本、折叠粘贴和附件路径，成功发送后清除。已发送的会话正文、凭据和模型 response 不写入 Harness 状态库。
- 选择器引用的草稿标签复用 `collapsedPastes.reference`；手打路径不自动识别。已发送引用的 UI 元数据通过 `message.references.v1:<clientUserMessageId>` 保存类型、UTF-16 正文区间和文件路径，以正文 SHA-256 校验，恢复时由 App Server `userMessage.clientId` 关联；不保存消息或粘贴正文。队列正文被编辑后旧区间失效。
- 用量分析的新 `analysis_*` 表永久保存在 `state.sqlite`，不自动过期；旧 `codex_analytics_*` 表保留但不混入新口径。每日统计按事件时间与本机时区分桶；会话/轮次列表分页，汇总覆盖完整筛选范围。只保存 thread/turn ID、低基数标签、细分计数和官方数值 usage。Skill 文件路径和待分词正文只在后台计数期间短暂存在，Skill/MCP/Prompt/Response 正文均不落库。官方计数模式从进程环境读取 `OPENAI_API_KEY`，插件配置和数据库均不得保存密钥。
- API Workbench 使用独立的 `~/.codex-harness/api-workbench.sqlite`；Secret 变量只保存在 macOS Keychain。
- Claude Provider 由 `src-tauri/claude-adapter/daemon.mjs` 常驻进程承载，通过 `~/.codex-harness/claude-provider.sock` 通信。启动时要把 daemon/SDK 及 `node_modules/zod/` 依赖完整安装到 `~/.codex-harness/claude-provider/`，重复安装需补齐缺失或变化的文件，注册 `com.local.codex-harness.claude-provider` LaunchAgent，并把 `available`、`managed`、`running` 分开显示。关闭 Harness 不停止 daemon 或 active turn；transport 断开时收口 active turn 并自动重连，只有 LaunchAgent 不可用时才按需启动（同样放弃责任进程归属）。发布更新 daemon/SDK 文件后不强杀进程：`initialize` 返回 `runtimeId`（`sha256(daemon.mjs):sha256(sdk.mjs)`），与已安装文件不一致时 Harness 发送 `daemon/restartWhenIdle`，daemon 在没有 active turn、待审批和用户后台任务时自行退出，由 LaunchAgent 拉起新代码；不支持该方法的旧 daemon 仅在 initialize 快照空闲时 `kickstart -k`。`adapter.mjs` 只能作为实验参考，不能作为生产入口。除非任务明确涉及 Claude，不要把 Claude 路径混入 Codex 改动。
- Claude 对话 query 按会话复用开放的流式输入；`result` 只暂存结果，收到 SDK `session_state_changed: idle` 后才释放当前 turn 并发出一次终态，不能等整个 query 退出或在第一个 result 强制关闭 query。停止通过 SDK `interrupt()`，异常流退出必须收口所属 turn；上下文查询复用已有 query。空闲且没有后台任务的 query 在 5 分钟后回收；模型、权限、cwd 或环境变更在安全空闲时重建，后台任务仍运行时拒绝配置切换，避免中断工作。
- 切走本次新建的 Claude 空会话时，自动清理从未尝试发送、没有草稿和项目绑定的会话索引。原生层与首次发送互斥，保留已归档会话及已有子会话的路由父会话。
- Claude 轮次开始和结束时，宿主按 Provider 事件的时间戳更新会话索引。读取活动列表时，若路由父会话的原生记录更新于索引，从 SDK 历史提取最新消息时间，同一原生修改时间复用缓存。
- Claude 新建会话先读取 Harness 全局默认，并按 SDK 目录的 `resolvedModel` 固定请求模型 ID，初始设置与后续手动修改都保存到 `claude.sessionSettings`，同时保存用户选择的目录选项和展示名；多个选项共享请求 ID 或目录临时缺失时，界面仍保留原来的模型名称，不展示底层请求 ID。续聊只用该会话保存的模型和强度，目录缺失、重排或全局默认变化时不得回退到第一项，也不得自动补推理强度。旧会话没有固定模型时要求用户选择，不猜测恢复。AIS 的展示名、请求 ID 和后端路由各属不同配置，不根据展示名硬编码转换。
- Claude 每次创建 Agent SDK query（对话、模型发现、上下文查询）时读取 `~/.codex-harness/secrets`，在启动环境白名单清理之后，把显式配置传给子进程；不修改 daemon 自身环境，文件修改或删除在下次 query 生效。文件为明文 `KEY=value`，忽略空行和 `#` 开头的注释，按首个 `=` 分割并去除两端空白，不执行 shell 展开或去除引号。白名单保留的进程变量优先于文件，`CLAUDE_AGENT_SDK_CLIENT_APP` 固定为 `codex-harness`；文件缺失允许继续，其他读取错误报错，值不进入 Harness 状态库或诊断日志。Codex 仍只在 daemon 启动时读取该文件。

## Agent Job

- 学习空间通过普通会话承载学习、复习和卡片整理，新建时默认 YOLO：Codex 使用 `never` + `danger-full-access`，Claude 使用 `bypassPermissions`。启动选项独立于导师的模型、强度和成员工作区配置；恢复历史会话保留其已保存的权限设置。
- Quick Action 通过声明式 `quickActions` slot 显示，调用 `harness.agentRuns` 创建独立会话；Run 记录 parent thread、child thread、turn 和 provider。
- Job 必须声明 `read-only`、`shared-write` 或 `isolated-delivery`。共享写任务使用同一 checkout 时互斥；隔离交付 worktree 固定创建在 `~/.codex-harness/agent-worktrees/<run-id>` 并保留给用户检查。
- `return-to-parent` 是一次性的用户手动操作，父会话 active 时不得自动回传或重试。

## 项目文档维护

旧“归档到项目”功能已下线：不再注册输入框和回答操作行的触发入口，插件设置不再展示旧流程的轮数和 Prompt 模板。日常记录通过 Codex 原生项目工具 维护，整文整理使用“精简项目文档”。旧归档编排、确认面板、配置字段和历史草稿处理暂留，后续可单独清理；不得因底层代码仍在就重新展示入口。

### 决定与待办条目

Markdown 继续作为正文和条目属性的唯一来源。Decisions / Open Questions 新增内容自动带稳定 ID、状态、修订号与原因；旧段落可显式纳管，不批量迁移。原生 `project_doc_store::entries` 校验条目操作并通过既有事务/快照保存；Agent 经原生工具或兼容 CLI，用户经项目 Tab“条目”页操作。替代原子建立新旧关系，删除只软删除；人工全文编辑可改正文，不能移除条目或伪造属性。Status 仍经人工确认覆盖，Log 只追加。

Codex 与 Claude 共用项目工具，可读全文或二级章节。未绑定会话可按完整项目名只读查阅唯一未归档项目。写入始终由 Harness 根据 Provider 回调的会话身份查绑定。普通正文和自定义章节用 harness_project_patch 按版本局部修改，交接前回读核对。消息不附带项目全文、项目或会话 ID 标记，不再加载或分发项目维护 Skill。决定、待办和审批边界见 [项目文档条目维护](../docs/project-doc-entries.md)。

### 项目工具与接入

工具定义和业务校验统一在 `project_tools.rs`。Codex 在新建持久会话时注册动态工具，恢复和 Fork 继承；未注册工具的历史会话不再有 Skill 回退。Claude 通过 Agent SDK 会话内 MCP 工具访问同一业务层，来源会话、轮次和调用 ID 由运行时提供，模型参数不接受身份字段。中转根会话和独立助理不注册项目工具，也不进入兼容分支。传输、断连和多实例边界见 [Skill 与工具接入](skills.md#项目工具)。

Fork 继承来源会话的项目绑定，在打开分支前落盘；首次发送只附按需读取提示。中途加入项目的整理期间逐秒检查版本，变更即取消；绑定成功卡与工作区反馈卡一致，在用户向来源会话成功发送下一条消息后收起。

未绑定会话由用户通过“新建/加入项目”卡片选择并确认，无 Agent 申请入口和自动确认计时。随后运行独立只读整理会话；完整读取历史，长历史分段提炼，已有目标另提供文档快照。模型仅返回变更计划，原生层批量校验、原子保存并按请求 ID 去重，保存后在来源会话空闲时绑定，工作目录保持不变。输入区附一条项目读取提示，随下一条消息发送。待选项持久化；旧 Agent 待确认申请升级后仅恢复为人工确认，已开始但未保存的任务不自动重放。回执支持绑定失败和重启恢复。入口、边界与截图见 [从会话建立项目记忆](../docs/project-doc-onboarding.md)。

### 项目文档精简

整文精简仅允许用户在界面确认发起，暂不向 Agent CLI 或管理 API 开放发起能力。用户确认启动后，结果通过校验即自动保存，无需人工审阅整理稿或二次确认；备份、失败保护和历史恢复承担保存保障。扩展 Agent 管理接口时保留这一边界，不将未开放精简接口或没有结果二审视为功能缺口。证据索引暂缓，先沿用正文中的证据链接与工具记录规范。

项目文档插件通过 `conversationBanners` slot 显示共用确认卡，手动入口保留在 Composer 右侧。会话结束只触发本地计数和提醒；用户确认后才启动只读 Codex ephemeral thread，提取实时结果后保存并清理临时会话，不创建持久 Agent Run。默认门限10,000 tokens，按正文版本缓存 `o200k_base` 计数；配置位于插件设置。

原文归档、追加合并、并发修改检查和恢复由 Rust `project_doc_store::compaction` 负责，模型只输出四分区 Markdown。普通写入与精简共用 SQLite immediate transaction，跨 UI/HTTP 连接串行。详见 [项目文档精简](../docs/project-doc-compaction.md)。

## 异步等待

- `src-tauri/src/async_waits/` 管理受控 CI、GitLab 合并就绪、SDP、SeaTalk 和 sleep，以及需用户批准的自定义检查器；`src/core/async-waits/` 提供确认卡、任务页和草稿预填，Agent 经 `asyncWaits.*` 管理。契约见 `docs/management.md`。
- 自定义提案先持久化为 `awaitingApproval`，仅用户通过 UI 专用 IPC 批准，管理 API 不开放批准；修订号和脚本快照绑定审批，执行前重新校验。旧自定义等待也需确认。
- CI／SDP 终态通知并预填未发送草稿，不自动启动会话；已有草稿保留，提供手动插入。SeaTalk、sleep 和获批自定义任务自动继续来源 Codex / Claude 会话，忙时排队。后续操作不扩大原授权。
- 任务正文、检查脚本和摘要位于 `~/.codex-harness/async-waits/` 原子文件，OS 文件锁协调稳定版／开发版。应用关闭或休眠后恢复补查，不承诺离线监控。脚本只读且不调用模型，以当前用户权限运行，固定超时与输出上限。
- Codex 的来源校验、恢复和启动由 `app_server.rs` 封装，Claude 由 `claude_runtime.rs` 封装并读取持久 Provider ID、固定模型与权限设置。续跑前写发送意图，结果未知不自动重发；用户停止或归档来源会话时暂停自动继续。

## Claude 原生进度与子 Agent

- `core/claude/nativeProgress.ts` 从已成功完成的 `TodoWrite`、`TaskCreate`、`TaskUpdate` 和 `TaskList` 生成计划快照；Task 使用原生 ID，失败或未确认的工具调用不修改计划。计划展示在执行过程上方，原始工具记录仍可展开检查。
- Claude daemon 将 `task_started/progress/updated/notification` 投影为会话所属的原生 Agent 元数据，过滤 Bash 和后台维护任务。子 Agent 的 `parent_tool_use_id` 消息不进入主会话正文，也不覆盖主会话 Provider ID；近期子消息仅在 daemon 内存中缓存并与原生历史合并。
- `session/agents`、`session/agentHistory`、`session/stopAgent` 经既有 Claude request bridge 提供列表、只读历史和定向停止；停止只调用所属 query 的 `stopTask(taskId)`，不降级为父会话 interrupt。以 Provider 终态确认停止，查询不存在或任务已结束时拒绝操作。
- 历史子 Agent 通过 SDK `listSubagents/getSubagentMessages` 发现并关联发起工具。当前 SDK 会遗漏经过 attachment/API 诊断记录的子历史链，且主历史投影会丢弃 `toolUseResult`；daemon 限定在 Claude 配置目录的对应 session JSONL 内恢复子消息和工具结果元数据，主会话的分支正文仍由 SDK 选取。拒绝路径越界，单文件限制 64 MiB，写入中的不完整末行等下一次刷新读取；不修改原生历史，不将正文复制进 Harness 状态库。
- `features/claude/useNativeAgents.ts` 观察当前父会话并处理重连；`NativeAgentView` 复用共享会话组件，右侧复用 `RelayDock`。子 Agent 不注册为普通 Harness 会话。当前只开放查看、导航和单独停止；SDK 公开输入类型未提供已验证的子 Agent 定向发送入口，不显示消息输入框。

## Claude P1 会话能力

- `features/claude/useClaudeRouting.ts` 复用 Router 的选择、反馈与来源读取服务。普通新会话在中立目录保留 Harness ID，首次发送前设置正式 cwd；手动选择跳过，失败保留草稿，后台完成不改变用户当前选择。Claude 的 cwd 更新、发送、归档和异步派发共用原生调度锁，后端重新校验归档/运行状态并使用存储中的来源身份；过时客户端不能更改已启动会话的目录。
- `session/fork` 通过 SDK `forkSession(upToMessageId)` 在选定轮次最后一条原生助手消息处截断，不调用模型。合并展示的消息另外保留 `providerLastMessageId`，不改变原消息引用。新分支继承来源 cwd、固定模型、权限和项目绑定，绑定完成后才打开；来源关系保存为 app_state 元数据。SDK 历史与 fork 在当前 cwd 查不到时按精确 Provider UUID 查询原项目，不移动原生历史文件。
- 普通 Claude 与路由父会话共用异步调度的 Provider 适配。普通等待沿用审批、通知/草稿与续跑规则；续跑恢复同一 Provider 会话，检查 active、原生 busy 和用户后台任务，忙时保留 ready。用户停止或归档时暂停；发起前保存发送意图，结果未知不重发。daemon 通过 `waitContinuations` 声明支持，旧 daemon 空闲升级前不提交新续跑。
- Claude 管理 Skill 使用会话级原生插件发现，不改全局配置；来源从宿主设置的 `CODEX_HARNESS_THREAD_ID` 读取。UI 的通用 `$skill` 选择见下文 P2。使用说明与验证见 [Claude P1](../docs/claude-p1.md)。


## Claude P2 输入能力

- 共享 Composer 按 Provider 通过 `bridge.ts` 调用 `provider/files` 与 `provider/skills`，保留建议面板、键盘、图片和草稿行为。Claude 文件选择发送绝对路径，避免首次 Router 改变 cwd 后引用错位；本地目录索引有数量、深度、缓存和输出上限，Git 工作区遵循 Git 忽略规则。
- Claude 目录通过 SDK `supportedCommands()` 与 `reloadSkills()` 组合原生用户可调用命令和 Skill 元信息，排除隐藏 Skill 和纯终端命令，保留手动调用型 Skill。宿主为目录发现与实际会话注入相同的版本化管理插件，不由前端解析 Skill 文件。
- 草稿以 `claudeCwd` 保留选择来源；`claude-skill:` 是 Composer 的不透明引用标识，不是文件路径，不发给 Provider。发送使用独立 `{type:'claudeSkill',name,cwd}`，Codex 继续使用原生 `skill` 路径输入。实际发送在持久会话 cwd 下重新检查原生目录和来源，失败保留草稿；旧 daemon 未声明 `composerSkills` 时不提交选择。
- daemon 将每个选择转换为 `shouldQuery:false` 的原生 `/<name>` 用户消息，再追加正文；不注入 Skill 正文。准备消息使用保留 UUID 前缀 `c1a0de00-5c11-4a00-`，只在 Harness 的历史投影中隐藏，原生 transcript 保留。手写 `$name` 不产生显式选择；相同 Skill 每次发送去重。说明、限制和探针见 [Claude P2](../docs/claude-p2.md)。


## Claude 结构化提问

- 普通 query 在所有权限模式保留 `canUseTool`；Dangerous 模式普通工具继续自动通过，`AskUserQuestion` 等待用户回答。回调缺失时 SDK 会移除原生提问工具；路由父会话的 `tools:[]` 专用工具边界保留。
- 原生 `approval/requested` 与 pending 快照中的 `AskUserQuestion` 归一化为 `claude/tool/requestUserInput`，按原生数组下标分配问题 ID，复用 `PersistentUserInputCard`、草稿、通知和导航。共享卡片增加可选多选能力，Codex 单选行为保留。Claude 问题通过 `question/pending` 校验 session、turn 和 request 归属，不调用 Codex App Server。
- 共享答案在前端转为按问题原文索引的 Claude `answers`；daemon 校验每题有字符串答案后与原始 input 合并，不接受客户端替换问题。失败不清除 pending，成功发出原有 resolution 事件；跳过返回不终止回合的 deny，停止通过 SDK 取消信号使 pending 过期。
- 普通工具审批与提问使用不同 UI method，答案提交失败必须向卡片传播以保留草稿。多选草稿只保存未发送的选项和手填答案；问题与已发送答案留在 Provider 历史。说明和隔离探针见 [Claude 结构化提问](../docs/claude-questions.md)。
