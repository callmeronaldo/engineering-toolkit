---
name: code
description: 编写和检查 C/C++、审查代码变更、按明确请求理解源码。只审查或理解不自动修改代码。
metadata:
  domain: engineering
  kind: workflow
  template-version: "1"
---

# 代码操作

按任务选择一个入口。获取指引不授权修改、提交、部署或发布。

| 任务 | 读取指引 | 操作边界 |
| --- | --- | --- |
| [C/C++ 编写、修复或自检](references/cpp.md) | `toolkit resource code references/cpp.md` | 只检查时不修复 |
| [审查代码变更](references/review.md) | `toolkit resource code references/review.md` | 不自动修复或发布评论 |
| [理解指定源码或生成理解文档](references/understanding.md) | `toolkit resource code references/understanding.md` | 仅在用户明确要求时使用，默认只读，不执行测试或完整审查 |

## 专项资料与动作

用 `toolkit resource code <资源路径>` 按需读取资料。路径相对于本模块，已随入口提供的正文无需重读。

- 编码与自检：按需查阅[编码规范](references/cpp/style.md)、[检索速查](references/cpp/shell-tools.md)或[静态检查](references/cpp/static-check.md)。
- C/C++ 审查：另读 [C++ 专项审查](references/review/cpp.md)。

通用动作仅支持只读定位编译数据库。执行前用 `toolkit info code find-compile-db` 核对参数。项目检查以目标仓库规范为准。使用项目适配前，确认其已启用且适用于当前任务。
