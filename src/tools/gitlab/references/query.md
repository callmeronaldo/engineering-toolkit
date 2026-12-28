# GitLab 只读查询

## 约束

- 只查询已有资源，不创建、修改或删除远端资源，也不修改本地 Git 状态。
- 禁止执行 MR 合并、批准、关闭，CI 运行、重试、取消、触发，以及其他写操作；不能仅凭子命令名称判断只读性。
- `glab api` 显式指定 `--method GET`。添加 `--field`、`--raw-field` 等参数会改变默认请求方法，不能省略 GET。
- 不在查询任务中执行 `auth login`、`config set` 或更换 token；认证失效时报告并停止。
- 项目命令使用带 host 的 `-R "$REPO"`；`repo view` 使用仓库 URL。API 使用 `--hostname`，避免当前目录或默认实例选错目标。
- 不输出配置文件原文、token、认证请求头或 CI 变量；不使用 `ci get --with-variables`。查询结果对外展示前也需排除敏感字段。

## 连接检查

按本次目标环境确认：

- 从用户输入或明确的仓库远端解析 host，不预设私有实例。
- token 由 `~/.config/glab-cli/config.yml` 的对应 host 条目提供，文件权限应为 `0600`；不需要再复制到 shell 环境变量。
- 不依赖旧的 `GITLAB_API_URL` / `GITLAB_PERSONAL_ACCESS_TOKEN` 来选择 glab 实例或提供认证。
- 按实际网络配置决定 `NO_PROXY` / `no_proxy`；非交互进程不保证继承交互 shell 配置，不为查询修改持久设置。

替换下例中的 `<namespace>/<project>`；namespace 可以是个人、组或多层子组：

```bash
export GITLAB_HOST=gitlab.example.com  # 替换为本次明确的目标 host
REPO="https://${GITLAB_HOST}/<namespace>/<project>"
glab version
glab config get host
glab auth status --hostname "$GITLAB_HOST"
glab api --method GET --hostname "$GITLAB_HOST" version
```

若 agent 子进程缺少直连名单，可对单次检查追加目标 host，无需加载整个 `.zshrc` 或修改持久配置：

```bash
NO_PROXY="${NO_PROXY:+$NO_PROXY,}${GITLAB_HOST}" \
no_proxy="${no_proxy:+$no_proxy,}${GITLAB_HOST}" \
glab api --method GET --hostname "$GITLAB_HOST" version
```

若该对照检查成功，后续查询也需带同样的直连环境。多实例查询时同步修改 `GITLAB_HOST`、`REPO` 和 API 的 `--hostname`。

## MR 快照与评论采集

使用 `toolkit info gitlab mr-collect mr-snapshot mr-list` 查看动作契约，以 `toolkit run gitlab mr-snapshot --input <JSON文件>` 获取 MR 身份、完整快照及原描述的 `description_sha256`，或使用 `toolkit run gitlab mr-collect --input <JSON文件>` 分页采集 commits、discussions 和 notes。输入为 `{"url":"<规范 HTTPS MR URL>"}`，不在 URL 中包含凭据。

只需已授权单个 MR 的评论元数据时，`mr-collect` 输入可加 `"evidence":true`。查询范围不变，外层 `data` 直接是评论证据对象，不再有脚本的 `data.ok` 或 `data.data` 包装：`data.records` 只含评论 ID、讨论 ID、作者 ID、时间与状态，不含正文；`period` 为 `null`，不自动按人或时间过滤，另核作者和事件时间。检查 `data.coverage.complete`、`data.errors` 和 `data.identity`；失败时退出码非零，仍返回同样的扁平证据对象，记录只能作为部分证据。审阅和发布仍用默认格式。

`toolkit run gitlab mr-list` 默认返回 glab 的一页原始 MR 对象。只需列表信息时在输入中加 `fields`（逗号分隔字段名，如 `"fields":"iid,title,state,source_branch,target_branch,web_url"`），输出仅保留所列字段，字段名须出现在返回对象中，否则报错；省略时保持原始输出。

默认采集会核对返回身份、按 note ID 合并评论并复查快照。核对 CLI 外层 `ok`、脚本 `data.ok`、业务 `data.data.complete` 与各来源状态；失败时保留 `data.error.partial`，不把部分分页当作完整结果。评论在多次请求间可能变化，结果不保证原子快照；输出含正文，按私有资料管理。只读采集不依赖或启用 `mr review` 发布模块。

## 查询命令

下表沿用连接检查中设置的 `GITLAB_HOST` 和 `REPO`。

| 对象 | 命令 |
| --- | --- |
| 组内仓库 | `glab repo list --group <group> --page 1 --per-page 100` |
| 包含子组的仓库 | `glab repo list --group <group> --include-subgroups --page 1 --per-page 100` |
| 个人 namespace 仓库 | `glab repo list --user <user> --page 1 --per-page 100` |
| 当前账号参与的仓库 | `glab repo list --member --page 1 --per-page 100` |
| 仓库详情 | `glab repo view "$REPO"` |
| Issue 列表 | `glab issue list -R "$REPO"` |
| Issue 详情 | `glab issue view <iid> -R "$REPO"` |
| MR 列表 | `glab mr list -R "$REPO"` |
| MR 详情 | `glab mr view <iid> -R "$REPO"` |
| Pipeline 列表 | `glab ci list -R "$REPO"` |
| Pipeline 详情 | `glab ci get --pipeline-id <pipeline_id> -R "$REPO"` |
| 分支最新 Pipeline 状态 | `glab ci status --branch <branch> -R "$REPO"` |
| Release 列表 | `glab release list -R "$REPO"` |
| Release 详情 | `glab release view <tag> -R "$REPO"` |

易错点：

- `glab search repos` 不是此版本支持的仓库搜索命令；按关键字查项目使用下文 API。
- `repo list` 使用 `--group`，不是位置参数；个人 namespace 应使用 `--user`，不能当作组。
- 列表命令的 `--page` / `-p` 是页码，`--per-page` / `-P` 才是每页数量。`ci get` 的 `-p` 则是 pipeline ID，示例优先使用长参数。
- `pipeline` / `pipe` 是已弃用的 `ci` 别名。`ci view` 需要交互 TTY，agent 使用 `ci get`，不启动 TUI。
- 列表通常只返回一页；需要完整数据时显式逐页查询或使用 API 的 `--paginate`。`repo list --all` 改变查询范围，不代表取完所有页。

## API 查询

按名称关键字搜索可访问项目；`search` 参数由 glab 编码，支持空格和中文：

```bash
glab api --method GET --hostname "$GITLAB_HOST" projects \
  --raw-field 'search=<keyword>' --field per_page=100 --paginate
```

项目路径作为 API 路径参数时，所有 `/` 都编码为 `%2F`，例如 `group%2Fsubgroup%2Fproject`；也可使用数字 project ID：

```bash
glab api --method GET --hostname "$GITLAB_HOST" 'projects/<urlencoded-project>/repository/branches'
glab api --method GET --hostname "$GITLAB_HOST" 'projects/<urlencoded-project>/repository/tags'
glab api --method GET --hostname "$GITLAB_HOST" 'projects/<urlencoded-project>/repository/commits'
glab api --method GET --hostname "$GITLAB_HOST" 'projects/<urlencoded-project>/members/all'
```

这些列表同样分页；按任务范围添加 `?per_page=100` 和 `--paginate`，不要把首屏结果当成全集。

## JSON 输出与结果核对

```bash
glab mr list -R "$REPO" --output json
glab ci get --pipeline-id <pipeline_id> -R "$REPO" --output json
glab api --method GET --hostname "$GITLAB_HOST" 'projects/<urlencoded-project>' --output json
```

- `mr list`、`repo list`、`ci get` 等支持 `--output json` / `-F json`；不能据此推广到所有子命令。
- `glab api` 默认输出 JSON，也支持 `--output json` / `--output ndjson`；其中 `-F` 表示请求字段，不是输出格式，且没有 `-o json` 这个缩写。
- MR 和 Issue 详情使用项目内 `iid`；Pipeline 详情使用 `id`，不是 `iid`。
- 返回结果注明 host、项目、筛选条件及分页覆盖范围。核对目标 ID/路径；非零退出或权限错误不能当作“结果为空”。

## 错误处理

- `401 Unauthorized`：先核对目标 host，再检查 `glab auth status --hostname <host>`；不要把未使用的 `gitlab.com` 条目认证失败当成目标实例的 token 失效。确认认证失效后停止查询，不自行登录或轮换凭据。
- `EOF`、TLS 握手失败、curl 的 `SSL_ERROR_SYSCALL`：检查代理及 `NO_PROXY` / `no_proxy`，使用上面的单次直连环境作对照；不能仅凭这些错误认定 token 失效，也不禁用证书校验。
- `404 Not Found` 或私有项目不可见：检查 host、namespace 类型、项目路径编码及账号权限。
- 需要 TTY：不要为 `ci view` 分配终端或安装终端模拟工具，改用 `ci get --pipeline-id` 或 API GET。
- 未知命令或参数：先读取对应子命令的 `--help`，核对版本；不要靠反复尝试远端命令猜测替代写法。
