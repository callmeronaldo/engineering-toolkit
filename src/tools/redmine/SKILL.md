---
name: redmine
description: 在 Redmine 创建开发或测试任务、根据现场反馈或巡检失败提 Bug、分析工单、起草回复和复测请求、编写 Wiki 测试方案。支持查询必填字段、版本、用户和附件，管理工单与工时。默认只读或起草，写入须核实目标和授权。
metadata:
  domain: engineering
  kind: tool-adapter
  template-version: "1"
---

# Redmine 工单与工时管理

## 按任务选择工作流

| 用户目标 | 指引 | 默认交付 |
| --- | --- | --- |
| 新建任务单，包括测试任务 | `toolkit resource redmine references/create-task.md` | 标题、工作范围与验收条件；提测时写明待测版本或分支、操作与预期结果 |
| 提 Bug、报缺陷、将巡检或构建失败整理成工单 | `toolkit resource redmine references/create-bug.md` | 标题和 Textile 草稿：现象、步骤、日志、环境 |
| 编写 Wiki 测试方案 | `toolkit resource redmine references/create-plan.md` | 测试范围和场景，不执行测试、不更新 Wiki |
| 分析问题、查看最新反馈或关联工单 | `toolkit resource redmine references/analyze-issue.md` | 结论、证据和待核实项 |
| 起草或修订已有工单的回复，包括请求复测 | `toolkit resource redmine references/draft-reply.md` | 可直接粘贴的中文 Textile 正文，不发布 |
| 提交、修改或删除工单，追加或编辑回复 | `toolkit resource redmine references/issue-writes.md` | 核对目标和内容，批准后写入并回读 |

起草工单和回复时，先写接收人需要知道的结论或要执行的操作。只补充影响判断、执行或验收的背景、证据和限制。已知前提不重复，内部核对过程不写入正文。内容简短时直接成段，多个操作逐项列出，不为套用模板拆分标题或插入空行。

已加载对应指引时不重复获取。复杂排版参见 [Textile 语法](references/textile.md)。接口测试转 `api-test`，工时核对和工作总结转 `personal-work`。

## 基础操作

只有四个动作。用输入 JSON 的 `resource` 选择对象。按入口要求使用同一套件绝对路径和状态文件，不直接调用内部脚本。只读动作必需 `REDMINE_BASE_URL`；`REDMINE_API_KEY` 在客户端存在时发送，公开读取可按需提供。写入、下载和 `issue-fields` 需要认证，声明 `REDMINE_API_KEY` 为必需环境变量，缺失时在执行前停止。

| 动作 | 资源 | 效果 |
| --- | --- | --- |
| `read` | 工单、回复、关联、项目、版本、用户、Wiki、工时等 | 只读 |
| `create` | `issue`、`reply`、`time-entry` | 创建工单、追加回复或登记工时 |
| `create` | `attachment-file`、`issue-image-files` | 下载到指定本地路径，不上传 |
| `create` | `activity-archive` | 按明确授权项目及身份采集全历史，写入本地归档 |
| `update` | `issue` | 更新字段，可同时追加回复 |
| `update` | `reply` | 按工单和日志记录 ID 修改本人已有的非私密回复 |
| `delete` | `issue` | 删除单张工单，不用于关闭或批量处理 |

```bash
toolkit resources redmine                    # 资源清单
toolkit info redmine read                      # 动作索引与参数契约入口
toolkit info redmine read.issue-replies       # 指定资源的字段、依赖及副作用
# query.json: {"resource":"issue-replies","issueId":123,"limit":1}
toolkit run redmine read --input query.json --cwd <工作目录>
```

## 选择查询范围

- **单张工单**：`issue` 展示工单响应中的业务字段、自定义字段实际值、非私密历史及附件元数据（含 `is_image`、`ai_readable_image`）。字段值按 JSON 表示，缺少值标为 `[missing]`，识别出的凭据字段标为 `[redacted]`。按私有资料处理输出，共享前复核脱敏。`issue-replies` 只取非私密回复，`issue-relations` 核对关联方向。查项目和跟踪类型的可填字段用 `issue-fields`，可用 `field` 定位单个字段。只查项目版本用 `versions` 并指定 `projectId`。
- **跨工单回复**：`author-replies` 按 `updated_by` 查可见工单，包括已转派工单。按作者和本地日期复核，`records[].notes` 保留全文，排除私密、空白及纯字段变更。仅在明确授权的用户和时段内采集，不将原文写入共享日志。
- **活动与工时**：`activity-summary` 和 `activity-log` 仅扫描当前指派给该用户且可见的工单。评论可能截断，不能据此认定没有历史回复。`time-report` 按 `spent_on` 汇总可见记录，`time-entries` 仅返回单页文本。

期间查询指定 `userId`、`startDate` 和 `endDate`，日期格式为 YYYY-MM-DD，含首尾。回复与活动另给 `timezone`，如 `Asia/Shanghai`。仅文本活动查询允许省略结束日期。

核对外层 `ok`、退出码、`complete` 及 `data` 或 `stdout`。期间证据另查 `data.coverage.complete`、`limitations` 和 `errors`，不能把部分结果、空结果或单页当作全集。失败时说明缺口，不据此补录工时。

全历史采集优先使用 `archive` 统一入口；单来源或分片时使用 `toolkit info redmine create.activity-archive`，不限制日期，包含可见历史转派及非私密 Journal；仅按明确授权项目和身份执行。具体单来源流程见 personal-work 的 history 入口。

## 写入边界

非只读操作先 `--dry-run`，核对目标、输入、工作目录、文件及副作用。本轮已有明确批准覆盖精确请求时复用，否则先取得批准，再以同一请求加 `--confirm <digest>`。文件修改后须重新预览和批准。工时须确认工单、日期、时长、活动及备注。下载后用 `read` 读取图片，不输出 base64。失败或结果不明时先核实实际状态，不自动重试写入。
