# 项目工具宿主上下文：历史调研稿

原稿日期：2026-11-06；归档日期：2026-12-14。来源：本地分支 `fix/project-document-ui`，提交 `78521e5` 中的 `docs/project-doc-tool-context.md`，原稿未进入远端 main。

这是历史候选设计，包含当时的未实现描述和旧项目接入方式。后续原生工具已经实现，现行约定见 [原生项目工具](../native-project-tools.md)、[项目接入](../project-doc-onboarding.md) 和 [共享工具](../../.harness/skills.md#项目工具)。下文保留原文用于追溯，不按旧描述恢复身份标记、Agent 申请或 Skill 回退。

---

# 项目操作的宿主上下文：待评审方案

2026-11-06 核对 OpenAI 官方 App Server 文档和本机 Codex 0.167.0 `generate-json-schema --experimental`：`thread/start.dynamicTools` 可声明客户端实现的工具，工具调用通过 `item/tool/call` 交回客户端。`DynamicToolCallParams` 包含服务器提供的 `threadId`、`turnId`、`callId`、`tool` 和 `arguments`；模型不必在 arguments 中填写来源会话或项目 ID。

候选接入方式：模型调用项目读取、提议或条目修改工具，只传业务内容；Harness 从工具请求的真实 threadId 查询当前项目绑定，再按既有原生协议读写。不能使用 UI 当前选中会话，也不能接受 arguments 覆盖来源归属；未绑定时按既有卡片申请接入项目。现有 Status 审批、revision 冲突校验和授权边界继续保留。内部只读整理会话不授予项目写工具。

这能把归属解析交给宿主，但模型仍需工具说明、项目背景及记录规则，以判断读写什么内容。它是实验性 API，需要启用 experimentalApi，并验证恢复、fork、断连和工具应答路由。当前 Harness 尚未接入这些项目动态工具，本轮不删除或隐藏 `harness-session` 标记，也不迁移既有 Skill / CLI 写入路径；正式替换另行确定。

官方依据：[Codex App Server](https://learn.chatgpt.com/docs/app-server#dynamic-tool-calls-experimental)。本地核对只生成协议 schema，没有向真实模型发送请求。
