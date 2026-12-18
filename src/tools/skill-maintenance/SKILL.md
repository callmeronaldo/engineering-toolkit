---
name: skill-maintenance
description: 维护 Skill 的统一结构、模板和质量门槛。创建新 Skill、迁移现有 Skill、拆分过长 SKILL.md、检查模板一致性或批量验证 Skill 时使用；通用 Skill 评估和触发描述优化仍使用 skill-creator。
compatibility: Requires Bash, Python 3, and PyYAML. Designed for an Agent Skills-compatible skill directory.
metadata:
  domain: engineering
  kind: workflow
  template-version: "1"
---

# Skill 维护

为 Skill 提供分类模板、脚手架和静态检查。模板只统一执行契约，不强制所有 Skill 使用相同章节。

## 与 skill-creator 的分工

- 本 Skill：分类、生成、迁移、拆分和静态验证 Skill；
- `skill-creator`：设计行为测试、比较新旧版本、优化触发描述和评估输出质量。

创建或修改 Skill 时按需确定结构并选择验证。触发范围、授权或复杂流程变化等高风险改动使用 `skill-creator` 做行为评估；局部文字或路径修正可只做针对性静态检查，并说明未执行的评估。

## 模板选择

| 类型 | 适用场景 | 模板 |
| --- | --- | --- |
| `tool-adapter` | 封装 CLI、API、SSH 或数据查询工具 | `assets/templates/tool-adapter.md.tmpl` |
| `workflow` | 多阶段排查、开发、部署、验证或审查流程 | `assets/templates/workflow.md.tmpl` |
| `review-writer` | 证据审查、报告、回复、总结或方案生成 | `assets/templates/review-writer.md.tmpl` |
| `knowledge-reference` | 项目知识、规则索引、代码库事实或路由入口 | `assets/templates/knowledge-reference.md.tmpl` |

无法分类时先阅读 `references/conventions.md`。仍跨越多个类型时，优先缩小 Skill 边界或拆成可组合 Skill，不要制造万能模板。

## 新建 Skill

1. 确认目标、触发场景、非目标和预期输出。
2. 选择一种模板类型。
3. 通过 CLI 生成草稿，不直接执行内部脚本。先查看 `toolkit info skill-maintenance new-skill validate-skills`，创建 `new-skill.json`：

```json
{"name":"example-workflow","kind":"workflow","description":"在用户要求处理……时使用。","title":"engineering 示例工作流","root":"<明确的草稿输出目录>"}
```

先执行 `toolkit run skill-maintenance new-skill --input new-skill.json --dry-run`，核对输出目录和请求。本轮已有明确批准覆盖该创建请求时直接复用；目标或请求未获批准时展示并取得同意，再以相同参数附加 `--confirm <CLI确认摘要>`。

4. 替换所有 `<!-- DRAFT: ... -->`，删除不适用章节。
5. 将详细资料移入 `references/`，可重复且确定性的操作移入 `scripts/`。
6. 验证新 Skill：设置明确的 `SKILL_CREATOR_DIR`，以 `{"path":"<草稿目录>/example-workflow","strict":true}` 创建 `validate.json`，执行 `toolkit run skill-maintenance validate-skills --input validate.json`。

7. 按风险选择验证；高风险或复杂 Skill 使用 `skill-creator` 对真实任务执行 with-skill/旧版本或 baseline 对比。

生成器拒绝覆盖已有目录。不要通过删除或强制覆盖绕过此保护。

## 迁移现有 Skill

先阅读 `references/migration-map.md` 确认现有 Skill 的推荐类型和迁移重点。

1. 记录当前 `name`、`description`、约束、工具命令、输出格式和引用文件。
2. 选择最接近的模板，只调整结构，不顺带改变业务语义。
3. 第一轮保留原 `description`，避免正文迁移和触发行为变化混在一起。
4. 合并重复说明；公共规则由一个 Skill 维护，其他 Skill 按名称引用。
5. `SKILL.md` 接近 500 行时，将低频参考、长命令示例和完整模板移入资源文件，并明确何时读取。
6. 运行普通验证，记录现存 warning；迁移完成后对单个 Skill 运行 `--strict`。
7. 按风险选择验证；需要行为评估时使用 `skill-creator` 对比迁移前后的表现。

不要批量机械替换全部 Skill。每次迁移一个类型或一组强相关 Skill，验证后再继续。

## 维护规则

详细规则见 `references/conventions.md`。必须遵守：

- `name`、Skill 目录名与 toolkit 模块 `id` 一致，不另加 项目专用 前缀；
- `description` 同时说明能力和触发场景，但不展开完整流程；
- `metadata` 使用字符串值，至少记录 `domain`、`kind` 和 `template-version`；
- 不保留空章节、模板占位符或无依据的通用建议；
- 易错、不可逆或有授权边界的操作必须写明停止条件和验证方式；
- 引用使用相对路径，并说明在什么条件下读取；
- `allowed-tools` 是实验字段，不能作为安全授权边界。

## 批量验证

设置明确的 `SKILL_CREATOR_DIR`，通过 `toolkit run skill-maintenance validate-skills --input <JSON文件>` 调用：JSON 的 `path` 指向工具根目录可检查全部 Skill，指向单个 Skill 目录可只检查该 Skill；`strict: true` 将 warning 也视为失败。工具根目录使用本套件的绝对路径，不假设当前工作目录。

验证器检查 frontmatter、目录名、模板元数据、草稿标记、本地引用、空章节、重复名称和 500 行建议上限。CLI 版要求通过 `SKILL_CREATOR_DIR` 显式提供外部 `skill-creator`，不会查找全局 Pi 目录。旧外部验证器可能不接受 Pi 的 `disable-model-invocation` 字段；不能因此删除手动触发限制。工具定义与资源检查则使用 `toolkit validate`，两种检查不等价。静态验证通过不等于 Skill 行为正确，行为仍需通过真实任务评估。

## 完成标准

只有同时满足以下条件才报告完成：

- 静态验证通过；
- 没有 `DRAFT` 标记和无效引用；
- 新旧行为差异已解释；
- 对高风险或复杂 Skill 已完成真实任务评估；
- 向用户提供最终 diff 或修改摘要供审阅，不以用户完成审阅作为报告完成的前提。
