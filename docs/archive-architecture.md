# Archive 实现架构

本文记录全历史活动归档分支的实现结构、对象契约和主要执行路径。目标契约与验收要求见 [Archive 设计文档](archive.md)；本文只描述当前代码如何落实该契约。

## 模块边界

实现保持 `archive -> 来源工厂与 core`、`来源 -> core`、`archive-index -> activity-archive` 的依赖方向，`core` 不依赖业务模块。

| 模块 | 代码位置 | 职责 |
| --- | --- | --- |
| CLI 与授权 | `src/cli/main.mjs`、`src/core/run.mjs` | 解析归档请求，校验并绑定配置摘要、所选模块摘要和输出路径，确认后启动子进程 |
| 计划与采集组织 | `src/tools/archive/` | 校验来源配置、选择内置来源、按顺序采集并组织索引输入 |
| 归档契约 | `src/core/activity-archive.mjs` | 身份与 revision 计算、Activity/Manifest 校验、Sink 写入、终态和退出码 |
| 索引 | `src/core/archive-index.mjs` | 逐文件暂存校验、排除无效输入、跨文件去重、分组统计 |
| 来源适配 | `src/tools/redmine/source.mjs`、`src/tools/gitlab/source.mjs`、`src/tools/personal-work/source.mjs` | 在授权范围内读取原始数据、映射 Activity、报告可解释失败 |

Redmine 来源按 `projectIds` 精确枚举项目本身，查询时排除子项目工单与工时，并允许活动项目的 `total_count` 在分页期间变化。

GitLab 来源按作者邮箱候选查询 commit；结果达到单页上限时按可见分支与标签逐 ref 分页并去重。MR/Issue 列表按创建时间升序分页，并对跨页重叠记录去重；请求失败进行有限次重试。

```mermaid
flowchart TD
    CLI["Toolkit CLI<br/>src/cli/main.mjs"] --> REG["注册表与状态<br/>core/registry.mjs / state.mjs"]
    CLI --> RUN["prepare / execute<br/>core/run.mjs"]
    CLI --> APS["archive/sources.mjs<br/>配置校验与计划"]
    CLI --> AC["archive/collect.mjs<br/>顺序采集与索引组织"]

    APS --> SRC_R["redmine/source.mjs"]
    APS --> SRC_G["gitlab/source.mjs"]
    APS --> SRC_P["personal-work/source.mjs"]
    APS --> FILE["外部源归档 JSONL<br/>仅登记索引输入"]

    AC --> CORE["activity-archive.mjs<br/>Sink 与持久化契约"]
    AC --> IDX["archive-index.mjs<br/>验证、去重、分组"]

    SRC_R --> CORE
    SRC_G --> CORE
    SRC_P --> CORE
    CORE -. "Sink 回调" .-> SRC_R
    CORE -. "Sink 回调" .-> SRC_G
    CORE -. "Sink 回调" .-> SRC_P
    CORE --> OUT["源归档 JSONL + Manifest<br/>0600"]
    OUT --> IDX
    FILE --> IDX
    IDX --> INDEX["index.jsonl + Manifest<br/>0600"]

    SRC_R --> REMOTE_R["Redmine REST"]
    SRC_G --> GLAB["glab api GET"]
    SRC_P --> LOCAL["本地 Pi JSONL"]
```

## 对象契约

代码使用普通对象、函数和 JSONL，不引入类层次。下图按对象结构建模，`Sink` 由 `ArchiveWriter` 在 `collect()` 内实现，`Source` 由各来源工厂返回。

```mermaid
classDiagram
    class Source {
      +string source
      +string instance
      +object scope
      +string[] limitations
      +collect(sink) Promise
    }
    class Sink {
      <<interface>>
      +add(activity) boolean
      +fail(code, locator) void
    }
    class Activity {
      +number schema_version
      +string kind
      +string source
      +string source_instance_id
      +string entity_type
      +string entity_id
      +string activity_id
      +string revision
      +project_ref
      +actor_id
      +occurred_at
      +string[] refs
      +object payload
      +string[] omissions
    }
    class Manifest {
      +number schema_version
      +string kind
      +string source
      +string source_instance_id
      +object scope
      +boolean complete
      +number records
      +number exact_duplicates
      +object[] errors
      +string[] limitations
      +string credential_filter
    }
    class ArchiveWriter {
      +add(activity) boolean
      +fail(code, locator) void
      +close() Manifest
      +abort() void
    }
    class ArchiveIndex {
      +filePath(value) string
      +index(config, output) Promise
    }
    class ArchivePlan {
      +plan(config, output, authorize) Promise
    }
    class Plan {
      +string instance
      +string output
      +Array sources
    }
    class Collect {
      +collect(plan) Promise
    }
    class ToolkitRun {
      +prepare() Plan
      +execute() Result
    }

    Source --> Sink : collect(sink)
    Sink --> Activity : 同步消费
    ArchiveWriter --> Activity : 校验并写入
    ArchiveWriter --> Manifest : 关闭时终止
    Collect --> ArchiveWriter : 每个内置来源
    Collect --> ArchiveIndex : 合并源归档
    ArchiveIndex --> ArchiveWriter : 写出索引
    ArchivePlan --> Plan : 构造计划
    Plan --> Source : 内置来源
    Plan --> Collect : 顺序执行
    ToolkitRun --> ArchivePlan : 预览与授权
    ToolkitRun --> Collect : 启动子进程
```

对象不变量：

| 对象 | 实现约束 |
| --- | --- |
| `Activity` | 顶层字段固定；`activity_id` 由来源、实例、实体类型和实体 ID 计算；`revision` 覆盖除自身外的完整记录 |
| `Sink` | 同步 `add`/`fail`；重复的 `activity_id + revision` 返回 `false` 并计数；不暴露关闭和输出路径 |
| `ArchiveWriter` | 源归档写入前校验记录身份与归档 `source`/`source_instance_id` 一致；索引归档允许多来源合并；独占创建文件并使用 0600 |
| `Manifest` | 最后一行写出；`records` 与写入数量一致；`complete` 等价于 `errors` 为空；空来源也写出 Manifest |
| 来源配置 | 工厂同步校验配置与本地路径；未知字段、错误类型、重复规范路径和非法布尔值均拒绝 |
| 索引输入 | 必须是源归档；`manifest.source` 为 `index` 的文件整份排除；结构或 UTF-8 错误整份排除，合法 partial 输入保留记录并传递不完整状态 |

## 执行时序

`toolkit run archive collect` 先由父进程验证并生成确认摘要，确认后再启动归档子进程读取批准配置路径。父进程只绑定配置字节摘要，不代替子进程重复配置校验。

```mermaid
sequenceDiagram
    participant User as 用户/Agent
    participant CLI as Toolkit CLI
    participant Plan as archive.plan
    participant Run as core/run
    participant Child as archive collect 进程
    participant Src as Source
    participant Writer as ArchiveWriter
    participant Index as archive-index

    User->>CLI: archive collect --input request --dry-run
    CLI->>Plan: 校验配置、路径、模块可用性
    Plan-->>CLI: plan 与选定模块
    CLI->>Run: prepare 绑定配置摘要、模块摘要、环境、输出路径
    Run-->>CLI: confirmation 摘要
    CLI-->>User: 预览计划
    User->>CLI: 同一请求 + --confirm
    CLI->>Run: execute
    Run->>Child: 启动声明动作
    Child->>Plan: 重新读取批准配置路径并校验
    Child->>Child: 创建独占输出目录 0700
    loop 按配置顺序处理来源
        alt 内置来源
            Child->>Writer: collect(source, id.jsonl)
            Writer->>Src: collect(sink)
            Src->>Writer: add(activity) / fail(code, locator)
            Writer-->>Child: 写入 Manifest 并关闭 0600
        else file 来源
            Child->>Child: 仅登记原文件路径
        end
    end
    Child->>Index: index(instance, archives, index.jsonl)
    loop 每个输入归档
        Index->>Index: 暂存并整份校验
        alt 输入有效
            Index->>Writer: add 去重并分组计数
        else 输入无效
            Index->>Index: 排除整份输入并记录 fail
        end
    end
    Index-->>Child: 索引 Manifest
    Child-->>Run: 状态、计数和路径
    Run-->>CLI: exitCode 0 或 2
    CLI-->>User: 结果 JSON
```

异常与退出语义：

| 场景 | 实现行为 | 退出码 |
| --- | --- | --- |
| 完整结束 | 写出有效 Manifest，`complete: true` | 0 |
| 业务失败或输入部分无效 | 保留有效记录，写出 `complete: false` 的 Manifest | 2 |
| 父进程配置、授权或确认校验失败 | 不启动子进程，不创建输出，按 CLI 校验错误返回 | 2 |
| 动作内配置失败或致命错误 | 不写成功终态；已有文件保留供排查 | 1 |

## 索引与数据关系

```mermaid
erDiagram
    SOURCE ||--o{ ACTIVITY : emits
    SOURCE_ARCHIVE ||--o{ ACTIVITY : contains
    SOURCE_ARCHIVE ||--|| SOURCE_MANIFEST : terminates
    INDEX ||--|| INDEX_MANIFEST : terminates
    INDEX ||--o{ ACTIVITY : retains_unique_versions
    INDEX_MANIFEST ||--o{ COVERAGE : reports
    INDEX_MANIFEST ||--o{ GROUP : summarizes
    COVERAGE }o--|| SOURCE_ARCHIVE : describes
    GROUP }o--|| ACTIVITY : counts
```

索引实现顺序为逐文件读取、校验整份来源、暂存后合并。`scope.archives` 为输入数量，`scope.sources` 保存通过验证的来源覆盖报告，`scope.groups` 按来源、实例、项目引用和实体类型统计唯一版本数。索引记录不作为下一次源归档输入；原始源归档保留并与索引分开存放。
