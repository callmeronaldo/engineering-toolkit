# 模块名称与升级

模块 ID 是唯一 CLI 模块名称；不接受旧 ID、别名或自动 `toolkit-` 前缀。声明的子入口可用 `toolkit skill <id> <entry>` 加载，不是独立模块。Pi 菜单列出 `/skill:toolkit-<id>` 和 `/skill:toolkit-<id>-<entry>` 代理，子入口共享父模块状态。[子入口枚举、重名和长名处理](../cli.md#为-pi-试用准备)见 CLI 文档。

## 当前模块

| ID | 用途 |
| --- | --- |
| `code` | C/C++ 编码检查、代码审查、代码理解 |
| `git` | 提交整理、双阶段变基 |
| `gitlab` | GitLab 只读查询、普通评论及讨论回复 |
| `mr` | MR 审阅、已有审查意见处理、MR 描述 |
| `development` | 开发排查、Linux/Windows 日志查询 |
| `plan-review` | 方案评审 |
| `redmine` | Redmine 管理、回复和测试方案 |
| `personal-work` | 个人工时核对与工作总结 |
| `api-test` | 接口测试 |
| `skill-maintenance` | Skill 维护 |

当前 10 个模块、44 个声明动作。`mr` 依赖 `gitlab`。`personal-work` 不全局依赖 `redmine`，访问 Redmine 时仍须该模块可用；这样排除 Redmine 的总结和 Pi 活动采集不会被不相关的依赖阻断。代码理解和 MR 描述虽然移入普通模块，仍只能在用户明确要求相应任务时选择；这一路由约束不是 CLI 的用户认证。只审查、只分析或只起草仍不授权修改和发布。

## 本次合并及调用变化

| 旧内置模块 | 新模块 | 内部入口 |
| --- | --- | --- |
| `git-commit` | `git` | `references/commit/guide.md` |
| `git-rebase` | `git` | `references/rebase/guide.md` |
| `gitlab-query`、`gitlab-comment` | `gitlab` | `references/query/guide.md`、`references/comment/guide.md` |
| `codebase-knowledge`、`codebase-guide` | 外部项目知识库 | 不合入 `code`，见下方升级步骤 |
| `cpp-coding`、`code-review`、`code-understanding` | `code` | `references/cpp/guide.md`、`references/review/guide.md`、`references/understanding/guide.md` |
| `mr-review`、`mr-comments`、`mr-description` | `mr` | `references/review/guide.md`、`references/comments/guide.md`、`references/description/guide.md` |
| `log-query` | `development` | `toolkit skill development log-query` |
| `timesheet`、`work-summary` | `personal-work` | `toolkit skill personal-work timesheet`、`toolkit skill personal-work summary` |

调用示例：

```bash
./toolkit skill code
./toolkit resource code references/cpp/references/style.md
./toolkit resource mr references/comments/guide.md
./toolkit run git status --cwd <仓库>
./toolkit run git rebase-status --cwd <仓库>
./toolkit info mr
```

项目专用检查和知识资料移出通用模块，MR 只读动作改为 `gitlab mr-collect`、`gitlab mr-snapshot`，发布留在 `mr`；模块 ID 和脚本路径改变，旧调用和预览摘要不再有效。工时采集改为 `toolkit run personal-work pi-activity`，主线统计改为 `toolkit run personal-work merged-stats`。`git-commit status` 变为 `git status`；为区分变基状态，`git-rebase start/status/finish/abort` 分别变为 `git rebase-start/rebase-status/rebase-finish/rebase-abort`。其他动作名称不变，例如 `gitlab-query mr-list` → `gitlab mr-list`、`cpp-coding staged` → `code staged`、`mr-review collect` → `mr collect`、`mr-description compare-refs` → `mr compare-refs`。确认摘要绑定模块及源码，写动作升级后必须重新预览。

合并扩大了**单个模块的信任与禁用范围**：例如启用 `git` 同时启用变基动作，启用 `mr` 同时提供评论发布动作，启用 `development` 包括日志指引，启用 `personal-work` 包括工时和总结能力。读写动作各自的预览、审批、快照和防重发规则仍适用；GitLab 普通评论只有人工调用 glab 的指引，不是 CLI 发布动作。

## 文件布局调整

内置模块已从 `tools/<id>/<id>/` 移至 `src/tools/<id>/`，Skill 入口和资源路径相对于模块根目录；`info --json` 的 `data.skill` 由 `<id>/SKILL.md` 变为 `SKILL.md`。指引资料的不带旧模块目录前缀的相对路径保持不变；旧的带模块目录前缀的完整资源路径不再接受。Git、Code 和 MR 的动作脚本统一放入各模块的 `scripts/`，旧脚本资源路径也不再接受：

| 模块 | 旧相对路径 | 新相对路径 |
| --- | --- | --- |
| `git` | `references/rebase/scripts/branch` | `scripts/branch` |
| `code` | `references/cpp/scripts/compile-db.py` | `scripts/compile-db.py` |
| `mr` | `references/review/scripts/publish.py` | `scripts/publish.py` |
| `mr` | `references/description/scripts/compare-refs.sh` | `scripts/compare-refs.sh` |

动作名称、参数和副作用不变。模块内容、路径与 manifest 的变化会改变源码摘要，旧动作预览须重新生成。当前版本对已启用内置模块直接使用当前源码，不再因摘要变化停用；升级前仍应审阅改动。Pi 包入口和可选扩展路径已移入 `src/`，旧安装引用须更新并在 Pi 中 `/reload`。

## 已有状态升级

先停止动作并备份实际使用的状态，核对 `TOOLKIT_STATE`、`.local/pi-adapter.json` 和旧 CLI 默认状态。新版 CLI 和 Pi 使用相同默认路径规则；如两份状态均存在，比较启停及外部登记后选择要使用的状态，不自动合并或覆盖。不要对已有状态重新 `init`。

**旧内置知识库须单独处理。** `code` 不提供项目知识库。若旧状态中 `codebase-knowledge` 或 `codebase-guide` 的 `source` 为 `builtin`，`list` 会提示外置，`migrate-names` 会停止且不写状态。备份旧资料和状态，核对依赖并获准后，用 `./toolkit --state <实际状态文件> remove <旧内置ID> --yes` 仅移除对应登记。不要删除已登记的外部模块。需要知识库时，按[外部工具接入](../tools/authoring.md#注册与验证)单独审核、登记和启用外部 `codebase-guide`。若此前已错误合并到 `code`，请对照旧备份确认原登记，不要删除 `code` 或推断知识库已启用。

先审阅新模块及其他被修改模块，然后对实际状态执行：

```bash
./toolkit --state <实际状态文件> migrate-names --yes
./toolkit --state <实际状态文件> list
./toolkit --state <实际状态文件> info gitlab
# 审阅新模块能力后，显式启用：
./toolkit --state <实际状态文件> enable gitlab
# 按需同样审核并启用 git、code、mr、development、personal-work；mr 需要 gitlab 可用。
```

外部模块源码变化后仍须审阅并重新信任：交互终端使用 `--review`；非交互环境只有在用户明确批准目标状态、模块和已审核的当前摘要后，才使用 `--trust <已批准的当前摘要>`。内置模块更新不再触发重信任；若代理未注册或注册信息变化，Pi 执行 `/reload` 刷新列表。

旧版状态使用版本 1；新版 `init` 创建版本 2。版本 1 的内置 `development` 在迁移前不可用，即使旧状态未登记 `log-query`，以免直接扩大已启用能力。`migrate-names` 将状态升级为版本 2，并禁用旧 `development`；原先未登记的模块不凭空启用。其余未合并内置模块可在迁移前继续使用。迁移是单次原子状态变更：

1. 只处理仍登记的旧内置模块；没有旧登记时不创建目标。外部旧模块及无关模块的启停选择不变。
2. 只要合并发生，目标一律禁用，即使所有旧模块已启用，或目标已有内置登记。绝不继承子集的启用选择。目标为外部登记时拒绝迁移。
3. `git-commit-message`、`mr-comments-review` 等历史名称先迁移为旧规范名，再合并；旧 C++ 组件先按原规则合并为 `cpp-coding`，再合并为 `code`。原 C++ 组件与 `cpp-coding` 并存，或 `clang-tidy` 与 `cpp-check` 并存时仍拒绝迁移。旧 Redmine 回复和测试方案按原规则合并到禁用的 `redmine`。
4. 普通改名也默认禁用，避免新策略使旧登记直接启用新名称；同一普通改名的新旧登记并存时拒绝。外部 manifest 的 `requires` 若仍指向被移除的内置 ID，会使整次迁移失败且状态不变；须先审阅并更新外部模块，或显式移除其登记。CLI 不修改外部源码。
5. 升级状态版本本身也会写入状态；版本 2 上无变化的重复迁移不重写状态。迁移不更新调用方、Pi 配置或业务产物；更新外部脚本及旧 `/skill:` 命令由操作者另行处理。

新安装可在审阅全部模块后使用 `init --yes`；这会启用所有内置模块，包括全部写动作，并非只读试用。状态文件不随包分发。

## 回退与限制

回退前停止动作，核对升级后的用户工作及远端写入；用匹配的旧代码和升级前状态备份恢复工具登记，不能用旧程序直接读取合并后的登记，也不能覆盖后续用户改动。旧版本会重新按内置模块摘要检查可用性。恢复状态不会撤销已执行的 Git 或远端操作；分别核对目标和业务结果。文件路径、内容或权限变化均会改变源码摘要；CLI 不是沙箱，不撤回已加载的模型上下文。
