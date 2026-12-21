# Git 变基与冲突解决审阅

需要 Linux、Bash、Git 2.38+ 和目标仓库写权限；按需使用已配置的 origin。

此工具先完成语义变基，再用 `-Xtheirs` 重放建立机械基线，将两者的最终 Git tree 差异收敛为最多一个冲突解决提交。最终 tree 与第一阶段结果相同；机械基线不是正确性依据，中间提交可能无法独立构建。原始提交若变为空会被丢弃，包含 merge commit 的待变基历史不受支持。

此流程会创建备份和临时分支、切换工作树、改写目标分支历史；默认 `start` 还会 fetch origin。先说明这些行为，确认用户接受此审阅形式、目标仓库、本地分支及基线；仅要求普通 rebase 不自动意味着接受额外审阅提交。绝不自动推送。

## 1. 检查并启动

- 确认目标是本地分支，核对仓库、当前工作树、目标分支及基线的完整 SHA、分支工作树占用、暂存和未暂存变更。存在已有 rebase/merge/cherry-pick/revert 或未提交的受跟踪变更时停止；包括 Git 配置忽略的子模块受跟踪改动。不要自行 stash、reset 或清理。未跟踪文件保留，操作期间不得并发修改同一仓库的相关分支和工作树。
- 明确是否允许 fetch；跳过 fetch 时告知用户基线是本地已有的 ref，可能过时。使用 `git rev-parse --verify "refs/heads/$BRANCH^{commit}"` 和 `git rev-parse --verify "$BASE_REF^{commit}"` 获取实际完整 SHA，与预览一起核对，不为 SHA 另设一次审批。
- 查看 `toolkit info git rebase-start rebase-finish rebase-status rebase-abort`（或 `--full`）。将以下 JSON 中的 SHA 占位符替换为上述结果后保存为 `start.json`；`noFetch: true` 不访问远端：

```json
{"branch":"feature/example","base":"origin/develop","expectedBranch":"<完整分支SHA>","expectedBase":"<完整基线SHA>","noFetch":true}
```

先调用 `toolkit run git rebase-start --input start.json --cwd <仓库> --dry-run`，核对目标、完整 SHA、fetch 方式和副作用；本轮已有明确批准覆盖这些内容时直接复用，否则展示缺少的内容并取得批准，再用同一请求加 `--confirm <CLI确认摘要>`。入口 Skill 要求使用套件绝对路径及同一状态文件。摘要绑定输入的完整 SHA，但不代替用户授权；脚本在操作前核对分支和基线，变化时停止。`noFetch` 省略或为 false 会执行 `git fetch origin`；若 fetch 更新了基线，脚本会在 fetch 后停止，须重新核对并批准，已经更新的本地远端跟踪引用不会回滚。

脚本创建 `backup/<分支名中斜线替换为连字符>-before-rebase` 和临时分支，原目标分支在 `finish` 前不移动。退出码 0 可能是停在冲突，也可能是第一阶段已完成；检查输出、`toolkit run git rebase-status --cwd <仓库>` 和 Git 状态，不把启动成功当作变基完成。

## 2. 处理语义冲突

逐个冲突读取 `git status`、`git diff`、`git rebase --show-current-patch` 及索引的 `:1:<路径>`、`:2:<路径>`、`:3:<路径>`，核对双方业务契约后合并。rebase 期间 **ours 是基线侧，theirs 是正在重放的分支提交**，不要批量选一侧代替语义判断。

只处理本次冲突，不混入无关重构；逐个 `git --literal-pathspecs add -- <路径>` 或 `git --literal-pathspecs rm -- <路径>`，再执行 `git -c core.editor=true rebase --continue`。重复直到 rebase 完成；遇到无法判断的语义、hook 或错误时停止并向用户说明，不跳过检查或编造结果。按仓库约定验证受影响文件和最终数据。子模块删除会保留其工作目录；无法安全处理的子模块替换会停止，不得强制清理。

## 3. 完成或取消

- 第一阶段完成且没有受跟踪改动后，检查 `status`、目标分支是否仍指向原提交和临时分支状态。将 `status` 中的原提交、基线和 `semantic tip` 分别填入 `finish.json` 的 `expectedOriginal`、`expectedBase`、`expectedSemantic`；三者均为完整 SHA。预览 `toolkit run git rebase-finish --input finish.json --cwd <仓库> --dry-run`；若第一阶段在已批准范围内完成，且更新目标分支及其副作用已获授权，核对后直接以相同请求加 `--confirm`，不为完成步骤重复询问。目标、基线或副作用超出批准范围时先确认。脚本核对这些 SHA、建立机械基线、校验最终 tree，再以原分支 SHA 为条件更新目标分支，保留备份。
- 用户明确要求取消时，先检查并保存仍需保留的临时改动；进行中的冲突解决会被丢弃。脚本用 `git reset --merge` 拒绝覆盖阻挡恢复的未跟踪或未暂存文件，失败时保留状态并停止。预览并获批准后调用 `toolkit run git rebase-abort`。不直接用 `git rebase --abort` 替代套件清理。

### 第二阶段中断后

先运行 `rebase-status`，核对工作树、索引、锁、备份和各分支，确认无人并发操作。不要因命令失败就重放变基或执行 `abort`。

- `pass 2 checkpoint recorded`：目标仍须指向原提交。仅从未改变的机械冲突或完整基线继续。
- `target updated; cleanup pending`：目标已指向记录的 `final tip`。只补做必要的工作树切换、临时分支及状态清理，不再更新目标。已切回目标时允许临时分支已删除；仍存在的临时分支必须符合断点，且不能被其他工作树使用。
- 目标与最终断点不一致（即使仍在原提交）、其他引用异常或断点不可验证时，保留现场并核实提交归属，不强制更新、重置或清理。没有活动状态时先核对目标、备份与工作树，不重复执行。

用户允许恢复后，保留原 `expectedOriginal`、`expectedBase`、`expectedSemantic` 三项完整 SHA（不以 `final tip` 替代），在 `finish.json` 增加 `"resume": true`，重新预览并按批准结果执行 `rebase-finish`。

修改命令通过当前工作树的 `git rev-parse --git-path rebase-branch.lock` 互斥。SIGKILL 或断电可能遗留该锁；检查锁内 PID、进程和 Git 状态，确认无人运行后再与用户确定清理，不能按 PID 自动抢锁。

## 4. 核对与交付

核对目标分支、备份、最终 tree、冲突解决提交及用户数据，说明哪些提交和文件产生冲突、解决依据、运行过的验证及尚未验证项。没有解决差异时不会创建额外提交；不要将 `git show HEAD` 一律称作冲突解决提交。需要推送时只说明历史已改写及目标远端，须另获授权并核对远端状态。
