# Harness Agent 能力接入与 Skill 分发

所有 Skill 的唯一维护源码保留在本仓库 `.agents/skills/`。需要在应用会话中使用的 Skill，由 Harness 随应用携带、按内容版本分发真实文件副本，并通过 Provider 原生 Skill 能力加载。项目文档统一通过宿主工具维护：Codex 使用 App Server 动态工具，Claude 使用 Agent SDK 会话内工具；不再分发项目文档 Skill 或 CLI。管理 Skill 保持原生 Skill 链路。

## 路由父会话

Codex 和 Claude 父会话共用本机 Codex 子会话的能力目录。Harness 通过共享 App Server 的 `skills/list` 查询路由目录，只把已启用 Skill 的名称、描述作为派发线索附在父会话指令后。目录可能缺少目标仓库专属 Skill。目录为空、截断或没有匹配项时，缺少依据的问题仍交给子会话只读核查，优先追问能处理的原子会话。用户选择的 Skill 在父会话中只转达名称。

Claude 继续使用专用路由工具。Codex 在父会话启动和恢复时通过会话级配置关闭原生 Skill 目录和已列出 Skill 的调用，关闭 shell、网页搜索和原生多 Agent 工具。两种父会话均不主动加载管理 Skill，不修改共享配置或子会话的原生能力。

## Agent 能力接入原则

新增 Agent 能力默认通过 Skill 提供操作流程、CLI 用法和按需参考资料，按任务需要加载和使用。已有 CLI 能通过业务参数或会话环境稳定定位目标时，沿用该入口。

采用自定义工具前，先确认以下条件：

1. 有明确的 Agent 调用需求，能够说清用户在什么任务中需要 Agent 执行该操作。
2. 操作目标依赖 Harness 维护的当前会话、项目或其他归属关系；让 Agent 自行定位会依赖额外注入的内部身份标记、手工传递的宿主 ID 或不可靠的界面状态。
3. 自定义工具能够由宿主可靠解析这些关系，解决实际定位问题。仅有工具扩展能力、参数中带 ID 或操作属于某个具体事项，都不足以触发迁移。

Harness 负责隐含身份与归属，Agent 负责业务参数。例如，当前项目由 Harness 根据 App Server 回调的会话 ID 查绑定；文档内容、条目 ID 和修订号仍由 Agent 根据任务及读取结果提供。来源会话以调用上下文为准，不使用界面当前选中的会话代替。

Skill 与自定义工具可以组合：Skill 说明复杂流程，工具只提供其中需要宿主解析身份的操作。新增工具仍复用既有业务服务、审批、版本校验和权限边界；不因接入新传输路径而扩大业务能力。

### 现有能力的接入选择

项目文档读写沿用已实现的原生工具，具体链路见下文“项目工具”。以下能力保持现有 Skill、CLI 或 UI 入口，不迁移为自定义工具：

- 异步等待的创建、查询与控制：CLI 传递来源会话，Harness 维护任务状态并在就绪后恢复来源会话；检查脚本与后续动作继续按需准备。
- 项目元数据读写：项目名称、简称等低频属性沿用现有入口。
- Router 记录与反馈：沿用日志、反馈界面和现有管理 CLI。
- 当前会话通知、重命名及作用域插件操作：沿用现有管理入口。

新建／加入项目仅由用户在界面发起并确认；Agent 不申请接入，不做超时自动确认。正文维护工具和管理 CLI 不提供绕过该边界的入口。

## 当前范围

| 源码目录 | 用途 | App 分发 | App 主动加载 |
| --- | --- | --- | --- |
| `harness-runtime` | 应用设置、工作区/会话、Router、通知、异步等待管理及工作台复习卡规范 | 是，Codex / Claude | Codex 首次主动加载；Claude 普通会话通过原生插件发现；排除后台查询和两种路由父会话 |
| `harness-release` | Harness 发布流程与恢复脚本 | 暂不接入 | 暂不接入，保留仓库开发用途 |
| `harness-codex-audit` | 请求、Token 与 Skill 原生加载验证 | 暂不接入 | 暂不接入，保留仓库开发用途 |

发布和成本审计属于低频开发维护用途，本期先保留源码，不加载进日常会话。以后如需应用内使用，再通过同一 App 托管链路接入，不新增软链安装路径。开发任务仍可按仓库路由读取这两份 Skill。

## 运行约定

- Skill、CLI、执行必需脚本和按需参考文档随应用编译；内容和资源路径参与版本计算。维护者的设计沿革、测试脚本不作为日常运行资源。
- Codex 的发现目录中存放版本化真实目录，例如 `skills/harness-runtime-<版本>`。由共享 daemon 发现后，Harness 采用其返回的规范路径，发送原生 `skill` 输入。App 决定是否主动加载，Codex 负责解析；不把正文拼入 developer instructions，也不替换共享 daemon 的 extraRoots。
- Claude 管理 Skill 由 `runtime_skill::claude_plugin_at` 分发为版本化真实插件目录，通过 SDK `plugins` 在普通会话内加载，原生名称为 `harness:harness-runtime`。不修改用户 Claude 配置或全局 Skill 目录，不把 Skill 正文拼进提示词；后台模型/上下文查询和路由父会话不加载；Composer 原生目录发现复用相同插件，以保证可选目录与实际会话一致。Claude 项目文档继续使用会话内 MCP 工具。
- 共享 daemon 的其他客户端可以发现 Codex Skill 元信息；这不改变 Harness 的主动加载条件。Codex 仅在发送被接受后保存加载标记，失败允许重试，恢复会话不重复主动加载同版本；Claude 随 query 的会话插件配置由 SDK 原生发现。
- 同版本副本逐文件核对内容，拒绝被修改或替换为软链的资源；旧版本文件保留供历史会话引用。已分发的旧项目 Skill 不再主动加载，用户文件不自动删除。
- Agent 使用本次加载目录里的同版本命令。Git 合并不改变已运行 App 的内置资源，需后续构建安装新应用才生效。

分发实现为 `src-tauri/src/bundled_skill.rs`、`runtime_skill.rs`，调用入口为 `app_server.rs` 和 `claude_runtime.rs`。管理操作见 [管理契约](../docs/management.md)，原生加载验证见 [验证记录](../docs/project-doc-native-skill-validation.md)。

## 项目工具

`app_server.rs` 为新建的非 ephemeral 会话注册 `harness_project_read`、`harness_project_propose`、`harness_project_mutate_entry`。工具说明承担项目维护操作指引，参数不接受项目或会话 ID；`project_tools.rs` 使用 App Server 回调的 threadId 查 Harness 绑定。正文按需作为工具结果返回，输入区只附项目绑定后的读取提示，消息不附带项目全文、身份标记或项目维护 Skill。`harness-runtime` 管理 Skill 保留。

App Server 持久化工具定义并在恢复和 Fork 时继承；Harness 持久化注册标记，并在会话元数据中返回 `harnessProjectTools`。未注册工具的历史 Codex 会话不再提供 Skill 回退，需要新建会话使用项目工具。中转根会话和独立助理不注册项目工具，也不加载兼容入口。

Claude 使用同一份工具定义，经 Agent SDK 的会话内 MCP server 提供 `mcp__harness__harness_project_*` 工具。SDK 闭包从正在执行的 query 取得来源会话和轮次，仅向发起该轮的 Harness 连接发送原生工具请求；原生层复用 `project_tools.rs` 的绑定、审批、条目修订和写入回执。断连或回包超时返回结果未知，不自动重放。Provider 协议版本为 5，旧 daemon 按空闲升级流程切换后才能使用。

Codex 协议验证与复现见 [原生项目工具验证](../docs/native-project-tools.md)；Claude 隔离测试见 [daemon.test.mjs](../src-tauri/claude-adapter/daemon.test.mjs)。
