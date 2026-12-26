# Pi MR 修复独立审核插件

在 MR 评论修复并创建本地 commit 后，执行 `/mr-fix-review` 即可让独立 reviewer 核对本地未推送的累计变化。插件直接调用 toolkit 和 pi-subagents，不要求主 Agent 启动子代理，不继承主会话的对话和推理，也不自动修改代码。

## 启用

需要 Linux、Node.js 22+、Git、可用的 toolkit 状态，以及已加载的 Pi 与 pi-subagents。MR 模式另需具备 GitLab 查询权限的 glab；`--commit`、`--local` 本地模式不查询 GitLab，也不访问网络或 fetch，其中 `--local` 默认使用本地 upstream 远程跟踪引用。已验证 Pi 1.7.0 / pi-subagents 0.90.0，其他版本需重新验证公开接口。模型默认沿用当前会话的模型与推理级别，也可用 `--model <provider/id[:thinking]>` 指定其他模型，不切换当前会话模型。ACP 薄客户端模型（如 `antigravity-acp`）不暴露 Pi 的只读工具、`structured_output` 与子代理工作目录，插件会在采集前拒绝；在 TUI 中未指定 `--model` 时会提示选择兼容模型。使用前确认目标模型服务允许接收本项目源码和 MR 评论。

本扩展不自动加载，选择一种方式手动加载：

- 单次试用：在业务仓库内启动 `pi -e /absolute/path/to/engineering-toolkit/src/extensions/mr-fix-review/index.mjs`。
- 项目长期使用：在业务仓库现有 `.pi/settings.json` 的 `extensions` 列表中追加该绝对路径，然后 `/reload`。保留已有设置；不需要改全局规则。

```json
{
  "extensions": ["/absolute/path/to/engineering-toolkit/src/extensions/mr-fix-review/index.mjs"]
}
```

插件复用 toolkit 状态路径规则：Pi 进程环境 `TOOLKIT_STATE` 优先，其次 `.local/pi-adapter.json` 的 `stateFile`，最后是 `.local/toolkit-state.json`。仅在 `shellCommandPrefix` 中设置的变量未必出现在扩展进程环境。需要已启用 `code`；MR 模式另需 `gitlab`。审查、C/C++ 和代码库资料从 `code` 按需读取。不自动 init 或启用模块；旧状态先按[名称升级规则](../migration/modules.md)迁移并审核。

## 使用

修复并提交后，在原 Pi 会话空闲时执行：

```text
/mr-fix-review
```

插件按当前分支/upstream 对应的 GitLab 项目定位 opened MR，采集 MR 信息和全部可见讨论（含已解决评论、回复及系统记录）。默认范围为 **采集的远端 MR head SHA → 调用时的本地 HEAD**，包含多个未推送 fixup，不使用本地缓存的远端跟踪引用。

例外情况可以指定参数：

```text
/mr-fix-review --repo https://gitlab.example.test/group/project
/mr-fix-review --mr https://gitlab.example.test/group/project/-/merge_requests/7
/mr-fix-review --base HEAD~2
/mr-fix-review --base <SHA> --target <SHA>
/mr-fix-review --notes 123,456
/mr-fix-review --model openai/gpt-5.4:high
/mr-fix-review --prompt 重点检查并发与失败路径
/mr-fix-review --help
```

`--notes` 仅标注重点评论，不裁剪完整讨论。`--model <provider/id[:thinking]>` 适用于所有模式，显式指定审核模型及可选推理级别，不修改当前会话模型。`--prompt <text>` 适用于所有模式，把后续全部文本作为补充要求注入 reviewer；必须放在末尾，最多 16000 字符，不改变证据范围、只读限制和结构化输出约束。默认范围可能包含非本次修复的未推送提交，有这种情况应明确指定范围。多个匹配 MR 时选择目标；无法核对身份、历史分叉或没有待审核差异时停止，不自动 fetch/pull、rebase 或改用最后一个 commit。MR 模式仅支持同项目 MR、当前源分支和线性提交范围，不支持跨项目 fork、partial clone 与 detached HEAD。`--repo` 指定项目并自动定位 MR，`--mr` 直接指定 MR；无 remote 时两者均可查询，以当前分支名核对源分支及实际 MR head，不添加 remote 或下载对象。有 remote 时仍须匹配项目；SSH 远端需能明确映射至 HTTPS 项目地址。

### 本地审核

```text
/mr-fix-review --commit HEAD
/mr-fix-review --commit abc1234
/mr-fix-review --commit abc1234,def5678
/mr-fix-review --local
/mr-fix-review --local --base origin/main --target HEAD
```

也可使用自然语言简写（空格、逗号或“和”分隔多个 ref）：

```text
/mr-fix-review
处理 abc1234 def5678 commit
```

`处理`、`审阅`、`审核`、`审查` 均可，`commit` 后可加“的修改”。该简写等同于 `--commit <ref>[,<ref>...]`；不解析任意任务描述，也不执行代码修改。

`--commit` 比较最早指定提交的唯一父提交与最晚指定提交；多个 ref 须位于同一条线性祖先链上，可审核历史提交或 detached HEAD。`--local` 不查询 GitLab，默认比较当前分支的 upstream 引用与本地 HEAD，也可用 `--base <ref>`、`--target <ref>` 指定范围；默认上游不存在时须显式提供 `--base`。两种本地模式都不采集 MR 评论，也不判断评论满足程度；不能与 MR 参数或 `--notes` 组合，`--commit` 也不能与 `--local`/`--base`/`--target` 组合。不支持根提交、合并提交、缺失父提交、非线性历史和 partial clone；空范围不启动 reviewer，未提交修改不进入证据。`--prompt` 可与本地模式一起使用。

审核期间输入区上方显示实时面板，含当前阶段、耗时、模型、工具调用次数、输入/输出 Token、当前工具及最近输出。Pi 工具展开键（默认 Ctrl+O）可查看最近工具、更多输出和缓存用量；面板每秒刷新，计数缺失显示 `—`，不当作零；RPC 客户端可用 `setWidget` 展示详情。

面板只显示 `pi-subagents` 提供的有界进度，不复制完整子会话或隐藏推理，最近输出不额外保存进主会话消息。终态报告附模型提供的实际用量，结束或取消时清理面板。可用普通 Escape、Ctrl+C 或 RPC `/mr-fix-review --cancel` 取消；取消等待终态，终态不明时保留私有证据目录并提示清理，不自动继续修改或重复启动。RPC 取消已通过隔离验证。

## 审核证据及结果

插件直接读取 Git 对象，在工作区外的私有临时目录准备完整 diff、目标快照文件、变更涉及的基线文件、MR 评论（或本地审核范围与提交说明）和 toolkit 指引。不 checkout，不触发 checkout hook 或 smudge filter，不改变源仓库工作区、索引和 worktree 登记。项目 `AGENTS.md` 从目标快照读取，不继承主会话的全局或项目上下文。子代理 cwd 为证据目录，代码位于 `target/`，旧版代码位于 `before/`。

- 审核不运行构建或测试。只读工具不是 OS 沙箱；本地扩展、仓库及模型服务须可信。
- 为限制资源开销，MR 列表最多 50 页（总计 5 分钟），Git 元数据及 diff 输出最多 16 MiB，快照最多 100,000 文件、单文件 16 MiB、总资料 1 GiB。超限不静默截断；链接、子模块、超大文件及变更中的二进制/LFS 内容有明确限制，相应变更不能评为完整。TMPDIR 必须在源仓库之外。
- MR 模式下，模型会结合历史讨论判断评论与本次变更的关联性、合理性及满足程度，检查已解决问题的回归及新增缺陷。无关历史讨论只参考，不要求本次修复。报告基于采集时的可见评论，结束时不自动重新联网查询。
- 正常完成后清理临时资料；校验发现文件改变或子代理终态不明时保留目录。审核模型的对话及必要运行记录可能由 pi-subagents 保存在本机，按私有开发资料管理，不自动分享。

报告在当前会话显示，不自动触发主 Agent 进一步修改。可能出现：

| 结论 | 含义 |
| --- | --- |
| 未发现可确认的问题 | 模型提交的范围及结构化覆盖符合约定，未报告确认缺陷；不证明代码绝对正确 |
| 需要处理 | 有相关未满足要求或模型报告的具体回归、缺陷 |
| 审核未完成 | 采集、材料、覆盖、结构化输出或运行异常，不能当作通过 |
| 结论已过时 | 审核期间本地 HEAD/分支发生变化；按实际版本重新审核 |

用户或主 Agent 核实报告后，再按授权决定修复、创建提交、squash 或 push。插件不发布或解决 GitLab 评论，不自动修改 Git 历史。新 commit 创建后再次调用即可，默认比较新的累计差异。

## 验证与停用

普通离线回归：`node --test 'src/tests/**/*.test.mjs'`。另可显式提供已安装 `pi-subagents` 扩展的入口文件执行真实 Pi/模拟 provider 集成测试；不会使用真实模型或 GitLab：

```bash
PI_MR_REVIEW_TEST_SUBAGENTS=/absolute/path/to/pi-subagents/bundle/index.js \
  node --test src/tests/extensions/mr-fix-review.test.mjs
```

停用时从项目配置移除扩展路径并 `/reload`，或者下次启动不加 `-e`。无需改 toolkit 状态或卸载 pi-subagents。已用真实模型试用本地提交模式并获得结构化报告；普通和全屏 TUI 的实时面板及展开操作已用模拟模型验证。审核质量、生产 MR 查询、真实 TUI 取消和大型仓库性能仍需在受控分支验证。
