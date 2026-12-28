---
name: mr
description: 审阅远端 MR、核实已有审查意见，以及按明确请求编写 MR 描述。只分析不自动修改；发布评论或更新描述须明确批准。
metadata:
  domain: engineering
  kind: workflow
  template-version: "1"
---

# MR 操作

按任务选择内部资料：

- 审阅远端 MR 或发布该流程的审阅草稿、新建行内评论：`toolkit resource mr references/review.md`。固定快照，遵守预览、批准及防重发流程；需要 Python、Git 和 glab。
- 核实已有审查意见：`toolkit resource mr references/comments.md`。分析不自动修改；仅在用户明确授权时修复，也不自动回复。
- 编写或更新 MR 描述：仅在用户明确要求处理描述时读取 `toolkit resource mr references/description.md`。先核对本地与远端版本并展示草稿，批准后通过 `toolkit run mr update-description` 更新并回读。

查询依赖 `gitlab`；审阅代码按需读取 `code` 的审查资料。调用动作前查看 `toolkit info mr <action>` 或 `toolkit info mr --full`；获取指引不授权发布、更新描述或执行其他写操作。
