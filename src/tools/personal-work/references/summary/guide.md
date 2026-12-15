---
name: work-summary
description: 基于 Redmine 活动、工时、GitLab MR 和本地 Git 统计生成季度/月度总结、自评和关联工单链接。用户要求期间工作总结、研发与支持成果汇总，或核对总结中的代码量和支持工时口径时使用。单独查询 MR、工单活动或工时使用对应查询工具；逐日工时核对与补录使用 personal-work 的 timesheet 子入口。
compatibility: 需要 Node.js、Git、read 和 bash。通过 redmine 模块访问 Redmine；GitLab 只读访问遵循 gitlab 查询资料的 glab 连接与认证约定。主线合入统计需要可核对的合入事件和本地 Git 快照。
metadata:
  domain: engineering
  kind: review-writer
  template-version: "1"
---

# Redmine 季度总结

## 目标

把季度或月度工作整理成可直接提交的总结，至少包含：

1. 工作自评 / 工作总结
2. 相关 REDMINE 链接
3. 如果用户要求，写入 `summary.txt` 或指定文件

默认同时覆盖两类工作：

- **研发 / 编码工作**：需求、缺陷修复、重构、验证推进、已合并代码、未合并 MR
- **技术支持 / POC / 现场排查工作**：支持、实施、POC、客户问题回复、远程排查、日志分析、会议沟通

## 先确认的输入

用户指定或排除的数据源和输出方式优先。只核对所选来源需要的信息；已明确的信息不重复追问，缺少非关键资料时先完成其他可做的工作并说明限制。

1. 统计区间：按请求确定开始日期和结束日期，优先使用用户指定的 IANA 时区，否则使用可确定的本机时区并说明；无法确定统计期或所需时区时才询问。
2. 使用 Redmine 时，通过 `toolkit run redmine read --input user.json` 核对当前账号，`user.json` 内容为 `{"resource":"current-user"}`；用户指定其他账号时以其要求为准。
3. 使用 Git 或 GitLab 时，从已识别仓库配置、登录状态及可用证据核对候选身份、项目和主线；不同来源的身份不自动等同，无法可靠归属的内容标为待确认，不阻塞其他来源。
4. 统计个人代码或多人合入时明确归属口径，不把整个多人 MR 自动算作个人独立代码。
5. 按用户要求选择输出风格；只有需要写入文件时才确定目标路径。

## 数据源优先级

按下面的优先级做判断，不要混淆口径：

1. **Redmine activity**：可见工作证据；当前查询只覆盖当前指派工单，不等于完整历史。
2. **Redmine time entries**：按 `spent_on` 统计已登记的支持等工时，核对分页和权限。
3. **GitLab MR、目标主线更新记录及本地 Git**：共同确认实际合入主线的时间和前后快照，再统计增删行；任一证据缺失都不能补猜。
4. **其他经用户授权的证据**：补充归属、支持工作和来源覆盖情况。

重要规则：

- “当期合入主线量”按**实际合入事件时间**，统计选定事件的主线前后 tree 差异；提交创建或提交者时间不能代替合入时间。
- 不把当前分支、`--all` 可见提交或未合并 MR 的当前 diff 当作主线合入总量。
- 技术支持 / POC 工作不能因为没有代码合并就忽略。

## 使用前先读取的相关 skill

当需要访问 Redmine 或 GitLab 时，先使用以下 Skill：

- Redmine 查询使用 `toolkit skill redmine`；
- GitLab 查询使用 `toolkit resource gitlab references/query/guide.md`。

如果 `glab` 不可用，先确认目标 API host 和可用认证，再使用 GitLab API GET；不要假定旧的 `GITLAB_API_URL` / `GITLAB_PERSONAL_ACCESS_TOKEN` 环境变量仍存在。不要为获取 token 打印完整配置文件或环境。

## 标准流程

只执行所选来源和输出所需的步骤；未选择的来源直接跳过，不为其收集身份或仓库信息。

### 1. 确定统计区间

- 如果用户说“当前季度”，按自然季度计算
- 如果用户给了明确范围，严格按该范围过滤
- 工时按 `spent_on`；活动和合入按各自事件时间转换到指定时区。不能用提交时间代替合入时间。

### 2. 收集 Redmine activity

按期间读取结构化活动，核对 `data.identity`、`data.period` 和 `data.coverage`，按 `journalId` 去重。`fields` 只表明字段变化，判断状态终值或核对截断评论时用 `read` 查询 `issue`（指定 `issueId`）。

```bash
# JSON 包含 "resource":"activity-summary"、userId、startDate、endDate 和 timezone
toolkit run redmine read --input activity-query.json
```

Redmine 资料通过 `toolkit resource redmine <相对路径>` 获取，不假定全局 Skill 目录。

按指定时区的本地日期自动过滤活动，含首尾两天，保留原始时间。分页或详情校验失败时标明缺口。它只查询当前指派且有权限可见的工单，转派后的历史可能遗漏；结合其他已授权来源，空结果不能说明没有活动。

从 activity 中提取：

- issue id
- issue subject
- 是否有 comment / 分析 / 回复
- 是否推进到 `Testable` / `Resolved` / `Closed`
- 是否发生指派给我 / 从我转出 / 需要我验证 / 需要我回复

### 3. 收集 Redmine 工时

工时用来识别技术支持 / POC / 现场排查类工作，以及统计支持工时。

与周工时共用 `toolkit run redmine read --input period.json`。指定 `"resource":"time-report"`，输入已核对的 `userId`、`startDate` 和 `endDate`（YYYY-MM-DD，按 `spent_on` 含首尾）。核对外层 `ok`、`complete` 和 `data.complete`，使用 `data.records`；分页不完整时标注缺口，不输出完整期间总数。

对每条工时记录保留：

- project
- issue id
- activity name
- hours
- comments
- spent_on

### 4. 收集 issue 详情

对 activity 和 time entries 涉及的 issue 去重后，读取 issue 详情：

```text
GET <REDMINE_BASE_URL>/issues/<issue_id>.json
```

重点保留：

- tracker
- status
- subject
- project
- assigned_to
- custom fields（如分支、Data、实际完成日期等）

### 5. 统计当期合入主线量

每个仓库分别确认项目、主线分支、对应本地 ref、统计期和时区，固定主线完整 SHA。需要 fetch 时须先说明会更新本地远端引用并取得授权；不能把过期本地 ref 当作完整主线快照。

收集并逐个核实**实际更新该主线**的事件，记录唯一 ID、带时区的合入时间、目标分支、主线更新前 `before` 和更新后 `after` 的完整提交 SHA：

- MR 必须以目标主线为直接合入目标，并核对 `merged_at` 与实际落地主线的提交。只有证据确认主线从该提交的第一父提交直接更新到该提交时，才能分别将二者作为 `before`、`after`；否则需取得实际更新前后记录。MR 源分支的当前 diff 不能替代落地差异。
- fast-forward 或直接推送没有必然可用的合入 commit 时间；只有可信的目标 ref 更新记录同时证明事件时间、前后 SHA 时才计入。不要假设 MR 的 merge-base、`diff_refs.start_sha` 或提交时间就是主线实际更新前状态和时间。
- 多级分支合入须追踪最终进入指定主线的事件。缺失事件时间、前后快照、权限、分页或归属证据时分别列为未覆盖，不得猜测或把部分量标成完整总量。
- 确定个人归属。按用户负责的合入事件统计整次落地差异时，明确它可能包含其他作者和冲突解决，不称为纯个人贡献；用户要求按作者拆分但无法可靠归属时单列待确认，不强行拆分。

将已核实、归属已确认的事件写入 `events.json`；示例中的 SHA 占位符必须替换为完整值，ID 须在本次输入内唯一，不含凭据：

```json
{"events":[{"id":"project!123","targetBranch":"main","mergedAt":"2026-02-10T12:00:00Z","before":"<完整前置SHA>","after":"<完整落地SHA>"}]}
```

将事件文件路径、开始/结束日期、时区、目标分支、主线 ref 和固定 SHA 写入 `stats.json` 的 `events`、`startDate`、`endDate`、`timezone`、`targetBranch`、`mainlineRef`、`mainlineSha`，然后执行：

```bash
toolkit run personal-work merged-stats --input stats.json --cwd <仓库>
```

该只读动作按事件时间的本地日期筛选，核对主线 ref 未移动、前后提交位于主线第一父链且区间不重叠，再逐事件比较主线 tree 并累计增删行。重命名按 Git 50% 相似度识别，二进制变更单列 `binaryChanges`，子模块指针遵循 Git numstat。后续强推导致事件不在所选主线快照时，记录为未覆盖，不等于从未合入。它不验证事件来源、时间或项目映射的真实性与完整性，输出的 `sourceCoverage: not-verified` 不能升级为已验证；须结合采集与人工核对说明完整或部分覆盖。比较多仓或分支时分别列出，不把重复合入静默相加。

跨来源核对时可在 `stats.json` 加 `"evidence":true`，改从 `records` 读取事件；`coverage.complete` 为假表示来源未核实，不代表计算失败。GitLab 单个 MR 的评论元数据不能证明合入或个人归属。

按事件对应工作项归集，同一事件关联多个 issue 时只计一次；无法确定归属的事件单列。报告 `added`、`removed`、`net` 及二进制变更次数，并区分部分覆盖与完整总量。

### 6. 收集 GitLab MR

优先使用 `glab` 只读查询；备用 API GET 也须遵守前述 host 与认证检查。

需要至少统计两类：

1. **统计期内 merged 的 MR**
2. **统计期内创建，但未在统计期内 merged 的 MR**

如果使用 API，典型接口为：

```text
GET https://<host>/api/v4/projects/<project_id>/merge_requests?author_username=<username>&scope=all&per_page=100&page=N
```

核对分页、权限、`target_branch`、`merged_at` 及合入结果 SHA，并与第 5 节的主线快照对应。列出未在统计期合入主线的 MR；其当前 diff 若用于估算，必须单独标注，不计入当期合入量。

## 分类规则

### A. 研发 / 编码工作

优先归入这一类的信号：

- 经核实的研发项目中与开发有关的工作项
- activity 中出现明确的状态推进、代码提交、验证推进
- git 中有对应 commit
- 工时里出现 `后端编码`、`缺陷根因分析`、`技术预研`、`缺陷回归`、`需求管理` 等研发活动

### B. 技术支持 / POC / 现场排查工作

优先归入这一类的信号：

- project、tracker 或工时 activity 按已确认的项目分类规则属于支持工作
- subject 明显是客户名、POC、实施中、现场问题、咨询、排查
- 虽然没有工时，但 Redmine activity 里有实质性回复、远程分析、日志分析、会议沟通记录

### C. 同一个 issue 同时有支持和研发属性

这种情况允许在两个章节都提到，但：

- **研发章节**强调代码修复 / 功能落地 / 状态推进
- **支持章节**强调排查、回复、现场沟通、POC、配置指导、工时
- 统计总数时要按章节单独表述，不要把两个章节的数字直接相加后冒充“去重总数”

## 技术支持统计规则

默认用下面的方法收集支持类 issue：

1. 先按已确认的项目、tracker 和工时 activity 分类，从统计期工时中筛选支持候选；分类规则不明时标记待确认。
2. 再结合 issue tracker / subject 判断是否属于客户支持、POC、实施、现场排查
3. 最后用 Redmine activity 补齐“有回复 / 有跟进，但没有工时”的 issue

输出时建议区分两种数量：

- **工时统计覆盖的支持 issue 数量与总小时数**
- **仅 activity / 回复跟进覆盖的补充 issue 数量**

## 推荐输出结构

如果用户没有指定严格格式，默认使用下面的结构：

```text
季度工作自评：
一、研发 / 编码工作
1、...
2、...
...
季度主线合入量（仓库、主线、时区和事件覆盖范围）：added X、removed Y、net Z；二进制变更 N 次
季度新建但未在季度内合并 MR：...

二、技术支持 / POC / 现场排查工作
1、...
2、...
...
技术支持 / POC / 现场排查合计：... 个 issue；...h

季度 Redmine 活动：...
季度评价：...

相关 REDMINE 链接：
1、https://redmine.example.com/redmine/issues/xxxxx
2、...
```

如果用户明确要求“和示例一样的扁平列表”，可以压缩成一段，但仍要保证：

- 代码开发与技术支持不要混成一锅
- 已合并代码与未合并 MR 的数字不要混淆
- 支持类问题不要被遗漏

## 建议写法

### 研发项写法

优先写成：

```text
1、完成 / 解决 【模块】问题描述（已合并 +A -B，#123456）
```

如果多个 issue 共享同一组提交，可写成：

```text
2、完成 【报表导出】筛选条件未生效的问题修复（已合并 +12 -4，#101、#102、#103）
```

### 技术支持项写法

优先写成：

```text
1、排查 【客户 / 场景】问题，完成日志分析、远程排查与回复（6h，#104，已解决）
```

或：

```text
2、支持 【POC】场景配置与联调（3h，#105，已解决）
```

对于没有工时但有明确回复的 issue，可写成：

```text
3、回复 / 跟进 【客户 / 需求】问题讨论（#106）
```

## 质量检查清单

在最终输出前，逐条检查：

1. 各来源按对应事件时间和已确认时区限定统计期
2. 主线合入量与已核实事件的前后快照统计一致，未包含未合并分支
3. 写明仓库、主线、事件来源、个人归属、覆盖限制及二进制变更次数
4. 未把源 MR 当前 diff 或不明归属的代码混进主线合入量
5. 支持 / POC / 现场排查问题单独列出
6. Redmine 链接已去重；当前指派活动范围不当作完整历史
7. access 不足、仓库不全、ref 快照或事件不完整时标明未覆盖和不确定项

## 示例触发语句

- “帮我按 2026Q1 生成季度总结，数据来源 Redmine activity、工时、GitLab MR 和本地 git，并写入 summary.txt。”
- “参考这个工时报表链接，把技术支持 / POC 工作也补进季度总结，不要只写代码开发。”
- “为什么我的 merged 代码量和 GitLab MR 总 diff 对不上？请按正确口径重算季度总结。”
- “按 Redmine 活动和工时统计给我整理季度工作自评和 REDMINE 链接。”

## 最终行为要求

用户一旦请求季度 / 月度总结：

1. 先确认统计口径
2. 再抓 activity / time entries / git / MR 数据
3. 明确区分研发与支持
4. 明确区分已合并代码与未合并 MR
5. 产出可直接提交的中文总结
6. 如果用户要求，直接写入文件
