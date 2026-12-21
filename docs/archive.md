# Archive 设计文档

状态：MVP 设计基线，已纳入代码审查结论；验收以第 13 节为准。
本文定义目标契约，不将已有代码或未运行的测试视为验收证据。

## 1. 背景与目标

Redmine、GitLab、Pi 会话及 DingTalk 的数据获取方式不同，但历史活动的
身份、归档、校验、去重及结构统计可以共用。原有独立动作保留，统一入口
减少重复操作，不改变各来源的授权范围。

目标：按明确来源、项目和身份采集全部可访问历史；不以日期或模型筛选；
保留原始归档和可追溯版本；通过结构字段归类；允许新来源低成本接入。

原则：Less is more。仅在职责或变化原因不同处拆分模块；使用普通对象、
函数和 JSONL，不引入类层次、消息总线或通用 ETL 框架。命名由上下文补足：
archive 模块中的 collect 表示组织采集，Source.collect 表示读取来源，
core 中 collect 表示将单个 Source 写入归档。无需重复堆叠 History、
Activity、Manager 等限定词。既有持久化字段保持兼容。

非目标：自动发现授权范围、业务语义推断、跨源身份合并、LLM、数据库、
并行调度、分页恢复、增量同步、任意插件执行、原始 DingTalk 缓存解析。

## 2. 总体架构

```mermaid
flowchart TD
    CLI[Toolkit CLI] --> P[archive / sources: plan]
    CLI --> E[archive / collect]
    P --> R[Redmine source]
    P --> G[GitLab source]
    P --> S[Pi source]
    P --> F[External archive file]
    E --> W[core / activity-archive]
    E --> I[core / archive-index]
    W -.->|Sink 回调| R
    W -.->|Sink 回调| G
    W -.->|Sink 回调| S
    W --> A[Source JSONL]
    A --> I
    F --> I
    I --> O[index.jsonl]
```

箭头表示调用或数据传递；从 core 指向来源的虚线仅表示通过 Sink 回调
驱动 `source.collect`，不表示源码 import 依赖。
源码依赖方向为 archive → 各来源公开工厂及 core；来源 → core；
archive-index → activity-archive；core 不 import 业务模块。
外部文件不是运行时 Source 对象，无需实现采集接口。

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| Toolkit CLI | 模块信任、启停、预览、确认、执行 | 来源业务解析 |
| archive/sources | 配置解析、选择工厂、构造计划 | 网络采集、写入 |
| archive/collect | 顺序执行计划、组织索引输入 | 来源字段映射 |
| 各来源 source | 授权范围内读取、映射 Activity、报告业务失败 | 文件持久化、退出码 |
| core/activity-archive | 身份、校验、写入、终态 | 网络、业务归类 |
| core/archive-index | 验证输入、合并、结构统计 | 重新采集、语义推断 |

当前代码的模块图、对象契约图与执行时序见 [Archive 实现架构](archive-architecture.md)。

## 3. 领域模型

```mermaid
erDiagram
    SOURCE ||--o{ ACTIVITY : produces
    SOURCE ||--o{ ARCHIVE : exports
    ARCHIVE ||--o{ ACTIVITY : contains
    ARCHIVE ||--|| MANIFEST : terminates
    INDEX }o--|{ ARCHIVE : derives_from
    INDEX ||--|| MANIFEST : terminates
    INDEX ||--o{ GROUP : summarizes
```

Source 表示一次已配置的采集范围，不等于来源类型或账号。
Activity 是一个来源实体的内容版本，不必对应一次真实行为。
Archive 是一个来源实例的零到多条记录及一个终态 Manifest。
Index 是一个或多个源归档的派生产物，不是新的来源。
Group 是唯一版本记录的结构计数，不是工作量或贡献量。

## 4. 配置与计划

入口：toolkit run archive collect --input request.json --dry-run。
请求字段 config 为 UTF-8 JSON 配置文件路径，文件不超过 16 MiB；output 为工作树外的新绝对目录，
父目录已存在。执行使用同一请求及 Toolkit 返回的确认摘要。

```json
{
  "instance": "work",
  "sources": [
    {"id":"tickets","type":"redmine","config":{"instance":"rm-work","projectIds":[1],"userIds":[2]}},
    {"id":"code","type":"gitlab","config":{"instance":"gl-work","host":"gitlab.example.com","projectIds":[3],"userIds":[4],"authorEmails":["user@example.com"]}},
    {"id":"sessions","type":"pi","config":{"instance":"pi-work","roots":["/absolute/path/sessions"],"projectRoots":["/absolute/path/project"]}},
    {"id":"chat","type":"file","path":"/absolute/path/chat.jsonl"}
  ]
}
```

| 字段 | 语义与约束 |
| --- | --- |
| instance（顶层） | 索引实例别名，非运行 ID |
| sources | 非空有序数组，执行顺序与配置一致 |
| id | 本次运行内唯一文件名标识，字母或数字开头，后续允许字母数字下划线连字符，最多 80 字符，保留 index |
| type | redmine / gitlab / pi / file；选择受审查的注册项 |
| config | 内置来源原有配置，不允许任意脚本路径 |
| config.instance | 稳定来源实例别名；不同服务或身份空间不得误用同一别名 |
| path | file 类型专用，已完成的绝对普通文件路径，不接受链接 |

实例别名允许字母数字点下划线连字符，1–80 字符。来源类型与实例共同
确定身份空间。id 改名不应改变 Activity 身份。禁止重复 id、重复外部路径；
内置项与文件项字段互斥。所有配置应在写入前验证：未知字段、缺失必填字段、
错误类型（包括非布尔值的 includeText/includeToolText）一律拒绝。

各来源 config 只允许以下字段：

| 来源 | 字段 |
| --- | --- |
| redmine | instance：必填实例别名；projectIds、userIds：必填、非空、不重复的正整数数组；includeText：可选布尔，默认 false。projectId 仅指项目本身，不自动包含子项目 |
| gitlab | instance：必填实例别名；host：必填主机名，可带 1–65535 端口；projectIds、userIds：必填、非空、不重复的正整数数组；authorEmails：必填、非空、不重复的字符串数组，匹配时按小写处理；includeText：可选布尔，默认 false |
| pi | instance：必填实例别名；roots：必填、非空、不重复的已存在绝对目录，不接受符号链接；projectRoots：必填、非空、不重复的绝对路径；includeText、includeToolText：可选布尔，默认 false |
| file | path：必填、已完成的绝对普通文件，不接受符号链接 |

plan 返回 {instance, output, sources}；每个元素为 {id, source} 或
{id, file}。它是进程内对象，不是新增持久化格式。

## 5. 接口契约

以下 TypeScript 仅用于说明 JavaScript 对象结构，不引入编译依赖。

```ts
interface Source {
  source: string;
  instance: string;
  scope: object;
  limitations: string[];
  collect(sink: Sink): Promise<void>;
}
interface Sink {
  add(activity: Activity): boolean;
  fail(code: string, locator?: unknown): void;
}
```

source(config) 同步构造 Source，校验本地配置，不读取远端正文或写文件。
collect 仅在确认执行后调用一次；按来源自然顺序发出记录，不承诺时间排序。
add 同步消费记录，调用方不得修改已提交记录；fail 表示可解释的业务缺失，
不等于抛出异常。collect 正常返回表示本次遍历结束，是否完整由 Manifest
判断。意外异常应传播；不得把存储失败转换成业务缺失。
Sink 不暴露 close、abort 或输出路径，生命周期归 core 所有。

公共操作：collect(source, output) 返回归档结果；
index({instance, archives}, output) 返回索引结果；
archive/collect 接收计划并返回最终索引结果。
add 对新的 activity_id + revision 返回 true，对完全重复版本返回 false；
Source 不依赖返回值，索引和统计使用该返回值计数。

## 6. 持久化数据契约（Activity Archive v1）

每行一个 UTF-8 JSON 对象，Activity 在前，唯一 Manifest 在最后。
空来源也必须有 Manifest。允许读取时跳过空白行，不允许终态后再出现记录。
写入器在写入前按本节校验每条 Activity；非法记录不得写出成功。

| Activity 字段 | 类型 | 语义 |
| --- | --- | --- |
| schema_version | 1 | 格式版本 |
| kind | activity | 记录类别 |
| source | string | 小写字母开头、字母数字连字符，最多 80 字符；index 保留 |
| source_instance_id | string | 稳定来源实例别名 |
| entity_type | string | 来源内部实体类型 |
| entity_id | string | 来源实例及类型内稳定标识 |
| activity_id | string | 身份摘要 |
| revision | string | 内容摘要 |
| project_ref | string / integer / null | 来源内部项目引用，未知为 null |
| actor_id | string / integer / null | 来源内部参与者引用，未知为 null |
| occurred_at | string / number / null | 来源时间，保留原格式；未知为 null |
| refs | string[] | 来源明确提供的引用 |
| payload | object | 来源特有结构化内容 |
| omissions | string[] | 明确省略的字段及原因 |

身份公式：activity_id = digest([source, source_instance_id, entity_type,
entity_id])。revision = digest(除 revision 外的整个记录)。
digest 为 SHA-256 十六进制，递归按 JavaScript 字符串排序对象键，
保留数组顺序，再以 JSON.stringify 序列化 UTF-8 内容。
外部生产者必须产生相同序列化结果，不能直接对任意原始 JSON 文本哈希。

同一实体内容变化保持 activity_id，产生新 revision；完全重复的身份与版本
只保留一次。项目、人员、实体 ID 不跨来源自动等同。null 表示未知或不可用；
空数组表示没有已记录的元素；主动省略文本需通过 omissions 说明。
文本授权变化也可能产生新 revision，不代表业务实体实际发生变更。
通用时间字段兼容现有来源，不保证统一时区或单位；DingTalk 另有严格约束。
不使用时间字段作为身份或默认采集过滤条件。

| Manifest 字段 | 类型 | 语义 |
| --- | --- | --- |
| schema_version / kind | 1 / manifest | 格式及类别 |
| source / source_instance_id | string | 源归档使用来源标识（不含 index）与来源实例；索引使用 index 和顶层 instance |
| scope | object | 本次声明的来源范围或索引统计 |
| complete | boolean | 无已知失败，等价于 errors 为空 |
| records | nonnegative integer | 实际写入的唯一版本数 |
| exact_duplicates | nonnegative integer | 跳过的完全重复记录数 |
| errors | object[] | code 及可选 locator，私有诊断 |
| limitations | string[] | 已知覆盖限制，不等于执行失败 |
| credential_filter | string | 凭据过滤声明，不代表可披露 |

complete 不证明历史客观完整、内容真实或数据可外发。
Activity.source 不得为 index；Manifest.source 可为来源标识或 index。
源归档只能包含一个 source + instance；Manifest 数量须与实际记录一致。
DingTalk 详细字段、复合消息 ID、回复引用及会话范围遵循
[Activity Archive v1](../src/tools/personal-work/references/activity-archive.md)。
其他外部来源遵循通用契约，不自动获得来源专属校验。

## 7. 来源范围与映射

| 来源 | 授权配置 | 记录与范围 |
| --- | --- | --- |
| Redmine | instance、projectIds、userIds、includeText | 全状态工单、相关非私密 Journal、工时；历史经办保留结构化转派 ID；工时引用但已迁出项目的工单不采集 |
| GitLab | instance、host、projectIds、userIds、authorEmails、includeText | 可见 MR、Issue、Discussion 中相关记录及可见 refs 的提交；邮箱归属只是候选 |
| Pi | instance、roots、projectRoots、includeText、includeToolText | 授权根下 JSONL，按工作目录白名单保留会话与条目，含可解析分支；跳过 `subagent-artifacts` 产物目录 |
| file | path | 已标准化的归档；不访问原始服务或聊天缓存 |

includeText 默认关闭；Pi 工具结果正文另需 includeToolText。
私密 Journal、工具参数、非文本内容、附件及完整提交 diff 不在本轮范围。
权限不可见、删除记录、分页非原子性等限制必须保留在 Manifest。
具体来源操作沿用既有实现，不在 archive 中重复业务解析。

## 8. 执行流程

```mermaid
sequenceDiagram
    participant CLI
    participant Plan
    participant Collect
    participant Source
    participant Writer
    participant Index
    CLI->>Plan: 校验配置与选定模块
    Plan-->>CLI: 计划及依赖
    Note over CLI: 预览并确认
    CLI->>Collect: 执行已确认请求
    loop 内置来源（顺序）
        Collect->>Writer: collect(source, output)
        Writer->>Source: collect(sink)
        loop 可读取记录
            Source->>Writer: add(activity) / fail(code)
        end
        Source-->>Writer: 返回
        Writer-->>Collect: 写入 Manifest 并关闭
    end
    Collect->>Index: 内置归档及外部文件
    Index-->>CLI: 索引结果
```

文件来源只登记索引输入。合法部分归档继续进入索引。
意外异常或存储错误终止任务，不继续生成成功终态。
旧动作仍可独立采集或使用 personal-work history-index 重建索引。

## 9. 存储与索引

```text
run-001/             # 新目录，0700
  tickets.jsonl      # 内置来源，0600
  code.jsonl
  sessions.jsonl
  index.jsonl        # 派生结果，0600
```

外部 chat 文件留在原处，不复制。输出不得位于 Toolkit 工作树或 Pi 会话根内。
使用独占创建，不覆盖；逐行写入，终态写入后 fsync 并关闭。
Manifest 缺失表示未完成；即使存在也必须通过完整校验才能接受。
没有事务性目录提交、目录级 fsync 或断点续传保证。
中断保留已有文件，使用新目录重试；可独立复用已验证的源归档。

索引逐文件读取并暂存，校验整份来源后才合并，避免坏文件污染结果。
输入必须是有效 UTF-8；发现无效字节时按外部归档结构错误排除整份输入。
检查 JSON、身份、版本、重复、终态、记录数、来源一致性及专属范围约束。
有效部分归档保留数据但使索引 complete=false；无效归档整体排除。
跨文件按 activity_id + revision 去重，保留不同版本。
输入路径摘要 input_ref 用于诊断；normalized_input_sha256 对读取行加 LF
计算，不是原始文件字节摘要。索引记录不作为下次源归档输入。

scope.archives 为输入文件数；scope.sources 保存通过验证的来源覆盖报告；
scope.groups 按 [source, instance, project, type] 分组，records 为唯一版本数。
未知项目单独保留 null。所有组计数之和应等于索引 records。
不把版本数当作实体数、工作事项数或个人贡献。索引可由原件重建；
内存随唯一版本 ID 和分组数量增长，不宣称常量内存。

## 10. 异常语义

| 情况 | 处理 | 终态 |
| --- | --- | --- |
| 配置错误、未启用或未授权模块 | 开始前拒绝 | 不创建输出 |
| 业务资源不可访问、分页失败 | fail，保留有效记录，继续独立范围 | partial |
| 合法空来源 | 正常结束 | complete |
| 重复版本 | 去重计数 | 非错误 |
| 新版本 | 保留 | 非错误 |
| 外部归档结构、UTF-8 或校验错误 | 排除整份输入，继续其他输入 | partial |
| 输入读取失败或路径不可解析 | 记录该输入不可用，继续独立输入 | partial |
| 输出或暂存写入失败 | 向上抛出，关闭资源 | fatal |
| 未预期程序错误 | 向上抛出 | fatal |
| 中断 | 保留文件，不补造终态 | 未完成 |

partial 指存在有效 Manifest 且 complete=false，不新增状态字段。
归档动作退出码约定：
- 0：完整结束，Manifest complete=true；
- 2：已写出有效 Manifest，但 complete=false（partial）；
- 非零且非 2（当前配置/致命失败为 1）：fatal，不视为已声明的 complete/partial 结果。
该约定约束归档动作脚本的退出码。通过 Toolkit CLI 调用时，父进程在启动前
拒绝配置或授权错误，按 CLI 校验错误退出 2 且不创建输出。
动作契约（exitCodes）必须声明 0 与 2 的标签；Toolkit run 将 2 视为已声明的
partial 结果，而不是 outcome:unknown。stdout 仅状态、计数和路径，
不输出正文、凭据或私有错误详情；致命失败的原因消息写入 stderr。
错误码表达业务原因，不为每个异常
创建类型；只在能够恢复或补充业务上下文的边界捕获异常。

## 11. 授权与安全

复用 Toolkit 模块启停、信任及 local-write 确认机制。仅选择配置涉及的
内置模块，不强制启用无关来源。确认应绑定配置字节、所选模块摘要、
执行环境和输出路径；父进程在启动执行前重新核对配置字节摘要，子进程
从已批准配置路径读取同一内容。配置和输入文件在私有受控目录中保持
不被并发修改；本工具不承诺阻止已启动子进程读取时的外部竞态。
预览只做配置及本地路径检查，不采集远端或会话正文。不得通过任意模块
路径或命令扩展来源。外部文件须由操作者保证授权、完成且在索引期间不变；
本轮不承诺对其内容快照进行审批绑定。配置和归档放在获准私有目录，
不提交到仓库。凭据过滤仅为启发式，不能替代保密审核；不自动上传或调用模型。

## 12. 扩展与代码组织

```text
src/
  cli/main.mjs
  core/
    activity-archive.mjs
    archive-index.mjs
  tools/
    archive/
      tool.json
      SKILL.md
      cli.mjs
      sources.mjs
      collect.mjs
      references/collect.md
    redmine/source.mjs
    gitlab/source.mjs
    personal-work/source.mjs
```

新增内置来源：在对应业务模块实现 source(config)，复用 record 与 Sink，
声明公开资源和既有动作，在 sources 注册模块、动作和工厂，补模块单测。
例如本地 Git 可在 git 模块提供工厂；本轮不实现。
新增外部来源：独立生产者生成 v1 JSONL 和 Manifest，配置 type=file；
无需修改 Toolkit。若需要来源专属校验，再以明确契约扩展，不预先建立
通用插件加载器。旧动作通过公共写入或索引函数保持兼容。

## 13. 测试与验收

按模块提交单元测试，优先复用现有 mock 与合成数据；不访问真实工作服务。

| 模块 | 最小验收 |
| --- | --- |
| activity-archive | 稳定身份、版本变化、去重、空来源、部分失败、独占写入、存储异常传播、索引 Manifest 校验 |
| 各 Source | 配置约束（未知字段、类型与布尔值）、范围过滤、字段映射、业务失败；保留既有采集测试 |
| sources | 未知类型、重复 ID、非法路径、选定模块授权、无关模块不阻塞 |
| collect | 顺序、外部文件只读、部分结果继续、致命错误终止 |
| archive-index | 无效来源整体排除、合法部分保留、非法 UTF-8 拒绝、存储失败 fatal、跨文件去重、版本保留、分组总数 |
| CLI | 动作退出码 0/2/1；CLI 配置校验错误退出 2；确认绑定配置和依赖；禁用来源拒绝；旧动作兼容 |

交付前执行 ./toolkit validate、node --test 'src/tests/**/*.test.mjs'、
git diff --check、npm run check:release（可信工作树）。
只报告实际执行结果；未执行不得标记通过。

## 14. 审查结论与交付要求

本文件是目标契约。当前分支的实现按第 13 节逐项验证；不以静态阅读或
未运行的测试作为验收证据。审查发现的问题应通过契约修正或实现修正解决，
不通过扩大功能范围规避。交付前执行 ./toolkit validate、
node --test 'src/tests/**/*.test.mjs'、git diff --check、
npm run check:release（可信工作树）；实际执行结果以交付提交/PR 为准。

## 15. 设计取舍与演进条件

JSONL 易审计、可流式读取、无额外依赖；只有查询成本成为实际瓶颈时
再考虑可重建的数据库索引。顺序执行便于诊断，只有实际耗时不可接受时
再考虑并行。源级重试简单且保留证据，只有重复采集成本显著时再设计
检查点及增量语义。静态注册避免任意代码执行，只有独立部署需求明确时
再评估外部进程协议。业务分类、关联和模型分析均为后续独立需求，
不得混入本轮采集契约。
