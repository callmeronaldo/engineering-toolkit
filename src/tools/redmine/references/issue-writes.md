# Redmine 工单写入

创建 Task 或 Bug 的字段核对、请求和版本选择见[创建工单指引](issue-writes/create.md)。

回复和工单描述遵循通用工程入口的 `references/published-content-format.md`；回复另按[起草工单回复](draft-reply.md)，描述按对应创建指引。写入前核对正文精简且无敏感信息。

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

## 校验失败诊断

HTTP 422 只报告可识别的字段名和常见校验提示，不输出原始响应。未显示详情不代表没有字段错误。用 `read.issue` 查看同类工单的自定义字段 ID、名称和填写状态（`[set]` 或 `[empty]`），不能据此推断必填性或复制字段值。若 `field_scope` 为 `project`，按[创建工单指引](issue-writes/create.md)区分可见字段和已知约束。核对失败结果及字段要求后再预览，不自动重试。

仅核对已有工单的分类时，向 `read.issue` 传入 `classificationId`（来自该工单的可见分类字段 ID）。此时只返回该分类的短标签及工单、项目、跟踪类型和字段标识，不返回正文、历史或其他字段值。历史分类不代表当前的可选项，不能替代 `issue-fields` 校验。

## 删除单张工单

关闭工单用 `update` 修改状态。仅在用户明确要求永久删除时使用 `delete`，不批量删除，不处理有子工单的目标。

1. 先读取 `issue` 和 `issue-relations`，核对项目、标题、更新时间、子工单、附件和工时影响。权限或影响不明确时停止。
2. 在输入中提供 `resource: "issue"`、`issueId`、`expectedSubject` 和 `expectedUpdatedOn`。后两项须与原始标题和 `updated_on` 时间戳完全一致。
3. 用 `toolkit run redmine delete --input deletion.json --dry-run` 预览。列出目标和不可逆影响，取得明确批准后才可用相同请求加 `--confirm <digest>`。
4. 执行前重新核对工单。删除返回 204 后回读须为 404。该检查不能排除并发修改或权限变化；失败、超时或结果不明时先人工核实，不自动重试。
