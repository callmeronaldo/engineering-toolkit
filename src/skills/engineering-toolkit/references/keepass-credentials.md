# 测试环境凭据

优先让已审查的本地客户端通过 KeePass 使用目标已绑定的凭据，不把「获取凭据」做成返回密码的 Pi 工具。用户授权的测试凭据可写入 Pi 会话、工具调用和命令参数，并用于已授权的测试操作，无须强制先导入 KeePass；不在普通回复中复述或要求重复发送。Redmine 等现有模块继续使用原认证方式，除非另行接入。

## 本机存放与校验

在 toolkit 项目根目录下，`.local/keepass/`（权限 `0700`）存放数据库、密钥和 `settings.local.json`（权限 `0600`）。此目录不进入 Git 或安装包。不要把 `.kdbx`、`.keyx`、历史备份或实际本机配置放到 Skill 目录。

需要 Python 3 和 `keepassxc-cli`，不需要启动桌面应用。`settings.local.json` 只包含 `database`、`key_file`、`cli` 三个本机绝对路径和 `profiles` 字段。每个 profile 通过 `variables` 把子进程变量映射到条目 UUID、字段和预期身份；配置不存放密码。需要使用另一份受信任配置时，显式传 `--settings`。

从 toolkit 项目根目录运行：

```bash
python3 -B src/skills/engineering-toolkit/scripts/keepass/store.py status
```

检查密钥能否解锁及映射是否齐全，只报告就绪数量，不显示条目身份，也不请求业务服务；退出码 `2` 表示无法解锁或配置、映射不完整。不得自行猜测其他账户或将失败当作切换凭据的授权；用户授权的测试凭据可用于对应测试目标。

## 录入与使用

用户未明文提供用户名和密码时，先复用已绑定且适用于目标的凭据；没有可用映射或用户需要更新时，提示用户在自己的终端从 toolkit 根目录运行：

```bash
# 添加或更新，选择对应命令
python3 -B src/skills/engineering-toolkit/scripts/keepass/manage.py add
python3 -B src/skills/engineering-toolkit/scripts/keepass/manage.py update
```

工具交互询问服务类型（SSH、MSSQL、HTTP 或 HTTPS）、IP 或主机名及用户名；该工具通过隐藏输入获取密码并经标准输入传给 KeePassXC；空密码或无法关闭终端回显时停止，不写入。更新时可更改目标和用户名，并保留原条目 UUID；存在同名条目或身份不匹配时停止。操作期间不要在其他客户端并行编辑同一凭据库。新增条目不会自动创建 profile，更改目标或用户名也不会自动更新已有 profile。用户告知操作完成后，核对目标、账户及客户端所需变量，再绑定或修正 profile；用户不必提供密码。

1. 已在库中的账户复用原条目；新增或修改 KeePass 账户由操作者在 KeePassXC 界面或使用以上工具在自己的终端完成。用户授权的测试凭据可用于 Pi 会话、工具调用和命令参数，不必重复录入；其他凭据不得写入命令参数或工具调用。凭据不得写入配置、共享文件和普通日志，不在普通回复中复述，也不要求重复发送。
2. 为具体调用核对**测试环境、服务、角色和目标地址**；使用 KeePass 时还须绑定并校验 profile、条目 UUID、身份与必要字段。优先使用目标环境专用的最小权限账户；管理员账户只在操作确需其权限且已获授权时使用。共享账户模板不代表适用于任意目标。目标或身份不匹配时停止，不尝试其他共享密码。
3. 已接入且审查过的业务客户端可以调用下列 runner。它只向当前子进程注入所选凭据，对 stdout/stderr 脱敏并保留客户端退出码。应用也可在本地进程内通过 `CredentialStore.load_profile()` 取用凭据。不要调用能打印环境变量的程序。默认验证 TLS 和 SSH；仅对用户明确授权的隔离测试目标，可按入口 Skill 的限定使用本次连接的 TLS 证书验证例外，不得关闭 SSH 主机校验。

```text
python3 -B src/skills/engineering-toolkit/scripts/keepass/run.py --profile <已绑定的-profile> -- <已审查的客户端> <非敏感参数>
```

这是业务接入时用的接口示意，不是通用命令入口。仅有 profile 不代表对应客户端或目标已接入；通过此 runner 使用 KeePass 时，若客户端无法使用其凭据注入接口，停止该接入并报告。用户授权的测试凭据仍可通过工具调用或命令参数用于已授权的测试操作。登录响应、Cookie 和令牌不进入业务输出。首次接入先用合成凭据检查输出脱敏，再用已获授权的目标验证只读操作。

## 验证

```bash
python3 -B -m unittest discover -s src/skills/engineering-toolkit/scripts/keepass/tests -v
```

测试使用临时数据库、合成凭据及显式测试配置，不读取本机真实凭据库或执行 `.local` 下的兼容脚本。需要 Linux 终端及 `keepassxc-cli` 才能运行交互用例。

## 安全边界

读取器将 KeePassXC 的 XML 输出留在本地进程内存中，不打印或落盘；业务子进程只收到所选映射。不要直接运行导出或显示密码的命令。脱敏不能约束任意子进程；若 Pi 的 shell 能读取数据库和密钥，就能尝试直接解锁。若需要强制隔离，应让受限的凭据进程持有这两个文件，而 Pi 只能调用限定的业务接口。
