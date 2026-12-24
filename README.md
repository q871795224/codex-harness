# Codex Harness

本地 macOS Agent 工作台，接入 Codex App Server、Claude Provider 和 Superbot 云端会话。Harness 负责会话组织、运行状态、项目上下文与任务协作，各 Provider 负责自己的执行和历史。

能力与优先级见 [产品路线图](ROADMAP.md)。优先维护高频功能，近期考虑完善项目文档；Claude P3 保留为有空再做的低优先级储备，Superbot 路由子会话已支持；独立记忆系统、handover、助理和 WSL 的扩展暂缓。

## 当前能力

- Git 主工作区分组；linked worktree 不会成为可选工作区。
- 新建、恢复、搜索、重命名、归档 / 恢复 Codex 和 Claude 会话；历史从对应 Provider 读取，不迁移正文。[Superbot](docs/superbot.md) 接入公司云端会话。
- Codex 会话提供 `对话` 与 `轨迹` Tab，其他插件页签按 Provider 和作用域展示；Claude 的轨迹插件尚未开放，列入低优先级 P3。
- 支持 App Server 原生插话、服务器队列、停止与审批卡片。
- 支持从指定 turn 分支为新会话；分支复制对话历史，但不会复制或回滚工作目录中的文件。
- Codex 原生子 Agent 活动会按会话汇总状态、任务和待审批数，可跳转或停止仍在运行的子 Agent。
- Codex / Claude 路由会话可派发 Codex 子会话，按任务选择工作区、自动接收回调、在父会话回答子会话问题，并展示整组费用与父子导航；详见 [Agent 协作](.harness/agent-interaction.md)。
- 新 Codex 会话支持 [工作区 Router](.harness/workspace-router.md)，工作区选择支持搜索和近 30 天使用频次排序。
- [项目文档](docs/project-doc-entries.md) 跨会话保存状态、决定和待办，支持中途建项/加入、条目修订与软删除、精简归档和历史恢复；Codex / Claude 通过共享工具按需读写。
- [runtime Skill / CLI](docs/management.md) 提供应用管理、历史与消息引用读取、持久异步等待；[SeaTalk](docs/seatalk/README.md) 支持续聊、审批和提问。
- 输入框支持延迟发送、输入纠正和未发送草稿恢复；通知中心集中展示需要处理的事项。
- 独立记忆支持按钮提炼保存与文件查看编辑，尚未接入自动召回；handover 支持交接文件与新会话草稿。
- macOS [桌面宠物](docs/desktop-pet.md)，内置大肥鱼、可选原画动作和通知角标；单击角色打开独立助理窗口。
- 输入框支持图片 / 文件、模型、推理强度、审批模式和上下文窗口；Codex / Claude 支持 `@` 文件搜索与 `$skill` 选择，Claude 说明见 [P2](docs/claude-p2.md)。Claude [结构化提问](docs/claude-questions.md) 复用现有提问卡片，支持单选、多选和手填答案。模型、Skills 与 MCP 默认项按 Provider 能力管理。
- 点击本地文件链接或文件修改列表中的文件时，常见视频、音频、图片、PDF 和办公文档由系统默认应用打开，代码文件在 GoLand 中打开并支持跳转到指定行。
- 会话标题栏可打开 GoLand、复制当前分支，并从 `origin` 跳转到 GitHub PR 或 GitLab MR 创建页。
- 本地 UI 状态只保存到 `~/.codex-harness/state.sqlite`，不复制会话正文或凭据。

当前不做：内置 diff、会话 revert、任意 shell hook、外部 Harness 插件市场。

## Agent 工作台

点击侧栏顶部的 Codex 图标进入工作台，再点一次回到普通会话。在「我的 Agent」中创建角色，设置职责、模型与记忆。个人聊天默认只读，允许修改当前工作区时勾选「个人聊天允许写入当前工作区」。团队任务仍使用各自的隔离规则。

- 点击 Agent 输入消息即可开始独立聊天。个人会话从工作台历史进入，普通侧栏不列出。
- 在「我的任务」里绑定 Agent 和首次消息。「每天新建」按本机日期判断，当天再次点击会继续原会话。还可选择始终复用或每次新建。只有手动点击才会启动。
- 请 Agent 用 harness-runtime 的 [study 设置](.agents/skills/harness-runtime/references/management.md)绑定学习工作区。侧栏「学习」始终打开该目录。指定笔记路径，让有写入权限的 Agent 生成卡片，返回后点刷新。也可自行按[复习卡格式](.agents/skills/harness-runtime/references/cards.md)把 Markdown 放进工作区的 `.harness/cards/`。
- 翻卡和自评在本地完成。提交考核才会将相关题目、参考答案和作答发给所选 Agent，返回后可继续自评。四档自评分别安排在 1、2、4、10 天后复习，记录写回原卡。

## 内置插件与团队

- Harness 已加载随 App 发布的内置插件；外部 Harness 插件需等待独立 WebView 权限隔离完成，Codex 插件继续由 App Server 管理。
- 插件实例可归属于全局、workspace 或 thread，并拥有独立启停、配置和本地 KV。
- “轨迹”已作为首个内置插件通过 `conversation.tabs` slot 接入。
- “临时 Agent”通过独立 child thread 支持后台运行与人工确认回传，运行索引不保存会话正文。快捷 Agent 可声明只读、共享写入或隔离交付，也可声明完成后由用户手动回传发起会话；共享目录的并发写任务会被拦截，隔离交付使用独立 Git worktree。运行记录可直接停止 active Run、打开子会话/GoLand、复制分支，并在任务结束后安全清理干净的 worktree。
- “SeaTalk Bridge”复用本机 companion，提供内存 Inbox、Codex 草稿、编辑预览和显式确认发送；凭据仍由 companion 管理。
- “会话启动器”通过 `newThreadPanels` slot 在空白新会话中展示 Codex Radar 模型表，并将 YOLO、Auto-review 或 Manual 模式作为完整的审批 reviewer 与 sandbox 组合写入 App Server。
- 成员与团队任务提供名单、执行次数、返工和时间预算约束，隔离工作区内顺序协作，最终由用户验收；规则见 [成员与团队任务](.harness/agent-interaction.md#八成员与团队任务)。

## 开发

先确保本机已安装并登录 Codex CLI。Harness 会在连接前检查 `codex app-server daemon`，未运行时启动它，运行中时直接复用；关闭 Harness 不会停止 daemon。

```bash
pnpm install
pnpm tauri dev
```

单元测试和覆盖率报告：

```bash
pnpm test
pnpm test:coverage
(cd src-tauri && cargo test)
```

覆盖率阈值以当前代码基线为起点，用于阻止回退；新增可独立验证的逻辑应同步补测试。

构建 macOS App（使用仓库配置的签名身份）：

```bash
pnpm tauri:build
```

开发版与稳定版使用相同的 Harness 本地状态和 Codex 历史，但有独立的 macOS App 身份，可同时运行。开发版使用绿色图标和主题：

```bash
pnpm tauri:dev
pnpm tauri:build:dev
```

稳定版保持蓝色图标和主题，使用 `pnpm tauri dev` 开发，并通过 `pnpm tauri:build` 打包。两个 flavor 的打包产物都是同时支持 Apple 芯片与 Intel Mac 的 Universal App。

如果 GUI 进程找不到 Codex CLI，可显式设置 `CODEX_HARNESS_CODEX_PATH` 为 `codex` 可执行文件路径。

## Linux / WSL2（实验性）

当前暂缓 WSLg 实机验收和平台能力扩展。以下保留已有构建方式与限制，不作为近期交付计划。

Windows 使用场景优先采用 WSL2 + Ubuntu + WSLg：Harness、Linux 版 Codex CLI 和项目文件都放在 WSL 内，窗口由 WSLg 显示在 Windows 桌面。无需安装完整 Linux 桌面。WSLg 要求 Windows 11 或 Windows 10 build 19044+，且发行版必须使用 WSL2，见 [Microsoft GUI 应用说明](https://learn.microsoft.com/en-us/windows/wsl/tutorials/gui-apps)。

在 PowerShell 中用 `wsl --version`、`wsl -l -v` 检查版本；旧版 WSL 可用 `wsl --update` 更新，保存 WSL 内工作后执行 `wsl --shutdown` 并重新打开发行版。

首个打包目标是 Ubuntu 的 `.deb`。当前已提供构建配置与 Linux CI，尚未完成 WSLg 实机验收；CI 通过只能证明编译、测试与打包成功。系统通知和 Claude 登录自启暂不支持 Linux，GoLand 启动仍依赖 macOS 路径。macOS 发布快捷命令不适用于 Linux。

在 Ubuntu 内安装构建依赖，并准备 Rust stable、Node.js 22 和 pnpm 8：

```bash
sudo apt update
sudo apt install -y build-essential pkg-config curl wget file libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev patchelf fonts-dejavu-core fonts-noto-cjk
```

在 WSL 内安装并登录 Linux 版 Codex CLI，先确认 `codex --version` 和 `codex login status` 正常，再在仓库目录构建：

```bash
pnpm install --frozen-lockfile
pnpm tauri:build:linux
```

此命令必须在 Linux/WSL 内执行，按当前主机架构构建；不从 macOS 交叉编译。Tauri 自动合并 [Linux 配置](src-tauri/tauri.linux.conf.json)，使用现有 PNG 图标。产物在 `src-tauri/target/release/bundle/deb/`，用 `sudo apt install ./实际文件名.deb` 安装后运行 `codex-harness`，不需要 Vite、Rust 或 pnpm。仍需单独安装 Codex CLI；使用 Claude Provider 还需要 Node.js。

[Linux CI](.github/workflows/linux.yml) 在 Ubuntu 22.04 x86_64 上编译、运行 Rust 测试并保存 `.deb` artifact。选择较旧构建基线可降低 glibc 兼容风险，见 [Tauri Debian 打包说明](https://v2.tauri.app/distribute/debian/)。默认 macOS 构建命令保持不变。

建议先把项目放在 WSL 的 `~/projects/` 下验收。WSL 中的 `~/.codex` 和 `~/.codex-harness` 默认与 Windows/macOS 独立。Codex 凭据存储由 `cli_auth_credentials_store` 决定；文件模式使用 `auth.json`，不是 `config.toml`，见 [Codex 身份验证说明](https://developers.openai.com/codex/auth/)。

首次运行需要检查：窗口与中文显示、Codex 连接与发送/恢复会话、终端、附件选择、剪贴板和外部链接。若出现 WebKit 白屏，可先尝试单次启动 `WEBKIT_DISABLE_DMABUF_RENDERER=1 codex-harness` 排查，不默认全局关闭渲染能力。

## 分层

`src-tauri/src/app_server.rs` 是唯一接触 Unix socket WebSocket 和 JSON-RPC 的 native bridge；React 只通过 Tauri IPC 和 `src/core/runtime/appServerClient.ts` 的类型化方法调用它。功能代码按 `src/features` 分组，插件契约位于 `src/extensions/types.ts`，内核与 React host 位于 `src/core/plugins/`，随 App 发布的内置插件位于 `src/plugins/`。当前不加载任何外部插件。

DeepSeek Harness 仅作为 MIT 许可的交互参考；本项目未复制其源代码。
