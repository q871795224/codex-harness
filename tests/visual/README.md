# 会话反馈与提醒验收

当前应用保留 main 禁用应用内提醒的策略，通知入口打开历史；本页的右栏仅验证保留组件，不代表应用已启用右栏。

此页直接渲染生产组件 `ConversationHeader`、`ConversationView`、`RouterFeedbackCard`、`UserInputRequestCard`、`Composer` 和 `NotificationViewport`，使用内存数据和模拟发送，不连接原生运行时、不调用模型。页面只供 Vite 开发验证，不进入正式构建。

```bash
pnpm install --frozen-lockfile
CHOKIDAR_USEPOLLING=1 pnpm exec vite --host 127.0.0.1 --port 1435 --strictPort
```

打开 `http://127.0.0.1:1435/tests/visual/conversation-feedback.html`。

- 默认页：点准 / 不准保存反馈，再发送第二条消息，检查路由卡隐藏与输入清空。
- `?scenario=question`：一行答案；Shift+Enter 或长内容自动增高。
- `?theme=light`：浅色主题。
- `?sidebar=1`：284px 侧栏布局占位与完整 tab 列表，用于检查 980×640 最小窗口。占位不模拟侧栏业务。

使用独立 Playwright session 运行 `run-code --filename tests/visual/verify-conversation-feedback.js`，自动检查选中态、发送清空、卡片隐藏、Shift+Enter、自动增高、深浅主题，以及包含侧栏与多个 tab 的最小窗口边界。截图输出到 `output/playwright/`；`screenshots/` 保存本次 PR 的四项实际浏览器截图。

发送中切走并返回、失败保留草稿、后续草稿保护、路由反馈持久化与重开等异步行为由对应 Vitest 覆盖；此页不替代原生应用端到端验证。

## 工作区简介与纠正

启动 `pnpm exec vite --host 127.0.0.1 --port 1439 --strictPort`，打开 `/tests/visual/router-context.html`。
该页用真实 RouterSettings 和 RouterFeedbackCard，加内存数据替代 native 调用，不访问真实缓存或模型。
用独立 Playwright session 执行 `run-code --filename tests/visual/verify-router-context.js`，检查精简标题行、状态颜色与倒计时位置、立即更新、Decision 2B默认激活与其他API禁用、反馈引用规则保存、最终 Prompt 自动只读展示与逐条反馈、深浅主题和640px窄窗口。使用 `?scenario=correction` 仍可手工复查原纠正卡片。截图在 `docs/review/workspace-router/`；不代表原生应用和真实模型端到端验收。

## 路由会话跳转栏

启动 `pnpm exec vite --host 127.0.0.1 --port 1451 --strictPort`，打开 `/tests/visual/relay-dock.html`。
此页渲染真实 `RelayDock` 和 `Composer`，使用隔离示例数据和侧栏布局占位，不访问原生运行时或真实会话。
用独立 Playwright session 执行 `run-code --filename tests/visual/verify-relay-dock.js`，检查深浅主题、1440px 与 980px 窗口、子会话虚线分隔、长标题边界、返回入口与父会话运行状态，键盘折叠与展开，以及团队视图和 tab 聚焦模式下的隐藏行为。以普通会话为基准，比对父子会话标题、tab、正文与输入框的位置和尺寸。截图输出到 `output/playwright/relay-dock-*.png`。

## Claude 原生计划与子 Agent

```bash
pnpm exec vite --host 127.0.0.1 --port 1468 --strictPort
```

打开 `http://127.0.0.1:1468/tests/visual/claude-native-progress.html`（`?theme=dark` 切换深色）。计划、条目、子 Agent 视图和 `RelayDock` 都是生产组件，只有 bridge 数据和停止响应使用内存 fixture，不调用模型或原生运行时。

通过 Playwright CLI 的 `run-code --filename tests/visual/verify-claude-native-progress.js` 检查计划独立折叠、入口常显、右侧导航、返回保留草稿、停止确认与同级任务保留，以及 980×700 深浅主题边界。先创建 `output/playwright/claude-native-progress/`；截图写入该目录。

## Claude P1

在端口 1469 启动 Vite，打开 `tests/visual/claude-p1.html`。默认是自动选择工作区；`?scene=routed` 显示反馈和 fork，`?scene=wait` 显示 Claude 异步任务与自定义确认；`&theme=dark` 切深色。

页面使用生产组件和内存 bridge fixture，不连接模型或原生调度。创建 `output/claude-p1/` 后运行 `run-code --filename tests/visual/verify-claude-p1.js`，检查现有入口在 Claude 下的显示、跳转、反馈与深浅主题窄窗口边界。真实 fork 和任务派发由独立的 SDK / 原生测试验证。

## 学习侧栏

在端口 1479 启动 Vite，打开 `/tests/visual/learning.html?sidebar=1`。使用真实 Workbench 和共享 ThreadRow，长标题与会话活动时间均为合成数据。
创建 `output/playwright/` 后，通过独立 Playwright session 执行 `run-code --filename tests/visual/verify-learning-sidebar.js`；检查 208/284/420px 侧栏、13/20px 导航字号与深浅主题共 12 种组合的横向溢出、时间边界和 hover 可见性。截图输出到该目录。

## 侧栏会话家族配色

在端口 1473 启动 Vite，打开 `/tests/visual/sidebar-family-colors.html`；`?theme=dark` 切深色，`?layout=workspace` 切工作区布局。
页面使用生产 `Sidebar`、`ConversationHeader`、`ConversationView` 和 `Composer`，只有会话与对话使用示例数据，不连接原生运行时或模型。

创建 `output/playwright/sidebar-family-colors/` 后，通过独立 Playwright session 执行 `run-code --filename tests/visual/verify-sidebar-family-colors.js`。
检查每个 Provider 的路由组配色、普通会话默认背景和选中态、父子继承、跨 Provider 色板复用、hover、选中态、键盘焦点、工作区布局，以及 1280px / 980px 的深浅主题边界。截图输出到该目录，1280px 深浅主题截图保存在 `docs/review/sidebar-session-family-colors/`。
