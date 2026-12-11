# Claude 结构化提问

Claude 的 `AskUserQuestion` 复用现有会话提问卡片，支持单选、多选、逐题切换和“其他”手填回答。选中选项只更新草稿，点击“提交回答”或使用输入设置里的发送快捷键才把答案交回 Claude。

## Dangerous 与提问

Dangerous 对应 SDK 的 `bypassPermissions`，是 Harness 内置的新会话默认审批模式；已有会话沿用各自保存的设置。它让普通工具自动执行，提问仍须用户回答。普通审批模式也支持同一套提问界面。

SDK 在没有 `canUseTool` 回调时会从模型工具目录移除 `AskUserQuestion`。Harness 现在在普通会话的 Dangerous 模式下也保留这个交互回调，普通工具继续自动通过；提问专门转入共享卡片。路由父会话仍使用专用工具集合，不因此获得原生提问工具。

![Claude 单选提问](../tests/visual/screenshots/claude-questions-single-light.png)

## 回答、恢复与取消

- 单选沿用选择后转到下一题的行为；多选允许逐项选择、取消，并与手填内容一起提交。所有问题有有效答案后才允许提交。
- 切换会话或重连后恢复未提交答案；提交失败保留卡片和草稿，成功后清除。只持久化未发送答案，问题正文和已发送答案不写入 Harness 状态库。
- “跳过”向 Claude 返回用户跳过问题，由它按已有信息继续；停止回合会取消待回答请求，过期答案不能提交。
- 已启用的提问通知插件复用现有通知与定位流程；链接只定位和预填，仍需在 Harness 内提交。多选链接会追加所选项，不覆盖已有选项和手填内容。

![Claude 多选提问](../tests/visual/screenshots/claude-questions-multiple-dark.png)

## 验证

`pnpm test` 覆盖原生输入归一化、单选与多选映射、键盘及表单交互、草稿、提交失败、重连、停止、待回答请求归属，以及普通工具在 Dangerous 模式下继续自动通过。

`node tests/verify-claude-questions.mjs` 用真实 Claude CLI、SDK 与生产 daemon，在临时 HOME 和本地模拟 Messages API 下验证普通模式回答、Dangerous 模式回答、跳过和停止。CLI 2.1.345 / SDK 0.3.252 已确认工具可见、答案返回模型、未回答时等待，以及停止后拒绝过期提交；不访问远端模型，不使用真实凭据。

界面截图由生产会话组件与示例数据生成，`tests/visual/verify-claude-questions.js` 验证浅／深色布局、多选与手填、切换会话、失败重试、跳过和停止。真实 Provider 往返由上面的探针独立验证。
