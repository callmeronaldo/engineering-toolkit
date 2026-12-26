# Redmine 工时登记与回读

仅处理用户明确要求登记的批次。按[周工时指引](../timesheet.md)核实授权、身份、期间和证据。仅说“帮我登记”不等于批准明细，CLI 摘要也不是批准。

## 写入前

1. 读取 `toolkit skill redmine` 和 `toolkit info redmine create.time-entry`（已读且仍适用则复用）。核对目标实例、账号以及逐条展示并获批准的日期、Issue、活动、小时和完整备注。任一内容改变后重新核对整批，不能沿用旧批准。活动查询失败时须说明限制并取得针对明细的新确认。
2. 对整批做无写入校验：`spentOn` 是期间内有效日期，`issueId`、`activityId` 属于目标实例，`hours` 为正数，`comments` 非空且按通用工程入口的 `references/published-content-format.md` 用一句短句说明实际产出，不写过程流水。核对每日与周合计。使用结构化 JSON 和参数数组，不用 `eval` 拼命令。
3. 用 `toolkit run redmine read --input period.json`（`"resource":"time-report"`）重查同一身份和期间，核对外层 `ok`、`complete` 和 `data.complete`。认证、网络或分页失败均停止；新增记录与批次冲突则先重新确认。

## 逐条提交

按批准顺序串行预览并核对每条请求：

```bash
# approved-entry.json 包含 "resource":"time-entry" 和本条已批准的工时字段
toolkit run redmine create --input approved-entry.json --dry-run
```

确认目标、输入和副作用仍在批准范围后，保持工作目录、状态、输入及环境不变，将 `--dry-run` 换为 `--confirm <digest>`。检查退出码和外层结果，按 JSON 读取 `data.time_entry.id`，逐项比对日期、Issue、活动、小时及完整备注。私下保存成功响应和 ID。

- 非零退出、错误、缺少 ID、字段不符或响应无法解析均立即停止。超时或无法判定是否已创建时，先只读回查，不自动重发。
- 区分成功及其 ID、失败、结果不明和未执行项。只对确认未创建且授权仍有效的剩余项继续，禁止重放整个批次。错录时请用户确认更正方式，不擅自创建抵消记录。

## 回读

重查期间的完整记录，按 ID 和全部字段核对，检查重复、每日与周合计。仅回读验证后才报告登记完成。列出已核实的数量、小时、ID、每日及周总数，另列异常、未执行及待更正项。
