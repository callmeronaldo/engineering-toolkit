# GitLab description 写入契约

仅在主流程的版本、目标和证据门通过，且用户明确批准目标及完整描述后执行。`toolkit resource mr references/description/guide.md` 只是读取指引，不授予写权限；只读查询 Skill 也不授权更新。用户要求仅草稿时不得执行 PUT。

## 连接与目标

认证、目标 host 和直连环境沿用 GitLab 只读查询阶段确认的设置，不重新登录、复制 token 或修改持久配置。

记录并复核：

- 明确的 GitLab host、目标项目数字 ID、MR IID 和 Web URL；不能只用裸 IID 跨项目操作。
- MR 的源/目标项目和分支、状态、源 SHA、diff 基线及目标分支快照。
- 本地分支、HEAD、真实远端源分支 SHA 和用户选定的描述版本。
- 本次读取的完整原描述，包括空字符串。

使用绝对路径的仓库外临时目录保存 `before.json`、`description.md` 和 `request.json`。描述可能包含私有业务信息，不在共享日志中重复输出，保留到验证结束；正常成功后清理此次临时文件。

## 更新前复查

只读请求显式指定 GET：

```bash
glab api --method GET --hostname "$HOST" \
  "projects/$PROJECT_ID/merge_requests/$IID"
```

对照原快照检查 MR 身份、分支、状态、源 SHA、diff 基线和**原描述正文**，并重新读取目标分支提交及本地/真实远端 SHA。任一项变化就停止；重新生成需基于新快照，不能覆盖别人新加的内容。

如果新旧描述完全一致，不发送更新。不要仅比较 `updated_at`：它可能受其他事件影响，也不能代替原描述正文比较。

## 请求体

`request.json` 必须恰好包含一个字段：

```json
{"description": "完整的新描述"}
```

在展示完整草稿审批前，仅裁去末尾 LF（Python：`text.rstrip("\n")`），不使用 `strip()`、不改行中或行尾空白。用获批的 UTF-8 文本编码 JSON，不用手工转义拼接，也不把 GET 的整个 MR 对象作为 PUT 请求体。可使用 Python 3 标准库 `json.dumps`；不需要 `jq`。

发送前核对请求键集合恰为 `{"description"}`，内容与预期描述相同，且不存在未处理占位符、模板注释或 GitLab quick actions。

## 单字段更新与回读

```bash
glab api --method PUT --hostname "$HOST" \
  "projects/$PROJECT_ID/merge_requests/$IID" \
  --input "$REQUEST_JSON"

glab api --method GET --hostname "$HOST" \
  "projects/$PROJECT_ID/merge_requests/$IID"
```

回读必须核对目标项目/源目标分支/MR IID 和源 SHA。正文逐字相等则通过；仅当 PUT 响应与后续 GET 的正文相同，且等于预期仅裁去末尾 LF 时，可报告已保存并注明规范化。不要用通用去空白比较吞掉其他改动。若写入期间提交移动，说明描述对应的旧快照，重新核对后再决定是否更新。

GitLab 普通更新请求在这里没有可依赖的服务端 compare-and-swap 保证；GET 后立即 PUT 只能缩小并发窗口，不能声称已加锁或完全消除覆盖风险。不要猜测服务端支持某个未核实的条件请求头。

## 失败处理

- 认证、权限或网络错误：保留诊断上下文，不重新登录或更换凭据。
- PUT 超时/断线：结果可能已经生效，先 GET 判断，不盲目重发。
- 回读仍为原文但不符合预期：报告未确认保存；其他正文差异：报告可能存在并发修改并停止。
- 回读失败或不符：不宣称成功，不自动把旧描述写回；回退本身也会覆盖新内容，需要用户确认并重新检查。
- 失败或并发未解决时，保留原文和拟写内容在私有临时目录，向用户提供路径，不将完整备份加入仓库。
