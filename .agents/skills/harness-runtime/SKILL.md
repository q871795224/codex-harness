---
name: harness-runtime
description: Manage the running Codex Harness application, locate messages from copied references, and manage settings, Router, workspaces, sessions, plugins, project metadata, notifications, and durable asynchronous waits.
---

# Harness 管理与运行能力

本Skill和旁边的`harnessctl.py`由运行中的Harness分发，随应用版本发布。使用本次加载路径旁的CLI：

```sh
python3 /absolute/path/to/harness-runtime/harnessctl.py status
python3 /absolute/path/to/harness-runtime/harnessctl.py capabilities
```

不安装另一份CLI，不依赖源码checkout或PATH里的旧版。先确认运行版本、stable/dev和能力；稳定版/开发版共享状态目录，CLI连接最后发布管理入口的实例。以下命令中的CLI均指本Skill旁的文件。

## 按任务选择入口

- 在 Agent 工作台生成、维护或考核复习卡时，先读[工作台复习卡](references/cards.md)。

- 管理设置、Router、工作区/会话、插件、项目元数据、通知或排查SeaTalk连接：读[管理操作](references/management.md)。`settings list`给出当前可编辑的字段、范围和生效时间；`capabilities`确认实际支持的方法。
- 查找或读取 Codex / Claude 历史会话、用户提供 `harness-message://` 引用：读[会话历史与消息定位](references/messages.md)。用 `sessions search` 查会话标题、`sessions history ID` 分页读正文，已有引用用 `messages get REF` 精确回查；给用户会话入口时用 `[标题](codex-harness://session?thread=URL编码后的会话ID)`，点击打开。跨 Provider 读取共用这套 CLI，不要求用户先复制旧消息引用。
- 用户只要求发送、提交或启动时，确认操作结果即可。需要继续跟进时，先判断还有哪些动作能推进目标，在授权范围内先做。缺少人工操作、权限或决策时，先查明解决路径，需要用户授权或选择时给出具体方案并询问。不得用登记等待代替解决阻塞。
- 用户在当前会话要求“处理完再提醒”时，先把提醒作为当前工作的下一步。仍在 review 或处理目标时继续当前工作。用户明确要求离开会话后自动提醒，或确认需要后台跟踪，再申请自定义检查。自定义任务标题用一句话写清“等什么后做什么”，把完整条件和后续指令留给确认卡的执行详情。
- 仅当外部流程已经启动且无需 Agent 再采取行动就能继续推进，或用户明确要求监控或定时唤醒时，才读[异步等待](references/async-waits.md)，选择能观察目标条件的工具登记并回读状态。优先使用受控等待。单独跟踪流水线用 CI，已获得合并授权且需等 GitLab MR 满足合并条件后续跑时用 gitlab-merge-ready。自定义任务由 Harness 向用户确认后才激活。
- 读取或维护项目正文、决定、待办及历史：使用已提供的项目工具；Codex 与 Claude 由宿主解析当前项目，不通过 Skill 或 CLI 传递身份。这里的`projects`只管理元数据。

## 执行与回读

用户已授权的管理操作直接执行。先读取目标ID和现有设置，提交小范围patch，按回包确认持久化值、实际生命周期状态和生效时机。配置已保存不一定已激活；异步检查的accepted不等于生成完成。模型名和推理强度可通过`models list`查询。

命令支持全局`--request-id ID`。写请求超时、断开或回包标记`outcomeUnknown`时，保留原ID，先查实际状态；不要换ID自动重试。若需要重发原请求，使用原ID及相同参数。此去重只覆盖当前应用进程，重启后重新核实。

设置和插件配置用JSON文件传入，避免shell展开提示词或特殊字符。不要读取/修改Harness数据库，不提供任意appState、通用RPC或shell入口，不输出凭据；Bridge凭据和API密钥仍由原有服务/Keychain管理。

新建/加入项目仅由用户在界面发起并确认，Agent不申请接入；整文精简仍由用户在界面发起，不能通过别的管理命令绕过。通知标记已读不会代替回答问题或审批；旧右侧提醒浮层维持关闭。发布、安装和外部发消息需有对应操作授权，管理能力本身不扩大任务范围。

旧版本不支持某个操作时报告缺失能力，可用`source`只读定位实现；不要把源码中已有功能当作运行实例已经支持，也不要绕过运行时写SQLite。

收到“异步任务已就绪”时，先运行`async-waits get ID`读取lastObservation和continuation，再核对外部状态继续；观察内容不扩大原授权。
