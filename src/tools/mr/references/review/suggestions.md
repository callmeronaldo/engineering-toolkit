# 行内替换建议

仅需要 GitLab suggestion 时读取本文件，普通评论不需要。评论请求字段和预览流程见[动作调用契约](script-usage.md)。

使用 GitLab 原生 `suggestion`，不增加请求字段、评论类型或 API：

1. 选择 MR head 新侧的目标行，并按 diff 类型填写 `new_line` 及必要的 `old_line`。
2. 保持 `type: "行内"`，在 `body` 中加入 suggestion 代码块。
3. 用 `preview` 展示包含建议块的完整正文，后续仍执行批准和发布流程。

例如，把 `guide.md` 新增的第 42 行替换成一条操作说明。以下仅展示已有请求需调整的字段，其余身份、SHA 和 ID 字段不省略：

```json
{
  "type": "行内",
  "old_path": "guide.md",
  "new_path": "guide.md",
  "old_line": null,
  "new_line": 42,
  "body": "这里需要补充备份前提：\n```suggestion:-0+0\n升级前请备份配置文件。\n```\n"
}
```

**范围与内容**

- `-0+0` 表示只替换所定位的一行；代码和普通文本使用相同方式。
- 可以用多行新内容替换这一行；保留缩进，不加 diff 的 `+`、`-` 前缀。
- 不把建议附在仅有 `old_line` 的已删除行或普通评论上，否则没有对应的新侧替换目标。
- 当前工具只校验评论锚点，不解析建议块或验证多行选区；本用法保持 `-0+0`，不能自行扩展偏移量后宣称范围已验证。
- 建议块属于正文，替换内容变化会改变 digest，须重新批准。
- 嵌套代码块的渲染在 GitLab 17.7 有变更；未核对目标版本时不要假定兼容。斜线起始行的保守限制仍适用。

**发布不等于应用**

- `publish` 只创建讨论；有权限的人点击 GitLab 的“应用建议”后，才会修改源分支并产生提交。
- 行内发布结果返回外层 `data.data.suggestions`，保留服务端的 `id`、`from_line`、`to_line`、`from_content`、`to_content`、`appliable`、`applied` 等字段。
- 核对返回范围和替换内容与批准项一致，并查看可应用状态；`ok: true` 仅表示评论发布流程完成，不保证建议可应用。
- 字段缺失或列表为空时，不宣称已生成可应用建议；保留评论 ID，查询远端并说明限制，不自动重发。
- 发送日志不保存建议的原文或替换内容；这些内容只在查询/发布结果中提供。

参考：[GitLab 建议修改](https://docs.gitlab.com/user/project/merge_requests/reviews/suggestions/)及 [Discussions API](https://docs.gitlab.com/api/discussions/)。

