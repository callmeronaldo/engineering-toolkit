---
name: git
description: 分析和整理 Git 提交，或执行经授权的双阶段变基与冲突解决审阅。仅要求提交说明不提交；变基不自动推送。
metadata:
  domain: engineering
  kind: workflow
  template-version: "1"
---

# Git 操作

按任务读取内部资料，不将获取指引视为执行授权：

- 分析改动、拆分提交或起草提交说明：`toolkit resource git references/commit.md`。只要求 message 时不提交；`toolkit run git status` 读取工作区与索引状态，`toolkit run git inspect` 一次只读核对分支、upstream、暂存与未暂存重叠、进行中的 Git 操作及提交范围（含 `fixup!`/`squash!`、合并提交与他人提交识别）。
- 双阶段变基及冲突解决审阅：`toolkit resource git references/rebase.md`。此流程会改写本地历史、创建备份和临时分支，默认还会 fetch；确认目标及完整 SHA，按 `toolkit info git rebase-start rebase-status rebase-finish rebase-abort` 的契约预览并批准后执行。需要 Linux、Bash 和 Git 2.38+；不自动推送。

变基动作是 `rebase-start`、`rebase-status`、`rebase-finish` 和 `rebase-abort`；其中只有 `rebase-status` 是只读动作。退出码成功不一定表示变基完成。
