---
name: archive
description: 从明确授权的来源采集历史活动，归档、校验、去重和结构归类。无日期截断，不调用模型，不执行配置中的任意程序。
metadata:
  domain: engineering
  kind: tool-adapter
  template-version: "1"
---

# 活动归档

`toolkit info archive collect` 查看输入及副作用。
多来源或完整全历史归档默认使用本入口；单来源分片或兼容流程使用
personal-work 的 history 入口。
按 [采集契约](references/collect.md) 配置来源，使用同一状态和
`toolkit run archive collect --input request.json --dry-run` 预览。
核对来源、身份、输出目录和依赖，取得覆盖精确请求的批准后执行。
