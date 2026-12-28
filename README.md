# engineering-toolkit

可在不同项目中独立使用的工程 CLI：统一发现 11 个工程工具，按需获取 Skill 和资源，调用已声明动作，并注册新的本地工具。不依赖 Pi SDK，不启动内部模型。

**Pi 保留 `engineering-toolkit` 自动路由入口和手动 `/skill:` 代理；内置模块启用后使用当前源码，外部模块仍须审核信任。**

项目规则、知识库与专用检查由可选的外部适配提供，不随通用工具链自动注册。MR 只读采集使用 `gitlab mr-collect` 和 `gitlab mr-snapshot`，评论预览与发布由 `mr` 处理。

## 源码布局

实现集中在 `src/`：`cli/` 命令入口，`core/` 注册、状态与执行，`extensions/` Pi 扩展，`tools/` 内置模块，`skills/` 入口 Skill，`tests/` 测试，`examples/` 示例。依赖与权限边界见[工程工具链架构](docs/architecture.md)。

## 快速使用

需要 Node.js 22+；动作执行端为 Linux。无需安装 npm 依赖。

```bash
./toolkit help
./toolkit list
./toolkit init --yes                          # 仅首次，已有状态时不重复执行
./toolkit skill mr --json
./toolkit resource code references/cpp.md
./toolkit info mr publish  # 查看动作契约
./toolkit info redmine read.issue  # 查看工单读取参数，不查询工单
./toolkit info redmine --full --json  # 查看完整定义
```

模块按 `git`、`gitlab`、`code`、`mr` 等业务领域组织。只接受唯一规范 ID，不支持旧名称、别名或自动 `toolkit-` 前缀；CLI 不运行模型或编译器。

旧状态先备份，再用 `migrate-names --yes` 迁移登记键。改名或合并后的模块默认禁用，须审核并显式启用；旧调用和 Pi 代理需同步更新，已有安装不重新 `init`。详见[名称与升级规则](docs/migration/modules.md)。

CLI 可用 `--state` 指定状态；否则 CLI 与 Pi 按 `TOOLKIT_STATE`、套件 `.local/pi-adapter.json`、`.local/toolkit-state.json` 的顺序选择。也可用 `--state .local/review-state.json` 独立试用。同时存在两份状态时，升级前先比较，避免默认路径切换后选中不同配置；详见 [CLI 文档](docs/cli.md#为-pi-试用准备)。

已启用内置模块使用当前源码，修改后无需重新信任，也不会自动停用；外部模块源码变化后停用，须重新审核信任。非只读动作的预览仍绑定当前源码。

- `list`：以英文文本列出 ID、名称、状态和诊断；机器调用用 `list --json`。摘要用 `info <id> --json`，完整定义用 `info <id> --full --json`。
- `info`：以英文文本展示描述、动作索引、来源和摘要，禁用时仍可读取；指定动作查看契约，`--full` 返回完整定义。JSON 默认紧凑，可加 `--pretty`。外部工具元数据和路径原样展示；Skill 正文不随界面语言变化。
- `skill` / `resource`：获取指引，不执行任务。
- `run`：执行明确动作；输入 JSON，输出结构化结果，保留原退出码和业务输出类型。
- `add` / `enable` / `disable` / `remove`：管理本地登记，不安装依赖、不删除外部源码或业务产物。
- 非只读动作先预览并核对确认摘要；摘要不替代用户授权。
- `git` 提供双阶段变基和可审阅的冲突解决提交；启动、完成须提供已批准的完整提交 SHA，启动、完成和取消均修改本地仓库，详见 `toolkit resource git references/rebase.md`。另行安装的 Pi `toolkit-rebase` 是独立副本，不随 toolkit 更新。
- `redmine` 提供创建 Task/Bug、工单分析、回复起草和 Wiki 测试方案；底层按 `read`、`create`、`update`、`delete` 与 `resource` 选择操作，写入须预览并批准。
- `personal-work merged-stats` 统计已核实合入事件的主线前后差异；合入时间、事件归属和来源覆盖须另行核实。`redmine read` 的 `activity-log` 必须指定时区，只覆盖当前指派且可见的工单。

## Pi MR 修复独立审核

在 MR 评论修复并提交后，手动执行 `/mr-fix-review`。插件定位当前分支对应的 MR，采集可见评论和讨论，审查远端 MR head 到本地 HEAD 的累计差异，通过 pi-subagents 启动 fresh-context 只读 reviewer；结果返回原会话，不自动修复、squash、push 或回复评论。支持 `--repo`、`--mr`、`--commit`、`--local`、`--model`、`--prompt` 等参数，详见[启用、使用及限制](docs/pi/review.md)。

扩展不自动加载；在业务仓库 `.pi/settings.json` 的 `extensions` 中追加 `src/extensions/mr-fix-review/index.mjs` 的绝对路径，或启动 Pi 时加 `-e`。需要现有 toolkit 状态及 pi-subagents（已验证 Pi 1.7.0 / pi-subagents 0.90.0），不改变 CLI 模块、全局规则或模块状态。

## 接入新工具

```bash
./toolkit validate --plan ./src/examples/echo-example  # 只读预检，可同时指定多个新模块目录
./toolkit add ./src/examples/echo-example         # 初始禁用，不执行代码
./toolkit enable echo-example --review          # 终端审核源码后确认，无需复制摘要
# 非交互环境：审核后使用 enable echo-example --trust <当前digest>
```

按示例提供 `tool.json`、Skill/资源和动作脚本即可，无需修改核心分发代码。外部模块更新后须重新检查并信任；元数据、补全和动作执行共用同一注册表。

## 文档

- [文档写作与格式规范](src/skills/engineering-toolkit/references/document-format.md)
- [对外发布正文格式](src/skills/engineering-toolkit/references/published-content-format.md)
- [本机 KeePass 凭据](src/skills/engineering-toolkit/references/keepass-credentials.md)
- [模块名称、唯一 ID 与状态迁移](docs/migration/modules.md)
- [CLI 使用与安全边界](docs/cli.md)
- [新工具接入契约](docs/tools/authoring.md)

`src/skills/engineering-toolkit/SKILL.md` 是 Agent 自动路由入口。Pi 菜单列出模块和子入口（如 `/skill:toolkit-mr-comments`），也可用 `toolkit skill mr comments` 获取指引。每次选择都通过 CLI 重新检查模块并加载父模块和入口资料；指引只用于模型上下文，不注册工具，也不授权写入。个人数据采集按对应入口限定。刷新与限制见 [CLI 文档](docs/cli.md#为-pi-试用准备)；包不修改全局 Pi 配置，入口、扩展与 CLI 需保持同一目录布局。

C/C++ 编码、代码审查和代码理解各自保留边界；理解源码或生成理解文档仅在明确要求时使用。GitLab 普通评论及已有讨论回复需审核批准；MR 审阅草稿和新建行内评论使用 `mr` 的审阅发布流程。

## 外部托管与发布

离线包不包含 Git 历史、外部项目适配和本地状态。推送外部仓库前，须核实源码、Git 变基脚本、Skill 和规范资料的托管、许可及署名要求，并独立扫描凭据。`private: true` 仅限制 npm 发布。

## 验证

```bash
./toolkit validate
node --test 'src/tests/**/*.test.mjs'
```

在纳入版本管理的可信工作树运行 `npm run check:release`（需要 Git、npm 和 tar）。检查包括回归测试、离线包校验、任务路径、旧状态迁移和双目录回退；两个安装目录使用同一版本，不验证跨版本升级。

测试使用隔离状态、临时 Git 仓库、合成数据、假 GitLab 和 localhost Redmine，不操作真实远端；不含模型行为评估、真实发布/部署/工时登记或全局替换验证。此 CLI 统一访问与执行契约，不是 OS 沙箱，也不保证修复旧业务采集的完整性问题；详见 [CLI 文档](docs/cli.md)。

## 全历史个人研发活动采集

长期全历史活动归档与索引默认使用 `archive` 统一入口（`toolkit run archive collect`）；不可用或需单来源分片/兼容流程时可用 `personal-work history`。两种入口共用 Activity Archive v1 契约与索引规则；DingTalk 由本机独立采集器生成归档，Toolkit 只负责通用索引校验与合并。采集不调用模型、不按近期筛选，输出保留覆盖限制和失败报告。
