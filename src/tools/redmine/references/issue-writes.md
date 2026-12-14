# Redmine 工单写入

## 修改与回复工单

先用 `issue-get` 核实目标工单、现状及相关历史。核对精确字段和完整回复正文；本轮已有明确批准覆盖目标、内容及写入时直接复用，否则先展示并取得批准：

- `issue-update`：必填 `issueId`；只发送明确提供的字段，支持 `subject`、`description` 或 `descriptionFile`、`trackerId`、`assignedToId`、`statusId`、`priorityId`、`fixedVersionId`、`parentIssueId`、`customFieldsFile`，以及可选 `notes` 或 `notesFile`。自定义字段按当前项目和所选 tracker 校验，只填写本次要修改的值。不支持移动项目或删除工单。
- `issue-reply`：必填 `issueId`，提供 `notes` 或 `notesFile` 二选一且正文非空，只追加回复，不改变其他字段。需要同步修改状态等字段并回复时使用一次 `issue-update`。

```bash
# update.json: {"issueId": 123, "statusId": 4, "notesFile": "reply/123.txt"}
toolkit run redmine issue-update --input update.json --dry-run
# 核对精确变更及正文；复用已有批准或取得缺少的批准
toolkit run redmine issue-update --input update.json --confirm <digest>
# reply.json: {"issueId": 123, "notesFile": "reply/123.txt"}
toolkit run redmine issue-reply --input reply.json --dry-run
# 核对已有批准或取得缺少的批准后
toolkit run redmine issue-reply --input reply.json --confirm <digest>
```

文件内容纳入确认摘要，预览前读取完整正文并核对是否已获批准；未批准时向用户展示。执行后回读工单并核对字段；回复核对新增 journal，成功返回 `data.issue`、`data.issue_url`，有回复时还返回 `data.journal_id`。无匹配、回读失败、超时或取消时先查询实际结果，不能自动重发或仅凭 HTTP 成功推断业务已生效。

## 创建工单

`issue-create` 创建单个工单，依赖已配置的 `REDMINE_BASE_URL` 和 `REDMINE_API_KEY`。必填 `projectId`、`subject`；可选 `description`（Textile 正文）或 `descriptionFile`（UTF-8 文件，二选一）、`customFieldsFile`（UTF-8 JSON 文件）、`trackerId`、`assignedToId`、`statusId`、`priorityId`、`fixedVersionId`、`parentIssueId`。使用 `customFieldsFile` 时必须指定 `trackerId`。省略的字段由 Redmine 按项目配置处理，不假定默认跟踪类型就是任务。使用已有项目、跟踪类型和用户查询核对 ID；指派给本人时先通过 `user-my-id` 获取 ID。

示例 `issue.json`（ID 仅为示例）：

```json
{
  "projectId": 123,
  "trackerId": 4,
  "subject": "完善导出任务日志",
  "description": "h2. 任务内容\n\n完善日志输出和错误提示。"
}
```

```bash
toolkit run redmine issue-create --input issue.json --dry-run
# 核对实例、项目、跟踪类型、完整标题/正文和其他字段；复用已有批准或取得缺少的批准
toolkit run redmine issue-create --input issue.json --confirm <digest>
```

创建成功的 JSON 在 `data.issue`，`data.issue_url` 为工单链接。使用 `data.issue.id` 和 `issue-get` 核对实际工单。失败、超时或结果不明时先查询远端，避免重复创建。

### 项目自定义字段和目标版本

```bash
# options.json: {"projectId": 123, "trackerId": 4}
toolkit run redmine issue-create-options --input options.json
```

只读查询返回 `data.custom_fields`（项目启用且适用该 tracker 的字段定义，含必填、默认值、可选值）和 `data.open_versions`。Bug 的 `data.recommended_fixed_version_id` 按名称以 `8.0:` 开头、状态 open、Due Date 最早的规则推荐，无日期排最后，无候选时为 null。选择实际匹配的版本，将明确的 ID 写入 `fixedVersionId`；创建时不重新自动选版本。查询需有 `/custom_fields.json` 权限，无权限或元数据不足时停止依赖该查询的创建步骤，不猜编号或绕过校验。

`customFieldsFile` 使用 Redmine API 的字段数组，ID 必须来自本次查询（以下仅为格式示例）：

```json
[
  {"id": 11, "value": "Normal"},
  {"id": 12, "value": "master"},
  {"id": 14, "value": ["Oracle", "MySQL"]}
]
```

单值使用字符串，多值使用字符串数组，枚举值按原文填写。提交时重新核对项目及 tracker、字段是否启用、重复 ID、值类型、可选值、无默认值的必填字段及已指定版本是否仍 open；最终约束由服务端决定。未传自定义字段文件的普通创建仍由服务端校验。将文件路径写入输入（相对于 `--cwd` 或绝对路径），例如 `"descriptionFile": "bug.textile", "customFieldsFile": "fields.json"`。预览前阅读完整文件，未获批准的内容须向用户展示；确认摘要绑定两份文件的内容，修改后须重新预览和批准。

具体字段、缺陷模板及标题规范从目标项目获取，核对选项和实际构建证据。不编造归因，不在共享工单中放凭据。
