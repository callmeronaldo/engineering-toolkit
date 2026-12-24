# engineering-toolkit

可在不同项目中独立使用的工程 CLI：统一发现 11 个工程工具，按需获取 Skill 和资源，调用已声明动作，并注册新的本地工具。不依赖 Pi SDK，不启动内部模型。

**Pi 保留 `engineering-toolkit` 自动路由入口和手动 `/skill:` 代理；内置模块启用后使用当前源码，外部模块仍须审核信任。**

项目规则、知识库与专用检查由可选的外部适配提供，不随通用工具链自动注册。MR 只读采集使用 `gitlab mr-collect` 和 `gitlab mr-snapshot`，评论预览与发布仍由 `mr` 处理。

## 源码布局

实现集中在 `src/`：`cli/` 为命令入口，`core/` 负责注册、状态和执行，`extensions/` 提供 Pi 扩展，`tools/` 存放内置模块，`skills/` 存放入口 Skill；`tests/` 按职责分组，`examples/` 存放示例。工具间的依赖和权限边界见[工程工具链架构](docs/architecture.md)。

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

模块按 `git`、`gitlab`、`code` 和 `mr` 等业务领域组织，具体流程和资料按需读取。只接受唯一规范 ID，不支持旧名称、别名或自动 `toolkit-` 前缀；CLI 不自动运行模型或编译器。

旧状态先备份，再使用 `migrate-names --yes` 迁移登记键。改名或合并后的模块默认禁用，须审核能力范围并显式启用；旧调用和 Pi 代理需要更新。已有安装不重新 init。详见[名称与升级规则](docs/migration/modules.md)。

CLI 可用 `--state` 指定状态；否则 CLI 与 Pi 共用状态选择规则：`TOOLKIT_STATE`、本套件 `.local/pi-adapter.json`，最后是 `.local/toolkit-state.json`。也可用 `--state .local/review-state.json` 开始独立试用。已有两份状态的安装在升级前应先比较，避免默认路径切换后选中不同的启停配置；详见 [CLI 文档](docs/cli.md#为-pi-试用准备)。

已启用内置模块使用当前源码，修改后无需重新信任；源码被篡改也不会自动停用，须信任套件及本机并自行审查更新。外部模块源码变化仍会停用，须重新审核信任。非只读动作的预览仍绑定当前源码。

- `list`：以英文文本列出 ID、名称、状态和诊断；机器调用使用 `list --json`。原列表中的摘要改用 `info <id> --json` 获取，完整定义用 `info <id> --full --json`。
- `info`：以英文文本展示工具描述、动作索引、来源和摘要等详情，禁用时仍可读取；指定动作查看完整契约，`--full` 返回完整定义。JSON 默认紧凑，可加 `--pretty`。外部工具的元数据和路径按原样展示；Skill 指引内容不因界面语言改变。
- `skill` / `resource`：获取指引，不执行其中的任务。
- `run`：执行明确动作；输入 JSON，输出结构化调用结果，保留原退出码和业务输出类型。
- `add` / `enable` / `disable` / `remove`：管理本地登记，不安装依赖、不删除外部源码或业务产物。
- 非只读动作必须先预览并核对精确确认摘要；摘要不替代用户授权。
- `git` 提供双阶段变基和可审阅的冲突解决提交；启动和完成须提供已批准的完整提交 SHA，启动、完成和取消均会修改本地仓库，详见 `toolkit resource git references/rebase.md`。若另行安装 Pi 的 `toolkit-rebase`，它是独立副本，不随 toolkit 更新。
- `redmine` 提供创建 Task、创建 Bug、工单分析、回复起草和 Wiki 测试方案工作流。底层按 `read`、`create`、`update`、`delete` 和 JSON 的 `resource` 选择操作。写入须预览并取得批准。
- `personal-work merged-stats` 统计已核实合入事件的主线前后差异；合入时间、事件归属和来源覆盖仍须另行核实。`redmine read` 的 `activity-log` 必须指定时区，结果仅覆盖当前指派且可见的工单。

## Pi MR 修复独立审核（可选）

在 MR 评论修复并提交后，手动执行 `/mr-fix-review`。插件根据当前分支定位 MR，采集全部可见评论和讨论，审查远端 MR head 到本地 HEAD 的累计差异，并通过 pi-subagents 启动 fresh-context 只读 reviewer。结果返回原会话，不自动修复、squash、push 或回复评论。没有 Git remote 时可用 `--repo <项目 URL>` 或 `--mr <MR URL>`；本地提交或分支范围用 `/mr-fix-review --commit <ref>[,<ref>...]` 或 `/mr-fix-review --local`（默认比较当前分支 upstream 与 HEAD），不查询 GitLab；可用 `--prompt <text>` 末尾注入补充审核要求。

此扩展不自动加载；在业务仓库的 Pi 项目配置中追加 `src/extensions/mr-fix-review/index.mjs` 的绝对路径，或启动 Pi 时显式使用 `-e`。需要现有 toolkit 状态及 pi-subagents（已验证 Pi 1.7.0 / pi-subagents 0.90.0）。详见[启用、使用及限制](docs/pi/review.md)。不改变 CLI 业务模块、全局规则或模块状态。

## 接入新工具

```bash
./toolkit validate --plan ./src/examples/echo-example  # 只读预检，可同时指定多个新模块目录
./toolkit add ./src/examples/echo-example         # 初始禁用，不执行代码
./toolkit enable echo-example --review          # 终端审核源码后确认，无需复制摘要
# 非交互环境：审核后使用 enable echo-example --trust <当前digest>
```

按照示例提供 `tool.json`、所需 Skill/资源和动作脚本即可，不需要修改核心分发代码。外部模块更新后重新检查并信任；所有元数据、补全消费者和执行入口均可读取同一注册表，不再维护另一份硬编码菜单。

## 文档

- [文档写作与格式规范：结构、表达、图表与交付检查](src/skills/engineering-toolkit/references/document-format.md)
- [本机 KeePass 凭据：存放、校验和测试环境接入](src/skills/engineering-toolkit/references/keepass-credentials.md)
- [模块名称、唯一 ID 与状态迁移](docs/migration/modules.md)
- [CLI 使用与安全边界](docs/cli.md)
- [新工具接入契约](docs/tools/authoring.md)

`src/skills/engineering-toolkit/SKILL.md` 是 Agent 自动路由入口。Pi 菜单列出可用模块和子入口，例如 `/skill:toolkit-mr-comments` 用于处理已有 MR 评论。也可用 `toolkit skill mr comments` 读取指引。每次选择通过 CLI 重新检查所属模块并获取指引；子入口加载父模块和子入口指引，共用父模块状态。指引是模型上下文中的文本，不会注册模型函数，也不因选择而授权写入；工时入口的个人数据采集按其指引限定。状态配置、刷新及限制见 [CLI 文档](docs/cli.md#为-pi-试用准备)。包不修改全局 Pi 配置，入口、扩展与 CLI 需保留同一目录布局。

C/C++ 编码、正式代码审查和代码理解保留各自边界；理解源码或生成理解文档仅在明确要求时使用。GitLab 普通评论及已有讨论回复需审核批准；MR 审阅草稿和新建行内评论仍使用 `mr` 的审阅发布流程。

## 外部托管与发布

离线包不包含 Git 历史、外部项目适配和本地状态。向外部仓库推送前，须核实源码、Git 变基脚本、Skill 和规范资料的托管、许可及署名要求，并独立扫描凭据。`private: true` 仅限制 npm 发布。

## 验证

```bash
./toolkit validate
node --test 'src/tests/**/*.test.mjs'
```

在已纳入版本管理的可信工作树运行 `npm run check:release`（需要 Git、npm 和 tar）。检查包含回归测试、离线安装包校验、任务路径、旧状态迁移和双目录回退。两个安装目录使用同一版本，不验证跨版本升级。

测试使用隔离状态与临时 Git 仓库、合成数据、假 GitLab 和 localhost Redmine，不操作真实远端。没有模型行为评估、真实发布/部署/工时登记或全局替换验证。

此 CLI 统一的是访问与执行契约，不是 OS 沙箱，也不保证自动修复旧业务采集的完整性问题。详细限制见 [CLI 文档](docs/cli.md)。

## 全历史个人研发活动采集

长期全历史活动归档与索引默认使用 `toolkit skill archive` 的统一入口，通过 `toolkit run archive collect` 执行；`archive` 不可用或需要单来源分片/兼容流程时仍可使用 `personal-work history`（Redmine 使用 `create` 的 `activity-archive` 资源，GitLab、Pi 使用各自的归档动作）。两种入口共用同一 Activity Archive v1 契约与索引规则。DingTalk 由本机独立采集器按标准契约生成归档，仅通过通用索引校验合并，Toolkit 不负责其数据采集。采集不调用模型，不按近期筛选，输出保留覆盖限制和失败报告。
