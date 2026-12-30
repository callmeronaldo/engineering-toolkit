# Toolkit CLI 使用与契约

当前实现：独立 Node.js CLI，不依赖 Pi SDK，不内嵌模型。需要 Node.js 22+；动作执行端目前支持 Linux。业务脚本依赖按动作检查，不因缺少 glab、Python 或私人工具链而阻止读取其他 Skill。

## 安装与回退

源码工作树可直接运行。离线安装时，在已审核的源码根目录执行 `npm pack --offline --ignore-scripts`，核对文件清单及归档摘要，将可信的 `.tgz` 解压到全新的版本目录。使用其中的 `package/toolkit`，不要只复制启动文件。`.local/` 下的状态和私有适配不随包分发。

1. **保留回退材料。** 暂停动作，保留旧版目录、状态备份及外部适配的原路径和对应源码。相同包名和版本可能对应不同内容，分目录存放归档，记录来源提交和 SHA-256。
2. **在副本上升级。** 用新版 CLI 的 `--state` 指向独立状态副本，依次检查 `list`、[登记迁移](migration/modules.md#已有状态升级)、`validate` 和所需模块的 `info`。不要重新 `init`。状态副本仍指向同一外部目录，勿在试用期间原地覆盖适配。验证通过后才切换 CLI 路径和 Pi 入口，并核对两者使用同一状态。
3. **配套回退。** 恢复旧版路径和旧状态；若外部适配已变，还需恢复登记路径下匹配原摘要的可信源码。用 `info` 和 `skill` 核实可用性；不要为消除 `Source changed` 而直接信任新摘要。重新生成动作预览，已执行的业务写入不会随版本回退。

## 本项目内使用

```bash
./toolkit help
./toolkit list
./toolkit init --yes             # 仅首次；创建当前选定的状态
./toolkit skill mr --json
./toolkit resources code
./toolkit resource code references/cpp.md

./toolkit info mr publish
```

无需 npm install、npm link、Pi 安装或重载。`init` 选择并启用当前 11 个内置模块（含写动作），拒绝覆盖已有状态；执行前须审核全部模块。全新试用可指定另一状态文件：

```bash
./toolkit --state .local/review-state.json init --yes
./toolkit --state .local/review-state.json list
```

CLI 状态路径优先级：`--state` > `TOOLKIT_STATE` > 套件内 `.local/pi-adapter.json` 的 `stateFile` > 套件内 `.local/toolkit-state.json`。Pi 扩展使用相同规则，但没有 `--state` 参数。相对的 `TOOLKIT_STATE` 和 `--state` 按调用工作目录解析；空环境变量或无效的适配器配置会报错，不回退。无状态时 list/info/validate 可用，Skill、资源和动作在注册启用后才可访问。

升级前若适配器配置和原 CLI 默认状态同时存在，先比较并备份两份状态：未显式指定时 CLI 将选用适配器状态，不自动合并或覆盖旧文件。需要旧行为时显式使用 `--state <旧状态>` 或设置 `TOOLKIT_STATE`。默认不读取或修改全局 Pi 配置。

## 为 Pi 试用准备

`package.json` 静态声明 `src/skills/engineering-toolkit` 自动路由入口及 Pi 扩展。扩展在启动和 `/reload` 时读取注册表，为可用且具有 Skill 的模块及其子入口生成手动代理。启用 `enableSkillCommands` 后，在 Pi 输入 `/skill:toolkit-` 可从菜单选择；关闭补全仍可输入完整命令。

- **选择子任务**：从菜单选择或通过 RPC `prompt` 输入 `/skill:toolkit-mr-comments`，可加载已有 MR 评论的处理指引。子入口也出现在 RPC `get_commands` 中，CLI 可用 `toolkit list --skills --json` 枚举声明。子入口与父模块共用启停和信任状态；仅选择 `personal-work` 不启动个人数据采集。
- **长名或重名**：模块优先占用名称，原有摘要后缀规则不变。若其他 Pi 命令已占用子入口名称，扩展不接管。无法确定快捷名时用 `toolkit skill <id> <entry>` 明确读取指引。不要直接注册 `src/tools/` 中的原始 Skill；包不修改全局配置，也不提供旧模块名称兼容层。

Pi 安装包不保证将 `bin` 放入模型执行命令的 PATH。加载 `src/skills/engineering-toolkit/SKILL.md` 时保留套件原有目录布局，并使用入口 Skill 所在目录向上三级的 `toolkit` 绝对路径；不要只复制 Skill 文件。`skill --json` 同时返回 `toolkitPath` 和 `stateFile`，后续调用应显式使用同一个可执行文件和 `--state`，避免工作目录或环境变化时访问另一份状态。

扩展按上述规则选择状态（无 `--state` 参数）；`shellCommandPrefix` 不会传给扩展的直接进程调用，与 Pi 进程环境设置不同时仍可能选中不同状态。状态不存在或配置无效时不注册代理，也不自动初始化。

交互或 RPC 用户选择代理时，扩展通过 `toolkit skill <id> [子入口] --json` 再次校验，子入口同时加载父模块和对应资料，按 Pi 的 Skill 消息格式发送指引，并将用户请求放在指引之外。Pi 交互界面可显示和展开 `[skill]`；模型收到的仍是文本指引，不会因此多出一个模型工具或 `read` 调用。消息的 `location` 是临时代理文件，不是真实指引副本；实际模块和资料路径以指引内的 toolkit 调用约定为准。该消息格式依赖 Pi 的 Skill 解析约定；若模块正文包含会打断消息边界的独立 `</skill>` 行，扩展会停止并提示直接使用 `toolkit skill`，不发送不完整的指引。

用户已明确任务和权限时，Agent 直接开展授权范围内的工作；任务不明确且入口没有默认任务时应询问关键信息。显式选择工时子入口可按其指引启动授权范围内的只读收集；选中不授权写入，后续动作仍走 CLI 的预览和批准流程。扩展注入的消息不由此入口代为展开。停用及外部源码变化在下次选择时生效；已注册内置代理会读取当前指引。新增、移除代理或更新注册信息时通过 `/reload` 刷新列表。CLI 请求限时 30 秒、输出限 8 MiB，超限停止且不加载部分指引。扩展不注册模型工具，不是 OS 沙箱；异常强制退出可能留下私有临时代理目录，确认不再被会话使用后可手动清理。

例如，在 Pi 中输入 `/skill:toolkit-mr 分析当前分支 MR 的未解决评论，结合代码核实并给出修改建议，不修改代码或发布回复`，即可直接完成只读核实，不在读评论和追踪代码之间另行审批。

长期使用前，由操作者在启动 Pi 的环境设置稳定的 `TOOLKIT_STATE` 绝对路径，放在包安装目录之外。以下仅是独立试用示例，不会自动修改 Pi 配置：

```bash
TOOLKIT_ROOT='<经审核套件目录的绝对路径>'
export TOOLKIT_STATE="$HOME/.local/state/engineering-toolkit/pi-trial.json"
"$TOOLKIT_ROOT/toolkit" list
# 仅在确认这是新状态并审核全部内置模块后执行：
"$TOOLKIT_ROOT/toolkit" init --yes
pi --no-skills --no-extensions \
  --skill "$TOOLKIT_ROOT/src/skills/engineering-toolkit" \
  --extension "$TOOLKIT_ROOT/src/extensions/skills.mjs"
```

`--no-skills` 和 `--no-extensions` 禁用自动发现的 Skill 和扩展，但上面显式传入的入口、扩展及其代理仍会加载；它们不隔离业务凭据。试用应使用单独的 Pi 配置/测试环境。若已有状态，先备份并审阅，不重新 init；已启用的内置模块使用当前源码，外部模块源码变化后须重新审核信任。包目录下默认状态可能因升级或替换丢失，CLI 不会自动迁移状态。

可选的 Pi MR 修复独立审核插件单独显式加载，不属于自动 Skill 代理；它通过 CLI 获取证据并通过已有 pi-subagents 启动 reviewer，CLI 本身仍不调用模型。详见 [Pi MR 修复独立审核](pi/review.md)。

## 业务调用

### 指引与资料

- `list [--skills] [--json]`：默认以英文文本列出全部内置/已登记外部工具的 ID、名称、状态和注册表诊断；`--skills` 只列出有 Skill 的模块，不改变状态。无法从状态直接判断的不可用原因单独显示。`--json` 返回 `id`、`title`、`registered`、`enabled`、`available`、`reason` 和诊断；使用 `--skills` 时每个模块额外返回声明的 `entries`。原列表中的描述、来源、路径、摘要和动作索引通过 `info ID --json` 获取；资源列表用 `toolkit resources ID`，完整定义用 `info ID --full --json`。
- `info ID [--json]`：默认以英文文本展示工具描述、子入口、动作索引（描述、效果、输出和可选资源名）、依赖、来源和当前摘要；`--json` 返回相同索引。文本模式的标量数组合并为一行，目录路径只在 `--full` 文本和 `enable --review` 输出中显示。未登记或禁用时仍可查看元数据。
- `info ID --full [--json]`：返回当前完整 `definition`，供审计、调试和完整契约核对；与动作选择互斥。
- `info ID ACTION [ACTION ...] [--json]`：如 `toolkit info redmine read.issue` 或 `toolkit info gitlab mr-collect mr-snapshot`。一次查询同一模块的指定动作，按首次出现顺序去重，不执行。JSON 只保留 `id`、`title`、`available`、`reason`、`digest` 和所选动作，不含描述、来源、路径等模块摘要；`actions`、`definition.actions` 和 `dependencies` 只含所选动作，`definition` 仅含格式版本和动作，不是完整 manifest。模块摘要用 `info ID --json` 查看。任一动作未知则整次查询报 `ACTION`，不返回部分契约或回退到全量输出。审核或启用模块时仍须检查完整定义与源码；需要完整定义时用 `info ID --full`。
- `skill ID [ENTRY] [--json]`：返回父模块指引，指定子入口时附加其资料，不执行任务。已知任务直接用 `toolkit skill git commit`，不必先查 `toolkit skill git`；已获得调用约定后，补充或直接读取已声明资料用 `toolkit resource git references/commit.md`，正文已附时不重复取；需要完整调用约定时先取 `toolkit skill <id> [entry]`。JSON 包含 `id/title`、所选 `entry`、正文、基准目录、绝对 `toolkitPath`、当前 `stateFile`、资源列表及 `manualOnly`；正文不含 YAML frontmatter；模块标识与描述来自清单，`name`、`description` 和 `metadata` 仍保留在 `resource ID SKILL.md` 中。未知或已移除的子入口会报错。
- `resources ID`：列出显式声明的资源。
- `resource ID PATH [--json]`：读取声明资源；可用完整资源名，或相对于 Skill 目录的名称。不允许路径穿越或符号链接。资源列表和 JSON 的 `path` 只返回规范路径。

`list`、`info`、`skill`、`resource` 默认输出文本，其他命令及 CLI 错误仍输出 JSON。JSON 默认紧凑输出，可加 `--pretty` 缩进；错误 JSON 始终紧凑。机器调用 `list` 或 `info` 须显式加 `--json`；原先不带该选项的 JSON 消费者需要调整。英文文本界面不翻译外部工具提供的元数据或文件路径。二进制资源仅允许 `--json`，采用 base64。模块只接受 `list` 中的精确 `id`；不接受旧 ID、快捷别名或自动 `toolkit-` 前缀。内置 Skill 的目录名和 frontmatter `name` 均等于 ID，`info --json` 的 `data.skill` 是资源路径 `SKILL.md`，不是裸 ID。

判断型模块由当前 Agent 按指引处理，不伪造可执行动作；CLI 不启动模型、子 Agent、构建、部署或测试。`code` 提供 C/C++ 编码、正式审查和代码理解资料；代码理解仅在用户明确要求时使用。通过 `toolkit skill code` 选择内部资料，如 `references/cpp/style.md`、`references/cpp/shell-tools.md`、`references/cpp/static-check.md`。winlog、编译器、Shell 程序和个人 clang-tidy 插件/配置由调用环境提供。

### 声明动作

先查看契约，把输入写到任务目录中的 JSON 文件：

```bash
./toolkit info gitlab mr-collect
# request.json: {"url":"https://gitlab.example.com/group/project/-/merge_requests/7"}
./toolkit run gitlab mr-collect --input request.json --cwd /path/to/workspace
```

这只是调用示例，不是本轮已经执行的远端验证。`--input` 接受普通 JSON 文件；从管道或重定向读取时用 `--input -`，不要传 `/dev/stdin` 或 Bash 的 `--input <(...)`。

```bash
printf '%s\n' '{"resource":"issue","issueId":12345}' | ./toolkit run redmine read --input - --dry-run
```

`--input` 文件相对于启动 CLI 时的当前目录，JSON 中声明为 `file` 的相对路径则相对于 `--cwd`；两者不同时使用绝对路径。JSON 必须为 UTF-8。未知字段、缺少必填字段、类型错误、越界数值及 option-like 字符串会被拒绝；字符串参数目前不接受以 `-` 开头的值，长正文可使用动作声明的输入文件。

GitLab/MR URL 输入要求规范 HTTPS 地址，不接受 URL 内嵌凭据、query 或 fragment；拒绝时不回显 URL 中的秘密值。

分发使用 argv 数组，不经过 shell 拼接。运行目录由 `--cwd` 指定，默认是调用者当前目录；不会切到工具安装目录。

`info` 明示 `output: text` 的 Redmine 动作继续返回原有文本，外层 JSON 的 `stdout` 是文本，不是已规范化的领域数据。不能依赖解析展示文本来补造稳定结构化 API。其他已有 JSON 脚本的数据放在 `data` 中。先保存并核对原命令结果再解析；不要求 `jq`，可使用 Python 3 或 Node.js 标准库。

## Redmine 工作流与资源

创建任务单用 `toolkit skill redmine create-task`，创建缺陷单用 `toolkit skill redmine create-bug`。两个工作流共用 `create` 和 `"resource":"issue"`，通过项目启用的 `trackerId` 区分类型。只要求草稿时不写入。编写测试方案用 `toolkit skill redmine create-plan`，分析工单用 `toolkit skill redmine analyze-issue`，起草回复用 `toolkit skill redmine draft-reply`。工作流按“动词 + 对象”命名，指引文件与入口同名。

执行时只需 `read`、`create`、`update`、`delete`。`toolkit resources redmine` 列出资源，`toolkit info redmine read.issue-replies` 展开指定资源的参数。输入 JSON 用 `resource` 选择资源，其他字段与所选资源的参数一一对应。

```bash
# 查看最新一条非私密回复
printf '%s\n' '{"resource":"issue-replies","issueId":12345,"limit":1}' | ./toolkit run redmine read --input -
```

下载文件属于本地创建，不属于只读操作。删除只支持单张工单，要求核对标题、更新时间及子工单，并明确批准永久删除。

## 跨来源证据

`redmine read` 的 `activity-summary`、`author-replies`、`time-report` 默认提供以下字段。`personal-work pi-activity`、`gitlab mr-collect` 和 `personal-work merged-stats` 需在原输入 JSON 中加 `"evidence": true`，省略时保留原输出。证据模式只调整输出，不改变查询范围、读取授权或确认流程。

检查 CLI 外层 `ok`、`complete` 后再看 `data`：`source` 标识来源，`identity` 和 `period` 限定对象和时间，`records` 存放该来源的记录。`coverage.complete` 仅针对 `coverage.scope`；同时核对 `limitations` 和 `errors`。失败时可能只有部分记录或根本没有 `data`，不能据此认定无活动。不要重复计算同一工作在不同来源的佐证。

| 来源 | 对象和时间 | 不能据此推断 |
| --- | --- | --- |
| `redmine.activity` | 用户、`created_on` 本地日期、可见且当前指派的工单 | 已转派工单的完整历史 |
| `redmine.reply` | `userId`、`startDate` 至 `endDate`（含首尾）、`timezone`。按 `updated_by` 查可见工单，按作者及 `created_on` 取非私密回复全文 | 已删除、私密或不可见的回复；编辑前的内容 |
| `redmine.time-entry` | 用户、`spent_on` 日期 | 未登记的实际时长 |
| `pi.activity` | 顶层用户消息，按指定时区和会话分日 | 真实作者、连续工作时长；结果仍含个人数据 |
| `gitlab.mr-comments` | 单 MR 快照和评论元数据；`period: null`，未按人或期间过滤 | 全项目覆盖、评论内容或实际合入；审阅须用默认格式 |
| `git.mainline` | 已提供的事件按 `mergedAt` 本地日期筛选 | 事件来源完整或个人归属；即使计算成功，`coverage.complete` 仍为 `false` |

## 写入与个人数据确认

`personal-work pi-activity` 仍是 `private-read`。显式 `root` 优先；省略时，用 Pi 已注入的持久会话位置。标准布局定位 agent 的 `sessions` 根；非标准布局只读当前会话所在目录的顶层。无可定位的会话返回 `SESSION_SCOPE`，不扫描主目录。核对预览中的 `--root`、`--layout` 和日期，再按原请求确认。

`private-read`、`local-write`、`remote-write`、`execute` 均要求精确预览摘要：

```bash
# approved-entry.json 需包含 "resource":"time-entry" 及已批准的工时字段
./toolkit run redmine create --input approved-entry.json --dry-run
# 核对 targets、args、cwd、effect、files 和 confirmation，并取得用户批准
./toolkit run redmine create --input approved-entry.json --confirm <digest>
```

`redmine read` 的 `issue` 返回文本。默认显示当前账号可见的工单业务字段、附件元数据和非私密历史。自定义字段按 `ID 名称: JSON 值` 显示，保留数组、空字符串、`null`、`false` 和 `0`。`[missing]` 表示响应缺少 `value`，`[redacted]` 表示隐藏值。按字段名识别凭据，省略 HTTP(S) 链接中的用户信息、查询和片段。自由文本仍可能包含敏感内容，不要直接转发原始输出。只查分类短标签时传 `classificationId`。

`redmine read` 的 `issue-fields` 查询指定项目与 tracker 的自定义字段、开放版本和推荐 Bug 版本。可选 `field` 接受字段名称或数字 ID 字符串，名称优先精确匹配，再匹配唯一子串。核对全部必填项时省略 `field`。只查目标项目版本用 `{"resource":"versions","projectId":123}`，返回各状态的版本，不访问全局自定义字段接口。省略 `projectId` 时仍汇总可见项目。

`redmine create` 创建工单使用相同的预览与确认流程。输入至少包含 `"resource":"issue"`、`projectId` 和 `subject`。创建时可指定 `descriptionFile`、`customFieldsFile`，自定义字段需要明确 `trackerId`，目标版本通过 `fixedVersionId` 固定。成功时返回 `data.issue.id` 和 `data.issue_url`。`update` 的 `issue` 通过 `issueId` 修改指定字段，可同时追加 `notes` 或 `notesFile`；`create` 的 `reply` 仅追加回复。二者均回读核对，追加回复返回新增 `data.journal_id`。`update` 的 `reply` 通过 `issueId`、`journalId` 和 `issue-replies` 返回的 `notesSha256` 编辑本人已有的非私密回复，保留原日志 ID，回读同一条记录，成功返回 `data.issue_id`、`data.issue_url` 和 `data.journal_id`。完整参数见 `toolkit info redmine read`、`create`、`update`、`delete`（或 `toolkit info redmine --full`），使用方法见 `toolkit skill redmine`。`draft-reply` 只起草，不等同于发布回复。

摘要绑定模块源码、动作、参数、工作目录、输入文件内容和全部当前进程环境；任一变化均需重新预览和确认。Pi 可能在命令环境中注入模型或思考强度等信息，预览和执行应尽量保持同一环境。`run` 返回顶层 `CONFIRMATION` 时动作尚未启动；核对请求及环境后重新预览，确认变化不影响目标和副作用且仍在原授权内时可复用批准，无法确认时停止并询问。错误中的新摘要不代表用户批准。环境值不整体输出，明确的 BASE_URL 目标会展示，凭据仅参与摘要，不回显。凭据沿用环境/既有 CLI 存储，不进入动作 JSON 或工具状态。

`--dry-run` 与 `--confirm` 是每个动作的防变更步骤，不要求每个动作都新增一次人工审批。Agent 核对预览仍在本轮明确批准的精确目标、内容和副作用范围内后，可复用该批准执行；请求超出原批准时重新确认。MR 用户审核精确内容并要求发布时，一次批准可覆盖必要的本地批准/发送记录和远端发送；仅批准正文不等于发布。外部源码信任检查、快照校验及防重发保护仍然适用。

**摘要是防止请求变更的契约，不是用户认证、一次性票据或权限系统。** Redmine 创建没有服务端幂等协议，同一摘要不能证明上一次请求未生效。自动化调用者和 Agent 必须取得任务授权，不能把 dry-run 摘要当作人类批准；effect 标签也不是安全证明，受信任脚本仍能执行本机权限允许的操作。

获取 MR 描述指引不授权更新；先提供草稿、批准后写入。聚合模块的代码理解和 MR 描述资料仍仅用于用户明确指定的任务；这是调用方的路由约定，不是 CLI 的用户认证。MR 审阅发布仍叠加原脚本的正文摘要、快照、批准记录和防重发保护。

`gitlab` 的评论资料提供 MR/Issue 普通评论及已有讨论回复的工作流，没有声明发布动作。当前 Agent 按指引核对目标与精确正文，复用本轮明确发布批准；缺少批准时先展示并取得同意，再重新核对并调用 glab。这条路径不经过 CLI 确认摘要，也没有持久防重发记录。不能用于发布 MR 审阅产生的草稿或新建行内评论，结果不明时不得自动重发。读到的历史 Skill 无法从 Agent 上下文撤回；CLI 禁用只控制后续 CLI 访问，不是 OS 沙箱。

## 运行结果与失败

普通成功：`{"ok":true,"data":...}`；CLI 错误：`{"ok":false,"error":{"code":...,"message":...,"details":...}}`。

动作结果另含 `exitCode`、`signal`、`status`、`stderr`、`complete`、`truncated` 和 `outcome`，并保留原始退出码。例如 compare-refs 的退出码 1 表示 `ok:true, status:"different"`，不是失败。CLI 校验/状态错误与动作声明的退出码 2 都可能返回 2，须按 JSON 区分：partial 为 `ok:true`、`status:"partial"`，并核对 `data.complete`；CLI 错误为 `ok:false`。JSON 动作失败时仍可保留有效结构化输出（如脚本 `error.partial`）于 `data`，但外层 `ok/complete` 为 false；非法 JSON/UTF-8 不算成功。

- `ok` / `complete` 只表示声明的退出与输出协议完成，不等于全量取数、真实业务终态或数据一致。
- 需要核对脚本自身的覆盖字段、分页限制和实际目标数据。合法空结果不等于权限失败。
- 每动作有超时，调用方可用 `--timeout <毫秒>` 调整为 10..3600000 ms。
- stdout/stderr 原始数据合计限 4 MiB；超限中止并标为 `OUTPUT_LIMIT`，已有输出是部分结果，不能当作完整证据。
- SIGINT/SIGTERM、超时和超限会终止 Linux 子进程组；运行锁待子进程退出后释放。
- 非只读动作失败、超时或取消时保守标为 `outcome: unknown`。先核实已有输出/远端结果，不自动重试、删除产物或撤销业务写入。

摘要检查不是文件快照或沙箱；检查与运行之间的并发改写（包括编辑器保存）仍有竞态。运行期间不要改写工具或输入文件；写脚本仍需自己的快照、防重发和结果核对。

## 名称迁移

只接受规范 ID，不提供旧名称或路径别名。旧状态先备份再执行 `toolkit migrate-names --yes`（支持 `--state`）；改名后的模块以及合并后的 `git`、`gitlab`、`code`、`mr`、`development`、`personal-work` 和旧 Redmine 合并目标均默认禁用，须核对范围并显式启用。旧调用和预览摘要失效。旧内置知识库已外置，须单独处理其登记；存在此类登记或外部依赖仍指向被移除的内置 ID 时，整次迁移停止且不改状态。完整规则见[模块名称与迁移](migration/modules.md)。

## 本机健康检查

`toolkit doctor` 检查状态、版本、注册表诊断及已启用模块的运行依赖；仅需某项能力时用 `toolkit doctor redmine read.issue`。默认模式列出禁用和未登记模块但不要求启用；指定模块时要求其可用。`missing` 仅列缺失的命令和环境变量名，不运行工具、不打印变量值、不联网。

检查成功且范围内就绪返回 0；未初始化、来源失信或缺少所需依赖返回 1，查看 `data.ready`、`reason`、`missing` 和 `diagnostics`，不要只看顶层 `ok`。未知模块、未知动作或状态损坏等错误返回 2。就绪不保证远端权限、凭据有效性或命令版本兼容。

## 新增、启停与移除

接入多个新适配前，先执行 `toolkit --state <状态路径> validate --plan <目录A> <目录B>`。目录顺序不限。命令只在内存中检查，不写状态、不运行模块。已有 ID、重复 ID、缺失或循环依赖会阻止生成计划；升级已登记模块时先用 `info` 核实旧来源。

计划按依赖在前列出路径、摘要、依赖、动作副作用及缺失命令和环境变量。`blocked` 是当前不可用的直接既有依赖；按顺序先处理上游阻塞，再决定是否逐个 `add` 和审核启用。生成计划成功不代表可执行或已获批准。

完整示例及 manifest 契约见[新工具接入](tools/authoring.md)。

```bash
./toolkit add ./src/examples/echo-example
./toolkit enable echo-example --review  # 审核源码后，在终端输入 yes
# 非交互环境：审核后使用 enable echo-example --trust <当前 digest>
./toolkit disable echo-example
./toolkit remove echo-example --yes
```

- add 只校验文件/声明并登记，默认禁用，不 import/执行代码，不联网、不安装依赖。
- 已登记并启用的内置模块使用当前源码，修改后不因摘要变化停用；审查源码和更新由操作者负责。禁用及未登记选择不变。外部工具每次 enable 都需核对摘要，源码变化后暂不可用，审核后重新 enable。构建产物、缓存和结果应放在源目录外。
- `enable ID --review` 需要交互终端：在 stderr 展示状态路径、工具目录、原摘要、当前摘要和动作契约。操作者须自行审核源码（不会自动比较旧版本），输入 `yes` 才启用；拒绝或 EOF 不改状态。确认后重新核对源码摘要和该工具登记，变化则停止。等待确认期间不持有状态锁。外部模块在非交互环境使用 `--trust <已审核的当前摘要>`；内置模块无需指定摘要，但显式提供时必须匹配。两种选项不能同时使用。
- 对 Pi 代理使用与扩展相同的状态文件；默认规则相同，但进程环境不同可能导致选择不同。代理未注册或注册信息变化时在 Pi 中执行 `/reload`；已注册代理每次选择都会重新获取指引。
- disable 保留登记；remove 只移除登记，不删除外部源码、包文件或业务产物。
- 内置模块移除后不会因升级自动恢复；用 `add builtin:<id>` 显式恢复。升级新增模块也需显式 add/enable。
- 存在已启用的必需依赖方时拒绝禁用/移除；先处理依赖方，不静默级联。`mr` 依赖 `gitlab`，须先启用 `gitlab`，禁用或移除它前须先禁用 `mr`。
- `git` 的 `rebase-start`、`rebase-finish`、`rebase-abort` 改写本地仓库并需要单独预览确认；`rebase-status` 只读取当前工作树状态。启动必须提供已批准的 `expectedBranch` 和 `expectedBase` 完整 SHA；完成必须提供 `expectedOriginal`、`expectedBase`、`expectedSemantic`，详见 `toolkit resource git references/rebase.md`。启动成功可能停在冲突；fetch 后基线变化会停止，但 fetch 的本地引用更新不会回滚。
- `redmine read` 的 `activity-log` 必须提供 `userId`、`startDate` 和 IANA `timezone`；可选 `endDate` 按该时区的本地自然日含首尾筛选。只查询当前指派且可见的工单，不能将空结果视为完整历史。
- `redmine read` 的 `time-report` 按 `userId` 和 `startDate`、`endDate` 查询已登记工时（按 `spent_on` 含首尾）。它和活动查询都核对分页偏移、总数和重复 ID。分页不完整时不能推断期间总量。
- `personal-work merged-stats` 以已核实的主线更新前后快照及事件时间为输入，核对主线第一父链与区间重叠；`sourceCoverage: not-verified` 表示动作未验证输入事件的真实性或完整性。
- 注册表 ID 冲突只阻断冲突模块及其依赖方；Pi 仍提示诊断并展示其他可用入口。状态文件损坏时整体停止，不回退为全部启用。损坏外部模块仍可按已登记 ID 移除。

同一状态文件下，运行和管理使用同一排他目录锁；调用方应串行发出 `run`。若两个调用碰撞，仅 `read` 动作可在执行前等待自然释放（最多约 5 秒），超时仍返回 `BUSY`；`private-read`、其他非只读动作和管理操作不等待。等待不重复执行动作，不自动抢锁。`list` / `info` / 资源读取不使用此锁。

正常结束和受控取消会释放锁；SIGKILL、断电等不可捕获事件可能留下锁和仍在执行的子进程。恢复前检查 `<state>.lock/owner.json`、进程及业务结果，确认无运行后再人工移除锁；不按 PID 猜测并自动抢锁。配置通过同目录临时文件、fsync、原子 rename 写入。替换前失败保留原配置；替换后的持久化检查失败返回 `STATE_WRITE/outcome: unknown`，先检查实际配置再重试。写前校验 512 项登记和 1 MiB 状态大小上限，避免生成自身无法读取的配置。

## 检查与当前边界

```bash
./toolkit validate
./toolkit validate ./src/examples/echo-example
node --test 'src/tests/**/*.test.mjs'
```

无路径参数的 validate 检查当前注册表的定义、入口、资源、名称和依赖图；带目录参数时只校验该工具自身，跨工具冲突/依赖在 add 时检查。两者均不执行工具。它不是完整 Skill 语义校验，也不验证远端服务或外部依赖的真实能力。

Pi 本地包安装会引用本套件目录，不保证把 CLI 放入 PATH；旧入口迁出与状态信任必须经用户批准。本机安装和回退记录不随包分发。
