---
name: redmine
description: Redmine 工单管理、查询、创建、修改与回复，项目、用户、Wiki、附件及工时操作。用户要求起草缺陷单、工单回复、Redmine Wiki 测试方案或操作 Redmine 时使用；只起草不发布，远端写入须明确授权。
---

# Redmine 操作

## 用法

已知动作时用 `toolkit info redmine <动作>` 核对 JSON 字段、输出类型和副作用（如 `toolkit info redmine issue-get`）；查全部动作用 `toolkit info redmine`。通过 `toolkit run` 调用，不直接执行内部脚本。示例中的 `toolkit` 按入口指引替换为本套件的绝对路径，并使用同一状态文件。

```bash
# issue.json: {"issueId": 123}
toolkit run redmine issue-get --input issue.json --cwd <工作目录>
```

不同动作保留 text 或 JSON 输出：检查外层 `ok`、退出码以及 `stdout` 或 `data`。CLI 固定禁用旧版本缓存；查询仍有分页和历史活动覆盖限制，不把部分结果当成全集。

## 动作索引

| 范围 | 动作 |
| --- | --- |
| 项目与版本 | `project-list`、`project-get`、`version-list`、`version-search` |
| 问题与活动 | `issue-status-list`、`issue-status-search`、`tracker-list`、`issue-search`、`issue-get`、`issue-list`、`issue-create-options`、`issue-create`、`issue-update`、`issue-reply`、`activity-list`、`activity-period`、`history-export` |
| Wiki | `wiki-search`、`wiki-get`、`wiki-list` |
| 附件与图片 | `attachment-download`、`issue-images` |
| 工时 | `time-entry-period`、`time-entry-list`、`time-entry-activity-list`、`time-entry-create` |
| 用户 | `user-get`、`user-search`、`user-my-id` |

周工时与月度、季度总结共用 `toolkit run redmine time-entry-period --input period.json`。限定已授权的 `userId`、`startDate`、`endDate`（YYYY-MM-DD，按 `spent_on` 含首尾），检查外层 `ok`、`complete` 和 `data.complete`。仅在全部成功时汇总 `data.records`；`totalCount` 限于当前账号可见结果，不保证历史权限或跨页快照一致。失败时保留已核验的部分记录并报告缺口，不据此补录。单页文本查询仍使用 `time-entry-list`，日期可成对指定，`limit` 和 `offset` 写入输入 JSON。

期间活动用 `toolkit run redmine activity-period --input activity.json`，必填 `userId`、`startDate`、`endDate`、`timezone`。与 `time-entry-period` 共用 `source`、`identity`、`period`、`records`、`coverage`、`limitations`、`errors`。核对外层 `ok`、`complete` 和 `data.coverage.complete`；失败时仅保留部分证据并说明缺口。完整性只针对声明范围，不保证历史覆盖或跨页快照一致。每条活动对应一个 `journalId`，保留原始时间和本地日期；`fields` 仅列变更字段，`notesTruncated` 表示评论截断，核实具体变化用 `issue-get`。

文本查询 `activity-list` 的输入包括 `userId`、`startDate`（YYYY-MM-DD）和 `timezone`（IANA 时区，如 `Asia/Shanghai`）。统计指定期间时一并提供 `endDate`（YYYY-MM-DD）。按该时区的本地日期过滤活动，含首尾两天；省略结束日期时不限制上界。显示本地时间，方括号保留原始带时区时间。它只扫描当前指派给该用户且凭据可见的工单，不能据空结果推断没有历史活动；结果中明确提示这一限制。评论正文可能截断，需要时通过 `issue-get` 核对。

`issue-get` 输出附件列表，并标记 `is_image` 和 `ai_readable_image`。附件与图片下载需显式提供输出路径，使用 `read` 读取图片，不要将其编码为 base64 输出到 stdout。

长期历史采集使用 `history-export`，明确授权项目、身份与输出文件后执行；无日期限制，包含历史转派。通过 `toolkit info redmine history-export` 查看参数，按 local-write 预览确认契约执行；不要把当前指派活动当作完整历史。

## Textile 回复与测试方案

按用户目的选择内部资料，不必为普通查询加载全部写作指引：

- 起草、润色工单回复：`toolkit resource redmine references/issue-reply.md`，保留原回复文件约定；用户只要求草稿时不发布。
- 编写或修订 Redmine Wiki 测试范围、策略、功能和升级场景：`toolkit resource redmine references/test-plan.md`，按需使用 [测试方案模板](references/test-plan-template.md)。只写方案不执行测试、不更新 Wiki；具体接口用例与执行使用 `api-test`。
- 复杂排版：共用 [Textile 语法](references/textile.md)。

## 写入前检查

创建、修改或发布回复前，读取 `toolkit resource redmine references/issue-writes.md`，核对字段、正文和目标，文件修改后须重新预览和批准。普通查询不加载写入示例。

下载、工单创建、修改、回复和工时创建不是只读动作：先预览并核对目标、输入、工作目录及确认摘要；本轮已有明确批准覆盖精确请求时复用，否则取得缺少的批准后执行。创建工时须确认目标问题、日期、时长、活动和备注；失败或结果不明时先核对远端，不自动重试。
