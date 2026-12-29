# Agent 交互范式

定义 Harness 内多个 Agent 协作的语义、现有接口与实现边界。模式描述协作目标；标为规划的能力不作为已实现接口使用。

术语以 [glossary.md](glossary.md) 为准；本文只定义范式，具体命令/面板实现见各自功能代码。

## 一、三种交互模式

按"主权是否转移"和"是否需要回传"区分。三者本质不同、协议不同，不要混用。

### 模式 A：主从 · 单次（fire-and-forget / 委托）

一次性把繁琐任务交给子 Agent，**主 Agent 不关心返回值**，出问题由用户自己看。

- 关系：委托，一次性。
- 结果流向：用户自己看（或一个 toast 通知）。
- 主 Agent 状态：不受影响。
- 关键机制：发起 + 工作区隔离。
- 对应实现：快捷 Agent 坞里的 Job / Run。

### 模式 B：主从 · 带反馈（delegate / 委托-回传）

把任务派给子 Agent，**结果必须回传给主 Agent 验收**，可能多轮返工。luna 开发模式是代表。

- 关系：委托，**多轮**。
- 结果流向：回传给主 Agent（经人审批）。
- 主 Agent 状态：**活着，等待验收**。
- 关键机制：**回传通道 + 会话归属（链接元数据 + 状态机）**。
- 对应实现：luna 线程。

> **实现取向：路线 B（Harness 纳管）已落地。** 子 Agent 是与主会话**平级**的独立 Codex thread，由 `agentRuns.start({ mode: 'delegated' })` 创建，编排者是 Harness + 人，不是主 Agent。Codex 原生子 Agent 的编排和结果汇总由主 Agent 负责，见第十一节。luna 插件（`src/plugins/luna`）注册 quickAction，触发 delegated run；回传走 `DelegationReturnCard`（注入/查看/忽略 + 验收意见反向回传），全程塞草稿经人审批、不自动发 turn。

### 模式 C：接力 / 继任（relay / succession）

一个会话干不完（上下文满、聊得太多、或冷却太久担心缓存失效），把**状态快照**交给下一个会话继续，上一棒退役、不回头。

- 关系：继任，主权转移。
- 结果流向：变成下一棒的**初始上下文**。
- 主/旧会话结局：**退役**，新会话接管。
- 关键机制：**交接文档**（自包含，不依赖上一棒会话）。
- 当前入口：`/handover` 命令。提示词插件的接力链仍属规划；旧会话不会自动退役或归档。

> 关键区分：模式 B 的核心难题是"回传"，模式 C 的核心难题是"交接文档"。两者机制骨架相同（spawn + 注入 + completion），但 completion 语义相反。

## 二、六条不变式

以下约束适用于 Harness 编排的交互。Codex 原生子 Agent 见第十一节。

1. **单向数据流，plugin 不直连 App Server。** 一切 Agent 间交互经由 Harness 核心（Rust/bridge）。子 Agent 不能把消息直接塞进主 Agent 会话；用户与 Harness 是唯一编排者，普通委派中 Agent 之间不自治互发；团队模式按第八节、路由会话按第十节的受控调度运行。
2. **每次 run 只绑定一个发起 thread。** 记录 origin；handover 这类 succession 强制一对一，禁止广播。
3. **普通委派回传必须由用户触发。** 回传卡先填输入草稿，用户确认后发送；旧快捷回传按钮由用户点击后直接启动父会话一轮，并拒绝 active 父会话。子 Agent 不自行写主 Agent 上下文。团队内部结果由核心组装到下一次独立执行，不注入用户主会话，最终结果仍由人验收。例外：路由会话派出的轮次结束后，由核心自动把子会话汇报回调给路由会话（第十节）。
4. **交接产物是自包含文档，不是会话引用。** 新 Agent 靠文档冷启动，不需回读上一棒会话。会话绑定只用于血缘追溯，不用于取内容。
5. **交互语义与接口分别定义。** 快捷 Job 的 `completion` 当前只有 `detached / return-to-parent`；核心 Run 的 `mode` 是 `detached / delegated`。`succession` 描述 handover 的接力语义，尚无统一 completion 枚举。
6. **成本记账是结构一部分。** 每个模式要能讲清谁付 token、省在哪，作为选型依据而非事后分析。

## 三、现有接口与完成语义

| 层次 | 字段或入口 | 当前行为 |
| --- | --- | --- |
| 快捷 Job | `completion: detached / return-to-parent` | 独立查看；或完成后允许用户手动回传 |
| 核心 Agent Run | `mode: detached / delegated` | 后者必须有父会话；快捷 Job 的 `return-to-parent` 映射为 `delegated` |
| 委派回传卡 | `buildReturnDraft / markReturned / childThreadForFeedback` | 结果与验收意见先填入目标草稿，用户发送 |
| 旧快捷回传 | `returnToParent` | 用户点击后直接启动父会话一轮；父会话 active 时拒绝，成功后记录一次回传 |
| 接力 | `/handover` | 单独生成文档并填入新会话草稿，不经过统一 completion 字段 |

`silent / notify / return-to-parent / succession` 是早期统一枚举方案，尚未整体落地。新增调用应使用 [Run 类型](../src/core/agent-runs/types.ts) 与 [快捷 Job 配置](../src/plugins/quick-agent/config.ts) 的实际字段。普通委派不自动形成父子验收循环。

## 四、模式 B（luna）全流程与状态机

### 当前链路

```text
用户启动 delegated run → 独立子会话执行
  → 完成后显示回传卡 → 用户注入主会话草稿 → 用户发送并验收
  → 在卡片填写意见 → 填入子会话草稿 → 用户发送后继续
```

主会话自由执行，不轮询子会话；卡片由 Run 状态更新驱动。子到主方向提供注入、查看和忽略；主到子方向使用卡片里的意见输入框。消息级“回传给 Luna”按钮仍未实现。

[AgentRun](../src/core/agent-runs/types.ts) 持久化 `runId`、`parentThreadId`、`childThreadId`、执行 `status` 和 `returnedAt`。卡片的“等待验收”、忽略状态和未发送意见是组件本地状态；旧设计中的 `executing / awaiting-review / feedback-delivered / closed` 尚不是独立持久状态机。

### 内容与恢复边界

- 父子是平级独立会话，`parentThreadId` 只记录归属，不自动共享父会话历史。[Luna 启动器](../src/plugins/luna/index.tsx) 当前发送固定实施请求，尚未自动附上主会话已对齐的技术方案；不能依赖它自动交接完整需求。
- 成功注入或忽略后保存 `returnedAt`，同一 Run 不重复提供首次结果。失败 Run 只提供查看或忽略。手动意见继续由用户发送，不自动重置为新的验收循环。
- 来源会话归档后的自动“仅查看”降级、持久验收状态和消息级意见选择仍是待完善能力。恢复或新增入口时需显式处理，不能把旧设计的状态图当作已有保障。

实现与校验入口：[运行服务](../src/core/agent-runs/service.ts)、[回传卡](../src/features/conversation/DelegationReturnCard.tsx)。

## 五、模式 C（handover）机制与存储

当前保留已有 handover，双向链接、旧会话退役、独立总结路径和提示词接力链暂缓扩展；排期以 [产品路线图](../ROADMAP.md) 为准。下文的未实现设计不作为近期任务。

### 当前 handover 链路

```
主Agent按模板生成总结 → Harness补充确定性工作区状态(零token)
  → 渲染交接文档 → 开启新会话并把文档注入其输入草稿(不自动发送)
  → 新会话继承工作区；旧会话保留，文档头记录来源
```

- 总结先进入未发送草稿，用户可审查、编辑并决定发送时机；草稿按核心 Composer 规则保存到 `state.sqlite`，发送成功后清除。交接文档另存文件，不复制已发送会话正文到状态库。
- 确定性部分（git 分支、改动文件、工作区路径）由 Harness 用占位符填充，不花模型 token。
- 主 Agent 的总结输出用 `<handover-summary>` 标记包裹，Harness 按标记提取，不依赖自然语言解析。

### 存储边界（沿用 state.sqlite 边界）

- **交接文档 → 文件**：`~/.codex-harness/handover/<doc-id>.md`。正文和文件头保存在文件中；需要引用时沿用普通文件路径输入。新会话的未发送草稿副本使用核心草稿持久化。
- **簿记元数据 → Harness 生成的文件头**：doc id、源会话、模板版本、时间戳、工作区/分支以 YAML front matter 写在文档头部（`renderHandoverFrontMatter`），**不进模板、不进新会话草稿**——新 Agent 只看正文，血缘簿记是 Harness 自己的事。state.sqlite 侧元数据（含旧会话 `handed_over_to`）尚未实现。
- 血缘：当前由文档头 `continued_from: <old-thread-id>` 承载；旧会话元数据记 `handed_over_to: <new-thread-id>` 是设计目标，待补。
- draft 注入时把**正文**（不含文件头）**拷贝**进草稿（非引用），用户编辑只影响草稿，文件保持官方版本。

### 模板

- 两个文件，均在 `~/.codex-harness/templates/`：
  - `handover.prompt.md` —— 发给主 Agent 的总结指令（控制"怎么总结"）；
  - `handover.template.md` —— 正文骨架（控制"新 Agent 看到什么"，含占位符）。
- 默认值内置在代码里，首用时物化到该路径，之后归用户所有；设置对话框新增 `templates` 面板可编辑。
- 模板占位符（正文）：`{{title}}` / `{{workspaceRoot}}` / `{{gitBranch}}` / `{{changedFiles}}` 由 Harness 填充；`{{summary}}` 由主 Agent 输出填充。簿记占位符（`{{docId}}` / `{{sourceThreadId}}` / `{{createdAt}}` / `{{templateVersion}}`）v2 起移出模板，由 Harness 直接生成文件头。
- 当前 handover 使用这份模板；提示词接力共用模板是后续接入约定，接力链 UI 尚未实现。

实现入口：[useHandover.ts](../src/features/handover/useHandover.ts)、[文档渲染](../src/features/handover/document.ts)、[草稿持久化](../src/features/conversation/composerDraftStorage.ts)。

## 六、提示词接力 = 交接文档的可选载体

以下为暂缓的接力链设计，当前没有完整实现。提示词插件拟作为交接文档的载体与版本链，不承担 Agent 编排：

- 持有的是结构化交接文档（同一模板），每完成一棒追加一段，形成接力链。
- **消费侧唯一原语是"注入输入框（经审批）"**；挂进接力链是可选增强，不强制。
- 不绑插件：跨项目或未装提示词插件时，handover 文档仍可独立注入。

## 七、已实现与待完善范围

**Handover 已实现**：主 Agent 总结、工作区状态补充、文档文件、继承工作区的新会话草稿。来源血缘记录在文档头；双向会话链接和旧会话自动退役尚未实现。

**委派已实现**：

- **luna 回传运行时**：`DelegationReturnCard`（`src/features/conversation/DelegationReturnCard.tsx`）——delegated run 完成时出现在发起会话输入框上方，提供注入（塞草稿经审批）/查看/忽略；注入后进入等待验收态，可输入意见**反向回传**子 Agent 草稿。事件由 agent-runs 的 run 完成状态驱动，无轮询。
- **底层共享机制**：`AgentRunService` 新增 `buildReturnDraft` / `markReturned` / `childThreadForFeedback`（塞草稿而非直接发 turn，落实不变式 3）；spawn + 注入 + origin 元数据复用既有 agent-runs。
- **Luna 纳管为路线 B**：`src/plugins/luna` 改为注册 quickAction 触发 delegated run。

**后续能力**：

- 提示词接力链 UI（交接文档挂链、版本链可视化）。
- 独立临时 Agent 总结路径（上下文已接近满、主 Agent 会先触发 compact 时）。
- 底层机制进一步抽象（把 handover v1 重构进共享 spawn/注入原语）。
- 消息级“回传给 Luna”、持久验收状态、归档来源降级，以及 Luna 启动时显式传递实施材料。当前卡片的意见输入框仅负责草稿回传。

**普通委派保持人工回传**；用户启动的团队任务按下述规则允许有限自动协作。


## 八、成员与团队任务

用户可以直接指派成员，也可以把任务交给团队队长。身份、任务和一次执行分别管理：成员保存职责与配置；任务保存目标、名单快照、预算和验收状态；每次执行仍由 `harness.agentRuns` 创建独立会话。

| 环节 | 行为 |
| --- | --- |
| 创建 | 保存任务说明和成员配置快照，不调用模型 |
| 启动 | 用户授权本任务有限自动执行；不扩大合并、发布、外部发送权限 |
| 派发 | 队长只读，每轮最多指定一个名单内成员；核心校验结构化决策后启动 |
| 工作区 | 首次写任务创建隔离 worktree，后续成员沿用本任务工作区；同任务顺序执行 |
| 结果 | 核心读取已完成执行的结果供队长判断，不能靠模型输出直接宣告完成 |
| 预算 | 每次队长和成员执行都计数，重复派给同一成员计返工；时间窗口到期中断活动执行并暂停 |
| 暂停与停止 | 停止后续调度并请求中断活动执行，保留分支、工作区和记录 |
| 重启 | 不自动继承调度所有权；用户检查后继续，存在活动执行时禁止重复接管 |
| 验收 | 队长只能提交待验收；用户决定通过或填写返工意见 |

调度记录先落文件，再启动 Agent。文件写入比较版本并通过 SQLite 写锁协调窗口，冲突时停止调度，不覆盖更新的状态。未经确认的启动状态不自动重放。队长输出解析失败、指定未知成员、预算耗尽或成员失败时暂停并显示原因。

成员记忆分为通用经验与来源工作区经验，正文保存为 Markdown。每次执行只读取当前成员的这两个范围；隔离 worktree 使用任务的来源工作区作为记忆归属。结果保存为记忆需用户编辑并确认，职责指令不由结果自动改写。此范围选择属于上下文管理，不宣称构成宿主文件访问权限隔离。

此处的预算是执行次数、返工次数和时间窗口，不承诺 Token 或费用硬上限。应用关闭后运行时可能继续当前执行，桌面调度与时间检查暂停，重启必须人工接管；需要常驻调度时应迁移到原生服务，不以 UI 定时器承诺离线运行。

## 九、外部异步等待

外部异步等待使用 `asyncWaits.*`，由 Harness 原生调度。CI / SDP 终态只通知并预填来源会话草稿，不自动发送；SeaTalk、sleep 和获用户批准的自定义任务按登记动作自动继续来源会话，忙时等待空闲，不自动插话。自定义检查器必须经过界面审批。上述行为不改变普通 Agent 委派的人工回传规则，也不扩大后续外部操作授权。生命周期、存储和发送去重见 [架构](architecture.md#异步等待) 与 [管理契约](../docs/management.md)。

## 十、路由会话（relay）

路由父会话负责拆分、核实和汇总。优先续用原执行者，调研转开发、纠正和返工沿用原会话。用户指定新建、独立并行工作、独立审查或原会话无法恢复时再新建。断线先核对原任务，派发时保留用户决定及原因，建议不能当授权。

父会话复用原生项目工具，按自身绑定读写跨任务共识，沿用审批规则。子会话不自动继承绑定，未绑定项目也可协作。早期方案见 [讨论记录](../docs/relay-project-document-discussion.md)。普通会话按需获得派发能力仍 [暂缓](../docs/ordinary-session-relay-discussion.md)。

- 入口：侧栏中间的路由会话按钮跟随右侧所选 Provider。选中 Superbot 时提示暂不支持。`harnessctl sessions create --relay` 创建 Codex 路由会话。会话固定在 `~/.codex-harness/workspaces/relay`，不走工作区自动选择；普通会话不能转成路由会话。
- 会话主区的「路由会话」页签用同一张图连接用户输入、父会话和子会话，点击连线查看首轮请求、首次派发、续派或接手。父会话节点旁的按钮切换 Codex 与 Claude 的请求预览。两者共用可编辑的父会话指令，恢复默认后使用当前版本内置指令。Claude 在下一轮创建查询时加载，Codex 在新建或由 App Server 重新加载会话时读取。已经加载的 Codex 会话沿用当前指令，单纯切换界面或恢复连接不强制重载。
- 子会话节点旁的按钮切换 SuperBot 与本机 Codex 的请求预览。首轮和续派通过两条连线打开。设置中的同一份派发偏好在父会话指令末尾、SuperBot 首派前缀和新建 Codex 子会话的固定指令中使用，任务明确要求与授权优先。SuperBot 和本机 Codex 的固定指令分别可编辑。续派只传本轮消息，已创建的子会话沿用首轮上下文。云端历史解析只用前缀字节长度与摘要剥离首条消息的前缀，不额外保存云端正文。
- 路由父会话共用 `harness_session_spawn / send / wait / read / list / read_reference / archive / restore / inspect`。Codex 在 `thread/start` 注册 dynamicTools 并传入 `developerInstructions`，恢复时补传指令。现有 Codex 会话沿用创建时的工具。Claude 在 SDK 会话内 MCP 注册同一组工具并传入 `systemPrompt`。工具调用随当前轮次回到发起该轮次的 Harness 连接。普通会话和子会话没有这组工具。
- `harness_session_read_reference` 通过应用的只读管理服务精确定位用户贴出的 Codex 或 Claude 引用，并可按页查该会话的用户和助理正文。用法由共享工具描述和参数提供，支持跨工作区和已归档会话。
- `harness_session_list` 返回当前可见工作区，与侧栏使用同一份目录，包含自动发现的项目。目录不可用时仍返回子会话和状态，并标明工作区目录读取失败。
- 父会话通过 `harness_session_spawn.provider` 选择 `auto`（默认）、`codex` 或 `superbot`。`auto` 在任务含 `seatalk://`、`harness-message://` 或指定本机工作区时直派 Codex，其他情况优先 SuperBot。记录父子关系（`relayParent:` / `relayChildren:`），不把本机目录、Skills、凭据或项目背景自动上传。本机直派和接手均在未指定目录时调用工作区 Router。
- Harness 新建本机 Codex 子会话时默认使用 GPT-6.2 Sol、`medium` 推理强度。直接派发和从 SuperBot 接手共用此默认值。
- SuperBot 回调先经 Decision 2B 分类：可汇报结果、能力不足、待补充/批准、额度/认证受阻、未知。分类只判断执行停点，不代替产物验收；否定的业务结论仍可正常汇报。因工具或权限限制漏查必需来源时，即使给出了部分结论也按能力不足处理。以用户最新要求为准，允许替代的来源可按约定替代。空回复、执行失败、分类失败、候选概率未超过半数或输入超限不得按成功回传。
- 受阻时暂停回调并发普通通知，不启动父会话、不填父会话草稿。用户在云端子会话页补充并继续、重新检查（也可核对在 Collab 的直接续聊结果），或手动选择 Codex 接手。暂停状态和同批次阻塞在重启后保留；同批次其他结果等处置完成后统一回传，其他批次独立运行。
- 路由父会话也展示受阻卡片。用户点击「完善 SuperBot 能力」才会直接发送独立的修复请求，原任务继续暂停。点击「直接回传当前结果」放行指定轮次并等待同批次其他任务。
- Codex 接手使用普通本机会话，携带原任务、云端对话资料和核对已有操作的说明。先在原批次登记接手回调，再将 SuperBot 标为已转交。两条汇报使用各自的真实身份，全批次只投递一次。`harness_session_list` 通过 successorThreadId 和 predecessorThreadId 标明交接关系。保留云端历史和接手会话入口；不自动创建第二次接手。Codex 父会话沿用已保存的审批和沙箱设置，Claude 父会话按其权限模式设置；固定子会话指令经 `developerInstructions` 写入并按创建时的内容在恢复时补传。
- 云端派发与处置先记录发送意图，超时或结果未知不自动重发。未知云端发送仅在用户核对后可重新检查；未知 Codex 接手须先核对新建会话，不自动再开一份。诊断日志只保留任务/会话 ID、固定错误分类、Decision 分类和耗时，不记录对话、工具正文或凭据。
- 本机 Codex 新子会话读取「设置 → 模型 → Codex 默认模型」的模型和推理强度，SuperBot 转本机接手也采用这些默认。新注册的父会话工具支持在 spawn 传入 `model`、`effort`，此时 `auto` 走本机 Codex。父会话可通过 `harness_session_set_model` 设置空闲的直属 Codex 子会话，保存后下一轮生效，调用本身不启动轮次。输入框和父会话工具共享会话设置。已有 Codex 父会话仍沿用创建时的工具定义，可在子会话输入框切换模型。
- 默认派完一批再单独调用无参数的 `harness_session_wait`。核心按父会话和父轮次取尚未交付的子任务，全部结束后在原工具调用中返回汇报，失败和中断一起返回。支持同一轮反复派发和等待。等待期间模型不轮询。用户明确要求后台执行、旧会话没有等待工具或等待连接断开时，尚未交付的结果沿用后台回调。
- 插话保留子任务。Codex 接受 steer 后唤醒等待工具，Claude 沿用中断当前查询后发送插话的方式，原批次走后台回调。用户点停止时，取消当前父轮次的回调并按派发的轮次或云端任务 ID 停止尚在运行的子任务，之前轮次的后台任务不受影响。
- 后台回调：只有路由会话经 spawn/send 发出的那一轮会回调。核心登记内部异步等待 `Target::Session`，子会话 `turn/completed` 后立即检查并保存结果。同一父轮次派发的子轮次全部就绪后合在一条消息里送回，失败和中断也随结果汇报。不同父轮次互不等待，旧记录没有父轮次时沿用原投递。父会话忙时排队。「路由会话」页签的回边用运行时同一套消息组装查看单条和批次预览。IPC/CLI 不能创建该类型。用户直接在子会话里的对话不回调，路由会话用 read 查看。
- Harness 记录通过本机应用向子会话发送的用户直接输入和追加消息的轮次 ID。父会话下一轮及 list 提示未读变化，不主动唤醒。回调保留每份最终回复前 4,000 字，超长附补读指引。完整送达且无用户追加才可跳过。
- read 默认查未读，返回同轮全部用户文本和最终回复。`all=true` 含已读，`turnId` 精确补读，沿 `nextCursor` 查更早历史或下一段。单页按 40,000 字节控制，只有完整返回的已结束轮次记已读。仍计入未读提醒的用户直接输入必须返回正文，不能仅凭同轮回调已送达跳过；完整返回并记已读后提醒消失。诊断日志的 relay 区记录工具调用、轮次、分页和截断元数据，避免写入正文。
- archive / restore 每批最多 20 个直属子会话，逐项返回结果。归档保留父子关系，运行中、待回调或待处理的子会话不能归档。默认保留长期负责人和用户近期在用的会话。
- inspect 只能在直属本机子会话的 Git 仓库根目录只读查看 HEAD 文件、文字搜索、最近提交和相对 HEAD 的差异。实现与外部操作仍由子会话负责。
- 提问：父会话对话区展示直属子会话的待回答问题，保留来源会话与原始请求身份；父子入口共用答案草稿和提交接口。审批继续使用原审批流程，不作为普通问题镜像。
- 派发展示：真实成功派发回执显示为可点击的子会话名称；只有同时存在独立“已派发。”确认时才收起该确认，即时答复、链接、问题、失败和回调登记警告仍展示。原始模式保留原文；回调中的子会话原文可展开。纯派发轮次跳过完成弹窗和关注结果提醒。
- 界面：侧栏把子会话挂在路由会话行下（跨工作区）；主面板右侧 `RelayDock` 在路由会话里列子会话及状态点，在子会话里提供返回入口，样式约束见 [frontend-style.md](frontend-style.md#右侧路由会话跳转栏)。系统通知插件跳过子会话的完成弹窗，侧栏继续标记新回复。
- 受控范围：同一路由会话最多 6 个子会话同时等待回调；父会话本轮被中断不影响子会话回调，父会话归档/删除则暂停。自动回调不授权合并、发布或扩大外部操作。


## 十一、Codex 原生子 Agent 与 Ultra

Codex 主 Agent 可以创建子 Agent 会话、并行分配工作并汇总结果。项目讨论中把允许主 Agent 主动派工的用法称为「蜂群」。在 Codex 0.177.4 的多 Agent v2 内置策略里，`ultra` 选用主动委派，主 Agent 按任务决定是否启动子 Agent。其余推理档位允许按用户、项目或 Skill 的明确要求派工。模型目录和运行配置可以覆盖内置策略。[Codex 源码](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/session/multi_agents.rs#L100-L139) · [子 Agent 文档](https://developers.openai.com/codex/subagents)

输入框的推理强度下拉框按 App Server 模型目录提供档位。支持 Persistent 的模型会显示 `persistent`，放在 `max` 后面。选中后使用紫色胶囊和沿边缘移动的白点，系统减少动态效果时白点静止。「Ultra（主动委派）」按钮是同一会话 `effort` 的快捷入口。关闭 Ultra 时恢复记住的最近普通档位，没有记录时使用模型提供的普通默认档位。Persistent、Ultra 和普通档位共用单个 `effort` 值。

原生子 Agent 的启动、互动、完成和中断随 `subAgentActivity` 到达，旧客户端记录还可能包含 `collabAgentToolCall`。Harness 按子会话 ID 合并这些记录，复用右侧导航展示父子跳转、实际模型、推理档位和已收到的子会话累计 token。统计按子会话 ID 将用量关联到发起的父轮次。

Harness 路由会话由核心登记派发批次、跨 Provider 接手和异步回调。Luna 委派由人发起并验收回传，团队任务由受控调度执行。Codex 原生委派由模型在当前任务中编排，并通过 App Server 汇总。后续用同类可并行任务对比几种方式，记录结果质量、端到端耗时、父子会话合计 token 和需要人工介入的次数，再决定各自的使用范围。
