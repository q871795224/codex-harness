# Claude 异步任务、工作区选择与会话分支

普通 Claude 会话复用现有的工作区 Router、异步任务页和 fork 入口。路由父会话继续使用固定工作目录；Superbot 的云端环境边界保持原有行为。

## 首次选择工作区

新建普通 Claude 会话默认显示“自动选择工作区”，首次发送时使用已有 Router 设置、候选目录和反馈案例。手动选择目录后跳过自动判断；判断失败保留草稿。通用任务沿用现有通用目录。

Claude 在首次 Provider 会话启动前设置目录，Harness 会话 ID、输入草稿、模型设置和项目绑定都保留。路由在后台完成时，不会把用户从其他会话切回来。选择完成后使用相同的反馈卡，可保存纠错或在空闲时显式切换后续工作的目录。

![Claude 自动选择工作区](../tests/visual/screenshots/claude-p1-fresh-light.png)

## 会话分支

在已结束轮次的最终回复操作行点击 fork。分支使用 Claude SDK 的 `forkSession`，只保留到该轮最后一条原生助手消息的历史，不包含之后的消息，不发起模型请求。新分支继承工作目录、固定模型与推理强度、权限模式和项目绑定；项目绑定成功后才打开。

代码文件继续共用来源工作目录。来源关系保留在标题区域，可点击返回；创建期间切到其他会话时，后台完成不会抢回选择。设置或绑定保存失败时保留已经创建的分支并报告错误，来源会话不变。

![Claude 分支与来源入口](../tests/visual/screenshots/claude-p1-fork-light.png)

## 异步任务

普通 Claude 会话通过原生管理 Skill `harness:harness-runtime` 调用同一份 CLI。Skill 是会话级插件中的版本化真实文件，不修改用户全局 Claude 配置；CLI 默认读取宿主设置的 `CODEX_HARNESS_THREAD_ID` 作为来源。

- CI／SDP 结束后通知并预填来源草稿，已有草稿提供手动插入，不自动发送。
- SeaTalk、sleep 和获批自定义任务就绪后恢复同一 Claude Provider 会话，沿用已保存的模型和权限；会话忙、等待审批或有用户后台任务时继续排队。
- 自定义检查仍须用户确认。停止或归档来源会话会暂停等待；重启后恢复持久任务，结果未知的发送不自动重发。

![Claude 异步任务与自定义确认](../tests/visual/screenshots/claude-p1-waits-dark.png)

旧 daemon 没有声明异步续跑能力时，任务等待其空闲升级，不向旧进程提交新续跑。通用 `$skill` 选择与 `@` 文件搜索现已在 [P2](claude-p2.md) 接入。

## 验证

前端测试覆盖路由失败、手动选择、并发发送、切走后完成、设置/项目继承及消息边界。Rust 测试在临时目录验证审批、通知不发消息、忙时派发、重启恢复和归档保护；daemon 集成测试通过 fake SDK 验证续跑控制，并通过真实 SDK 验证 fork 截断及来源文件不变。

本机真实 Claude CLI + Agent SDK 的发现探针确认了 `harness:harness-runtime`，没有提交 prompt，模型 API 请求为零。可运行 `node .agents/skills/harness-runtime/tests/verify-claude.mjs` 复现；该探针使用临时 HOME 和本地拒绝模型调用的 API。

截图由生产组件配合内存示例生成，浏览器验收脚本为 `tests/visual/verify-claude-p1.js`。这些截图验证布局与入口；实际路由判断、模型执行和外部 CI/SDP 服务不由截图 fixture 验证。
