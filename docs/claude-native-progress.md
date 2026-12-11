# Claude 原生计划与子 Agent

Claude 的原生执行计划显示在执行过程上方。两者可以分别折叠，收起日志后仍能看见任务状态和完成数量；支持 `TodoWrite` 以及 `TaskCreate/TaskUpdate/TaskList`，只应用成功确认的修改。

![计划与执行过程](../tests/visual/screenshots/claude-native-parent-light.png)

Claude 启动的子 Agent 在执行过程里提供“进入”入口，右侧同时列入已有导航。点击后中央切换到该 Agent 的任务说明和执行记录，右侧可以返回主会话或切换同级 Agent。父会话保持挂载，返回时保留未发送草稿和滚动位置。

![子 Agent 独立视图](../tests/visual/screenshots/claude-native-child-light.png)

运行中的子 Agent 提供“停止此 Agent”，确认后只停止选中的任务，并等待原生状态确认；父会话和其他 Agent 继续运行。子 Agent 等待审批时，视图提供返回主会话处理请求的入口。

重开会话后仍可从原生历史发现子 Agent。无法确认运行状态的旧记录显示“历史记录”，不提供停止操作。当前没有直接向子 Agent 发消息的输入框：CLI 有对应界面，当前 SDK 公开输入接口尚未验证定向发送能力。

![窄窗口深色主题](../tests/visual/screenshots/claude-native-child-dark.png)

这些截图由本机浏览器运行生产组件生成，内容和停止响应是隔离的内存示例。`tests/visual/claude-native-progress.html` 和配套验证脚本可复现布局与交互。另以隔离 daemon 和真实 SDK 只读核对前一次原生演示留下的记录：恢复了 4 条子消息和 1 次工具调用，不启动模型。

实现与历史恢复边界见 [架构](../.harness/architecture.md#claude-原生进度与子-agent)，自动化检查见 [测试](../.harness/test.md#claude-原生进度与子-agent)。
