# Skill 模板映射

本表记录现有工程 Skill 的推荐模板和迁移关注点。它用于规划，不代表必须立即改写。

| Skill | 推荐类型 | 迁移关注点 |
| --- | --- | --- |
| 项目知识模块（可选） | `knowledge-reference` | 已有资料优先保留渐进式披露，不机械重排正文 |
| `development` | `workflow` | 明确阶段进入条件、授权点、验证门和失败回退 |
| `gitlab query` | `tool-adapter` | 保留只读边界，补充返回和错误处理契约 |
| `plan-review` | `review-writer` | 保留可行性结论和问题格式，补模板元数据 |
| `development log-query` | `tool-adapter` | 主文件保留默认查询路径，平台长命令可按需拆入参考资料 |
| `redmine` | `tool-adapter` | 明确读写操作边界、命令输入和返回结果 |
| `personal-work summary` | `review-writer` | 保留统计口径；长命令、分类示例和模板可拆分 |
| `redmine draft-reply` | `review-writer` | 保留事实表达和 Textile 输出契约，补模板元数据 |
| `redmine create-plan` | `review-writer` | 保留范围推导和测试方案输出，继续复用共用 Textile 规则 |
| `mr comments` | `workflow` | 保留只分析与明确授权修复的边界，不为必要的只读核实重复审批 |
| `api-test` | `workflow` | 优先拆分架构、认证、API 模板和报告模板；不得丢失远端操作限制 |
| `skill-maintenance` | `workflow` | 模板版本 1 的维护入口，已纳入严格验证 |

## 建议顺序

1. 先迁移低风险且结构清晰的 `gitlab query`，验证工具模板。
2. 再迁移 `plan-review`，验证审查/写作模板。
3. 如需知识模板，使用已获授权且适用的项目知识模块验证，避免破坏现有引用路由。
4. 迁移 `development`，验证阶段、授权和回退表达。
5. 最后处理 `api-test` 等长文档，在拆分前建立行为基线。

每完成一个试点，先更新模板和约定，再迁移同类型的其他 Skill。不要为追求形式一致而重写已经简洁有效的内容。
