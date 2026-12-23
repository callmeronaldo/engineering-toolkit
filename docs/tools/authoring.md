# 接入新工具

新增工具无需修改 CLI 源码。以 [src/examples/echo-example](../../src/examples/echo-example/tool.json) 为完整可运行示例。

## 目录和声明

```text
my-tool/
├── tool.json
├── SKILL.md       # 判断/工作流需要时提供；纯动作工具可不提供
└── action.mjs     # 或现有 Python/Bash 脚本
```

`tool.json` 版本为 1，除标为可选的字段外均需提供：

| 字段 | 契约 |
| --- | --- |
| `version` | 固定为 1；未知版本拒绝 |
| `id` | 唯一调用名称，最多 64 字符的小写 kebab-case；不可使用保留命令名（`help`、`init`、`list`、`info`、`skill`、`resources`、`resource`、`run`、`doctor`、`validate`、`add`、`enable`、`disable`、`remove`、`migrate-names`），不自动增加前缀 |
| `title` | 可选显示名，非空单行且不超过 80 字符；建议使用简洁英文，省略时显示 ID |
| `description` | 用途与选择条件，建议使用简洁英文，不混入凭据或业务数据 |
| `skill` | 相对于本模块的文件路径；没有 Skill 则为 null |
| `entries` | 可选对象：子入口 ID 到 `{ "title": "显示名", "resource": "相对路径.md" }`。ID 为最多 64 字符的小写 kebab-case，title 为非空单行且不超过 80 字符；资源必须是已声明的 Markdown。必须有父 Skill |
| `resources` | 可以由 CLI 读取的相对文件清单；Skill 必须在清单内 |
| `requires` | 必需的其他模块精确 ID（不解析旧名称或前缀）；不是外部程序名。不为条件性步骤制造全局硬依赖 |
| `manualOnly` | 显式 boolean；获取指引永远不产生执行/写入授权 |
| `actions` | 动作名到声明的对象；纯 Skill 使用空对象 |

0.3.0 不再接受 `aliases` 字段（包括空数组），旧外部 manifest 必须删除该字段，并将 `requires` 改为精确 ID；更新后重新审阅源码摘要。Skill 的 frontmatter `name` 和目录名应与模块 ID 一致，不产生另一套调用名称。内置模块统一使用 `src/tools/<id>/SKILL.md`，manifest 的 `skill` 为 `SKILL.md`；外部工具仍可像示例那样在以 ID 命名的根目录直接放置 `SKILL.md`。

内置工作流的指引与入口同名，放在 `references/<entry>.md`。专项资料放在 `references/<entry>/` 下，如 `references/cpp/style.md`。入口名不重复模块名，语义明确时可用单词，如 `git commit`。

子入口可通过 `toolkit skill <id> <entry>` 读取：返回父 Skill 和选中资源，不自动执行动作。Pi 菜单列出可用模块及声明的子入口。每次选择重新检查父模块和当前声明，状态与信任继承父模块；任务授权依用户请求及入口指引判断。新增或改名后需要 `/reload`；也可用 `toolkit list --skills --json` 枚举子入口。

工具至少需要一份可读取资源或一个声明动作，不登记没有入口的空占位。只读声明是事实描述，不是安全隔离。新增目录必须来自操作者信任的来源。

## 动作契约

每个动作声明以下字段，示例中可直接复制结构：

- `description`：动作目的及重要覆盖限制，建议使用简洁英文。
- `program`：PATH 中的可执行文件名，例如 node、python3、bash；不接受路径或 shell 命令串。
- `script`：可选，模块内的脚本路径，作为 program 的第一个参数。
- `args`：固定字符串参数数组；不做模板展开、环境变量替换或 shell 解释。
- `parameters`：输入字段到参数规则的对象；未知输入字段拒绝。
- `effect`：read、private-read、local-write、remote-write、execute 之一；除 read 外均需精确确认。
- `output`：text 或 json；json 模式成功退出时若输出不是 JSON 则报告失败。
- `exitCodes`：有效退出码到含义的映射，例如 `{"0":"same","1":"different"}`；退出码限定 0..125。
- `commands`：额外外部程序名数组，执行前只检查可发现性，不运行探测安装。
- `environment`：必需环境变量名数组，只报告缺失名称，不回显凭据。`*_BASE_URL` 必须是无用户密码、query 和 fragment 的 HTTP(S) URL，并出现在预览目标中。
- `timeoutMs`：10..3600000 的整数；不设无限运行。

输入规则：

```json
{
  "text": {"type":"string","required":true,"position":0},
  "limit": {"type":"integer","required":false,"flag":"--limit","min":1,"max":100},
  "request": {"type":"string","required":true,"flag":"--request","file":true}
}
```

类型为 string、integer、number 或 boolean；必须显式写 required。每个字段恰有 position 或 flag。位置参数从 0 连续编号，不允许跳过前一个可选位置参数后再提供后一个。boolean 用作开关，false 不添加参数。可用 enum 限定取值；min/max 用于数值。string 参数可标注 `format: "https-url"`，要求无凭据、query 和 fragment 的 HTTPS URL，并在预览输出前校验。所有 JSON 输入/输出必须为 UTF-8。

`file:true` 将已存在输入文件的规范路径和内容摘要纳入确认绑定，适用于发布请求/批准文件；不能用于尚未创建的输出路径。带业务身份、日期、路径范围等复杂约束的动作仍须由自身脚本验证，不把基本类型检查当作领域校验。

CLI 不向脚本发送交互 stdin；需要交互登录的工具不适合直接登记为动作。动作必须等待自身工作完成；退出后框架清理遗留的同组子进程，不提供后台服务托管。脚本应自行使用明确凭据来源，不读取秘密配置后打印，输出和错误中也不得泄漏凭据。不要输出海量原始日志，超过上限会终止动作。

### 同一动作的资源选择

动作可声明非空 `variants`，以资源名为键。`run` 使用输入中的 `resource` 选择准确契约，再校验该资源的字段、文件和确认摘要。`info ID ACTION.RESOURCE` 查看展开的契约。没有 `variants` 的动作不变。

每个资源须提供完整的 `args` 和 `parameters`，不得把 `resource` 作为普通参数。可覆盖 `output`、`timeoutMs`、`environment` 和 `exitCodes`；覆盖的退出码仍须满足 0..125 与标签非空规则。只有远端写入组可将单项效果改为本地写入，不能将写入放入只读组。

## 私有适配的版本与恢复

私有适配放在工具链工作树之外的受控目录，按项目独立管理版本。每个模块以含 `tool.json` 的目录为注册单位；同一项目的模块可共用私有仓库，但分别登记、启停和审核。仅在某个依赖对整个模块不可缺少时声明 `requires`。不提交凭据、运行状态和历史导出包。

清理工作树或升级前，分别备份适配源码和实际状态。将备份解到空目录，校验内容与权限，用解包后的 CLI 和隔离状态验证资源、动作及依赖。仅有摘要不能恢复源码。恢复到不同路径时，先核对依赖及旧登记，再经批准重新登记；不要从备份自动继承信任。切换前保留旧路径、旧版本及其配套状态，便于整体回退。

## 注册与验证

```bash
./toolkit validate ./src/examples/echo-example
./toolkit add ./src/examples/echo-example
# 在终端查看工具信息、审核源码后输入 yes；无需复制摘要
./toolkit enable echo-example --review
# 非交互环境：审核源码后使用 enable echo-example --trust <当前digest>
# message.json: {"message":"hello"}
./toolkit run echo-example echo --input message.json
```

注册不执行任何模块代码。初次信任需审核整个目录，不只是 manifest。摘要覆盖目录内所有普通文件、相对名称和权限；拒绝符号链接、特殊文件、超过 10000 文件或 32 MiB 的模块。大数据、产物和依赖安装目录应在模块外，通过已确认参数或既有工具链访问。

外部工具源码变化后，旧摘要失效，重新审核并启用；不能从旧批准自动信任新增动作。`--review` 不自动对比旧版，确认后会复核当前摘要及登记；交互流程和非交互方式见 [CLI 使用与安全边界](../cli.md#新增启停与移除)。外部依赖、解释器和同用户恶意改写不在目录摘要的沙箱保障范围内。

如果新增为内置模块，把已审阅目录放在 `src/tools/<id>/`，目录名与 ID 一致。对已经初始化的安装，仍需显式 `add builtin:<id>` 再 enable；不会因出现一个目录而自动激活。

验证至少包含：正常路径、输入错误、失败结果、资源边界及动作副作用。写动作另测请求变化、取消、部分成功和结果不明。将测试数据与业务资料分离，不复制真实凭据、附件和聊天进入工具目录。
