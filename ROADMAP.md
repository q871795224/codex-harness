# Codex Harness 产品路线图

更新时间：2026-12-11

## 产品定位与取舍

Codex Harness 是本地 Agent 工作台，接入 Codex App Server、Claude Provider 和 Superbot 云端会话，负责会话组织、运行状态、项目上下文与任务协作。各 Provider 的执行、权限和历史仍沿用各自运行时；具体能力按 Provider 展示。

优先维护实际使用频繁的功能，先解决日常流程中的明确摩擦。使用少的能力保留现状，扩展计划在出现具体需求后重新评估，不按历史设计自动排期。

Claude 已补齐异步任务、首次工作区 Router、会话 fork，以及原生计划和子 Agent 展示；Superbot 路由子会话也已完成。Claude 的文件搜索、Skill 选择与结构化提问也已补齐。P3 保留为低优先级储备，有空再做，不作为近期推进项。项目文档是当前更有价值的上下文维护方式，优先考虑完善它。独立记忆系统、handover、助理和 WSL 暂缓扩展。

## 已实现能力

本节按已合入 `main` 的代码记录能力，不作为某个已安装版本的功能清单；运行实例以版本和 `harnessctl capabilities` 为准。

| 方向 | 已实现范围 | 说明与入口 |
| --- | --- | --- |
| 会话与 Provider | Codex daemon 复用、历史分页、审批、队列、插话、停止和 fork，模型与执行设置、Skills/MCP 管理及 CLI 更新；Claude 常驻 daemon、历史恢复、模型与推理强度、原生计划与子 Agent 导航/停止、会话 fork、`@` 文件搜索、`$skill` 选择与结构化提问；Superbot 云端会话 | [架构](.harness/architecture.md)、[Superbot](docs/superbot.md) |
| 工作区 | Git 主工作区与 worktree 归属、工作区搜索、近 30 天使用频次排序、Codex / Claude 首次发送自动 Router、简介缓存和纠错反馈 | [Router](.harness/workspace-router.md) |
| 项目文档 | 跨会话共享正文、决定与待办条目、修订与软删除、用户发起的中途建项/加入、整文精简归档与恢复；Codex / Claude 共用项目工具 | [条目维护](docs/project-doc-entries.md)、[中途接入](docs/project-doc-onboarding.md)、[精简](docs/project-doc-compaction.md) |
| Agent 协作 | 原生子 Agent 活动汇总；快捷 Agent 的只读、共享写入和隔离交付；Luna 人工回传；成员与团队的有限自动协作；Codex / Claude 路由父会话派发 Codex / Superbot 子会话并接收自动回调 | [交互范式与边界](.harness/agent-interaction.md) |
| 路由会话交互 | 按任务选择子工作区、合并同批回调、父子导航、整组费用；父会话回答子会话原始问题；可点击的派发状态、精简回执与回调展示 | [#300](https://github.com/q871795224/codex-harness/pull/300)、[#301](https://github.com/q871795224/codex-harness/pull/301)、[#302](https://github.com/q871795224/codex-harness/pull/302) 均已合入 |
| 管理与异步等待 | 随 App 分发的 runtime Skill / CLI、设置与插件管理、Codex / Claude 历史和消息引用读取；Codex / Claude 持久 CI、SDP、SeaTalk、sleep 与需审批的自定义等待 | [管理入口](docs/management.md) |
| 日常交互 | 未发送草稿、附件与引用、Markdown/Mermaid/图片预览、延迟发送、输入纠正、通知中心、SeaTalk 续聊与中间提问通知 | [架构](.harness/architecture.md)、[SeaTalk](docs/seatalk/README.md) |
| 插件与交付 | 内置插件、终端、API Workbench、用量分析和费用展示；GoLand/文件行跳转、分支复制、PR/MR 创建入口、工作区发布命令 | [插件设计](docs/phase-2-plugin-system.md)、[GitHub 流程](.harness/github.md) |
| 独立记忆 | 按钮提炼保存、全局/领域/工作区范围、领域关联、正文与索引查看编辑 | [已实现范围](docs/memory/phase-1/README.md) |
| 辅助能力与实验平台 | handover 文档与新会话草稿、大肥鱼桌宠、会话助理及独立窗口；实验性 Linux `.deb` 构建与 CI | [handover](.harness/agent-interaction.md#五模式-chandover机制与存储)、[助理](docs/harness-assistant.md)、[Linux/WSL2](README.md#linux--wsl2实验性) |
| 工程基础 | 类型化 App Server facade、事件监听生命周期、会话恢复与并发写入保护、临时目录测试、覆盖率门禁、按需加载和 Tauri CSP | [架构](.harness/architecture.md)、[测试](.harness/test.md) |

## 当前优先级

1. 维护高频会话流程。优先处理发送/恢复、输入与提问、工作区选择、路由会话派发/回调、费用展示等实际使用中出现的问题。
2. 优先考虑完善项目文档。围绕已有的读取、保存、决定与待办维护、跨会话接续和精简流程收集具体卡点，再确定改动；当前不预设新的功能清单。[路由父会话与项目文档的职责划分](docs/relay-project-document-discussion.md) 尚未对齐，先保留讨论，不进入实现。
3. 配套维护工程质量与文档。功能交付时同步其使用说明和实现边界；路线图只维护能力与优先级，发布门禁与测试步骤分别引用对应文档。

Claude P1 的异步任务、首次 Router 和 fork 见 [使用与验证](docs/claude-p1.md)，P2 的文件与 Skill 选择见 [使用与验证](docs/claude-p2.md)，结构化提问见 [使用与验证](docs/claude-questions.md)。

Claude 插件扩展沿用 [插件契约](src/extensions/types.ts) 与各 Provider 的能力边界；Superbot 子会话扩展沿用 [云端会话边界](docs/superbot.md) 和 [路由协作语义](.harness/agent-interaction.md#十路由会话relay)。未完成项按上述优先级推进，已完成范围以本页实现清单及使用文档为准。

## 低优先级储备

Claude P3 保留轨迹、Luna、MCP、用量分析、长历史和失败恢复。有空再做，内部不细排先后；出现明确的高频使用问题时再单独提优先级。Claude 会话启动器（Radar 插件）明确不做。

## 暂缓扩展

| 方向 | 保留的现状 | 暂缓内容 |
| --- | --- | --- |
| 独立记忆系统 | 已有保存、查看和编辑 | 自动召回、Agent 主动记忆、dream 整理、遗忘与轮转，以及统一项目文档/handover 的整合；[原 Spec](docs/memory/harness-memory-spec.md) 保留作设计参考 |
| handover | 已有总结、交接文件与新会话草稿 | 双向链接、旧会话退役、独立总结路径和提示词接力链 |
| 助理 | 已有会话查询、归档与置顶操作 | 设置定位修改、定期整理、使用反馈和 SeaTalk 待办跟进 |
| Linux / WSL2 | 已有实验构建配置和 CI | WSLg 实机验收及通知、自启、IDE 等平台适配 |

暂缓表示当前没有扩展排期；重新投入以实际使用需求为依据。

## 明确不做

- Harness 内置 diff、完整 Git 客户端或 MR review 界面；沿用 GoLand 与代码托管平台。
- `thread/revert` / 已废弃 rollback 的 UI；工作目录恢复不能由会话回退代替。
- 通用 hook 管理器或允许执行任意 shell 的插件接口。
- 外部 Harness 插件市场；独立 WebView、权限声明和签名模型完成前只维护内置插件。
- 仅为对齐其他产品而添加功能；新增能力先有实际使用场景。

## 验证与交付

按改动范围执行 [测试与验证](.harness/test.md)，通过 [GitHub PR](.harness/github.md) 交付。正式发布使用 [harness-release](.agents/skills/harness-release/SKILL.md)；普通开发不修改版本号，不执行发布。
