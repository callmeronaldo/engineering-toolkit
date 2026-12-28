# GitLab description 写入契约

仅在主流程的版本、目标和证据门通过，且用户明确批准目标及完整描述后执行。`toolkit resource mr references/description.md` 只是读取指引，不授予写权限；只读查询 Skill 也不授权更新。用户要求仅草稿时不得执行更新。

更新通过声明动作 `toolkit run mr update-description` 执行，不直接调用内部脚本或手写 PUT 请求；先用 `toolkit info mr update-description` 核对参数契约。

## 连接与目标

认证、目标 host 和直连环境沿用 GitLab 只读查询阶段确认的设置，不重新登录、复制 token 或修改持久配置。

通过 `toolkit run gitlab mr-snapshot` 核对并记录：

- 规范 HTTPS MR URL、项目数字 ID、MR IID 和 Web URL；不能只用裸 IID 跨项目操作。
- MR 的状态、源/目标分支和完整 `base_sha`、`start_sha`、`head_sha`。
- 本地分支、HEAD、真实远端源分支 SHA 和用户选定的描述版本。
- 本次读取的原描述完整内容及其 `data.data.description_sha256`（空描述对应空字符串的 SHA-256）。

使用绝对路径的仓库外私有临时目录保存 `description.md` 和请求 JSON。描述可能包含私有业务信息，不在共享日志中重复输出，保留到验证结束；正常成功后清理此次临时文件。

## 准备请求与预览

在展示完整草稿审批前，按主流程裁去末尾多余换行（Python：`text.rstrip("\n")`），不使用 `strip()`、不改行中或行尾空白。将获批正文写入 UTF-8 文件 `description.md`，确认不存在未处理占位符、模板注释或行首以 `/` 开头的 GitLab quick actions。

准备请求 JSON（示例值须替换为 `mr-snapshot` 的实际返回）：

```json
{
  "url": "https://gitlab.example.com/group/project/-/merge_requests/7",
  "descriptionFile": "/tmp/mr-desc/description.md",
  "expectedBaseSha": "<完整 base_sha>",
  "expectedHeadSha": "<完整 head_sha>",
  "expectedStartSha": "<完整 start_sha>",
  "expectedState": "opened",
  "expectedDescriptionSha256": "<原描述的 description_sha256>"
}
```

先预览并核对确认摘要，复用本轮覆盖精确目标和正文的发布批准后执行：

```bash
toolkit run mr update-description --input update.json --cwd <工作目录> --dry-run
# 核对 args、files.descriptionFile.sha256 与副作用；确认仍在已批准范围内
toolkit run mr update-description --input update.json --cwd <工作目录> --confirm <CLI确认摘要>
```

## 单字段更新与回读

动作依次执行：

1. GET 核对目标 MR 身份、`projectId`、`expectedState`、`expectedBaseSha`、`expectedHeadSha`、`expectedStartSha` 与当前原描述的 SHA-256；任一项不符立即停止，不发送 PUT。
2. 新旧描述逐字相等时不发送 PUT，直接返回 `updated: false, unchanged: true`。
3. 预检后重读 `descriptionFile` 确认未在期间变化，再向 `projects/<project_id>/merge_requests/<iid>` 发送仅含 `{"description": "..."}` 的单字段 PUT。
4. PUT 成功后立刻 GET 回读，核对目标身份、快照与正文。正文逐字相等则 `trailing_lf_removed: false`；仅当 PUT 响应与后续 GET 的正文相同且等于预期仅裁去末尾 LF 时，报告已保存并标注 `trailing_lf_removed: true`。不要用通用去空白比较吞掉其他改动。

GitLab 普通更新请求没有可依赖的服务端 compare-and-swap 保证；GET 校验后立即 PUT 只能缩小并发窗口，不能声称已加锁或完全消除覆盖风险。不要猜测服务端支持某个未核实的条件请求头。

## 失败处理

- 认证、权限、网络或预检不符（`description_changed`、`snapshot_changed`、`state_changed`）：保留诊断上下文并停止，不重新登录或覆盖新变化。
- PUT 超时、断线、回读不符或快照变化：动作返回 `update_uncertain`，结果可能已经生效，先 GET 核对实际内容，不盲目重发，也不自动把旧描述写回。
- 失败或并发未解决时，保留原描述和拟写内容在私有临时目录，向用户提供路径，不将完整备份加入仓库。
