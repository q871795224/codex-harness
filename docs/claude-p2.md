# Claude 文件搜索与 Skill 选择

普通 Claude 会话的 `@` 文件搜索与 `$skill` 选择复用共享输入框、建议面板、键盘操作和草稿。无需启动 Codex App Server。

## 文件搜索

输入 `@` 加文件名或路径片段，用方向键与 Enter、Tab 或鼠标选择。文件在输入框显示为名称标签，发送时展开为绝对路径，支持中文、空格和多个文件；图片沿用图片附件输入。删除标签会删除对应引用，手写路径仍是普通文本。

Git 工作区通过本地 Git 列举已跟踪及未忽略的新文件，过滤已删除文件和目录；普通文件夹使用有界目录遍历，不递归目录软链，并跳过 `.git`、`node_modules`、`target`、`dist`、`.cache`、`.venv`、`venv`。索引最多 30,000 项，缓存 5 秒，结果最多 8 条；超大目录不保证完整覆盖。不读取文件正文，不实现行号／范围语法。

![Claude 文件建议](../tests/visual/screenshots/claude-p2-files-light.png)

## Skill 选择

输入 `$` 按原生名称或描述筛选。目录来自当前工作区的 Claude Agent SDK，涵盖用户、项目、本地配置、插件和手动调用型 Skill，以及原生可调用的提示词命令；不展示 `user-invocable: false` 的 Skill 和 `/clear` 等终端界面命令。内置 `harness:harness-runtime` 与实际会话使用同一份宿主插件。

选中的 Skill 使用 `$name` 标签，可以与正文、文件、图片和其他 Skill 混合发送。同一个 Skill 每次发送只加载一次；删除选中的标签后取消该次加载，手写 `$name` 不会作为显式选择发送。未发送的选择随草稿保存。

![Claude Skill 建议](../tests/visual/screenshots/claude-p2-skills-light.png)

Harness 将选择转换为 Claude 原生 `/<name>` 用户消息，设置 `shouldQuery: false`，再提交正文。Claude 自行展开 Skill，不由 Harness 扫描或拼接 `SKILL.md`；这些准备消息不触发独立模型回答，也不在 Harness 历史中重复显示。正文保留 `$name`，Skill 的 `$ARGUMENTS` 不单独绑定正文。

实际发送前重新检查原生目录和来源工作区。Skill 被删除、禁用或首次 Router 选择了其他工作区时，发送失败并保留草稿，移除后在目标工作区重选即可。旧 daemon 未声明此能力时等待其空闲升级，避免丢失选择。路由父会话保持专用工具边界，不加载普通会话 Skill。

![Claude Skill 建议，深色窄屏](../tests/visual/screenshots/claude-p2-skills-dark-compact.png)

## 验证

- Composer 测试覆盖 Provider 分流、中文空格路径、选择与删除、草稿保留和跨工作区保护；daemon 测试覆盖原生目录过滤、插件、多个选择去重、图片混发、失效选择、历史投影及 Git／普通目录搜索。
- `node tests/verify-claude-p2.mjs` 使用真实 Claude CLI 与生产 daemon，在临时 HOME 和本地拒绝模型调用的 HTTP 服务下验证。CLI 2.1.345 / SDK 0.3.252 已确认手动 Skill、插件 Skill、多 Skill 与图片都进入请求，目录发现不触发模型请求，历史只投影一条用户消息；复用 query 后删除 Skill 会在提交前拒绝，后续带 Skill 的轮次不影响按之前的回复创建 fork。该探针不需要远端模型或真实凭据，需本机已有 Claude CLI。
- 截图由生产组件配合内存示例生成，`tests/visual/verify-claude-p2.js` 验证共享面板、键盘选择、发送和浅／深色窄屏布局；原生上下文由上面的独立探针验证。
