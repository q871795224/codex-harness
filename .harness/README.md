# Harness 项目上下文路由

根目录 `AGENTS.md` 是每次任务的最小必读规则。本目录采用渐进式披露：只读取与当前任务直接相关的文件，不要为了了解项目而一次性加载全部文档。

| 任务 | 文档 | 读取时机 |
| --- | --- | --- |
| 产品能力、维护优先级与暂缓方向 | [../ROADMAP.md](../ROADMAP.md) | 讨论功能取舍、后续规划或更新产品文档时 |
| 了解模块边界、IPC、App Server、插件和 daemon | [architecture.md](architecture.md) | 改动跨层流程、运行时或插件宿主前 |
| Claude 结构化提问 | [../docs/claude-questions.md](../docs/claude-questions.md)；实现见 [architecture.md](architecture.md#claude-结构化提问) | 调整 AskUserQuestion、共享提问卡片或答案回传前 |
| Claude 文件搜索与 Skill 选择 | [../docs/claude-p2.md](../docs/claude-p2.md)；实现见 [architecture.md](architecture.md#claude-p2-输入能力) | 调整 Claude Composer 建议、Skill 发现或显式调用前 |
| Claude 异步任务、首次工作区选择与会话分支 | [../docs/claude-p1.md](../docs/claude-p1.md)；实现见 [architecture.md](architecture.md#claude-p1-会话能力) | 调整 Claude 续跑、Router 或 fork 前 |
| Claude 原生执行计划、子 Agent 导航与单独停止 | [../docs/claude-native-progress.md](../docs/claude-native-progress.md)；实现见 [architecture.md](architecture.md#claude-原生进度与子-agent) | 调整 Claude 原生任务展示、历史读取或子 Agent 控制前 |
| 桌面宠物、大肥鱼素材与播放、独立助理窗口 | [desktop-pet.md](desktop-pet.md)；使用方式见 [桌面宠物](../docs/desktop-pet.md) 与 [Harness 助理](../docs/harness-assistant.md) | 修改桌宠窗口、拖动、命中区、动画或助理跨窗口 IPC 前 |
| Agent 能力的 Skill／自定义工具选型，以及自有 Skill 源码、分发与加载 | [skills.md](skills.md) | 新增 Agent 能力、考虑工具迁移或接入自有 Skill 前；发布和审计 Skill 暂保留仓库开发用途 |
| 从 Agent 查询或管理 Harness 本身 | [../docs/management.md](../docs/management.md) | 使用应用随附 harness-runtime Skill、harnessctl 或维护本机管理入口时 |
| 记录跨任务有效的协作决定 | [memory.md](memory.md) | 需要延续长期决定，或任务完成后沉淀可复用结论 |
| 路由父会话与项目文档的职责讨论（尚未对齐） | [../docs/relay-project-document-discussion.md](../docs/relay-project-document-discussion.md) | 继续讨论父会话、专职文档子会话或执行子会话的维护职责时；不作为已选实现方案 |
| 普通会话按需获得派发能力（暂缓） | [../docs/ordinary-session-relay-discussion.md](../docs/ordinary-session-relay-discussion.md) | 重新讨论普通会话开启子会话协作时，先复核历史协议结论 |
| 项目文档维护、会话中途新建/加入、工具读取与人工精简边界 | [architecture.md](architecture.md) 的“项目文档维护”；中途接入见 [project-doc-onboarding.md](../docs/project-doc-onboarding.md) | 修改项目文档插件或讨论 Agent 管理接口前 |
| 公司 Collab / Superbot 云端会话 | [../docs/superbot.md](../docs/superbot.md) | 调整 Superbot 登录、会话、模型、云端运行状态与界面前 |
| 输入纠正、本地词库与异步模型纠正 | [input-correction.md](input-correction.md)；选型见 [实验记录](../docs/experiments/input-correction-20261217.md) | 调整分句、模型、保护、手动恢复或发送失效前 |
| 工作区自动选择、简介缓存、最终 Prompt、反馈与后端设置 | [workspace-router.md](workspace-router.md) | 修改 Router 或重新讨论其决策前 |
| Router模型选型、89服务部署与后续复测 | [router-models.md](router-models.md) | 接入模型、排查服务或复测选型前 |
| 执行测试、构建、人工检查和黑箱对照 | [test.md](test.md) | 修改代码或验证行为前 |
| Linux / WSL2 构建与平台支持边界 | [../README.md](../README.md) 的“Linux / WSL2”；CI 范围见 [test.md](test.md#ci-覆盖边界) | 修改平台条件编译、打包或评估 Windows / WSL 可用性前 |
| 遇到已知的脆弱点、协议差异或数据安全问题 | [pitfall.md](pitfall.md) | 相关路径排查或修改前 |
| 在固定 UI 区域（侧栏底部操作行、顶部主按钮、会话 tab 栏）新增或修改样式 | [frontend-style.md](frontend-style.md) | 改动这些区域的结构、共用选择器组或深色主题前 |
| 使用 GitHub 分支、Pull Request、合并或衔接发布 | [github.md](github.md) | 开始交付、操作 PR 或准备 release 分支前 |
| 外部异步等待的创建、检查器契约与恢复行为 | [../docs/management.md](../docs/management.md) 的“异步等待” | 创建或维护异步任务、原生调度与自动续跑前 |
| 对齐 Agent 间协作（handover、luna 回传、接力、completion 语义） | [agent-interaction.md](agent-interaction.md) | 新增或修改成员、团队调度或任何 Agent 间交互能力前 |
| 对齐沟通术语，确认某个词（如标题栏、turn、item）具体指什么 | [glossary.md](glossary.md) | 沟通中出现名词歧义，或涉及协议概念与界面区域命名时 |

详细发布流程是低频工作，使用项目级 `.agents/skills/harness-release/SKILL.md`，不在普通任务中预加载。

Codex CLI/Harness 请求对照和 token 成本排查使用项目级 `.agents/skills/harness-codex-audit/SKILL.md`；它只在需要审计时加载。

新增稳定知识时，优先放入职责最匹配的文件；不要在多个文件复制同一条规则。临时排查结果只有在确认长期有用后才写入 `memory.md` 或 `pitfall.md`。

`project-doc-plugin-plan.md`、`project-doc-fix-plan.md` 是历史设计，保留追溯用途；项目文档的现行规则从上表进入，不按旧方案恢复注入、归档或安装路径。
