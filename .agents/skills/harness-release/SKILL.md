---
name: harness-release
description: Use when preparing, packaging, installing, or publishing a Codex Harness release; ordinary development builds and tests do not need this skill.
---

# Codex Harness 发布流程

发布动作需要用户在当前请求中明确授权。先区分 `.harness/github.md` 定义的开发构建、本机正式发布和 GitHub 正式发布。只要求开发构建、测试或 smoke test 时，不执行 release commit、创建/推送 tag、替换稳定版、上传产物或创建 GitHub Release。

正常的 GitHub 正式发布由 Codex Harness 工作区的“发布”快捷命令执行，不启动 Quick Agent。快捷命令仅以本机安装的稳定版版本计算 patch 和 minor 两个目标版本号（读取不到时提示检查安装，不使用仓库版本兜底）；用户选择版本即授权本次 release PR 合并、本机安装、tag push、制品上传和 GitHub Release。后台 runner 脱离 Harness 应用生命周期运行，状态按 workspace 共享；失败时保留 worktree、日志和红色状态卡片，再由用户决定是否启动 Agent 排查。

发布菜单打开后立即显示缓存版本，同时后台执行一次 `git fetch origin --prune --tags`。刷新结果会固定 `origin/main` 的 commit SHA；选择版本时等待这次刷新完成，并把同一个 SHA 传给 runner。runner 直接从该 SHA 创建 worktree，`release.py prepare` 复用该 SHA，不再重复 fetch。合并后的 `publish` 阶段仍需单独 fetch `origin/main`，用于确认构建基线。

用户对当前改动说「可以发布」「发布吧」或回复「收尾」时，按 [.harness/github.md 的收尾指令](../../../.harness/github.md#收尾指令) 执行本机正式发布。默认采用已安装稳定版的下一个 patch，一次授权覆盖所需 PR 的创建与合并、打包和安装重启。用户明确指定版本、限制范围或要求另约重启时机时，按其要求执行。使用本 Skill 的 `prepare`、`check`、`submit` 和 `publish <version> --local`。沿用上面的本机稳定版取值规则，不启动 GitHub 发布快捷命令。

GitHub 正式发布由快捷命令执行。Agent 仅在排查失败、人工恢复或维护发布实现时介入该流程，不在正常成功路径中逐阶段调用、轮询或复述发布命令。

开始发布前必须读取 `.harness/github.md`。发布改动通过 release 分支和 Pull Request 进入 `main`，不得直接在 `main` 上修改、commit 或 push；branch、commit、PR 和 release 都不要求 Jira key。

完整快捷发布由 `scripts/release_runner.py` 顺序调用 `scripts/release.py` 的固定阶段。人工恢复时也使用这些脚本，不要重新拼装等价命令，也不要额外运行脚本自身的单元测试。脚本按阶段输出 JSON 结果；失败时保留现场，Agent 只判断异常和授权边界。每个 phase 只启动一次；长命令返回 running session 时只等待同一 session 完成，不检查进程后重新执行，也不以 1 秒间隔轮询。

## 版本和工作树

- 新版本重试遇到同名本地 release 分支时，`prepare` 保存旧提交引用，并将占用该分支的 worktree 切到原提交的 detached HEAD，保留目录及未提交改动，再删除旧分支并从本次基线重建。远端同名分支或已有 tag 仍拒绝，不自动删除远端发布状态。
- 先检查工作树和 diff，确认没有夹带无关改动。
- 普通开发不修改应用版本号。仅在明确发布时确定目标版本，Agent 默认将本机已安装稳定版的 patch 加一（如 `0.17.4 → 0.17.5`），用户明确指定其他版本时以其要求为准，再由发布流程统一更新版本文件；不根据功能大小自行升 minor 或 major。GitHub 发布快捷命令仍使用用户在菜单中选定的版本。`origin/main` 的版本号不限制目标版本，目标版本可以低于它；已发布 tag 和制品不可覆盖，major 需要用户明确确认。
- 在 `isolated-delivery` worktree 中确定版本后执行 `scripts/release.py prepare <version>`，由脚本从最新 `origin/main` 创建 release 分支并同步 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 和 `src-tauri/tauri.conf.json`。快捷发布 runner 会额外传入已 fetch 的 `--base-sha`，此时 prepare 从该精确 commit 创建 release 分支。变更过的内置插件应在对应开发 PR 中同步更新 manifest 版本，不留到发布阶段判断。

## 发布前验证

目标版本等于 main 时走同版本恢复：`prepare` 保留 main 的版本文件并切到该精确 commit，`check` 仍执行 Rust 门禁，`submit` 确认 main 未移动且该 commit 最新的 `test-and-build` 已成功，不创建重复的版本提交或 PR。已有 release 分支不影响这条路径。目标版本低于 main 时按普通新版本发布处理，更新版本文件并创建 release PR；已有同名 tag 或远端 release 分支仍拒绝。

main 的 CI 尚未创建、排队或运行时，`submit` 每 10 秒查询该精确 commit，最多等待约 12 分钟；只接受最新一次检查成功，实际失败或取消立即报错，超时单独说明，不把 pending 当成失败。

同版本恢复只允许已有 tag 指向本次 main commit，不能移动 tag 或用旧版本承载新 commit。GitHub Release 已存在时下载原始 zip，验证摘要、bundle 版本、签名和架构后安装，不重新构建或覆盖远端产物；摘要尚未生成时恢复失败并等待重试，不报告安装成功。缺失产物、draft 或 tag 冲突保留现场并报错。

版本修改完成后执行：

```bash
.agents/skills/harness-release/scripts/release.py check <version>
```

脚本执行 required CI 未覆盖的 Rust 测试；PR 的 `test-and-build` 负责前端测试和构建。任一环节失败都不能合并、打 tag 或发布。PR 合并后只执行一次 Tauri 正式构建，不在本地重复 CI 已完成的前端门禁，也不在 merge 前后重复打包。

## 提交、合并、安装和发布

本机正式发布和 GitHub 正式发布获得对应授权且所有门禁通过后：

1. 检查通过且用户已授权本次 PR 合并后，执行 `scripts/release.py submit <version>`。脚本提交并 push release 分支、创建 PR、等待 required checks、校验 head SHA、squash merge，并切到合并后的 `origin/main` commit。
2. GitHub 正式发布获得授权后执行 `scripts/release.py publish <version>`。脚本只在合并后的 `origin/main` 上运行，完成 Tauri 构建、bundle 版本/签名/双架构校验、可恢复安装、进程启动、本地与远端 annotated tag、版本化 zip、SHA-256、GitHub Release 和远端 asset digest 回读。Tauri universal 的两个架构 Cargo 编译并行执行，最终仍由 Tauri 完成 lipo、bundle 和签名。
3. 本机正式发布执行 `scripts/release.py publish <version> --local`，使用同一套机械校验，只保留本地 tag、zip 和安装结果，不 push tag 或创建 GitHub Release。

安装验证不使用截图、OCR、AppleScript UI 遍历或 `pnpm tauri dev`。版本、签名、架构、安装路径和进程启动都通过脚本机械校验；只有用户明确要求 UI 验收时才进行人工界面检查。

不要 amend 已发布的 release commit，不要移动已发布 tag，也不要把普通验证权限当成发布、PR 合并或绕过分支保护的授权。
