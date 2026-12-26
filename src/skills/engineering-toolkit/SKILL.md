---
name: engineering-toolkit
description: 通用工程工具入口。用于开发排查、代码审查与理解、C/C++ 规范、Git、GitLab/MR、Redmine、日志、接口测试、工时、工作总结、技术文档撰写与评审及 toolkit 管理。按需加载模块和项目适用规则；获取指引不授予执行或写入权限。
compatibility: 需要保留完整 toolkit 目录和 Node.js 22+；动作执行端为 Linux，业务程序及凭据按任务提供。
metadata:
  domain: engineering
  kind: tool-adapter
  template-version: "1"
---

# 工程工具

已知子任务直接用 `toolkit skill <id> <entry>`，一次获取共同约束和专项指引，不必先读父模块；补充或直接读取已声明资源用 `toolkit resource`。Pi 菜单列出可用模块和子入口；不提供旧模块名称的兼容承诺。

撰写、改写或评审技术文档、方案、分析报告、操作指引或复盘记录时，先读[文档写作与格式规范](references/document-format.md)。起草 GitLab 评论或回复、MR 描述、Redmine 工单、回复或测试方案、工时备注等对外发布正文时，先读[对外发布正文格式](references/published-content-format.md)。优先保留用户指定格式和业务模块的必填项。

## 按任务选择一个入口

- **方案与代码 — `plan-review`、`code`**：评审不实施。编码检查用 `code cpp`，代码审查用 `code review`；理解源码或生成理解文档仅在用户明确要求时使用 `code understanding`。
- **排查与验证 — `development`、`api-test`**：排查、构建部署与日志用 `development`、`development log-query`；接口用例与验证用 `api-test`。编码不授权部署，设计用例不授权执行。
- **代码交付 — `git`、`gitlab`、`mr`**：提交用 `git commit`，仅要求 message 不提交；`git rebase` 须确认目标和完整 SHA，不自动推送。`gitlab query`、`gitlab comment` 须核对实例、分页与评论范围；`mr review` 固定快照并含行内审阅，`mr comments` 分析已有评论且不自动修复或回复；明确要求才用 `mr description`。发布须批准。
- **工单与个人工作 — `redmine`、`personal-work`、`archive`**：工单、Wiki、附件、用户和工时用 `redmine`：`redmine create-task`、`redmine create-bug`、`redmine analyze-issue`、`redmine draft-reply`、`redmine create-plan`，均不发布、不执行。工时核对用 `personal-work timesheet`，月度或季度总结用 `personal-work summary`；长期全历史活动归档与索引用 `archive`（默认统一入口），不可用或仅需单来源分片与兼容导出时用 `personal-work history`。归档仅按明确授权的来源、项目和身份执行，选择入口不等于采集；限定个人证据范围，登记工时前批准明细。`merged-stats` 不证明合入证据来源完整。
- **工具维护 — `skill-maintenance`**：生成 Skill 草稿、维护结构与静态验证；通用行为评估仍用外部 `skill-creator`。

测试环境操作优先用本机 KeePass 已绑定账户；用户授权凭据可直接用于已授权测试，不强制另行录入 KeePass。缺映射或需更新时按[测试环境凭据指南](references/keepass-credentials.md)在终端处理，模块认证方式不因加载指南改变。

项目专用规则及可选知识资料由目标项目声明；已登记、启用且适用时按需读取，否则直接检查目标源码和项目规范，不绕过禁用或信任检查。不可用的项目适配不能由其他项目或旧副本代替。

## 获取指引与执行动作

1. **直达所需模块。** 用本 Skill 目录向上三级的 `toolkit` 绝对路径，不依赖 PATH 同名命令。已知 ID 直接用 `toolkit skill <id>`；查未知能力或排查状态才用 `list`。用 `--state` 或 `TOOLKIT_STATE`、`.local/pi-adapter.json` 选择状态；Pi 扩展读取 **Pi 进程环境**中的 `TOOLKIT_STATE`。
2. **按需读取资料。** 已获得调用约定后，补充资料用 `toolkit resource <id> <resource-path>`，已附正文不重读；需要完整共同约束时先用 `toolkit skill <id> [entry]`；未知路径才用 `toolkit resources <id>`。
3. **执行已声明动作。** 同模块已知动作用 `toolkit info <id> <action>` 核对参数、退出码和依赖；完整定义用 `toolkit info <id> --full`。按契约用 `toolkit run <id> <action> --input <JSON文件> --cwd <工作目录>`；没有声明动作时由 Agent 按授权处理，不虚构动作。同一状态的 `run` 默认串行。
4. **核对命令与结果。** 先取得输出、退出码和错误再解析，结合 `ok`、`status`、覆盖/分页与回读判断，`complete` 不是业务成功或数据完整证明。同一授权、状态、来源、身份、对象及时间范围下，已核实且仍有效的事实只查一次；状态、输出解析和异常处理细节见[调用约定](references/usage.md)。

## 模块状态与信任

- 用 `toolkit --state <状态路径> list --json` 或 `toolkit info <id> --json` 核对不可用原因；无法确定实际状态时先核实，不自行切换状态。
- 已启用的内置模块修改后直接使用当前源码，不会因摘要变化停用；禁用或未登记的模块不会自动启用。外部模块源码变化后不可用，状态只保存摘要，无法还原旧源码。
- 用户要求管理工具时，核对来源、启用范围及摘要并审阅源码变化；启用须由用户明确批准目标状态、模块和当前摘要，状态文件中的摘要不能替代用户批准，完整流程见[调用约定](references/usage.md)。
- 完成后核对 `available`；代理未注册或注册信息变化时在 Pi 中执行 `/reload`。

## 授权与停止条件

- `skill`、`resource`、`info` 仅获取信息。`manualOnly` 表示仅限用户明确指定的任务，由当前 Agent 遵守；不是子模块的原生 Pi 自动触发限制。
- 非只读声明动作先 `--dry-run`，核对目标、输入、工作目录、副作用和确认摘要，取得覆盖本次请求的真实批准后，才用相同请求加 `--confirm <digest>`。已有批准覆盖精确请求时不重复询问；CLI 摘要用于防止请求变化，不是另一层人工审批。摘要绑定全部进程环境，预览和执行保持同一环境；`run` 返回 `CONFIRMATION` 时动作尚未启动，核对后可复用原批准或先询问，不打印环境值或凭据。没有声明动作的写入步骤同样须遵守授权与核验。
- 复用本轮已明确的范围、目标、排除项和批准，按需加载模块不重置授权。MR 精确内容审核后的发布批准可同时覆盖必要本地记录和发送；仅分析、仅批准正文或未展示待发布内容不构成发布授权。目标、内容或副作用超出原批准时重新确认；模块信任和凭据保护不因此放宽。
- `personal-work pi-activity` 保持 `private-read`：授权按 timesheet 指引在统计期内只读收集列明的本人来源；用户排除来源或只查看指引时不得采集；列明来源和统计期之外的访问仍需明确授权。工时登记及其他写入须单独批准，摘要不是批准。
- 凭据优先使用既有环境或受信任存储；用户授权的测试凭据可写入 Pi 会话、工具调用和命令参数，其他凭据不得写入命令参数或工具调用；凭据不得写入共享文件和普通日志，不在普通回复中复述，也不要求重复发送。
- 默认验证 TLS 证书和 SSH 主机密钥；仅当用户明确确认隔离测试环境并授权对指定目标跳过 TLS 验证时，可在该次连接使用例外，说明风险和范围，不自动降级或修改全局配置，其他环境不受影响。
- 个人会话、聊天和工时数据按用户请求限定来源、身份及时间；工时采集只发现当前 Pi 会话位置、已知工作仓库和所选工具的数据，不递归扫描个人目录，其他任务仍须用户明确选择个人数据范围。
- 模块禁用、未登记、来源变化或依赖缺失时，只停止依赖该模块的步骤；继续独立且已授权的工作，不直接运行模块脚本、调用旧副本或自动启用绕过检查。`init/add/enable/disable/remove/migrate-names` 只在用户要求管理工具时使用。
- 同一状态下顶层动作互斥；遇到 `BUSY` 先核实已有任务，不删锁或另建状态绕过；超时、取消、部分成功或结果不明时保留产物并先核实目标，不自动重放写入。
- 用户明确要求本地修复或重构时，直接定位、编辑并做授权范围内的最小本地验证，不在这些步骤间重复确认；只要求审查、理解或拟方案时不自动修改。只有涉及工单、构建部署或环境排查等阶段时才加载 `development`。Pi 代理只获取指引，不新增模型工具或子 Agent。
- 不得省略写前核实、快照复查、写后回读或以旧预览代替批准。
