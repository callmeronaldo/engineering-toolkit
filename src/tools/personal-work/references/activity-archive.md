# Activity Archive v1：外部采集器归档契约

## 职责边界

Toolkit 管理归档结构、校验、索引与后续分类指引，不实现 DingTalk 的客户端访问、导出、字段映射、解密或数据采集。外部采集器必须独立负责来源授权、身份识别、数据范围、脱敏、缺失记录报告和文件权限；不将公司原始数据或配置写入 Toolkit 仓库。索引器校验结构和声明的一致性，不证明实际采集覆盖或内容安全。

## 文件

- UTF-8 JSONL，一行一个 JSON 对象，先写零或多条 activity，最后恰好一个 manifest；没有日期过滤要求。
- 使用新文件，权限 0600，先在受控私有目录写入并校验，完成后再发布路径给索引器。不得提供仍在写入的归档。
- 同一来源实例内相同实体保留稳定 ID，不同内容版本保留不同 revision；同一文件不重复写相同 ID + revision。
- 缺少稳定源 ID 时由本机采集器分配并持久化可复现的代理 ID，记录 omissions，不得直接用正文作为唯一身份。未知时间用 null，不补造时间。
- 错误不作为空结果；manifest 的 complete 仅指声明范围内的本次采集步骤无已知错误，不代表源系统历史全集。

## Activity 通用字段

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| schema_version | integer | 固定 1 |
| kind | string | activity |
| source | string | redmine / gitlab / pi / dingtalk 或其他稳定小写来源标识（不含 index） |
| source_instance_id | string | 稳定匿名实例标识，1–80 个 ASCII 字母、数字、点、下划线或连字符 |
| entity_type | string | 来源内实体类型 |
| entity_id | string | 来源实例内稳定实体标识 |
| activity_id | string | 下述 SHA-256，64 位十六进制 |
| revision | string | 下述 SHA-256，64 位十六进制 |
| project_ref | string / integer / null | 已确认的项目引用，不等于会话名称 |
| actor_id | string / integer / null | 来源内活动参与者身份，不跨源自动等同 |
| occurred_at | string / number / null | 源事件时间；保留原始精度，未知为 null |
| refs | string[] | 明确关联对象引用；不凭相似文本推断关联 |
| payload | object | 来源特定字段 |
| omissions | string[] | 缺失、截断、脱敏及代理 ID 原因 |

### DingTalk 消息

每条消息是独立 activity；source 为 dingtalk，entity_type 为 message。不同会话中相同 message_id 不冲突：entity_id 为 JSON.stringify([conversation_id, message_id])。actor_id 是稳定发送者标识（字符串或 null）；project_ref 是已确认业务项目标识（字符串或 null），不能为了分类而将会话 ID 填成项目 ID。occurred_at 必须是带时区的 ISO 8601 时间或 null，例如 2024-07-01T09:00:00+08:00。时间与正文缺失不应导致记录被丢弃。

payload 必填字段：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| conversation_id | string | 稳定会话 ID |
| message_id | string | 稳定消息 ID |
| message_type | string / null | text / image / file / system 等来源类型 |
| text | string / null | 已授权并审核的文本；非文本或已省略为 null |
| reply_to_message_id | string / null | 同一会话的被回复消息 ID |

可选字段：conversation_name（string/null）、mentioned_actor_ids（string[]）、source_locator（string/null，私有的可复查定位符）。不接收其他 payload 字段、附件二进制、原始协议包或凭据。禁止未经授权采集私人会话。回复存在时 refs 必须包含 "dingtalk:message:" + JSON.stringify([conversation_id, reply_to_message_id])；目标消息可能因权限、删除或分片而不可用，不自动下载。跨来源引用须保留对应实例上下文，供后续关联。

### 生成 ID 与 revision

以下为独立 Node.js 示例（不是 Toolkit 动作）。所有字段是 JSON 值；禁止 NaN、Infinity、undefined 等非 JSON 数据。按键递归排序对象，数组保留原顺序，使用 JavaScript JSON.stringify 的精确序列化语义（含整数形式键顺序、Unicode、紧凑格式），以 UTF-8 计算 SHA-256。其他语言实现须复现该行为或使用 Node 作为本地序列化步骤。

~~~js
import { createHash } from 'node:crypto';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort()
      .map(k => [k, canonical(value[k])]));
  }
  return value;
}

function digest(value) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)), 'utf8').digest('hex');
}

const conversation_id = 'example-group';
const message_id = 'message-1';
const source = 'dingtalk';
const source_instance_id = 'work-local';
const entity_type = 'message';
const entity_id = JSON.stringify([conversation_id, message_id]);
const activity = {
  schema_version: 1, kind: 'activity',
  source, source_instance_id, entity_type, entity_id,
  activity_id: digest([source, source_instance_id, entity_type, entity_id]),
  project_ref: null, actor_id: 'example-user',
  occurred_at: '2024-07-01T09:00:00+08:00',
  refs: [],
  payload: {
    conversation_id, message_id, message_type: 'text',
    text: 'Synthetic work message', reply_to_message_id: null
  },
  omissions: []
};
activity.revision = digest(activity);
console.log(JSON.stringify(activity));
~~~

revision 计算包含除 revision 自身以外的完整 activity；重新生成记录时不得将旧 revision 参与计算。时间、正文或其他字段变化产生新 revision。只在相同来源实例和稳定实体 ID 下进行精确去重，不按正文语义合并。

## Manifest

最后一行 JSON 示例（与上述单条 activity 对应）：

~~~json
{"schema_version":1,"kind":"manifest","source":"dingtalk","source_instance_id":"work-local","scope":{"conversationIds":["example-group"]},"complete":true,"records":1,"exact_duplicates":0,"errors":[],"limitations":["authorized-conversations-only","source-retention-not-verifiable"],"credential_filter":"external-producer-not-a-disclosure-approval"}
~~~

scope.conversationIds 是非空、无重复的已授权会话 ID 字符串数组。可额外记录采集器版本、源快照、覆盖范围和排除原因，不包含凭据。records 为文件内 activity 实际行数，exact_duplicates 为写入前排除的精确重复数量，均为非负整数。errors 每项至少有 code（字符串），可含 locator；complete 为 true 当且仅当 errors 为空。limitations 是字符串数组，credential_filter 描述处理方式而非安全保证。所有记录 source 和 source_instance_id 必须与 manifest 一致，所有消息会话必须在 scope.conversationIds 内。

## 使用与验证

本机采集器输出标准归档后，archive 可用时多来源或完整归档优先使用 `toolkit skill archive` 的统一入口；只需校验或合并已有归档，或 archive 不可用时使用 toolkit info personal-work history-index。输入 config 指向已审核的 JSON（instance 与 archives 绝对路径数组），output 指向工作树外的新文件；按 local-write 预览确认执行。索引不提供钉钉采集入口，不读取原始导出或客户端数据。

索引拒绝结构、摘要、来源、计数、重复或范围不一致的整份源归档；保留原件便于修复。合法但报告失败的源保留有效记录，索引标记不完整。索引末尾保留各源 manifest 的范围、计数、失败和限制，以及输入规范化换行的 SHA-256，供覆盖核对。原始归档是下一次合并的输入，索引是分析产物。任何 LLM 分类前先审阅索引覆盖报告。
