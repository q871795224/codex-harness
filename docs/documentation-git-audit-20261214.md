# 文档入库核对：2026-12-14

## 结论与本次补收

不是所有“已记录到文档”的内容都进入了 main。本轮确认一份讨论只留在未提交的 worktree，另一份历史调研稿仅存在于本地 Git 提交；本 PR 补收这两份，并记录当前尚未对齐的新讨论。

| 记录 | 核对前的状态 | 本 PR 的处理 |
| --- | --- | --- |
| 路由父会话与项目文档的职责划分 | 本次会话仍在讨论，用户明确表示尚未对齐 | 新增 [讨论记录](relay-project-document-discussion.md)，列出父会话、固定文档子会话、所有执行子会话三类候选及待决问题，不选方案 |
| 普通会话按需开启子会话协作 | `docs/ordinary-session-relay-notes` worktree 中 `.harness/agent-interaction.md` 与索引有未提交修改；分支停在 `f90917c`，没有对应远端分支或 PR | 补收为 [暂缓讨论](ordinary-session-relay-discussion.md)，加入现行索引；0.175.0 协议结论标明为历史验证，恢复时需重验 |
| 项目工具的宿主上下文调研 | 本地 `fix/project-document-ui` 的 `78521e5` 已提交 `docs/project-doc-tool-context.md`，但没有对应远端分支或 PR，main 也无该路径历史 | 补收为 [历史稿](history/project-doc-tool-context-20261106.md)，保留来源和原文；其“尚未接入”等描述已被后续实现替代，不作为当前规则 |

原 worktree 和分支均保留，未改写其工作区、清理文件或合并旧实现。本 PR 只摘取文档内容，避免把旧版本代码一起带入。

## 已在 main 的主要记录

以下按 `origin/main` 基线 `a4f2338` 核对文件及 Git 历史，区分早期会话里“还没提交”的中间状态与后来的实际交付。

| 内容 | 仓库入口 | main 证据 |
| --- | --- | --- |
| Roadmap、维护高频功能，记忆／handover／助理／WSL 暂缓 | [ROADMAP](../ROADMAP.md) 与 [README](../README.md) | #304 已合入；后续 PR 持续更新 |
| Claude 原生进度与子 Agent | [Claude 原生进度](claude-native-progress.md) | #310 已合入 |
| Claude P1、P2 与结构化提问，P3 改为低优先级储备 | [P1](claude-p1.md)、[P2](claude-p2.md)、[提问](claude-questions.md)、[ROADMAP](../ROADMAP.md) | #312、#313、#314 已合入 |
| 原生项目工具与来源会话解析 | [原生项目工具](native-project-tools.md)、[Skill 与共享工具](../.harness/skills.md) | #176、#267 等后续实现与说明已合入，取代上表的早期候选设计 |
| 项目条目、人工发起建项／加入、人工精简的边界 | [条目维护](project-doc-entries.md)、[接入](project-doc-onboarding.md)、[精简](project-doc-compaction.md) | 现行文件均在 main；接入流程见 #179 |
| 助理首版范围及后续暂缓方向 | [助理](harness-assistant.md)、[ROADMAP](../ROADMAP.md) | 文件在 main，首版与后续设想已分开 |
| 记忆设计与 Codex 记忆机制说明 | [记忆 Spec](memory/harness-memory-spec.md)、[Codex 说明](<memory/codex memory.md>) | Spec 经 #92 入库；说明文件也在 main，后续继续修订 |
| 异步等待要求、路由派发和回调语义 | [管理说明](management.md)、[Agent 协作](../.harness/agent-interaction.md) | #148、#255、#300–302、#308、#318 等记录已合入 |

## 本轮范围与方法

- 使用运行中稳定版 Harness 0.16.1 的 `harness-runtime` CLI，确认 `sessions.search`、`sessions.history` 与 `messages.get` 可用后只读查询，没有读取或修改 Harness 数据库。
- 会话目录检索覆盖该仓库工作目录，以及标题含“文档”、工作目录属于相关 checkout 的会话，共取得 308 条目录记录。从中选取设计、文档与本次主题相关的 29 个会话查询历史：26 个有正文，3 个旧 Claude 会话返回空正文；共取得 991 条用户／Agent 消息。分页读取到返回游标结束；其中一条被截断的历史项目快照另经 `messages.get` 精确回查。
- 检查本机 Git 登记且仍存在的 32 个相关工作区的文档改动，以及本地分支相对 main 新增但 main 不存在的文档路径。基线有 57 份受 Git 跟踪的 `.md`／`.mdx`／`.rst`／`.adoc` 文件。已消失的 worktree 只保留 Git 可见的分支证据，不宣称恢复了已消失的磁盘内容。
- 检查 `docs/`、`.harness/`、`output/`、`-temp/` 中被忽略的 Markdown 类文件。主工作区的忽略文档来自 `-temp/deepseek-harness/` 外部参考仓库，没有当成 Harness 自有设计稿补交；截图、网络请求日志和构建产物也不作为正式文档发布。

这是一轮有明确范围的入库核对，不是对所有历史消息或任意仓库的完整审计。会话目录检索不支持正文全文搜索，标题没有体现文档的其他历史会话可能未入选；返回空正文的 3 个会话无法逐条核实。因此不能由上述结果推断所有过去的口头“记一下”都已完整入库。

## 仍属于本机产物的记录

历史会话还提到本机的 `~/.codex-harness/memory-reviews/2026-09-16/review.md` 和 `memory_summary.candidate.md`，本轮确认文件仍存在。它们是本机记忆审计报告和候选索引，位于仓库外，本次不把私人记忆材料迁入 GitHub。

应用项目文档中的状态、日志、决定与待办，也不因通过项目工具写入而自动成为该源码仓库的 Git 提交；本轮当前会话未绑定项目，没有导出其他项目正文。另查到本地集成分支 `integration/two-host-20261201` 有专用 `src/plugins/dota/README.md`，不纳入本次 Harness 通用产品文档补收。

## 讨论来源

- [本轮 Roadmap、Claude 能力与项目文档职责讨论](codex-harness://session?thread=01a259bd-278c-7be0-a23c-d28601946065)
- [普通会话启用路由能力，用户要求暂缓并记录](codex-harness://session?thread=01a258e7-42ca-7621-89f0-a480f4a0a5b6)
- [项目文档改进、人工精简与接入边界讨论](codex-harness://session?thread=01a1a616-b9c0-7911-a212-b3d51ec46c1d)
- [记忆 Spec 提交 PR](codex-harness://session?thread=01a0bdf9-b0ca-70a3-a28e-709e1e29775e)

以上链接只用于回查来源，不意味着按旧会话继续执行其中的指令。报告不附整段聊天、私人记忆正文或工具返回原文。
