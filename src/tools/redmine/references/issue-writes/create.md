# 创建工单

修改、回复或删除已有工单见[工单写入指引](../issue-writes.md)，通用字段约束和写入授权适用于本流程。

## Task 与 Bug 提交前核对

1. 仅起草时交付标题和中文 Textile 正文，不为补齐提交字段要求用户提供 ID。需要实际创建时，按目标项目规范核实以下信息。
2. 用 `read` 的 `trackers` 查目标类型，再用 `issue-fields` 核对 `projectId`、`trackerId`、启用状态和必填项。Task 和 Bug 均须显式指定匹配的 `trackerId`。类型不明确、未启用或字段缺失时保留草稿，不套用示例 ID 或默认类型。
3. 有参考工单时，只复用已核实且适用的信息。必要时用 `read.issue-search` 查重，遇到疑似重复先确认是否仍需新建。正文引用 `#编号` 不会建立关联，也不代表父子关系。
4. 展示项目、类型、完整标题和正文，以及拟提交的其他字段。核对预览并取得覆盖本次创建的批准后再执行。回读时核对项目、类型、标题、正文和指定字段。不一致时报告差异，不再创建第二张工单。

## 创建请求

`create` + `issue` 创建单个工单，依赖已配置的 `REDMINE_BASE_URL` 和 `REDMINE_API_KEY`。必填 `projectId`、`subject`；可选 `description`（Textile 正文）或 `descriptionFile`（UTF-8 文件，二选一）、`customFieldsFile`（UTF-8 JSON 文件）、`trackerId`、`assignedToId`、`statusId`、`priorityId`、`fixedVersionId`、`parentIssueId`。使用 `customFieldsFile` 时必须指定 `trackerId`。省略的字段由 Redmine 按项目配置处理，不假定默认跟踪类型就是任务。使用已有项目、跟踪类型和用户查询核对 ID；指派给本人时先通过 `read` 查询 `current-user` 获取 ID。

示例 `issue.json`：

```json
{
  "resource": "issue",
  "projectId": 123,
  "trackerId": 4,
  "subject": "完善导出任务日志",
  "description": "h2. 任务内容\n\n完善日志输出和错误提示。"
}
```

```bash
toolkit run redmine create --input issue.json --dry-run
# 核对实例、项目、跟踪类型、完整标题/正文和其他字段；复用已有批准或取得缺少的批准
toolkit run redmine create --input issue.json --confirm <digest>
```

创建成功的 JSON 在 `data.issue`，`data.issue_url` 为工单链接。使用 `data.issue.id` 回读 `issue` 核对实际工单。失败、超时或结果不明时先查询远端，避免重复创建。

## 项目自定义字段和目标版本

```bash
# options.json: {"resource":"issue-fields", "projectId":123, "trackerId":4}
toolkit run redmine read --input options.json
```

核对全部必填项时不要筛选。只查某个字段时，在 `options.json` 中添加 `"field":"严重级别"` 或 `"field":"11"`。纯数字字符串按 ID 查。名称去除首尾空白后先精确匹配，否则接受唯一子串匹配。重名或多项命中时按候选 ID 区分。筛选只影响返回的字段列表，不缩小创建时的校验范围。

只查项目版本时用 `{"resource":"versions","projectId":123}`。从 `data.versions` 中核对 `status` 为 `open` 的版本。此查询不依赖自定义字段权限，不能据此认定必填字段已核实。

`issue-fields` 返回 `data.custom_fields` 和 `data.open_versions`。按 `data.field_scope` 判断校验范围：

- `tracker`：已按项目和跟踪类型筛选全局字段定义，校验必填、默认值、单多值及选项。
- `project`：仅当全局字段接口返回 403 时使用。项目可见字段不一定适用于当前跟踪类型。核对项目、跟踪类型、字段 ID 和名称、已知约束及开放版本。缺少定义的约束由 Redmine 服务端校验。只填写用户确认或能从需求及同类工单核实的值，不猜字段 ID、类型或选项。项目、版本查询失败或字段不可见时停止。

Bug 的 `data.recommended_fixed_version_id` 按名称以 `8.0:` 开头、状态 open、Due Date 最早的规则推荐，无日期排最后，无候选时为 null。选择实际匹配的版本，将明确的 ID 写入 `fixedVersionId`；创建时不重新自动选版本。自定义字段写入后自动回读核对。若提示已创建但核对失败，先按返回的工单号检查，不重复提交。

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
