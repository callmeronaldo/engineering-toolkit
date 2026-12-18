# MR 动作调用契约

只读采集使用 `toolkit run gitlab <动作>`，评论预览及发布使用 `toolkit run mr <动作>`，不直接执行脚本。动作参数分别以 `toolkit info gitlab mr-collect mr-snapshot mr-list` 和 `toolkit info mr preview record-approval publish compare-refs`（或 `--full`）为准；以下示例的 `toolkit` 按入口指引替换为本套件绝对路径，并使用同一状态文件。

## 1. 职责与边界

- 在 Linux/POSIX 环境使用 Python 3.8+ 标准库，通过已配置的 `glab` 认证访问指定 host，不安装依赖或修改认证。
- 批准和发送记录依赖本地文件系统的独占创建及文件/目录 `fsync`；不支持时停止，不降低持久化保证后提交。
- CLI 参数按本机 `glab 1.123.0` 核对；依赖 `api --output json --paginate` 返回合并后的 JSON 数组。
- 只提供 MR 查询和评论创建（含 GitLab suggestion），不提供任意 API 转发、应用建议、创建提交、MR 批准、合并、删除或解决讨论。
- Git fetch、worktree、代码审阅及 Redmine 查询仍由主流程负责。
- 脚本不能认证用户意图：LLM 必须先取得真实批准或发布确认，不能把执行标志当作授权。用户在审阅精确目标、正文、位置、快照及必要本地记录后，可以一次同时批准内容与发布；后续技术步骤复用该批准，不重复询问。

动作输出分两层：外层是 toolkit 调用结果，其 `data` 是脚本返回的 JSON；脚本成功的业务数据位于外层 `data.data`，脚本失败的部分资料位于 `data.error.partial`（如有）。必须同时检查外层 `ok`、退出码及 `data.ok`。`--input` 路径相对于启动 CLI 时的当前目录，输入 JSON 中的 `request`、`approval` 等相对路径相对于 `--cwd`；目录不一致时使用绝对路径。

## 2. 一次获取结构化资料

```bash
# mr-input.json: {"url":"https://gitlab.example.test/group/project/-/merge_requests/7"}
toolkit run gitlab mr-collect --input mr-input.json --cwd <工作目录>
toolkit run gitlab mr-snapshot --input mr-input.json --cwd <工作目录>
```

### `mr-collect`

1. 核对返回的 MR 身份，记录完整 base/start/head。
2. 分页获取全部 commits、discussions 和 notes。
3. 按 note ID 合并评论，保留讨论 ID、解决状态、位置和历史 diff 信息。
4. 再次获取快照；变化或任一查询失败时返回非零退出码。

成功输出的外层 `data.data` 包含：

- `snapshot`、`current_snapshot`：host、字符串 project_id/iid、完整 base/start/head。
- `mr`：标题、描述、状态、源/目标项目和分支等必要字段。
- `commits`、`comments`：已过滤无关字段的完整查询结果；保留 GitLab 返回的 `suggestions`，包括范围、替换内容、可应用及已应用状态。
- `sources`：各接口的完成状态与原始条目数量；数量不等于去重后的评论数。
- `started_at`、`finished_at`、`complete`：采集时间及完整性。

失败时，已完成来源保存在外层 `data.error.partial`（如有）；失败接口的部分分页输出不当作完整资料接受。

- 外层 `ok`、脚本 `data.ok` 或业务 `data.data.complete` 任一不成功，都不能当作审阅资料完整。
- 评论在多次请求间仍可能变化，不保证原子快照。
- 输出含 MR 和评论原文，应按私有审阅资料管理；脚本不做会改变正文的内容脱敏。
- 保存输出时使用本次唯一文件，保留失败结果，不覆盖已有资料。

### `mr-snapshot`

- 只获取 MR 详情及快照，供审阅结束前复查。
- 将返回的外层 `data.data.snapshot` 与已记录的完整快照比较。
- 查询失败或 SHA 变化时，按主流程停止或标明限制。

## 3. 准备评论请求

每次处理一条评论。请求 JSON 必须包含以下全部字段，不接受额外字段：

```json
{
  "host": "gitlab.example.test",
  "project_id": "12",
  "iid": "7",
  "base_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "start_sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "head_sha": "cccccccccccccccccccccccccccccccccccccccc",
  "id": "run_C001",
  "type": "普通",
  "old_path": null,
  "new_path": null,
  "old_line": null,
  "new_line": null,
  "body": "精确的拟发布正文。\n"
}
```

- 从当前草稿或批准清单提取正文，保留换行；示例 SHA 必须替换为真实快照。
- `project_id`、`iid` 为正十进制字符串；SHA 为完整小写十六进制值。
- `id` 使用主流程的评论 ID，不能为重发同一条评论另造 ID。
- `type` 只接受 `普通` 或 `行内`。
- 普通评论的四个位置字段均为 null。
- 行内评论须提供真实 diff 的新旧路径：新增行仅填写 `new_line`，删除行仅填写 `old_line`，上下文行同时填写两者。
- 只支持单行位置；不自动转换评论类型或寻找替代行号。

预览动作不访问 GitLab。`comment.json` 保存上述评论请求，另建 `preview-input.json`，内容为 `{"request":"comment.json"}`：

```bash
toolkit run mr preview --input preview-input.json --cwd <工作目录>
```

外层 `data.data` 返回 `comment`、`digest`、`method`、`endpoint` 和精确 `payload`，供用户审阅。这里的 `digest` 是评论正文和位置的业务摘要，不是 CLI 写动作的确认摘要。

- `digest` 沿用原有固定数组及 SHA-256 契约；Python 序列化结果与 Node.js `JSON.stringify` 一致。
- 不自动修剪、翻译或改写正文。
- 拒绝可能触发 quick action 的斜线起始行，以及纯 emoji/符号评论。
- 该检查是保守限制：代码块内的 `/path` 也会被拒绝，不能绕过脚本直接发送。

### 3.1 提供可直接应用的替换建议

使用 GitLab 原生 `suggestion`，不增加请求字段、评论类型或 API：

1. 选择 MR head 新侧的目标行，并按 diff 类型填写 `new_line` 及必要的 `old_line`。
2. 保持 `type: "行内"`，在 `body` 中加入 suggestion 代码块。
3. 用 `preview` 展示包含建议块的完整正文，后续仍执行批准和发布流程。

例如，把 `guide.md` 新增的第 42 行替换成一条操作说明。以下仅展示已有请求需调整的字段，其余身份、SHA 和 ID 字段不省略：

```json
{
  "type": "行内",
  "old_path": "guide.md",
  "new_path": "guide.md",
  "old_line": null,
  "new_line": 42,
  "body": "这里需要补充备份前提：\n```suggestion:-0+0\n升级前请备份配置文件。\n```\n"
}
```

**范围与内容**

- `-0+0` 表示只替换所定位的一行；代码和普通文本使用相同方式。
- 可以用多行新内容替换这一行；保留缩进，不加 diff 的 `+`、`-` 前缀。
- 不把建议附在仅有 `old_line` 的已删除行或普通评论上，否则没有对应的新侧替换目标。
- 当前工具只校验评论锚点，不解析建议块或验证多行选区；本用法保持 `-0+0`，不能自行扩展偏移量后宣称范围已验证。
- 建议块属于正文，替换内容变化会改变 digest，须重新批准。
- 嵌套代码块的渲染在 GitLab 17.7 有变更；未核对目标版本时不要假定兼容。斜线起始行的保守限制仍适用。

**发布不等于应用**

- `publish` 只创建讨论；有权限的人点击 GitLab 的“应用建议”后，才会修改源分支并产生提交。
- 行内发布结果返回外层 `data.data.suggestions`，保留服务端的 `id`、`from_line`、`to_line`、`from_content`、`to_content`、`appliable`、`applied` 等字段。
- 核对返回范围和替换内容与批准项一致，并查看可应用状态；`ok: true` 仅表示评论发布流程完成，不保证建议可应用。
- 字段缺失或列表为空时，不宣称已生成可应用建议；保留评论 ID，查询远端并说明限制，不自动重发。
- 发送日志不保存建议的原文或替换内容；这些内容只在查询/发布结果中提供。

参考：[GitLab 建议修改](https://docs.gitlab.com/user/project/merge_requests/reviews/suggestions/)及 [Discussions API](https://docs.gitlab.com/api/discussions/)。

## 4. 记录批准，不发布

用户明确批准当前正文、位置和快照后，创建 `approval-input.json`，字段为：

```json
{"request":"comment.json","confirmedDigest":"<用户批准的评论摘要>","source":"<会话批准的可追溯引用>","approvalDir":"<快照目录>/review-comment/approvals"}
```

先用 `toolkit run mr record-approval --input approval-input.json --cwd <工作目录> --dry-run` 预览本地写入，核对目录、评论及批准来源均在已批准范围内后，以相同参数附加 `--confirm <CLI确认摘要>` 执行，不为必要的本地记录再索要批准。`confirmedDigest` 是第 3 节的评论摘要，两者不能混用。

- 此命令只创建本地 JSON 凭据，不调用 GitLab，也不是 GitLab 的“批准 MR”。
- 凭据包含完整 `comment`、`digest`、`source`、带时区的 `approved_at`。
- 文件使用评论 ID 和时间命名，不覆盖旧凭据；返回路径用于后续发布。
- 继续按主流程维护 `approved.md`，将相应条目关联到该凭据。
- 旧版 Markdown 批准凭据不自动迁移。缺少结构化凭据但本轮有对当前精确内容的可追溯批准时，按上述流程创建新凭据；来源不明或内容不一致时才重新确认，不补造批准。

## 5. 按批准内容发布

### 5.1 发布前由 LLM 完成

1. 读取当前 `snapshot.md`、`approved.md`、请求和凭据，核对目标、正文及位置一致。
2. 核对本轮对 `preview` 精确内容与位置的批准是否包含发布；已有明确发布批准时直接继续，只有此前未授权发布时才询问。
3. 将批准对应的 digest 传给脚本；只批准内容、未要求发布时不得执行。目标、正文、类型、位置或快照变化后重新展示并取得批准。

脚本不解析自由格式 Markdown，不能替代以上人工批准语义核对。

### 5.2 调用发布动作

创建 `publish-input.json`，其中 `confirmedDigest` 是用户本批明确确认的评论摘要：

```json
{"request":"comment.json","approval":"<批准凭据.json>","confirmedDigest":"<本批确认的评论摘要>","deliveryDir":"<快照目录>/review-comment/delivery"}
```

先用 `toolkit run mr publish --input publish-input.json --cwd <工作目录> --dry-run` 预览，核对目标、内容和副作用与本批发布批准一致后，以相同参数附加 `--confirm <CLI确认摘要>` 执行，不重复索要同一发布批准。CLI 确认摘要不代替真实的评论批准及发布授权。

脚本依次：

1. 比较请求、批准凭据及确认 digest。
2. 核对远端 MR 和最新 diff version 的完整快照。
3. 行内评论额外获取该 diff version，验证路径、行号及上下文类型；diff 不可用或被截断到无法定位时拒绝发送。
4. 重读请求与批准凭据，排除预检期间的内容变化。
5. 独占创建 `delivery/<ID>.md`，持久记录 `sending` 后再 POST。
6. 记录返回 ID，核对正文、类型、位置，再复查 MR 快照。

请求正文和批准摘要保持原文。若服务端返回的正文仅比批准正文少末尾一个 LF，允许通过正文校验，并在成功结果和 `sent` 记录中设置 `body_final_lf_removed: true`；其他正文差异仍按结果不明处理。

### 5.3 处理结果

- 成功：返回评论/讨论 ID、服务端提供的链接及记录路径；行内评论另返回建议数据，不编造缺失链接或可应用状态。返回 `body_final_lf_removed: true` 时告知用户服务端去掉了末尾一个换行。
- 已有 delivery 文件：拒绝再发，包括旧版 Markdown 记录；不得换目录或 ID 绕过。
- 超时、响应不符、快照变化或结果写入失败：停止，先查远端并请用户确认，不重试。
- 批量发布仍逐条调用；任何一条失败即停止后续评论。
- `.md` 记录内容为逐行 JSON 事件，无正文和凭据；崩溃后只要文件已存在就阻止重复发送。
- 本地记录用于防止本流程重复调用，不是 GitLab 端的幂等键；检查与 POST 之间仍有竞态。

## 6. 输出与诊断

- toolkit 外层结果包含 `ok`、`exitCode`、`status`、`stderr` 和 `complete`；脚本的 `ok`、`data` 或 `error` 位于外层 `data`。CLI 参数/状态错误可能只有外层 `error`。
- glab 失败保留方法、API 路径、退出码及可识别的 HTTP 状态；不回显可能含凭据的原始 stderr。
- 每次 glab 请求最多等待 120 秒，不自动重试、登录、安装或更换命令。外层默认总时限为 mr-snapshot 150 秒、mr-collect/publish 660 秒；如使用 `--timeout`，预览与确认执行必须保持一致。超时或取消发布时结果可能不明，须先核对远端和发送记录。
- HTTPS MR URL 支持子组及 host 端口；GitLab 安装在 URL 子路径的场景尚未验证。

## 7. 离线验证

在 toolkit 包根目录执行：

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -B src/tests/test_publish.py
```

测试使用模拟 glab/API，不访问真实 GitLab。Python 脚本本身不依赖 Node.js；toolkit CLI 及其端到端测试需要 Node.js。
