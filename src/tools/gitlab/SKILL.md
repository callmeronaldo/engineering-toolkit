---
name: gitlab
description: 查询 GitLab 项目、MR、Issue、提交和流水线，或起草普通评论及已有讨论的回复；发布前须审核目标和正文并明确批准。
metadata:
  domain: engineering
  kind: tool-adapter
  template-version: "1"
---

# GitLab 操作

- 只读查询：`toolkit resource gitlab references/query.md`。确认实例、权限及分页；`toolkit run gitlab mr-list` 只查询一页。
- 普通评论或已有讨论的回复：`toolkit resource gitlab references/comment.md`。核对目标、可见范围及完整正文，通过 `toolkit run gitlab comment`（`note`/`reply`）预览并执行，复用已有的明确发布批准；缺少批准时先展示并取得同意。不解决讨论、不批准或合并 MR。
- MR 审阅产生的草稿及新建 MR 行内审阅评论，必须使用 `toolkit skill mr review` 的快照、预览、批准和防重发流程，不能用普通评论流程绕过。

获取指引不授权写入；查询、评论和 MR 审阅的权限边界分别适用。

全历史归档优先使用 `archive` 统一入口；单来源或分片时使用 `toolkit info gitlab history-export`，明确项目、身份、主机及本地输出范围，按 local-write 预览确认后执行。
