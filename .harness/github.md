# GitHub 交付与发布协作

本文是 Codex Harness 在 GitHub 上进行分支开发、Pull Request 合并和发布衔接的约定。具体构建、安装、制品上传和发布核对仍以项目级 Skill `.agents/skills/harness-release/SKILL.md` 为准。

## 基本约束

| 事项 | 约定 |
| --- | --- |
| 默认分支 | `main` |
| 代码交付 | 所有改动都通过 GitHub Pull Request 进入 `main` |
| 直接修改 `main` | 禁止在 `main` 上承载任务改动、直接 commit 或直接 push |
| Jira key | branch、commit、PR 和 release 都不要求 Jira key；不得因缺少 Jira key 阻塞交付，也不得自行编造 key |
| 默认合并方式 | 使用 **Squash and merge**；需要保留原始提交历史时由用户另行指定 |
| 必需检查 | PR 必须基于最新 `main`，并通过分支保护要求的 checks；当前要求 `test-and-build` |

开始修改前先 fetch 最新远端，从 `origin/main` 创建描述性分支。当前 checkout 不适合切换分支时，使用独立 worktree，保留用户已有的未提交改动。

## 标准交付流程

```text
origin/main
    │
    ├─ 创建任务分支或独立 worktree
    │
    ├─ 修改、测试、commit
    │
    ├─ push 分支并创建 PR
    │
    ├─ 同步最新 main，等待 required checks
    │
    └─ 获得合并授权后 Squash and merge
                         │
                         └─ 回读 PR 与 main，确认远端终态
```

文档任务同样遵循本流程。交付时明确区分“仅写入工作区”“已本地提交”“已推送并创建 PR”“已合入 main”；未提交或仅本地保留的内容需说明文件与状态。用户要求提 PR 时，旧 worktree 中的未提交草稿不能作为交付终态。仓库外的本机报告和应用项目文档单独说明存储位置，不将其描述为已进入源码仓库。

分支名、commit message 和 PR 标题应直接描述改动，例如 `docs/github-workflow`、`fix/session-status`。不添加无来源的 Jira key 或其他工单前缀。

PR 创建后检查以下信息：

- base branch 是 `main`，head branch 和目标改动一致；
- diff 不包含其他任务或用户未提交的改动；
- PR 可合并且没有未解决冲突；
- required checks 已实际创建并成功完成；
- PR 落后于 `main` 时先同步，再依据新 head SHA 检查 CI。

`Update branch` 会通过 merge commit 同步 `main`，不会重写已有提交；`Update with rebase` 会重写 PR 分支提交。多人共享分支或没有特别要求时使用 `Update branch`。最终采用 squash merge 时，中间的 merge commit 不会进入 `main`。

如果 required check 长时间处于 expected 或 pending，但 PR head 上没有 check run，先确认 workflow 是否已存在于默认分支并能被当前事件触发，不能把“没有启动”当作“仍在执行”。

## Agent 的 GitHub 操作权限

Agent 可以使用当前环境提供的 GitHub 工具、GitHub CLI 或 GitHub API 完成操作，不要求用户手动点击网页。操作权限按影响区分：

| 操作 | 要求 |
| --- | --- |
| 查询仓库、PR、checks、workflow 和分支保护 | 可为当前任务直接执行只读检查 |
| push 分支、创建或更新 PR | 用户要求交付 PR，或当前任务明确包含这些动作时执行 |
| merge PR | 需要本次合并授权，当前改动的本机发布指令已包含所需 PR 的合并授权；仅要求修改代码或创建 PR 时仍需确认 |
| bypass 分支保护、跳过失败检查、force push、删除远端数据 | 普通合并授权不包含这些动作；必须有针对该动作的明确授权，并遵守仓库安全约束 |

执行 merge 前重新读取 PR，而不是依赖较早的状态。至少确认目标 PR、base/head、最新 head SHA、mergeable 状态和 required checks。条件满足后默认执行 squash merge，并使用仓库自动生成的 squash commit message；GitHub 当前配置会使用 commit 或 PR 标题，并在正文汇总 commit messages。

合并后回读 PR 状态和 `origin/main`，确认 squash commit 已进入 `main`。是否删除远端分支按用户要求执行，不把删除分支视为 merge 的隐含授权。

## 收尾指令

用户针对本仓库当前改动说「可以发布」「发布吧」或回复「收尾」，即授权本机正式发布。授权覆盖任务 PR 和发布 PR 的推送、创建与 squash merge，以及本机打包、替换和重启。按本机稳定版升一个 patch，直接执行所需步骤。若用户明确限制范围或要求另约重启时机，按该限制执行。

已有 PR 或已合入的改动从未完成的步骤继续。若待安装的目标版本已在 `main` 且需要补修，先通过任务 PR 合入补修，再按发布 Skill 的同版本恢复流程安装。

1. 检查差异，只提交本次改动。推送任务分支并创建或复用目标为 `main` 的 PR。按上面的要求等必需检查通过、复核最新 head、squash 合并并回读结果。
2. 使用项目级 `harness-release` Skill，从本机已安装的稳定版计算下一个 patch（如 `0.17.4 → 0.17.5`），默认使用该版本，不再询问；用户明确指定其他版本时使用指定值，major 仍需明确确认。读取不到本机版本时先解决读取问题，不用仓库版本兜底。
3. 按下方本机正式发布流程执行，核验安装版本和进程启动，回报相关 PR 和本机版本。授权不含绕过检查、推送 tag、上传制品或创建 GitHub Release。

## 发布衔接

发布同样遵守 PR 交付，不在 `main` 上直接制作 release commit。先确认本次任务属于哪种范围：

| 范围 | 版本提交与 tag | 安装 | GitHub 远端 |
| --- | --- | --- | --- |
| 开发构建或 smoke test | 不修改版本，不 commit，不打 tag | 不替换稳定版 | 不创建 release PR 或 Release |
| 本机正式发布 | 修改版本并通过 release PR 合入 `main`；在合并后的 commit 创建本地 annotated tag | 打包并替换本机稳定版 | push release 分支并合并 PR；不 push tag、不上传制品、不创建 GitHub Release |
| GitHub 正式发布 | 修改版本并通过 release PR 合入 `main`；在合并后的 commit 创建 annotated tag | 打包并替换本机稳定版 | push tag、上传制品并创建 GitHub Release |

“不发布到 GitHub”在本项目中表示不 push tag、不上传制品、不创建 GitHub Release；release PR 仍然需要通过 GitHub 合入受保护的 `main`。如果任务要求完全不写 GitHub 远端，则不能同时形成进入 `main` 的正式版本提交，只能执行开发构建或 smoke test。

本机正式发布和 GitHub 正式发布遵循以下流程：

1. 从最新 `origin/main` 创建 release 分支，按 `harness-release` Skill 修改版本并执行完整门禁。
2. push release 分支并创建 PR；版本文件、release notes 或其他发布改动都通过该 PR 审核。
3. required checks 通过且用户明确授权后，将 release PR squash merge 到 `main`。
4. fetch 并核对远端 `main` 的合并结果。annotated tag 必须指向合并后的 `main` commit，不能指向因 squash 而未进入 `main` 的 release 分支 commit。
5. 从该 commit 打包并安装稳定版。本机正式发布到此结束，tag 只保留在本地；GitHub 正式发布继续 push tag、上传制品并创建 GitHub Release。

本机正式发布指令包含此次交付所需的正常 PR 合并授权，绕过分支保护、跳过检查和向 GitHub 发布制品仍需单独授权。

Codex Harness 的 GitHub 正式发布使用本项目 workspace 专属的“发布”快捷命令，不使用 Quick Agent。命令仅以本机安装的稳定版版本计算 patch 和 minor 两个目标版本号；读取不到本机版本时提示检查安装，不使用仓库版本兜底。`origin/main` 只确定发布代码基线，不限制用户选择的版本高低。普通开发不修改版本号，发布流程按用户选择统一更新版本文件。目标版本等于 main 时按 `harness-release` Skill 恢复发布，不重复创建版本提交或 PR，仍检查该 main commit 的 CI。用户选择版本即授权本次 release PR 在 required checks 通过后 squash merge，并授权创建和 push tag、打包、安装、上传制品及创建 GitHub Release。该授权仍不包含绕过分支保护或失败检查。

发布 runner 使用独立 worktree，并脱离 Harness 应用生命周期执行，避免安装新版本导致发起进程退出后中断任务。运行状态属于 workspace，同 workspace 的所有 thread 展示同一发布状态，结果进入统一通知中心；其他项目 workspace 不显示此命令。失败现场和日志保留，只有用户主动要求排查时才启动 Agent。Codex Harness 发布及远端制品校验成功后，runner 用 `git worktree remove` 清理本次创建的 worktree。发布或校验失败时保留 worktree，清理失败只写日志。发布日志、Git 分支、tag 和共享构建缓存继续保留。

Jewell 的 GitHub 正式发布也使用同一 workspace 发布面板，仅在远端为 `q871795224/jewell` 的工作区显示。命令以 `origin/master` 计算 patch 和 minor 版本；用户选择版本后，runner 要求源工作区干净，在隔离 worktree 合并当前已提交 `HEAD` 到 `master`、更新版本、运行 `npm run check`、创建 annotated tag、构建并检查签名 APK，再原子推送 `master` 与 tag，最后创建 GitHub Release 并确认 APK 附件。Android 签名文件只通过临时符号链接供构建读取，runner 结束时移除链接；不绕过 GitHub 拒绝的 push。
