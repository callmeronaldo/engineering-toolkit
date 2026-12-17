# Archive 最小交付设计

## 范围

统一入口读取明确授权的来源配置，依次采集、保存独立归档，再合并和
按结构统计。复用 Activity Archive v1 和现有来源采集逻辑，不调用模型。

```text
Redmine    GitLab     Pi     DingTalk / Other
   |          |        |            |
   +----------+--------+------------+
                       |
                    Source
                       |
                    collect
                       |
                    Archive
                       |
                    index
```

Source 是一个工厂返回的对象，不引入类继承或事件总线。
内置来源在原模块公开 source(config)，Archive 仅通过该契约调用。
外部来源提供已经完成的标准归档，不执行配置指定的代码。
新增内置来源只需实现契约并注册；外部文件的来源名称使用稳定标识。

## 数据结构

统一入口 `toolkit run archive collect` 接收 config（配置文件）、
output（工作树外尚不存在的绝对目录）。配置：

```json
{
  "instance": "work",
  "sources": [
    {
      "id": "tickets",
      "type": "redmine",
      "config": {"instance": "work", "projectIds": [1], "userIds": [2]}
    },
    {
      "id": "chat",
      "type": "file",
      "path": "/absolute/path/chat.jsonl"
    }
  ]
}
```

id 是本次运行内唯一的文件标识；type 选择已注册来源。
config 沿用各来源既有字段，instance 是稳定来源实例标识；
顶层 instance 是合并归档实例标识。file 为已完成的源归档。
不允许配置任意脚本、命令或模块路径。

内置工厂契约（JavaScript 对象结构）：

```ts
interface Source {
  source: string;
  instance: string;
  scope: object;
  limitations: string[];
  collect(sink: Sink): Promise<void>;
}
interface Sink {
  add(activity: Activity): void;
  fail(code: string, locator?: unknown): void;
}
```

Activity 与 manifest 不变，复用现有记录身份、revision、refs、payload
和 omissions。collect 不写文件、不打印正文、不负责进程退出；
来源预期的业务失败通过 fail 记录，公共入口负责落盘和终态。
配置错误在开始采集前拒绝；来源错误保留已采集记录并继续独立来源。
存储错误不应被视为业务空结果。

## 产物

```text
output/
  tickets.jsonl
  index.jsonl
```

各内置来源一个独立归档；file 作为只读索引输入，不重复复制。
index 合并通过校验的归档，按 ID + revision 去重、保留版本，
在 manifest 中按来源实例、项目、实体类型记录 revision 数量。
未知项目仍保留。结构无效的源整体排除，合法但部分失败的源保留
有效记录，并使最终 complete 为 false。

使用现有 Toolkit 预览及确认机制，仅允许已启用的所选来源模块；
确认摘要绑定所选模块源码、配置、执行环境及输出路径。
原有来源动作与 personal-work history-index 保持兼容。

## 不做

不新增数据库、后台服务、并发调度、动态脚本加载、分页级恢复、
自动项目发现或 LLM。中断后保留原件，使用新目录重新采集；
不覆盖已完成归档。分类仅为确定性结构分组，不推断业务含义。
