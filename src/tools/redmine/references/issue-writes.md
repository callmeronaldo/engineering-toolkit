# Redmine 工单写入

## 修改与回复工单

先用 `read` 查询 `issue` 核实目标工单、现状及相关历史。核对精确字段和完整回复正文；本轮已有明确批准覆盖目标、内容及写入时直接复用，否则先展示并取得批准：

- `update` + `issue`：必填 `issueId`；只发送明确提供的字段，支持 `subject`、`description` 或 `descriptionFile`、`trackerId`、`assignedToId`、`statusId`、`priorityId`、`fixedVersionId`、`parentIssueId`、`customFieldsFile`，以及可选 `notes` 或 `notesFile`。自定义字段按当前项目和所选 tracker 校验，只填写本次要修改的值。不支持移动项目或删除工单。
- `create` + `reply`：必填 `issueId`，提供 `notes` 或 `notesFile` 二选一且正文非空，只追加回复，不改变其他字段。需要同步修改状态等字段并追加回复时使用 `update` + `issue`。
- `update` + `reply`：只编辑本人已有的非私密回复，保留原 `journalId`。不能清空正文、修改可见性或同时修改工单字段。

```bash
# update.json: {"resource":"issue", "issueId":123, "statusId":4, "notesFile":"reply/123.txt"}
toolkit run redmine update --input update.json --dry-run
# 核对精确变更及正文；复用已有批准或取得缺少的批准
toolkit run redmine update --input update.json --confirm <digest>
# reply.json: {"resource":"reply", "issueId":123, "notesFile":"reply/123.txt"}
toolkit run redmine create --input reply.json --dry-run
# 核对已有批准或取得缺少的批准后
toolkit run redmine create --input reply.json --confirm <digest>
```

文件内容纳入确认摘要，预览前读取完整正文并核对是否已获批准；未批准时向用户展示。执行后回读工单并核对字段；回复核对新增 journal，成功返回 `data.issue`、`data.issue_url`，有回复时还返回 `data.journal_id`。无匹配、回读失败、超时或取消时先查询实际结果，不能自动重发或仅凭 HTTP 成功推断业务已生效。

### 编辑已有回复

1. 用 `read` 和 `{"resource":"issue-replies","issueId":123,"journalId":456}` 核对工单、作者和原文。`journalId` 是日志记录 ID，不是页面上的回复序号。找不到目标时停止。
2. 展示原文与新正文的差异。将原记录的 `notesSha256` 原样填入 `expectedNotesSha256`，不要对新正文取摘要。新正文用 `notes` 或 UTF-8 的 `notesFile`，二选一。
3. 预览并取得对目标和修改内容的批准，再按相同输入执行。`--dry-run` 只预览本地请求，不查询远端。

```bash
# edit.json 示例，摘要须替换为读取结果中的实际值
# {"resource":"reply","issueId":123,"journalId":456,"expectedNotesSha256":"<notesSha256>","notesFile":"reply/123.txt"}
toolkit run redmine update --input edit.json --dry-run
toolkit run redmine update --input edit.json --confirm <digest>
```

执行时重新核对作者及原文摘要，再调用 [Redmine Journal API](https://www.redmine.org/projects/redmine/wiki/Rest_Journals)。校验和写入不是原子操作，应避免并发编辑。若原文已变，重新读取并审核差异。成功时回读同一条记录核对正文，返回 `issue_id`、`issue_url`、`journal_id`。若实例不支持编辑、权限不足或回读不符，先核实原回复，不自动重试或改为追加。

## 创建工单

### Task 与 Bug 提交前核对

1. 仅起草时交付标题和中文 Textile 正文，不为补齐提交字段要求用户提供 ID。需要实际创建时，按目标项目规范核实以下信息。
2. 用 `read` 的 `trackers` 查目标类型，再用 `issue-fields` 核对 `projectId`、`trackerId`、启用状态和必填项。Task 和 Bug 均须显式指定匹配的 `trackerId`。类型不明确、未启用或字段缺失时保留草稿，不套用示例 ID 或默认类型。
3. 有参考工单时，只复用已核实且适用的信息。必要时用 `read.issue-search` 查重，遇到疑似重复先确认是否仍需新建。正文引用 `#编号` 不会建立关联，也不代表父子关系。
4. 展示项目、类型、完整标题和正文，以及拟提交的其他字段。核对预览并取得覆盖本次创建的批准后再执行。回读时核对项目、类型、标题、正文和指定字段。不一致时报告差异，不再创建第二张工单。

### 创建请求

`create` + `issue` 创建单个工单，依赖已配置的 `REDMINE_BASE_URL`；私有实例或需要认证的目标按需在环境中提供 `REDMINE_API_KEY`，客户端仅在变量存在时发送 API Key。必填 `projectId`、`subject`；可选 `description`（Textile 正文）或 `descriptionFile`（UTF-8 文件，二选一）、`customFieldsFile`（UTF-8 JSON 文件）、`trackerId`、`assignedToId`、`statusId`、`priorityId`、`fixedVersionId`、`parentIssueId`。使用 `customFieldsFile` 时必须指定 `trackerId`。省略的字段由 Redmine 按项目配置处理，不假定默认跟踪类型就是任务。使用已有项目、跟踪类型和用户查询核对 ID；指派给本人时先通过 `read` 查询 `current-user` 获取 ID。

示例 `issue.json`（ID 仅为示例）：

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

### 校验失败诊断

HTTP 422 只报告可识别的字段名和常见校验提示，不输出原始响应。未显示详情不代表没有字段错误。用 `read.issue` 查看同类工单的自定义字段 ID、名称和填写状态（`[set]` 或 `[empty]`），不能据此推断必填性或复制字段值。若 `field_scope` 为 `project`，按下文区分可见字段和已知约束。核对失败结果及字段要求后再预览，不自动重试。

仅核对已有工单的分类时，向 `read.issue` 传入 `classificationId`（来自该工单的可见分类字段 ID）。此时只返回该分类的短标签及工单、项目、跟踪类型和字段标识，不返回正文、历史或其他字段值。历史分类不代表当前的可选项，不能替代 `issue-fields` 校验。

### 项目自定义字段和目标版本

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

## 删除单张工单

关闭工单用 `update` 修改状态。仅在用户明确要求永久删除时使用 `delete`，不批量删除，不处理有子工单的目标。

1. 先读取 `issue` 和 `issue-relations`，核对项目、标题、更新时间、子工单、附件和工时影响。权限或影响不明确时停止。
2. 在输入中提供 `resource: "issue"`、`issueId`、`expectedSubject` 和 `expectedUpdatedOn`。后两项须与原始标题和 `updated_on` 时间戳完全一致。
3. 用 `toolkit run redmine delete --input deletion.json --dry-run` 预览。列出目标和不可逆影响，取得明确批准后才可用相同请求加 `--confirm <digest>`。
4. 执行前重新核对工单。删除返回 204 后回读须为 404。该检查不能排除并发修改或权限变化；失败、超时或结果不明时先人工核实，不自动重试。
