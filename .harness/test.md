# 测试与验证

## 常规命令

- 前端单元测试：`pnpm test`
- `pnpm test` 同时运行 Claude daemon 的 Node 集成测试；使用临时 HOME、socket 和假 SDK，验证配置变量到子进程的传递及修改/删除生效，不调用真实模型或读取本机凭据。
- 前端构建：`pnpm build`
- Rust 单元测试：`(cd src-tauri && cargo test)`
- 稳定版开发构建：`pnpm tauri dev`
- 绿色开发版：`pnpm tauri:dev`

改动纯前端领域逻辑时至少运行相关 Vitest；改动 UI、bridge 或 IPC 流程时至少运行 `pnpm build`，并补对应测试。Rust 测试必须使用临时目录或注入依赖，不得读写真实 `~/.codex`、`~/.codex-harness`。

## CI 覆盖边界

| 检查 | 自动验证 | 未覆盖部分 |
| --- | --- | --- |
| [`test-and-build`](../.github/workflows/ci.yml)（当前必需） | Node / Vitest、发布与运行时 CLI、异步检查器、前端构建 | 不编译 Rust，不验证原生窗口 |
| [`linux-deb`](../.github/workflows/linux.yml) | Ubuntu 上构建 `.deb` 并执行 `cargo test --locked` | `cfg(target_os = "macos")` 分支不参与编译或测试；不验证 WSLg 实机行为 |
| macOS 本地检查 | 按改动运行 Rust 测试、前端构建及必要的图形验收 | 当前没有对应的 macOS CI 门禁，不能用 Linux CI 代替 |

当前必需项仍以 GitHub 分支保护为准。macOS AppKit、通知、剪贴板或窗口行为发生改动时，保留本机编译与测试结果，并明确图形验收是否已执行。

## 发布门禁

完整发布顺序和发布授权边界在 `.agents/skills/harness-release/SKILL.md`。普通开发任务不执行 release commit、tag、稳定版安装、上传或 GitHub Release。

## 桌面宠物与助理窗口

改动桌宠窗口、交互或播放时执行：

```bash
pnpm exec vitest run src/core/desktop-pet src/features/desktop-pet src/core/runtime/desktopPetBridge.test.ts
(cd src-tauri && cargo test desktop_pet --lib)
pnpm build
```

现有测试覆盖通知优先级及按会话计数、窗口命令白名单、图集与随机动作导入、路径与体积限制、原画白名单读取、固定布局和缩放、混合 DPI 拖动的坐标计算、透明命中区，以及视频状态插播、轮播连续性和 Blob URL 清理。macOS 的窗口策略回归验证排除轮换时保留跨 Space 属性，移除互斥标记且重复应用不变。

以下行为需要在 macOS 图形会话人工验收，单元测试不覆盖真实系统切换器和鼠标事件：

1. 显示大肥鱼，系统窗口轮换及 AltTab 中没有桌宠条目；主窗口和已打开的独立助理仍可切换。首次显示和长按拖动不抢其他应用的输入焦点；单击打开助理后能正常输入。
2. 隐藏再显示桌宠、切换宠物并重启应用，仍保持上述窗口行为。
3. 在不同缩放的显示器间长按拖动，指针偏移连续；释放后不误开助理。通用宠物透明留白允许点击下方应用，大肥鱼各缩放下角色、命中区与角标对齐。
4. 可见时连续播放待机与随机动作；运行、待回应及失败状态各插播一次后继续轮播，重复快照不重置。隐藏或减少动态效果时停止视频播放，缺少素材时有静态预览。
5. 桌宠可见时关闭主窗口，通知采集继续；通过 Dock 或“查看通知”恢复主窗口，关闭助理后执行继续，完全退出后所有窗口结束。

自动测试使用临时目录和模拟素材，不读取真实宠物目录、不下载原画包。素材、窗口与权限的实现入口见 [desktop-pet.md](desktop-pet.md)。

## 输入纠正

```bash
pnpm exec vitest run src/core/input-correction src/features/conversation/InputCorrection.test.tsx src/features/conversation/ModelInputCorrection.test.tsx src/features/settings/InputCorrectionSettings.test.tsx src/core/runtime/compassBridge.test.ts
(cd src-tauri && cargo test --lib input_correction)
python3 tools/input-correction/scoring.py
```

模型测试使用延迟/失败的假 bridge，不调用真实 Compass 或读取真实凭据。覆盖分句与尾段停顿、句子版本/边界、后文继续输入、前文插入、旧文恢复、立即发送与会话切换、IME 延后应用、粘贴遮蔽、删除后手动恢复、选区及高亮。Rust 校验固定 Gemini low 参数，以及真实评测里出现过的版本、sync/async、仓库重命名和不可见字符误改。修改链路仍须执行 `pnpm build`；真实模型评测属于显式运行的离线工具，不进常规CI，见 [实验记录](../docs/experiments/input-correction-20261217.md)。

## 输入法诊断

主会话与助理共用输入框通过现有 `recordClientDiagnostic` 写入轮转日志，`area` 为 `composer-ime`。记录组合输入生命周期、相关 `beforeinput` / `input`、焦点、Enter/Escape/Tab，以及未由原生 input 观察到的 React 文本更新（`value.updated`）。`context` 带输入框随机 ID、会话 ID 外层关联、事件顺序号和观察时间；只保留长度、光标位置、组合状态及三种单引号数量，不记录正文、组合输入内容或普通按键。普通非组合输入不逐键记录，含单引号的输入例外。每个输入框每 10 秒最多 200 条，下一条可写记录的 `suppressed` 表示省略条数；日志中断、事件缺口和单引号数量本身都不能直接归因于输入法。

```bash
pnpm exec vitest run src/features/conversation/ComposerDiagnostics.test.tsx src/features/conversation/InputCorrection.test.tsx src/features/assistant/HarnessAssistant.test.tsx
rg --no-filename '"area":"composer-ime"' ~/.codex-harness/logs/harness-*.jsonl | tail -100
```

自动测试覆盖事件顺序、组合结束后的最终提交、原生输入与程序更新区分、不含正文、日志限流、写入失败和卸载清理。微信输入法在 macOS WebView 中的真实事件顺序需实机复现核对；下次异常时用大致时间定位，无需手动开启采集或保存内存缓冲。

## Radar 诊断

Radar 使用同一份轮转诊断日志，`area` 为 `codex-radar`。`fetch.completed` 记录当前四项测试的数据源、轮次、行数和失败项数；`fetch.failed` 记录失败原因，`cache.hit` / `cache.stale` 区分直接命中缓存和更新失败后返回旧缓存。日志不保存接口响应正文。离线 fixture 对照官网同轮 46 档的分数、费用与耗时，验证原生层完整保留数据，避免混用旧 64 题数据。前端验证固定 9 档的分组、不可用档位保留与恢复、默认只比较三个 Sol 档位，以及手动选择和刷新后的设置保留。

```bash
rg --no-filename '"area":"codex-radar"' ~/.codex-harness/logs/harness-*.jsonl | tail -50
```

## Codex 输入黑箱对照

Harness 与 CLI 的核对要区分两个层次：

1. **客户端协议层**：比较两者发给同一个 App Server 的 `thread/start`、`turn/start` JSON。重点检查 `input` 数组中的 `text`、`mention`、`skill`、`localImage`，以及 cwd、workspace roots、model、effort、权限和来源字段。
2. **模型上下文层**：比较 App Server 解析 AGENTS、Skill、MCP、文件 mention 和历史后形成的最终上下文。普通 App Server 日志通常不会暴露完整 prompt，因此不能仅凭客户端 JSON 宣称最终上下文完全一致。

推荐使用隔离临时 workspace、相同 Codex CLI/App Server 版本、相同配置和相同输入。先做不触发模型生成的请求捕获或协议回放；若必须发送真实 turn，要使用最小、无副作用的 prompt，并记录其 token usage。

对 `@` 文件和 `$skill` 至少覆盖：空格/中文路径、多文件、重复选择、删除 Skill 标记、相对路径、无 workspace，以及 CLI 支持而 Harness 可能未实现的行号或范围语法。对照结果应保存为结构化 fixture，不保存真实 prompt、回复或凭据。

历史隔离对照已确认一个 CLI 细节：交互式选中 `$demo-skill` 后，CLI 的 `turn/start.input` 会同时包含文本项
`$demo-skill ...`、文本项里的 `text_elements` 占位信息，以及独立的 `{ type: "skill", name, path }` 项；其中
`text_elements[].byteRange` 是 UTF-8 字节范围，不是 JavaScript 字符下标。位置参数里直接写 `@README.md`
则仍然只是普通文本，不能代替在交互 Composer 中实际选中文件建议项。该次 CLI 0.151.0 的交互式文件选择也捕获到：选中后 `turn/start.input` 是不带 `@` 的路径文本，未带结构化 `mention`。2026-09-16 已确认按 CLI 行为对齐：Harness 选中文件后把路径写回输入框文本随消息发出（App Server 不会把结构化 `mention` 放进模型上下文，此前 @ 文件后模型收不到路径即由此产生）；文件选择器/旧草稿残留的文件附件也在 `composerInputs` 兜底内联为路径文本。上述版本是验证时的快照，升级后按实际版本 schema 与隔离对照复验。

## Claude 项目工具

`node --test src-tauri/claude-adapter/daemon.test.mjs` 在临时 HOME 和 socket 中使用真实 SDK MCP server 验证工具发现、身份字段拒绝、工具结果进入回答、query 复用及恢复。共享业务规则由 `cargo test project_tools --lib` 验证；`cargo test project_doc_server --lib` 验证管理入口认证与旧项目 CLI 路径关闭。测试不调用真实模型或读写真实项目。

## Token 埋点

当前不引入 Grafana 或新的指标数据库。Rust 原生层会把诊断日志写入
`~/.codex-harness/logs/harness-<version>-<timestampMs>-<pid>-<segment>.jsonl`，每段约 2 MiB，按版本分文件且轮转后永久保留；日志只保留
turn 来源、model、effort、耗时、状态和数值 usage，不写 prompt、回复、文件内容或完整 MCP 结果。

快速查看最近的 Codex usage：

```bash
rg --no-filename '"area":"codex-usage"' ~/.codex-harness/logs/harness-*.jsonl | tail -20
```

`usage.updated` 中的 `last` 是最近一次 usage，`total` 是会话累计值；做成本比较时按
`last` 聚合，不能把多次累计值相加。`request.started` / `request.completed` 中的
`turnTrigger`、model 和 effort 用来区分标题生成、Quick Agent、失败继续和回传；缺少
`turnTrigger` 的普通 turn 归为 `conversation`。`turn/start` 的 `request.completed` 会记录
`resultMeta.turnId`，可和 `usage.updated.fields.turnId` 关联，避免只按时间猜测
某个 turn 的来源。

会话费用诊断使用 `area=codex-cost`：`read.started` / `read.completed` / `read.failed`
通过 `threadId` 与 `attemptId` 关联一次查询，记录触发来源、耗时和分类错误。
`read.completed.context` 只投影 `threadUsage` 的形状，以及三个已知金额字段
（`estimatedUsageCreditsMicros`、`estimatedUsageUsdMicros`、`nativeUsageUsdMicros`）
的类型与有限数值；区分缺失、null、无效值和零，不保存原始字符串或完整回包。
`source` 与 `selectedUsdMicros` 记录最终选择，`reason` 区分无会话用量、无有效数值和无美元金额。
`refresh.applied` / `refresh.discarded` 表示查询结果是否应用到当前会话视图，失败后保留的金额在界面标记待更新。

```bash
rg --no-filename '"area":"codex-cost"' ~/.codex-harness/logs/harness-*.jsonl | tail -30
```

路由费用回归：`pnpm exec vitest run src/features/conversation/useRelayChildCost.test.tsx src/features/conversation/conversationStats.test.ts src/core/runtime/threadCreditUsageBridge.test.ts` 和 `cargo test --locked thread_costs --lib`。覆盖原生金额缺失/回退、网络失败、归档子会话、登记查询失败、迟到结果、保留金额的待核对展示，以及临时 SQLite 重启恢复、多连接合并和旧数值日志的一次性恢复。`snapshot.applied` 诊断只记录金额、来源、时间和待核对状态；原始 `read.completed` 数值仍反映接口实际回包。

长期分析数据由 `src-tauri/src/codex_analytics.rs` 及子模块写入 `state.sqlite`，与轮转诊断日志分开。测试覆盖：重复累计签名不重复累加、相同 `last` 不同累计值正常计入、回退/缺口标记不完整、未登记轮次隔离、启动应答/子 Agent 的事件顺序、Skill 选择与读取分离、MCP call ID 幂等、模型覆盖、按事件时间过滤、全范围汇总与分页。测试数据库及 WAL 不得出现正文或完整 Skill 路径，所有测试使用临时目录或内存数据库。

默认计数器不调用模型或网络，使用 `tiktoken-rs` 的 `o200k_base` 在后台线程本地分词；超过 64 KiB 或缺失的单项内容保留事件并标记未计数，不按整文件猜测部分读取体积。可选官方模式调用 `/responses/input_tokens`，必须使用有界队列、单并发和短超时，缺少密钥、限流或网络失败时保留本地结果。官方 usage 与细分计数只并列分析，不能相加后冒充实际 Token。

## 会话中途建立项目记忆

`project-onboarding` 测试覆盖完整历史分页、长记录分段、用户确认后执行、遗留 Agent 申请不自动执行、待选项恢复、逐秒版本检查与取消、迟到结果丢弃、成功卡按用户下一条消息发送成功收起、fork 继承项目绑定、版本冲突、保存回执恢复与来源空闲时绑定。Rust 在临时 SQLite/目录验证整批回滚、旧段落纳管后替代、待办关闭、请求去重和绑定完成标记。CLI 使用本地 HTTP fixture；真实 Provider 的原生发现复验仍只请求本地假模型。入口、截图与本次复验结果见 [从会话建立项目记忆](../docs/project-doc-onboarding.md)。

## Codex 原生项目工具

显式运行 `node .agents/skills/harness-codex-audit/scripts/verify-dynamic-project-tools.mjs`，使用隔离 HOME/CODEX_HOME、真实 App Server 与本地模型桩验证双会话映射、工具结果回传、进程重启后的恢复及 Fork 继承。它不连接日常 daemon 或真实模型，不加入常规 CI。业务层由 `project_tools` Rust 测试验证身份覆盖拒绝、跨项目隔离、状态审批、修订冲突、实例归属和写入回执。验证范围及版本见 [原生项目工具验证](../docs/native-project-tools.md)。


## SuperBot 路由子会话

`cargo test --lib` 覆盖指定云端任务归并、发送结果未知、跨实例处置去重、受阻批次重启后不回传、用户恢复后仅回传一次，以及分类接口的本地 HTTP fixture。所有凭据、SQLite 和日志使用临时目录，云端网络测试不读取进程中的真实 `MULTICA_TOKEN`。

手动执行 `cargo test --lib relay_worker_decision::tests::live_worker_outcomes -- --ignored --nocapture`，使用合成需求调用已部署的 Decision 2B；验证肯定/否定结果、必查来源受阻但已有部分结论、允许替代、查无记录、缺本机工具、待补充/批准、额度/登录异常和只承诺未来执行。它不创建 Collab 会话或启动 SuperBot。前端对应处置卡片、通知不填父草稿、IPC 和跨 Provider 父子导航由 Vitest 验证，UI 改动需 `pnpm build`。

## Claude 原生进度与子 Agent

`pnpm test` 覆盖任务快照回放、失败/未确认工具过滤、原生 Task ID、子消息隔离、单 Agent 停止不影响父会话/同级任务、历史 attachment 链恢复、路径越界拒绝、重连刷新和返回保留草稿。daemon fixture 使用临时 HOME、假 SDK 和临时 JSONL，不访问用户历史或调用真实模型。

`tests/visual/claude-native-progress.html` 直接渲染生产会话组件、原生进度组件和右侧导航，bridge 使用内存 fixture。按 `tests/visual/README.md` 运行浏览器检查；这验证渲染与交互，不替代真实 SDK 控制链验证。

## Claude 异步任务、Router 与 fork

前端测试覆盖首次路由、手动选择跳过、路由/发送失败重试、后台完成不切会话、过时读取不覆盖新选择、原生来源 UUID、分支设置和项目继承。Rust 测试使用临时目录验证普通 Claude 等待的审批、重启恢复、忙时派发、通知不启动轮次，以及 Provider ID 和归档状态不会被后台更新覆盖。

`node --test src-tauri/claude-adapter/daemon.test.mjs` 额外通过真实 SDK 在临时 HOME 中验证 fork 截断与来源文件不变，fake SDK 验证 busy 拒绝与 Provider 恢复；均不调用模型。手动运行 `node .agents/skills/harness-runtime/tests/verify-claude.mjs` 用真实本机 Claude CLI 验证原生管理 Skill 发现，使用临时 HOME 和拒绝模型调用的本地 API，不提交 prompt、不读取本机凭据。可用 `CLAUDE_BIN` 指定 CLI。

浏览器验收入口及截图见 [Claude P1](../docs/claude-p1.md)。
