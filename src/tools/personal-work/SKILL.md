---
name: personal-work
description: 按用户指定的来源、身份和时间收集个人工作证据，用于核对工时或整理工作总结；工时登记须批准明细。
metadata:
  domain: engineering
  kind: workflow
  template-version: "1"
---

# 个人工作信息

按任务选择，不默认读取个人数据：

- 周工时收集、核对及补录：`toolkit resource personal-work references/timesheet.md`。
- 全历史活动采集与索引：`toolkit resource personal-work references/history.md`；完整多来源归档优先使用 `archive`，不可用时按单来源分片或兼容流程处理。
- 月度或季度工作总结：`toolkit resource personal-work references/summary.md`。

使用 Redmine 或 GitLab 时按需读取对应模块；不可用时只停止依赖该来源的步骤。个人数据按用户请求限定来源、身份及时间，写入工时前核对并批准完整明细。仅选择父模块、获取指引或只查看指引不授权采集或写入；显式启动工时子入口时按 `references/timesheet.md` 指引只读收集授权来源，范围仅限该入口列明的来源和统计期。
