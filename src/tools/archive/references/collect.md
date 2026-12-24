# 统一采集

Archive 只执行确定性采集与归档，不调用 LLM。多来源或完整全历史归档默认使用本入口；单来源分片或兼容流程使用 personal-work 的 history 入口及各来源独立动作，两者共用同一归档契约。

配置文件示例（身份、路径、项目均为虚构）：

~~~json
{
  "instance": "work",
  "sources": [
    {"id":"tickets","type":"redmine","config":{"instance":"rm-work","projectIds":[1],"userIds":[2]}},
    {"id":"code","type":"gitlab","config":{"instance":"gl-work","host":"gitlab.example.com","projectIds":[3],"userIds":[4],"authorEmails":["user@example.com"]}},
    {"id":"sessions","type":"pi","config":{"instance":"pi-work","roots":["/absolute/path/sessions"],"projectRoots":["/absolute/path/project"]}},
    {"id":"chat","type":"file","path":"/absolute/path/chat.jsonl"}
  ]
}
~~~

id 在配置内唯一，只允许字母、数字、下划线和连字符，以字母或数字开头，
保留 index；type 为 redmine、gitlab、pi 或 file。各来源的 config.instance
是稳定来源实例别名，不同服务或身份空间不得共用同一别名。内置来源配置
沿用已有动作，未知字段和错误类型直接拒绝；includeText 默认关闭，Pi 的
includeToolText 默认关闭，文本访问须明确授权。
file 接收已完成的 Activity Archive v1 源归档，不读取原始聊天缓存，不执行采集代码。字段、revision 公式和 manifest 约束以套件内 `src/tools/personal-work/references/activity-archive.md` 为唯一契约：`personal-work` 已启用时可用 `toolkit resource personal-work references/activity-archive.md` 读取；未启用时直接阅读该文件，不因本入口额外启用模块。
配置及归档均放在获准的私有目录。Redmine 使用已配置的 REDMINE_BASE_URL
和 REDMINE_API_KEY；GitLab 使用指定 host 和已有 glab 认证。

请求 JSON：

~~~json
{"config":"/absolute/path/config.json","output":"/absolute/path/run-001"}
~~~

`toolkit run archive collect --input request.json --dry-run`，
核对配置和依赖、精确授权后，以同一请求加 `--confirm <digest>` 执行。
仅启用所选的内置来源模块；新模块 archive 按现有机制注册和启用。
output 必须是工作树外的新绝对目录，父目录已存在。

各内置来源写入 id.jsonl，外部文件只读，index.jsonl 合并有效归档。
按 activity_id + revision 精确去重，保留不同版本。末行 manifest
的 scope.groups 按来源、实例、项目和实体类型统计唯一 revision；
项目未知为 null。scope.sources 保留来源覆盖报告。原始归档不删除。
完整结束退出 0；业务采集失败或结构无效输入会保留有效记录并写 manifest
complete=false，退出 2（partial），不完整的归档不能作为完整历史证据。
配置或致命失败退出非零，不产生成功终态。写入失败或中断时检查产物，
使用新目录重试，不自动覆盖或续跑。任何凭据检测都不能替代保密审核。
